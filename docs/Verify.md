# Verification (`Verify`) — Mathematical & Cryptographic Details

`vcs.verify(ref)` (`api/app/vcs.py`) checks **4 independent cryptographic layers** (plus an optional **5th external anchor layer**). Any post-commit modification to PostgreSQL or MongoDB breaks at least one layer.

---

## 1. Cryptographic Primitives & Elliptic Curve Setup

### SHA-256 (Content Addressing & Transparency Log)
Used for:
- **Blob IDs** (`api/app/canonical.py:blob_id`)
- **Hash-chained transparency log** (`db/postgres/02_vcs_schema.sql:fn_anchor_entry_hash`)
- **Mapping non-integer values into the ZK field** (`zk-service/src/crypto.js:encodeValue`)

### BN254 / `alt_bn128` Elliptic Curve & Scalar Field $\mathbb{F}_p$
All Poseidon hashes and Groth16 proofs operate over the **scalar field** $\mathbb{F}_p$ of the pairing-friendly elliptic curve **BN254** (`bn128`):
- **Curve equation** over base field $\mathbb{F}_q$:
  $$E(\mathbb{F}_q) : y^2 = x^3 + 3$$
  where $q = 21888242871839275222246405745257275088696311157297823662689037894645226208583$.
- **Scalar field prime** $p$ (the order of the generator $G_1 \in E(\mathbb{F}_q)$):
  $$p = 21888242871839275222246405745257275088548364400416034343698204186575808495617 \approx 2^{254}$$

Every value, slot hash, Merkle leaf, and Merkle root is an element of $\mathbb{F}_p = \{0, 1, \dots, p - 1\}$.

### Poseidon Hash Function
Poseidon is an algebraic sponge hash over $\mathbb{F}_p$ designed for minimal R1CS constraints inside ZK circuits (`circomlibjs` / `circomlib/circuits/poseidon.circom`):
- **State width:** $t = n + 1$ field elements (1 capacity element initialized to $0$, plus $n$ input elements).
- **Round structure:** Each round applies:
  1. **AddRoundConstants:** $s_j \leftarrow s_j + c_{r,j} \pmod p$
  2. **SubWords (S-box):** $s_j \leftarrow s_j^5 \pmod p$ (full rounds apply to all $t$ elements; partial rounds apply only to $s_0$)
  3. **MixLayer:** $\mathbf{s} \leftarrow M \cdot \mathbf{s} \pmod p$, where $M$ is a $t \times t$ MDS (Maximum Distance Separable) Cauchy matrix over $\mathbb{F}_p$.
- **Output:** $s_0 \bmod p$.

---

## 2. The Verification Layers

### Layer 1: Record Content Hashes (SHA-256)
Each record is canonicalized (`api/app/canonical.py`):
- Keys sorted, timestamps converted to UTC ISO-8601 (`%Y-%m-%dT%H:%M:%S.%fZ`), dates to `YYYY-MM-DD`, fields sorted alphabetically by name, and excess fields beyond `NFIELDS = 8` folded into `"~rest"`.
- Serialized with `json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)` where `body = {"table", "pk", "fields"}`.
- Content address:
  $$\text{blob\_id} = \text{SHA-256}(\text{canonical\_json}) \in \{0,1\}^{256}$$
- **Check:** For every entry $e$ in the commit manifest (`store.trees`), the blob must exist in `store.blobs` and satisfy `blob_id(blob) == e["blob"]`.

### Layer 2: Merkle Leaves (Poseidon)
Every JSON value $v$ is mapped to $\mathbb{F}_p$ (`zk-service/src/crypto.js:encodeValue`):
$$\text{enc}(v) = \begin{cases} v & \text{if } v \in \mathbb{Z} \text{ and } 0 \le v < 2^{64} \\ \lfloor \text{SHA-256}(\text{tag} \parallel \text{text}) / 2^8 \rfloor & \text{otherwise (248-bit integer } < p\text{)} \end{cases}$$
where $\text{tag}$ is `"s:"` (string), `"b:"` (boolean), `"n:"` (non-integer number), `"j:"` (canonical JSON object/array), `"null:"`, or `"i:"` (big integer).

For a record with up to $8$ fields $(k_i, v_i)$ (padded with $(0, 0)$ for unused slots) and a random 248-bit `salt`:
$$\text{slot}_i = \text{Poseidon}_2(\text{enc}(k_i), \text{enc}(v_i)), \quad i \in \{0,\dots,7\}$$
$$\text{leaf} = \text{Poseidon}_{11}(\text{enc}(\text{table}), \text{enc}(\text{pk}), \text{slot}_0, \dots, \text{slot}_7, \text{salt}) \pmod p$$
- **Check:** Recomputing `leaf` from every blob must equal `e["leaf"]` stored in `store.trees`.

### Layer 3: Fixed-Depth Sparse Poseidon Merkle Tree (Depth 13)
The tree has fixed depth $D = 13$ (capacity $2^{13} = 8192$ leaves). Empty subtrees use precomputed zero hashes:
$$Z_0 = 0, \qquad Z_d = \text{Poseidon}_2(Z_{d-1}, Z_{d-1}) \pmod p \quad (1 \le d \le 13)$$
At each level $d \in \{0,\dots,12\}$, pairs of nodes $(L, R)$ are hashed as:
$$\text{parent} = \text{Poseidon}_2(L, R) \pmod p$$
(with $R = Z_d$ if $L$ has no right sibling).
- **Check:** The rebuilt root from all manifest leaves must satisfy:
  $$\text{rebuilt\_root} = \text{vcs.commits.merkle\_root} = \text{tree["root"]}$$

### Layer 4: Anchor Hash Chain (Transparency Log)
Every commit appends a row to `vcs.anchors` in PostgreSQL (`db/postgres/02_vcs_schema.sql`):
$$\text{entry\_hash}_k = \text{SHA-256}\big(\text{prev\_hash}_k \;\|\; "\!|\!" \;\|\; \text{commit\_id}_k \;\|\; "\!|\!" \;\|\; \text{merkle\_root}_k \;\|\; "\!|\!" \;\|\; \text{anchored\_at}_k\big)$$
with $\text{prev\_hash}_1 = 0^{64}$ (64 hex zeros) and $\text{prev\_hash}_k = \text{entry\_hash}_{k-1}$.
- **Check:** `vcs.fn_verify_anchor_chain()` verifies every link in the chain, and `anchors.merkle_root == vcs.commits.merkle_root`.

### Layer 5 (Optional): External Anchor
If `ZTDB_EXTERNAL_ANCHOR` is `file` or `github`, compares `(seq, entry_hash)` against the externally published record.

### Summary: What Each Verification Step Checks

| Step | Checks a root? | Source Data & Comparison |
|---|---|---|
| **1. Record content hashes (SHA-256)** | No | Recomputes `sha256(ztdb.blobs)` and compares against `ztdb.trees.entries[].blob`. |
| **2. Merkle leaves (Poseidon)** | No | Recomputes `Poseidon(ztdb.blobs + salt)` and compares against `ztdb.trees.entries[].leaf`. |
| **3. Merkle root vs commit record** | **Yes (all 3)** | Rebuilds `rebuilt` from `ztdb.trees.entries[].leaf` (not from `ztdb.blobs` or `bank.*`) and checks `rebuilt == vcs.commits.merkle_root == ztdb.trees.root`. |
| **4. Anchor hash chain** | **Yes** | Verifies `vcs.anchors` SHA-256 chain and checks `vcs.anchors.merkle_root == vcs.commits.merkle_root`. |

---

## 3. Concrete Worked Example (with BN254 & Tamper Detection)

Suppose we commit transaction `#100600` (`amount_paise = 25000000`, `status = "COMPLETED"`):

1. **Canonical JSON & Layer 1 (SHA-256):**
   ```json
   {"fields":[["amount_paise",25000000],["channel","NEFT"],...,["status","COMPLETED"]],"pk":100600,"table":"transactions"}
   ```
   Hashing this UTF-8 string with SHA-256 yields a 64-hex-char `blob_id` (e.g., `a3f9...c102`).

2. **Field Encoding into $\mathbb{F}_p$:**
   - `enc("transactions")` = $\lfloor \text{SHA-256}(\text{"s:transactions"}) / 2^8 \rfloor < 2^{248} < p$.
   - `enc(100600)` = $100600 \in \mathbb{F}_p$.
   - `enc(25000000)` = $25000000 \in \mathbb{F}_p$.
   - `enc("COMPLETED")` = $\lfloor \text{SHA-256}(\text{"s:COMPLETED"}) / 2^8 \rfloor \in \mathbb{F}_p$.

3. **Elliptic Curve / Poseidon Leaf (Layer 2):**
   - For the amount slot: $\text{slot}_0 = \text{Poseidon}_2(\text{enc}(\text{"amount\_paise"}), 25000000) \pmod p$.
   - Inside Poseidon, each round raises state elements to $s_j^5 \bmod p$ and multiplies by the $3 \times 3$ MDS matrix over $\mathbb{F}_p$.
   - Combining all 8 slots with `tableTag`, `pk = 100600`, and `salt` via $\text{Poseidon}_{11}$ produces `leaf` $\in \mathbb{F}_p$.
   - Notice that this `leaf` is a field element in $\mathbb{F}_p$ — the exact same scalar field as the BN254 curve $E(\mathbb{F}_q): y^2 = x^3 + 3$ (whose subgroup $G_1$ has prime order $p$), so the Circom circuit can verify it natively in Groth16.

4. **Merkle Root & Anchor Chain (Layers 3 & 4):**
   - Hashing `leaf` pairwise up 13 levels produces `root` $\in \mathbb{F}_p$, stored in `vcs.commits.merkle_root`.
   - PostgreSQL computes `entry_hash = SHA-256(prev_hash | commit_id | root | anchored_at)` in `vcs.anchors`.

5. **What happens if an attacker changes `25000000` → `2500000`?**
   - Even if they rewrite `store.trees` to point to the new `blob_id` (silent SQL tamper), recomputing $\text{slot}_0 = \text{Poseidon}_2(\text{enc}(\text{"amount\_paise"}), 2500000) \bmod p$ flips `leaf` completely due to the $x^5$ S-box diffusion.
   - Layer 2 detects `recomputed_leaf != e["leaf"]` and pinpoints `transactions:100600`.
