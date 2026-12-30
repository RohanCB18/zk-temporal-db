# Technical Terms & Cryptographic Glossary

A concise reference for the cryptographic, zero-knowledge, and database-versioning terms used in **ZK-TemporalDB**.

---

## 1. Finite Fields & Elliptic Curves

### Finite Field ($\mathbb{F}_p$, $\mathbb{F}_q$)
A finite set of integers $\{0, 1, \dots, p-1\}$ where all arithmetic (`+`, `-`, `*`, `/`) is performed modulo a prime $p$. Every non-zero element has a multiplicative inverse. Inside ZK circuits, all signals, hashes, and constraint values are elements of a prime field $\mathbb{F}_p$ rather than 64-bit floats or arbitrary bytes.

### Elliptic Curve
A set of points $(x, y)$ over a field $\mathbb{F}_q$ satisfying a Weierstrass equation (for BN254: $y^2 = x^3 + 3$), plus a "point at infinity" $\mathcal{O}$. Points form an additive group under geometric **point addition** ($P + Q$) and **scalar multiplication** ($k \cdot P = P + P + \dots + P$).
- **Hardness (ECDLP):** Given $P$ and $Q = k \cdot P$, finding the scalar $k$ is computationally infeasible.

### BN254 (`alt_bn128` / `bn128`)
A pairing-friendly Barreto–Naehrig elliptic curve at ~100–128-bit security, natively supported by Ethereum precompiles and `snarkjs`:
- **Base field prime $q$:** defines the coordinates of points on $E(\mathbb{F}_q): y^2 = x^3 + 3$.
- **Scalar field prime $p \approx 2^{254}$:** the order of the subgroup $\mathbb{G}_1$; all Circom signals, Poseidon hashes, and Merkle roots live in $\mathbb{F}_p$.
- **Three groups:**
  - $\mathbb{G}_1$: points on $E(\mathbb{F}_q)$ of order $p$.
  - $\mathbb{G}_2$: points on the twisted curve $E'(\mathbb{F}_{q^2})$ of order $p$.
  - $\mathbb{G}_T$: multiplicative subgroup of order $p$ in $\mathbb{F}_{q^{12}}^\times$.

---

## 2. Pairings & Groth16 zk-SNARKs

### Bilinear Pairing ($e: \mathbb{G}_1 \times \mathbb{G}_2 \to \mathbb{G}_T$)
A mathematical map taking one point from $\mathbb{G}_1$ and one point from $\mathbb{G}_2$ into $\mathbb{G}_T$ with two key properties:
1. **Bilinearity:**
   $$e(aP,\; bQ) = e(P, Q)^{ab} \quad \forall a, b \in \mathbb{F}_p$$
2. **Non-degeneracy:** If $P \neq \mathcal{O}$ and $Q \neq \mathcal{O}$, then $e(P, Q) \neq 1$.

**Why it matters for ZK:** Normally, hiding values in elliptic curve points ($aP, bQ$) only lets you check *linear* sums ($aP + bP = (a+b)P$). A bilinear pairing lets a verifier check **one level of multiplication** ($a \cdot b = c$) in the exponent without learning $a$, $b$, or $c$.

### zk-SNARK
**Zero-Knowledge Succinct Non-Interactive Argument of Knowledge**:
- **Zero-Knowledge:** Reveals nothing beyond the truth of the statement (e.g., hides other record fields, salt, and Merkle siblings).
- **Succinct:** Proof size is tiny (bytes) and verification takes milliseconds regardless of computation size.
- **Non-Interactive:** A single JSON proof package can be verified offline by any auditor without back-and-forth rounds.
- **Argument of Knowledge:** A prover cannot forge a valid proof without actually knowing a valid witness.

### Groth16
The zk-SNARK proving system used in ZK-TemporalDB (`snarkjs`):
- **Proof size:** Just **3 elliptic curve points**: $(\pi_A \in \mathbb{G}_1,\; \pi_B \in \mathbb{G}_2,\; \pi_C \in \mathbb{G}_1)$ (~200 bytes).
- **Verification:** The verifier computes a single linear combination of the public inputs (`publicSignals`) and checks one **pairing equation** (3 pairings + 1 precomputed pairing constant) — taking a few milliseconds in the browser (`web/src/pages/Auditor.tsx`).

### R1CS (Rank-1 Constraint System) & QAP (Quadratic Arithmetic Program)
- **R1CS:** Represents a circuit as a list of quadratic equations of the form $(A \cdot w) \times (B \cdot w) = (C \cdot w)$ over $\mathbb{F}_p$, where $w$ is the vector of all signals (public + private). `RecordClaim(13, 8)` compiles to ~12.5k R1CS constraints.
- **QAP:** Converts those R1CS matrices into polynomials so Groth16 can check all 12.5k constraints simultaneously at a secret evaluation point using a single pairing equation.

### Witness vs. Public Signals
- **Witness (Private Inputs):** Secret values known only to the prover (`fields`, `salt`, `fieldIdx`, `pathElements[13]`, `pathIndices[13]`). Never leave `zk-service`.
- **Public Signals:** The 6 values visible to the auditor (`[root, tableTag, pk, fieldName, op, claimValue]`).

### Trusted Setup (Powers of Tau + Phase 2)
Groth16 requires a one-time setup (`circuits/build.mjs`) to generate the proving key (`record_claim.zkey`) and verification key (`verification_key.json`):
- **Powers of Tau (Phase 1):** Universal ceremony generating structured powers of a secret $\tau$ in $\mathbb{G}_1, \mathbb{G}_2$.
- **Circuit-specific Phase 2:** Binds the setup to `record_claim.circom`. The random secret ("toxic waste") is discarded after setup; if kept, someone could forge proofs.

### Circom & `snarkjs`
- **Circom:** Domain-specific language (`circuits/record_claim.circom`) for writing arithmetic circuits and compiling them to `.r1cs` and `.wasm` witness calculators.
- **`snarkjs`:** JavaScript library used both server-side (`zk-service`) to generate Groth16 proofs and client-side (`web/src/pages/Auditor.tsx`) to verify them independently in the browser.

---

## 3. Hashing, Merkle Trees & Integrity

### Poseidon Hash
An algebraic cryptographic hash function designed specifically for ZK circuits over $\mathbb{F}_p$:
- Uses $\mathbb{F}_p$-native operations (adding round constants, $x^5$ S-box, MDS matrix multiplication) instead of bitwise XOR/rotations.
- **Why not SHA-256 inside the circuit?** SHA-256 costs ~25,000+ R1CS constraints per compression; Poseidon costs only ~240 constraints, making a 13-level Merkle proof fast enough to run in real time.

### Sparse Merkle Tree (Depth 13) & Zero Hashes ($Z_d$)
A binary hash tree of fixed height $D = 13$ (capacity $2^{13} = 8192$ records) using $\text{Poseidon}_2(\text{left}, \text{right})$. Empty leaf slots use precomputed **zero hashes** ($Z_0 = 0$, $Z_d = \text{Poseidon}_2(Z_{d-1}, Z_{d-1})$) so the root always has a fixed depth regardless of how many records exist.

### Hiding Salt (Blinding Factor)
A random 248-bit integer stored per blob (`ztdb.blobs.salt`) and mixed into `Poseidon(tableTag, pk, slot_0..7, salt)`. Without it, an observer who sees a leaf hash or Merkle path could brute-force guess low-entropy field values (like `status = "COMPLETED"` or small balances).

### SHA-256 & Content Addressing
Used outside the ZK circuit for:
- **`blob_id`:** `sha256(canonical_json({table, pk, fields}))` in `ztdb.blobs._id` — immutable content address (like Git objects).
- **`commit_id`:** First 16 hex chars of `sha256(root | parents | message | author | created)`.
- **Field encoding (`encodeValue`):** Maps non-integer JSON values into $\mathbb{F}_p$ via `sha256("<tag>:<text>") >> 8` (248 bits $< p$).

### Hash-Chained Transparency Log (`vcs.anchors`)
An append-only chain in PostgreSQL where each commit's entry computes:
$$\text{entry\_hash}_k = \text{SHA-256}(\text{entry\_hash}_{k-1} \parallel \text{commit\_id}_k \parallel \text{merkle\_root}_k \parallel \text{anchored\_at}_k)$$
Even if a DBA disables triggers and edits `vcs.commits.merkle_root`, the broken hash chain exposes the tampering.

---

## 4. Database & Temporal VCS Terms

- **Commit DAG:** Directed Acyclic Graph of commits (`vcs.commits` + `vcs.commit_parents` in Postgres, `:Commit-[:PARENT]->:Commit` in Neo4j).
- **Materialised Snapshot Schema (`snap_<commit_id>`):** Temporary read-only PostgreSQL schema populated from `ztdb.trees` + `ztdb.blobs` on demand for Time-Travel SQL, evicted LRU via `vcs.snapshot_schemas`.
- **Session GUC (`ztdb.restoring`):** Custom PostgreSQL configuration parameter (`SET LOCAL ztdb.restoring = 'on'`) that temporarily bypasses audit and state-machine triggers only inside a checkout/restore transaction.
- **Least-Privilege Roles:** `ztdb_reader` (read-only, 3 s timeout, restricted to `snap_*` schemas) and `ztdb_writer` (DML on `bank.*` only, no `vcs` access).
