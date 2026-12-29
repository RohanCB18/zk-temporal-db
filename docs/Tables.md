# VCS & Middleware Tables

This document explains every **version-control (`vcs`) and middleware** table, collection, and graph structure in ZK-TemporalDB (excluding the `bank.*` business tables and `bank_live.kyc_documents`).

---

## 1. PostgreSQL — `vcs` Schema (`db/postgres/02_vcs_schema.sql`, `03_roles.sql`)

The `vcs` schema acts like a `.git` directory inside PostgreSQL: it stores commit metadata, branch pointers, the append-only transparency log, audit logs, and verification history.

| Table | Purpose | Key Columns |
|---|---|---|
| `vcs.commits` | One row per commit, storing its Poseidon Merkle root. | `commit_id` (PK, `CHAR(16)`), `branch_name` (FK → `vcs.branches`), `merkle_root` (`NUMERIC(80)`), `message`, `author`, `record_count`, `created_at` |
| `vcs.commit_parents` | Commit DAG edges linking each commit to its parent(s) (1 for normal commits, 2 for merges). | `commit_id` (PK, FK → `vcs.commits`), `parent_id` (FK → `vcs.commits`), `parent_order` (`1` or `2`) |
| `vcs.branches` | Named pointers to the latest commit on each branch. | `branch_name` (PK), `head_commit` (FK → `vcs.commits`), `created_at` |
| `vcs.head` | Single-row table (`singleton = TRUE`) tracking which branch is currently checked out into `bank.*`. | `singleton` (PK), `branch_name` (FK → `vcs.branches`) |
| `vcs.anchors` | Append-only SHA-256 hash chain ("mini blockchain") of commit Merkle roots. | `seq` (`BIGSERIAL` PK), `commit_id` (unique FK → `vcs.commits`), `merkle_root`, `prev_hash` (`CHAR(64)`), `entry_hash` (`CHAR(64)`), `anchored_at` |
| `vcs.change_log` | Row-level audit feed of uncommitted changes to `bank.*` tables (like `git status`). | `change_id` (`BIGSERIAL` PK), `table_name`, `pk`, `op` (`I`/`U`/`D`), `old_row` (`JSONB`), `new_row` (`JSONB`), `changed_at`, `db_user` |
| `vcs.verification_runs` | History of integrity checks run via Verify. | `run_id` (`BIGSERIAL` PK), `commit_id` (FK → `vcs.commits`), `ok` (`BOOLEAN`), `details` (`JSONB`), `ran_at` |
| `vcs.snapshot_schemas` | Registry of materialised read-only snapshot schemas (`snap_<commit_id>`) for Time-Travel SQL, evicted LRU by `last_used`. | `commit_id` (PK, FK → `vcs.commits`), `schema_name` (unique), `created_at`, `last_used` |

### Supporting Triggers & Functions (`vcs`)
- **`vcs.fn_forbid_rewrite()`**: Attached as `BEFORE UPDATE OR DELETE` triggers on `vcs.commits`, `vcs.commit_parents`, and `vcs.anchors` so committed history is append-only through normal SQL.
- **`vcs.fn_anchor_chain()` / `vcs.fn_anchor_entry_hash()`**: `BEFORE INSERT` trigger on `vcs.anchors` that sets `prev_hash` to the previous row's `entry_hash` and computes `entry_hash = sha256(prev_hash | commit_id | merkle_root | anchored_at)`.
- **`vcs.fn_verify_anchor_chain()`**: Re-walks `vcs.anchors` in `seq` order and returns any rows where `prev_hash`, `entry_hash`, or `merkle_root` (vs `vcs.commits`) is broken.
- **`vcs.fn_audit_row()`**: `AFTER INSERT OR UPDATE OR DELETE` triggers on `bank.bank_branches`, `bank.customers`, `bank.accounts`, and `bank.transactions` that append to `vcs.change_log` (suppressed during checkout/restore when `ztdb.restoring = 'on'`).

### Dynamic Schemas & Roles
- **`snap_<commit_id>`**: Temporary read-only schemas materialised on demand from MongoDB snapshots for the Time-Travel SQL console, queried by the least-privilege `ztdb_reader` role (`default_transaction_read_only = on`, `statement_timeout = '3s'`).

---

## 2. MongoDB — `ztdb` Database (`api/app/db.py`)

MongoDB's `ztdb` database is the **content-addressed object store** (analogous to `.git/objects`), separate from `bank_live.kyc_documents`.

| Collection | Purpose | Key Fields |
|---|---|---|
| `ztdb.blobs` | One document per distinct, immutable record version (deduplicated across commits). | `_id` (SHA-256 of canonical record), `key` (`"<table>:<pk>"`), `table`, `pk`, `fields` (`[[name, value], ...]`), `salt` (hiding salt for Poseidon leaf) |
| `ztdb.trees` | One manifest document per commit, mapping every record key to its blob and Poseidon leaf hash. | `_id` (`commit_id`), `root` (Poseidon Merkle root), `created_at`, `entries` (`[{key, blob, leaf}, ...]`) |
| `ztdb.proofs` | Issued Groth16 zero-knowledge proof packages. | `proof_id`, `commit_id`, `root`, `anchor`, `claim`, `proof`, `publicSignals` |
| `ztdb.tamper_backup` | Temporary backup of original documents used by Tamper Lab's **Undo attacks** action. | `_id` (original `blob._id` or `commit_id`), original document payload |

---

## 3. Neo4j — Lineage & Commit Graph (`api/app/graph.py`)

Neo4j indexes the commit DAG, record version history, and proof provenance for fast graph traversal.

### Nodes
| Label | Purpose | Key Properties |
|---|---|---|
| `:Commit` | A repository commit. | `id` (`commit_id`), `message`, `author`, `merkle_root`, `created_at` |
| `:Branch` | A named branch pointer. | `name` |
| `:Record` | A logical entity across time (e.g., `transactions:100600`). | `key`, `table`, `pk` |
| `:Version` | A specific content-addressed state of a `:Record`. | `id` (`blob` SHA-256), `key` |
| `:Proof` | A generated ZK proof. | `id` (`proof_id`), `claim`, `created_at` |

### Relationships
- `(:Commit)-[:PARENT]->(:Commit)` — Commit DAG ancestry.
- `(:Branch)-[:HEAD]->(:Commit)` — Current tip of each branch.
- `(:Record)-[:HAS_VERSION]->(:Version)` — All versions belonging to a record.
- `(:Version)-[:INTRODUCED_IN {kind}]->(:Commit)` — Which commit created or updated this version.
- `(:Version)-[:PREVIOUS]->(:Version)` — Chain from a newer version back to its prior version.
- `(:Record)-[:DELETED_IN]->(:Commit)` — Records which commit deleted a record.
- `(:Proof)-[:AGAINST]->(:Commit)` and `(:Proof)-[:ABOUT]->(:Version)` — Links a ZK proof to the commit and exact record version it proves.

---

## 4. `vcs.commits` vs `ztdb.trees` & Hashing Parameters

| Artifact | Storage | Role | Hashing Parameters |
|---|---|---|---|
| `vcs.commits` | PostgreSQL | Lightweight commit metadata (`commit_id`, `branch_name`, `merkle_root`, `message`, `author`, `record_count`, `created_at`). | `commit_id = sha256(f"{root}\|{','.join(parents)}\|{message}\|{author}\|{created.isoformat()}")[:16]` |
| `ztdb.trees` | MongoDB | Full commit manifest (`_id = commit_id`, `root`, `entries: [{key, blob, leaf}]`) computed from live `bank.*` + `bank_live.kyc_documents`. | `root` = depth-13 sparse Poseidon Merkle root over `entries[].leaf` |
| `ztdb.blobs` | MongoDB | Immutable, deduplicated record versions (`_id`, `table`, `pk`, `fields`, `salt`). | `_id = sha256(canonical_json({table, pk, fields}))` |
| `leaf` (Poseidon) | `ztdb.trees.entries[].leaf` | Zero-knowledge commitment to one record over BN254 (`DEPTH = 13`, `NFIELDS = 8`). | `slot_i = Poseidon(enc(name_i), enc(val_i))`; `leaf = Poseidon(enc(table), enc(pk), slot_0..slot_7, salt)` |
| `vcs.anchors` | PostgreSQL | Append-only transparency log chaining every commit root. | `entry_hash = sha256(prev_hash \| commit_id \| merkle_root \| anchored_at)` |
