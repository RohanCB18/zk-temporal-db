# Tampering Lab — Technical Details

This document explains the exact implementation behind every action in **Tamper lab** (`web/src/pages/TamperLab.tsx` → `api/app/demo.py`).

## Scope: Which Commit Is Targeted?

All built-in Tamper Lab actions target the **current `HEAD` / latest commit**:

| UI Action | API Endpoint | Target |
|---|---|---|
| **1. Edit a committed record** | `POST /api/demo/tamper` (`mode: "blob"`) | `transactions:100600` in `vcs.status()["head"]` |
| **2. Rewrite a Merkle root** | `POST /api/demo/tamper` (`mode: "root"`) | Latest row in `vcs.commits` (`ORDER BY created_at DESC LIMIT 1`) |
| **3. Tamper console (silent SQL)** | `POST /api/demo/tamper-sql` | Live `bank.*` tables + `vcs.status()["head"]` manifest |
| **Reset: Undo attacks** | `POST /api/demo/tamper` (`mode: "undo"`) | Reverts any active backups in `store.tamper_backup` |

> [!NOTE]
> If you want to test tampering on an earlier commit through the Tamper Lab UI, check out or restore that commit first so it becomes `HEAD`.

### Where Each Tamper Lab Action Modifies Data

| Action | `vcs.commits` (Postgres) | `bank.*` DB (Postgres) | Commit Manifest (`ztdb.trees`) | Snapshot Data (`ztdb.blobs`) |
|---|---|---|---|---|
| **Attack #1** (`Edit a committed record`) | No | No | No | **Yes** (mutates `fields` in place on existing blob) |
| **Attack #2** (`Rewrite a Merkle root`) | **Yes** (`merkle_root + 1` after disabling trigger) | No | No | No |
| **SQL Tampering** (`Tamper console`) | No | **Yes** (executes SQL on `bank.*` with triggers suppressed) | **Yes** (updates `entries[].blob`, preserves old `leaf` on `UPDATE`) | **Yes** (inserts new blob(s) for modified/inserted rows) |

---

## Attack #1 — Edit a Committed Record (`mode: "blob"`)

**Goal:** Mutate a historical record directly in MongoDB without touching PostgreSQL.

**Step-by-step execution (`api/app/demo.py`):**
1. Looks up `head = vcs.status()["head"]` and reads its tree manifest from MongoDB (`store.trees`).
2. Finds the manifest entry for `transactions:100600` and fetches its content-addressed document from `store.blobs`.
3. Saves an exact copy of the original blob into `store.tamper_backup` (`_id = blob["_id"]`).
4. Modifies `fields` in place on the `store.blobs` document: changes `amount_paise` from `25000000` (₹2,50,000) to `2500000` (₹25,000).

**Effect & Detection:**
- **History browse** on `HEAD` now displays ₹25,000 because it reads from `store.blobs`.
- **Verify** catches it at:
  - **Layer 1 (Record content hashes, SHA-256):** `blob_id(blob) != entry["blob"]` — the document no longer hashes to its own `_id`.
  - **Layer 2 (Merkle leaves, Poseidon):** Recomputing the Poseidon leaf from the modified `fields` no longer matches `entry["leaf"]`.

---

## Attack #2 — Rewrite a Merkle Root (`mode: "root"`)

**Goal:** Alter the committed Merkle root in PostgreSQL (`vcs.commits`), simulating a DBA with `ALTER TABLE` privileges.

**Step-by-step execution (`api/app/demo.py`):**
1. Attempts a normal SQL update inside a transaction:
   ```sql
   UPDATE vcs.commits
   SET merkle_root = merkle_root + 1
   WHERE commit_id = (SELECT commit_id FROM vcs.commits ORDER BY created_at DESC LIMIT 1);
   ```
   This **fails** because `trg_commits_immutable` (`BEFORE UPDATE OR DELETE ON vcs.commits`) raises an exception. The error message is captured in `first_attempt_blocked_by_trigger` and shown in the UI.
2. Fetches the target `commit_id` and original `merkle_root`, and saves them in `store.tamper_backup` (`_id: "root"`).
3. Bypasses the protection as a privileged DBA:
   ```sql
   ALTER TABLE vcs.commits DISABLE TRIGGER trg_commits_immutable;
   UPDATE vcs.commits SET merkle_root = merkle_root + 1 WHERE commit_id = <cid>;
   ALTER TABLE vcs.commits ENABLE TRIGGER trg_commits_immutable;
   ```

**Effect & Detection:**
- **Verify** catches it at:
  - **Layer 3 (Merkle root vs commit record):** The rebuilt Poseidon Merkle root from MongoDB disagrees with `vcs.commits.merkle_root`.
  - **Layer 4 (Anchor hash chain):** `vcs.anchors` still holds the original `merkle_root` and its `entry_hash` chain, which disagrees with `vcs.commits.merkle_root`.

---

## Attack #3 — Tamper Console: Silent SQL Edit (`POST /api/demo/tamper-sql`)

**Goal:** Edit live PostgreSQL bank data **and** rewrite the committed MongoDB snapshot to match, while suppressing audit triggers so the working tree still looks `clean`.

**Step-by-step execution (`api/app/demo.py:tamper_sql`):**
1. **Validate SQL:** `livesql.check_statement(statement)` ensures a single DML statement (`UPDATE`, `DELETE`, or `INSERT`) targeting `bank.*` with a `WHERE` clause (blocks `SELECT`, `vcs.*`, `snap_*`, and `information_schema`).
2. **Acquire lock & check baseline:** Acquires `vcs.vcs_lock()` and checks `vcs.status()["clean"]`. If there are uncommitted changes, returns HTTP `409`.
3. **Suppress triggers & mutate live Postgres:** Inside a transaction:
   ```sql
   SET LOCAL ztdb.restoring = 'on';
   SET LOCAL search_path = bank, pg_catalog;
   -- executes the attacker's UPDATE / DELETE / INSERT
   ```
   Because `ztdb.restoring = 'on'` suppresses the bank audit and state-machine triggers, nothing is appended to `vcs.change_log`.
4. **Rewrite the committed MongoDB snapshot (`store.trees`):**
   - Collects all live records via `vcs.collect_live(conn)`.
   - Compares each live record against `HEAD`'s original manifest (`original_entries`):
     - **Modified record** (`blob_id(rec) != e["blob"]`): Upserts a new blob document in `store.blobs` (reusing the original salt) and updates the manifest entry to point to the **new `blob_id`**, while **keeping the original `e["leaf"]` stale**.
     - **Deleted record**: Drops the entry from `new_entries`.
     - **Inserted record**: Generates a new random 248-bit salt, upserts the blob, computes its Poseidon leaf, and appends a new entry.
   - Updates `store.trees` for `cid` with `new_entries`.
5. **Save undo metadata:** Stores `original_entries` and `head: cid` in `store.tamper_backup` (`_id: "sqltamper:_meta"`).

**Why it looks invisible until Verify:**
- **Live data** shows the forged value (from `bank.*`).
- **Working tree (`status`)** reports `clean` because `vcs.change_log` is empty and `store.trees` now points to the same `blob_id` as the live row.
- **History browse** on `HEAD` shows the forged value because it reads the blob referenced by `store.trees`.
- **Layer 1 (SHA-256)** passes for modified records because the new blob hashes to its own new `blob_id`.
- **Layer 2 (Poseidon Merkle leaves)** catches it immediately: recomputing `leafHash(blob)` from the forged fields does **not** match the preserved `e["leaf"]`, and `Verify` names the exact tampered record key (e.g., `transactions:100600`).

---

## Reset — Undo Attacks (`mode: "undo"`)

Reverts all active Tamper Lab modifications stored in `store.tamper_backup`:
1. **Silent SQL tamper (`sqltamper:_meta`):** Restores `original_entries` into `store.trees` for `meta["head"]`, then calls `vcs.restore(meta["head"], force=True)` to overwrite the live PostgreSQL and MongoDB data from the restored snapshot.
2. **Blob tamper:** Replaces each backed-up blob document back into `store.blobs` by `_id`.
3. **Root tamper (`_id: "root"`):** Temporarily disables `trg_commits_immutable`, restores the original `merkle_root` in `vcs.commits`, and re-enables the trigger.
4. Drops `store.tamper_backup`.
