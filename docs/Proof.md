# Zero-Knowledge Proof (`Prove` & `Audit`) — Detailed Step-by-Step

This document explains every step of creating and verifying a zero-knowledge proof in ZK-TemporalDB (`api/app/proofs.py`, `zk-service/src/server.js`, `circuits/record_claim.circom`, `web/src/pages/Auditor.tsx`).

---

## Goal of the Proof

Prove to an external auditor, **without revealing any other fields, any other records, or (for range queries) the exact value**:

> *"In commit $C$ (whose Merkle root is `root`), there exists a record in `table` with primary key `pk` whose field `fieldName` satisfies `op` (`=`, `≥`, or `≤`) against `claimValue`."*

---

## Step 1: Claim Lookup & Type Coercion (`api/app/proofs.py:create`)

1. **Resolve commit:** `vcs.resolve(conn, ref)` resolves branch/ref (e.g., `main` or a commit ID) to `cid`, and fetches its anchor metadata `(seq, entry_hash, anchored_at)` from `vcs.anchors`.
2. **Locate record:** Reads `store.trees` for `cid`, finds the entry matching `record_key(table, pk)` at array index `idx`, and fetches the record's blob from `store.blobs`.
3. **Check field provability:** Unfolds `blob["fields"]` and verifies `field` exists and was not folded into `"~rest"`.
4. **Coerce value:** Matches `value` to the stored type (`bool`, `int`, or `str`/`None`). Range operators (`gte`, `lte`) are rejected for non-integer fields.

---

## Step 2: Witness & Merkle Path Construction (`zk-service/src/server.js:/prove`)

`api` sends `{record, leaves, leafIndex, field, op, value}` to `zk-service`:
1. **Sanity check:** Recomputes `leafHash(record)` and confirms it matches `leaves[leafIndex]` (returns `409` if the snapshot was tampered with).
2. **Locate field index:** Finds `fieldIdx` ($0 \le \text{fieldIdx} < 8$) in `record.fields`.
3. **Build Merkle path:** Calls `buildLevels(leaves)` and `merklePath(levels, leafIndex)` to extract:
   - `pathElements[13]`: the 13 sibling hashes from bottom to top (using precomputed $Z_d$ for empty siblings).
   - `pathIndices[13]`: 13 bits (`0` = current node is left child, `1` = current node is right child).
4. **Split inputs into Public vs Private:**
   - **Public inputs (`publicSignals[0..5]`):**
     `[root, tableTag, pk, fieldName, op, claimValue]`
     (where `op` is `0` for `eq`, `1` for `gte`, `2` for `lte`).
   - **Private inputs (witness only, never leave `zk-service`):**
     `names[8]`, `values[8]`, `salt`, `fieldIdx`, `pathElements[13]`, `pathIndices[13]`.

---

## Step 3: Arithmetic Circuit Constraints (`circuits/record_claim.circom`)

The Circom circuit `RecordClaim(13, 8)` (~12.5k R1CS constraints over BN254 scalar field $\mathbb{F}_p$) enforces **4 sets of constraints**:

### 3.1 Leaf Reconstruction
- Computes `slotHash[i] = Poseidon(2)(names[i], values[i])` for $i = 0 \dots 7$.
- Computes `leafHash = Poseidon(11)(tableTag, pk, slotHash[0..7], salt)`.

### 3.2 Merkle Path Verification
Starting at `cur[0] = leafHash.out`, for each level $d = 0 \dots 12$:
- Enforces `pathIndices[d] * (1 - pathIndices[d]) === 0` (must be `0` or `1`).
- Selects left/right inputs:
  $$\text{left}[d] = \text{cur}[d] + \text{pathIndices}[d] \cdot (\text{pathElements}[d] - \text{cur}[d])$$
  $$\text{right}[d] = \text{pathElements}[d] + \text{pathIndices}[d] \cdot (\text{cur}[d] - \text{pathElements}[d])$$
- Computes `cur[d + 1] = Poseidon(2)(left[d], right[d])`.
- Enforces `root === cur[13]`.

### 3.3 Private Field Selection
Because `fieldIdx` is private, the verifier does not even learn the column order:
- For $i = 0 \dots 7$, `isSel[i] = IsEqual()(i, fieldIdx)` outputs `1` iff $i = \text{fieldIdx}$.
- Accumulates `selNameAcc`, `selValAcc`, and `selCount`.
- Enforces `selCount === 1` (valid index) and `selNameAcc === fieldName` (the selected slot actually has the claimed field name).

### 3.4 Predicate Evaluation
- Checks `op` is `0`, `1`, or `2` (`opEq + opGte + opLte === 1`).
- Equality: `eq = IsEqual()(selVal, claimValue)`.
- Range (`gte` / `lte`): Gates inputs with `isRange = 1 - opEq.out` (`a = isRange * selVal`, `b = isRange * claimValue`) so that 248-bit hashed string values pass `0` into `GreaterEqThan(64)` / `LessEqThan(64)` (which require `< 2^64`).
- Enforces `opEq * eq + opGte * gte + opLte * lte === 1`.

---

## Step 4: Witness Generation & Groth16 Proving (`snarkjs.groth16.fullProve`)

1. **Witness generation (`record_claim.wasm`):** Evaluates all intermediate signals in the circuit. If the claim is **false** (e.g., `status = PENDING` when it is `COMPLETED`), the constraint `t1 + t2 + t3 === 1` fails during witness generation, and `zk-service` returns HTTP `422` (*"claim is false for this record — no proof can exist"*).
2. **Groth16 proof generation (`record_claim.zkey`):** Using the QAP (Quadratic Arithmetic Program) representation and the proving key, computes 3 elliptic curve points on BN254:
   $$\pi = (\pi_A \in \mathbb{G}_1,\; \pi_B \in \mathbb{G}_2,\; \pi_C \in \mathbb{G}_1)$$
   Proof size is ~720 bytes regardless of database size.

---

## Step 5: Proof Package & Storage

`api/app/proofs.py` bundles the result into a self-contained JSON **proof package**:
```json
{
  "proof_id": "...",
  "commit_id": "...",
  "root": "...",
  "anchor": {"seq": 1, "entry_hash": "...", "anchored_at": "..."},
  "claim": {"table": "transactions", "pk": 100600, "field": "status", "op": "eq", "value": "COMPLETED"},
  "proof": { "pi_a": [...], "pi_b": [...], "pi_c": [...] },
  "publicSignals": ["<root>", "<tableTag>", "<pk>", "<fieldName>", "0", "<claimValue>"]
}
```
Stored in MongoDB (`store.proofs`) and linked in Neo4j (`graph.add_proof`).

---

## Step 6: Auditor Verification (`Auditor.tsx` & `proofs.py:verify_package`)

An auditor verifies a proof package in **3 checks** (4 with external anchoring):

1. **Groth16 Pairing Check (Pure Math, runs in-browser via `snarkjs` or on `/verify`):**
   Using `verification_key.json`, checks the BN254 bilinear pairing equation $e: \mathbb{G}_1 \times \mathbb{G}_2 \to \mathbb{G}_T$:
   $$e(\pi_A, \pi_B) \stackrel{?}{=} e(\alpha, \beta) \cdot e\!\left(\sum_{i=0}^{5} \text{publicSignals}[i] \cdot \text{IC}_i,\; \gamma\right) \cdot e(\pi_C, \delta)$$
   - If the proof was forged or `publicSignals` altered, the pairing check fails.
2. **Claim Binding Check (Independent Re-encoding):**
   The auditor's browser (`web/src/lib/zk.ts`) or `api` independently runs `encodeValue` on `claim.{table, pk, field, value}` and verifies:
   - `publicSignals[0] == pkg.root`
   - `publicSignals[1..5] == [enc(table), enc(pk), enc(field), opCode, enc(value)]`
   - Prevents a prover from swapping a valid proof for a different claim.
3. **Transparency Log Check:**
   Verifies `vcs.anchors` has `commit_id` with `merkle_root == pkg.root` and `vcs.fn_verify_anchor_chain()` reports `0` broken links.
4. **External Anchor Check (Optional):**
   If `ZTDB_EXTERNAL_ANCHOR` is `file` or `github`, confirms `(anchor.seq, anchor.entry_hash)` matches the external copy.
