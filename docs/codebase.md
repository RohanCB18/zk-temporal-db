# ZK-TemporalDB Codebase Guide

An overview of every directory and file in the repository, grouped by service/layer.

---

## 1. Root & Infrastructure

| Path | Purpose |
|---|---|
| `docker-compose.yml` | Orchestrates the 6 services: `postgres` (5544), `mongo` (27018), `neo4j` (7474/7687), `zk-service` (7000), `api` (8100), and `web` (8090). |
| `start.sh` | macOS launcher: starts Docker Compose, waits for healthchecks, opens Neo4j Browser, Swagger UI, Web Dashboard, MongoDB Compass, and pgAdmin 4; supports `--build`, `--no-open`, and `--stop`. |
| `scripts/local/setup.ps1`, `start.ps1`, `stop.ps1` | Windows local-stack setup, start, and stop scripts (without Docker). |
| `.env.example` | Default environment variables for database credentials, ports, admin token, and external anchoring. |
| `.github/workflows/ci.yml` | CI workflow running backend, ZK service, and frontend checks/tests. |
| `README.md`, `HANDOFF.md` | Project overview, quickstart, architecture summary, and operational handoff notes. |

---

## 2. PostgreSQL Schemas (`db/postgres/`)

| File | Purpose |
|---|---|
| `01_bank_schema.sql` | Business schema `bank`: `bank_branches`, `customers`, `accounts`, `transactions`, plus stored procedures and state-machine triggers. |
| `02_vcs_schema.sql` | Version-control metadata schema `vcs`: `commits`, `commit_parents`, `branches`, `head`, `anchors`, `change_log`, `verification_runs`, plus immutability, anchor-chain, and audit triggers. |
| `03_roles.sql` | Least-privilege `ztdb_reader` role (read-only, 3 s timeout) and `vcs.snapshot_schemas` registry for materialised `snap_<commit_id>` time-travel schemas. |
| `04_live_sql.sql` | Least-privilege `ztdb_writer` role for the live SQL console (DML on `bank.*` only, no `vcs` access). |

---

## 3. FastAPI Backend (`api/`)

### Core Application (`api/app/`)
| File | Purpose |
|---|---|
| `main.py` | FastAPI entrypoint defining all HTTP routes (`/api/vcs/*`, `/api/proofs/*`, `/api/sql/*`, `/api/demo/*`, `/api/graph/*`, `/api/analytics/*`) and Swagger docs. |
| `config.py` | Loads runtime configuration (database DSNs, `zk-service` URL, admin token, anchoring mode) from environment / `.env`. |
| `db.py` | Connection helpers for PostgreSQL (`pg()`), MongoDB (`live_db`, `store`), and Neo4j (`neo`). |
| `canonical.py` | Normalizes live SQL/Mongo records into deterministic `{table, pk, fields}` objects (max 8 fields, excess folded into `~rest`) and computes SHA-256 `blob_id`. |
| `vcs.py` | Core version-control engine: `collect_live`, `commit`, `status`, `log`, `diff`, `restore`, `branches`, and 4-layer `verify`. |
| `zk.py` | HTTP client wrapping `zk-service` endpoints (`/merkle/commit`, `/merkle/leaves`, `/merkle/path`, `/prove`, `/verify`). |
| `proofs.py` | Generates and verifies self-contained Groth16 ZK proof packages and plain Merkle inclusion proofs; persists proofs in `ztdb.proofs` and Neo4j. |
| `graph.py` | Neo4j writer/queries for the commit DAG, record version lineage (`:Record`, `:Version`, `:Proof`), and money-flow graph. |
| `analytics.py` | Graph analytics on commit snapshots using Neo4j (fraud-ring detection). |
| `sqlconsole.py` | Time-travel SQL console: materialises `snap_<commit_id>` schemas from MongoDB snapshots and executes read-only `SELECT` queries as `ztdb_reader`. |
| `livesql.py` | Live SQL console: validates and executes DML (`INSERT`/`UPDATE`/`DELETE`) against `bank.*` as `ztdb_writer`. |
| `anchoring.py` | Optional external transparency-log anchoring (`off`, `file`, `github`) for `vcs.anchors` entries. |
| `stats.py` | Aggregates overview counts across PostgreSQL, MongoDB, and Neo4j for the dashboard. |
| `demo.py` | Demo seed data, business-day scenario, and Tamper Lab actions (`mode: "blob"`, `"root"`, `"undo"`, and `tamper-sql`). |

### CLI, Scripts & Tests (`api/`)
| Path | Purpose |
|---|---|
| `cli.py` | `ztdb` CLI client wrapping the HTTP API (`status`, `commit`, `log`, `diff`, `verify`, `prove`, `restore`, etc.). |
| `scripts/demo_flow.py` | End-to-end scripted verification of the full demo lifecycle (commit → diff → time travel → ZK proof → tamper → verify → restore). |
| `tests/test_canonical.py`, `test_guards.py`, `test_livesql.py` | Pytest suites for canonicalization, SQL console guards, and live SQL execution. |
| `Dockerfile`, `requirements.txt`, `requirements-dev.txt`, `pytest.ini` | Container build and Python dependencies. |

---

## 4. Zero-Knowledge Circuits & Service (`circuits/`, `zk-service/`)

| Path | Purpose |
|---|---|
| `circuits/record_claim.circom` | Circom 2.0 circuit (`RecordClaim(DEPTH=13, NFIELDS=8)`) proving knowledge of a record and Merkle path in Poseidon/BN254 without revealing hidden fields or salt. |
| `circuits/build.mjs` | Compiles `record_claim.circom`, runs Powers of Tau + Groth16 setup, and exports `.wasm`, `.zkey`, and `verification_key.json`. |
| `zk-service/src/crypto.js` | BN254 Poseidon hash, `encodeValue`, `leafHash`, sparse depth-13 Merkle tree builder, and `merklePath`. |
| `zk-service/src/server.js` | Express HTTP server exposing Merkle tree operations and `snarkjs` Groth16 proof generation/verification. |
| `zk-service/artifacts/*` | Compiled `record_claim.wasm`, proving key `record_claim.zkey`, and `verification_key.json`. |
| `zk-service/test/selftest.js` | Self-test verifying Poseidon hashing, Merkle paths, and Groth16 prove/verify round-trip. |

---

## 5. React Web Dashboard (`web/`)

### Pages (`web/src/pages/`)
| File | Purpose |
|---|---|
| `Overview.tsx` | Landing dashboard with live DB stats, commit status, and workflow shortcuts. |
| `LiveData.tsx` | Browse and inspect current `bank.*` and `bank_live.kyc_documents` records. |
| `History.tsx` | Commit timeline, branch switcher, and snapshot browser. |
| `Diff.tsx` | Field-by-field diff viewer between any two commits. |
| `Lineage.tsx` | Neo4j-backed version history and provenance explorer for a record key. |
| `TimeTravel.tsx` | Read-only SQL console querying historical `snap_<commit_id>` schemas. |
| `SqlConsole.tsx` | Live SQL console (`ztdb_writer`) for editing working `bank.*` data before committing. |
| `FraudRings.tsx` | Neo4j-powered money-flow and fraud-ring analytics view. |
| `Verify.tsx` | Runs and visualizes the 4-layer integrity check and anchor transparency log. |
| `TamperLab.tsx` | Interactive attack simulator (Attack #1 MongoDB blob edit, Attack #2 Postgres root rewrite, Attack #3 silent SQL tamper, and Undo). |
| `Prove.tsx` | Generates Groth16 ZK proofs for a selected commit, record, field, and predicate (`=`, `>=`, `<=`). |
| `Auditor.tsx` | Independent client-side (`snarkjs` in browser) ZK proof verifier and security explainer. |

### Components, Libs & Config (`web/`)
| Path | Purpose |
|---|---|
| `src/components/*` | Shared UI (`Layout`, `CommitPicker`, `RecordTable`, `Layers`, `MerkleTree`, `FlowDiagram`, `JsonView`, `ui`, `magic`, `toast`). |
| `src/lib/api.ts` | Typed HTTP client for the FastAPI backend. |
| `src/lib/zk.ts`, `zk.test.ts` | Browser-side BN254 value encoding and `snarkjs` Groth16 verification (matching `zk-service/src/crypto.js`). |
| `src/lib/format.ts`, `hooks.ts`, `nav.ts`, `theme.ts` | Formatting helpers, React hooks, navigation config, and light/dark theme state. |
| `public/zk/verification_key.json` | Groth16 verification key bundled for independent browser-side proof verification. |
| `Dockerfile`, `nginx.conf`, `package.json`, `tailwind.config.js`, `vite.config.ts`, `tsconfig.json` | Frontend build, Tailwind styling, and Nginx container serving `/api` proxy. |

---

## 6. Documentation (`docs/`)

| File | Purpose |
|---|---|
| `codebase.md` | This file-by-file repository guide. |
| `Tables.md` | Detailed reference for `vcs.*` PostgreSQL tables, `ztdb.*` MongoDB collections, Neo4j graph schema, and hashing parameters. |
| `Verify.md` | Mathematical & cryptographic specification of the 4 verification layers and BN254/Poseidon setup. |
| `Tampering.md` | Technical breakdown of Tamper Lab attacks #1–#3, Undo, and affected stores. |
| `Proof.md`, `Novelity.md` | Groth16 ZK proof internals and system novelty overview. |
| `DATABASE_DESIGN.md`, `ER_TO_RELATIONAL.md`, `HOW_IT_WORKS.md`, `IMPLEMENTATION_PLAN.md`, `RUN_GUIDE.md` | Architecture, ER diagrams (`docs/images/er_bank.svg`, `er_vcs.svg`), walkthroughs, and run guides (`DEMO_GUIDE.pdf`, `ZK-TemporalDB_Lab_Writeup.pdf`). |
