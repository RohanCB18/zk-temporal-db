// The auditor portal: deliberately a *different organisation's* page — minimal layout, light
// on the bank's branding. The two cryptographic checks run entirely in this browser:
//   1. snarkjs.groth16.verify(vkey, publicSignals, proof)       (pure maths)
//   2. re-encode the human-readable claim and compare with publicSignals (so the prover
//      cannot show one claim while the proof is about another)
// The anchor checks then ask the bank's public transparency log (and the external copy).
import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence, MotionConfig, animate, useInView } from "motion/react";
import { CheckCircle2, ChevronDown, EyeOff, FileJson, Loader2, Scale, Upload, XCircle, PenLine, RotateCcw, ShieldCheck } from "lucide-react";
import { api, type ProofPackage } from "../lib/api";
import { bindClaim, groth16Verify } from "../lib/zk";
import { cx } from "../components/ui";
import { cell, opText, shortHash } from "../lib/format";

type Step = { title: string; detail: string; state: "pending" | "running" | "ok" | "bad" | "skip"; extra?: React.ReactNode };

export default function Auditor() {
  const [pkg, setPkg] = useState<ProofPackage | null>(null);
  const [raw, setRaw] = useState("");
  const [error, setError] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [editing, setEditing] = useState(false);
  const [drag, setDrag] = useState(false);
  const runId = useRef(0);

  const load = useCallback((text: string) => {
    setError("");
    try {
      const p = JSON.parse(text);
      if (!p.proof || !p.publicSignals || !p.claim) throw new Error("not a ZK-TemporalDB proof package");
      setRaw(text);
      setPkg(p);
    } catch (e: any) {
      setError(e.message ?? String(e));
    }
  }, []);

  useEffect(() => {   // ?proof=<id> — a link shared by the bank
    const id = new URLSearchParams(location.search).get("proof");
    if (id) api.proof(id).then((p) => load(JSON.stringify(p, null, 2))).catch((e) => setError(e.message));
  }, [load]);

  const run = useCallback(async (p: ProofPackage) => {
    const id = ++runId.current;          // a newer run (forged package, StrictMode re-run) supersedes this one
    const live = () => id === runId.current;
    const s: Step[] = [
      { title: "Groth16 proof is valid", detail: "snarkjs, in this browser, with the public verification key", state: "running" },
      { title: "Proof is about exactly this claim", detail: "claim re-encoded in this browser and compared with the public signals", state: "pending" },
      { title: "Root is anchored in the bank's transparency log", detail: "asks the bank's public ledger: was this root recorded for this commit?", state: "pending" },
    ];
    const set = (i: number, patch: Partial<Step>) => { s[i] = { ...s[i], ...patch }; if (live()) setSteps([...s]); };
    setSteps([...s]);
    await new Promise((r) => setTimeout(r, 350));

    const pf = p.proof ?? {};
    const pt = (xy: any) => (Array.isArray(xy) ? xy.slice(0, 2).map((v: any) => shortHash(String(Array.isArray(v) ? v[0] : v), 8, 4)).join(", ") : "?");
    const proofRows: TraceItem[] = [
      { label: "curve / field", a: "BN254 (alt_bn128) · F_p (~254-bit prime)" },
      { label: "π_A (G1 point)", a: `(${pt(pf.pi_a)})` },
      { label: "π_B (G2 point)", a: `(${pt(pf.pi_b)})` },
      { label: "π_C (G1 point)", a: `(${pt(pf.pi_c)})` },
      { label: "L = IC₀ + Σ sᵢ·ICᵢ", a: `${p.publicSignals?.length ?? 0} public signals folded into G1` },
    ];
    set(0, { extra: <AuditTrace rows={proofRows} live /> });
    const g = await groth16Verify(p.proof, p.publicSignals);
    await new Promise((r) => setTimeout(r, proofRows.length * 160 + 300));
    set(0, { state: g.ok ? "ok" : "bad", detail: `snarkjs.groth16.verify → ${g.ok} in ${g.ms} ms (no server involved)`,
      extra: <AuditTrace rows={[...proofRows, { label: "bilinear pairing", a: "e(A, B) = e(α, β) · e(L, γ) · e(C, δ)", ok: g.ok, result: g.ok ? "holds" : "fails" }]} /> });
    await new Promise((r) => setTimeout(r, 450));

    set(1, { state: "running" });
    const c = await bindClaim(p);
    const claimRows: TraceItem[] = c.map((x) => ({ label: x.label, a: shortHash(x.expected, 10, 6), b: shortHash(x.actual, 10, 6), ok: x.ok }));
    set(1, { extra: <AuditTrace rows={claimRows} heads={["re-encoded here", "in the proof"]} live /> });
    await new Promise((r) => setTimeout(r, claimRows.length * 160 + 350));
    set(1, { extra: <AuditTrace rows={claimRows} heads={["re-encoded here", "in the proof"]} /> });
    set(1, { state: c.every((x) => x.ok) ? "ok" : "bad",
      detail: c.every((x) => x.ok) ? "all 6 public inputs match the stated claim" : `mismatch: ${c.filter((x) => !x.ok).map((x) => x.label).join(", ")}` });
    await new Promise((r) => setTimeout(r, 450));

    set(2, { state: "running" });
    try {
      const r = await api.verifyPackage(p);
      const anchored = r.checks.find((x) => x.check.startsWith("Root is the one anchored"));
      const at = r.anchor_trace;
      if (at) {
        const anchorRows: TraceItem[] = [
          { label: `root: proof vs anchor #${at.seq ?? "?"}`, a: shortHash(at.proof_root, 10, 6), b: at.anchored_root ? shortHash(at.anchored_root, 10, 6) : "no anchor", ok: at.proof_root === at.anchored_root },
          { label: "entry hash (SHA-256)", a: at.entry_hash ? shortHash(at.entry_hash, 10, 6) : "—", b: at.recomputed_entry ? shortHash(at.recomputed_entry, 10, 6) : "—", ok: !!at.entry_hash && at.entry_hash === at.recomputed_entry },
          { label: `chain walk: ${at.chain_entries} entries`, a: `${at.broken_links} broken link${at.broken_links === 1 ? "" : "s"}`, ok: at.broken_links === 0 },
        ];
        set(2, { extra: <AuditTrace rows={anchorRows} heads={["from the proof / stored", "anchor log / recomputed"]} live /> });
        await new Promise((res) => setTimeout(res, anchorRows.length * 160 + 350));
        set(2, { extra: <AuditTrace rows={anchorRows} heads={["from the proof / stored", "anchor log / recomputed"]} /> });
      }
      set(2, { state: anchored?.ok ? "ok" : "bad", detail: anchored?.ok ? `anchor #${p.anchor.seq} (${shortHash(p.anchor.entry_hash)}) holds this root; chain intact` : "the anchored root does not match (or the log is broken)" });
      const ext = r.checks.find((x) => x.check.startsWith("Anchor matches the externally"));
      if (ext) {
        s.push({ title: "Anchor matches the externally published copy", detail: r.external_anchor?.mode === "github" ? "published to a public GitHub repository" : "published outside the bank's database", state: ext.ok ? "ok" : "bad" });
        if (live()) setSteps([...s]);
      }
    } catch (e: any) {
      set(2, { state: "skip", detail: `bank ledger unreachable (${e.message}) — the cryptographic checks above still stand` });
    }
  }, []);

  useEffect(() => { if (pkg) run(pkg); }, [pkg, run]);

  const verdict = steps.length && steps.every((x) => x.state !== "running" && x.state !== "pending")
    ? (steps.every((x) => x.state === "ok" || x.state === "skip") && steps.slice(0, 2).every((x) => x.state === "ok") ? "valid" : "invalid") : null;

  return (
    <MotionConfig reducedMotion="user">
    <div className="palette-native min-h-screen bg-[#f4f1ea] text-slate-900">
      <header className="border-b border-slate-300 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-4">
          <Scale className="h-7 w-7 text-indigo-700" />
          <div>
            <div className="text-xl font-semibold">Independent Audit Office</div>
            <div className="text-sm text-slate-500">Zero-knowledge evidence verification · works without access to the bank's database</div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-8">
        {!pkg ? (
          <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) f.text().then(load); }}
            className={cx("rounded-3xl border-2 border-dashed bg-white p-14 text-center transition", drag ? "border-indigo-500 bg-indigo-50" : "border-slate-300")}>
            <Upload className="mx-auto h-12 w-12 text-indigo-600" />
            <div className="mt-4 text-2xl font-semibold">Drop a proof package (.json)</div>
            <div className="mt-2 text-slate-500">…or choose a file, or paste the JSON below</div>
            <label className="mt-6 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-700 px-5 py-3 text-white hover:bg-indigo-800">
              <FileJson className="h-5 w-5" /> Choose file
              <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => e.target.files?.[0]?.text().then(load)} />
            </label>
            <textarea className="mt-6 h-32 w-full rounded-xl border border-slate-300 p-3 font-mono text-sm" placeholder="{ ...proof package... }"
              onChange={(e) => e.target.value.trim().startsWith("{") && load(e.target.value)} />
            {error && <div className="mt-4 text-red-700">{error}</div>}
          </div>
        ) : (
          <>
          <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
            <div className="space-y-6">
              <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 240, damping: 24 }}
                className="rounded-3xl bg-white p-7 shadow-sm">
                <div className="text-sm font-semibold uppercase tracking-wider text-slate-500">claim under review</div>
                {!editing ? (
                  <div className="mt-2 text-3xl font-semibold">
                    {pkg.claim.table} #{String(pkg.claim.pk)}: {pkg.claim.field} {opText[pkg.claim.op]} {String(pkg.claim.value)}
                    {pkg.claim.field.endsWith("_paise") && typeof pkg.claim.value === "number" && <span className="ml-2 text-xl text-slate-500">({cell(pkg.claim.field, pkg.claim.value)})</span>}
                  </div>
                ) : (
                  <ForgeEditor pkg={pkg} onApply={(p) => { setEditing(false); setPkg(p); }} onCancel={() => setEditing(false)} />
                )}
                <div className="mt-2 text-slate-500">as of commit <span className="font-mono">{pkg.commit_id}</span> · anchor #{pkg.anchor?.seq} · {pkg.protocol}</div>
                <div className="mt-4 flex gap-3">
                  {!editing && <button onClick={() => setEditing(true)} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50"><PenLine className="h-4 w-4" /> Try to forge the claim</button>}
                  <button onClick={() => raw && load(raw)} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50"><RotateCcw className="h-4 w-4" /> Original package</button>
                  <button onClick={() => { setPkg(null); setSteps([]); }} className="rounded-xl border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50">Load another</button>
                </div>
              </motion.section>

              <section className="space-y-3">
                {steps.map((s, i) => {
                  const isOpen = expanded[i] ?? (s.state === "running" || s.state === "bad");
                  return (
                    <motion.div key={s.title} initial={{ opacity: 0, x: -16 }} animate={{ opacity: s.state === "pending" ? 0.6 : 1, x: 0 }}
                      transition={{ type: "spring", stiffness: 260, damping: 24, delay: i * 0.08 }} whileHover={{ y: -2 }}
                      className={cx("relative flex items-start gap-4 overflow-hidden rounded-2xl border bg-white px-5 py-4 shadow-sm transition-colors duration-500",
                        s.state === "ok" && "border-emerald-400 bg-emerald-50", s.state === "bad" && "border-red-400 bg-red-50",
                        s.state === "running" && "border-indigo-300")}>
                      {s.state === "running" && (
                        <motion.span aria-hidden className="absolute inset-y-0 left-0 w-1/3 bg-gradient-to-r from-transparent via-indigo-100 to-transparent"
                          initial={{ x: "-100%" }} animate={{ x: "300%" }} transition={{ duration: 1.1, repeat: Infinity, ease: "linear" }} />
                      )}
                      <AnimatePresence mode="wait" initial={false}>
                        <motion.span key={s.state} className="relative shrink-0"
                          initial={{ scale: 0.3, opacity: 0, rotate: -30 }} animate={{ scale: 1, opacity: 1, rotate: 0 }} exit={{ scale: 0.3, opacity: 0 }}
                          transition={{ type: "spring", stiffness: 420, damping: 18 }}>
                          {s.state === "ok" ? <CheckCircle2 className="h-7 w-7 text-emerald-600" /> : s.state === "bad" ? <XCircle className="h-7 w-7 text-red-600" />
                            : s.state === "running" ? <Loader2 className="h-7 w-7 animate-spin text-indigo-600" /> : <span className="block h-7 w-7 rounded-full border-2 border-slate-300" />}
                        </motion.span>
                      </AnimatePresence>
                      <div className="relative min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-lg font-semibold">{s.title}</div>
                            <div className="text-[15px] text-slate-600">{s.detail}</div>
                          </div>
                          {s.extra && (
                            <button type="button" onClick={() => setExpanded((e) => ({ ...e, [i]: !isOpen }))}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300/80 bg-white/70 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-white">
                              {isOpen ? "Hide" : "Details"}
                              <ChevronDown className={cx("h-3.5 w-3.5 transition-transform", isOpen && "rotate-180")} />
                            </button>
                          )}
                        </div>
                        {isOpen && s.extra}
                      </div>
                    </motion.div>
                  );
                })}
              </section>

              <AnimatePresence>
                {verdict && (
                  <motion.div key={verdict} initial={{ opacity: 0, scale: 0.9, y: 12 }}
                    animate={verdict === "valid" ? { opacity: 1, scale: 1, y: 0 } : { opacity: 1, scale: 1, y: 0, x: [0, -10, 10, -6, 6, 0] }}
                    exit={{ opacity: 0, scale: 0.95 }} transition={{ type: "spring", stiffness: 300, damping: 20, x: { duration: 0.45 } }}
                    className={cx("relative overflow-hidden rounded-3xl px-7 py-6 text-white shadow-lg", verdict === "valid" ? "bg-emerald-600" : "bg-red-600")}>
                    {verdict === "valid" && (
                      <motion.span aria-hidden className="pointer-events-none absolute inset-y-0 w-1/3 -skew-x-12 bg-white/20"
                        initial={{ left: "-40%" }} animate={{ left: "140%" }} transition={{ duration: 1.1, delay: 0.25, ease: "easeInOut" }} />
                    )}
                    <motion.div className="relative text-3xl font-bold" initial={{ letterSpacing: "0.3em", opacity: 0 }}
                      animate={{ letterSpacing: "0em", opacity: 1 }} transition={{ duration: 0.5 }}>{verdict === "valid" ? "VERIFIED" : "REJECTED"}</motion.div>
                    <div className="relative mt-1 text-lg opacity-90">{verdict === "valid"
                      ? "The bank has mathematically proven this statement about its historical records."
                      : "This package does not prove the stated claim."}</div>
                  </motion.div>
                )}
              </AnimatePresence>

            </div>

            <aside className="space-y-6 self-start lg:sticky lg:top-6">
              <motion.section initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }}
                className="rounded-3xl bg-white p-6 shadow-sm">
                <div className="text-sm font-semibold uppercase tracking-wider text-emerald-700">what you learned</div>
                {verdict !== "valid" ? (
                  <div className="mt-2 text-lg text-slate-500">{verdict === "invalid" ? "Nothing — this package does not prove its claim." : "Checking…"}</div>
                ) : <div className="mt-2 text-lg">{pkg.claim.op === "eq"
                  ? <>Field <b>{pkg.claim.field}</b> of {pkg.claim.table} #{String(pkg.claim.pk)} was <b>{String(pkg.claim.value)}</b></>
                  : <>Field <b>{pkg.claim.field}</b> was {pkg.claim.op === "gte" ? "at least" : "at most"} <b>{String(pkg.claim.value)}</b> — not its exact value</>}
                  {" "}in the database state with root <span className="font-mono text-sm">{shortHash(pkg.root, 10, 4)}</span>.</div>}
              </motion.section>
              <motion.section initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26, delay: 0.08 }}
                className="rounded-3xl bg-white p-6 shadow-sm">
                <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500"><EyeOff className="h-4 w-4" /> what stayed hidden</div>
                <ul className="mt-3 space-y-1.5 text-slate-400">
                  {[...(pkg.claim.op !== "eq" ? [`the exact ${pkg.claim.field}`] : []),
                    "every other field of this record", "the record's position in the database",
                    "the random hiding salt", "all other customers, accounts and transactions"].map((t, i) => (
                    <motion.li key={t} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.07 }}>
                      <span className={cx("line-through transition-[text-decoration-color] duration-500",
                        verdict === "valid" ? "decoration-slate-400" : "decoration-transparent")}
                        style={{ transitionDelay: verdict === "valid" ? `${i * 120}ms` : "0ms" }}>
                        {t}
                      </span>
                    </motion.li>
                  ))}
                </ul>
                <div className="mt-4 rounded-xl bg-slate-100 p-3 text-sm text-slate-600">
                  The package is {new Blob([JSON.stringify(pkg.proof)]).size} bytes of proof + 6 public numbers. Verification needs only the public key at <span className="font-mono">/zk/verification_key.json</span>.
                </div>
              </motion.section>
            </aside>
          </div>
          <ImpossibleCard />
          </>
        )}
      </main>
    </div>
    </MotionConfig>
  );
}

type TraceItem = { label: string; a: string; b?: string; ok?: boolean; result?: string };

// A small terminal panel replaying the values a check actually compared.
function AuditTrace({ rows, heads, live = false }: { rows: TraceItem[]; heads?: [string, string]; live?: boolean }) {
  const [n, setN] = useState(live ? 0 : rows.length);
  useEffect(() => {
    if (!live) { setN(rows.length); return; }
    setN(0);
    const id = setInterval(() => setN((x) => Math.min(rows.length, x + 1)), 160);
    return () => clearInterval(id);
  }, [live, rows.length]);
  const two = rows.some((r) => r.b !== undefined);
  return (
    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="mt-3 overflow-hidden">
      <div className="rounded-xl bg-slate-900 p-3 font-mono text-[12px] leading-relaxed text-slate-300">
        {two && heads && (
          <div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_1rem] gap-x-3 border-b border-white/10 pb-1 text-[10.5px] uppercase tracking-wider text-slate-500">
            <span /><span>{heads[0]}</span><span>{heads[1]}</span><span />
          </div>
        )}
        {rows.slice(0, n).map((r, i) => (
          <motion.div key={r.label + i} initial={{ opacity: 0, x: -6, backgroundColor: "rgba(99,102,241,0.35)" }} animate={{ opacity: 1, x: 0, backgroundColor: "rgba(0,0,0,0)" }}
            transition={{ duration: 0.35 }}
            className={cx("grid items-center gap-x-3 rounded py-0.5", two ? "grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_1rem]" : "grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_1rem]")}>
            <span className="truncate text-indigo-300" title={r.label}>{r.label}</span>
            <span className={cx("truncate", r.b === undefined && r.ok !== undefined ? (r.ok ? "text-emerald-300" : "text-rose-300") : "text-slate-300")} title={r.a}>{r.a}</span>
            {two && <span className={cx("truncate", r.ok === false ? "text-rose-300" : "text-emerald-300")} title={r.b}>{r.b ?? ""}</span>}
            <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 600, damping: 18, delay: 0.1 }}
              className={r.ok === undefined ? "text-slate-500" : r.ok ? "text-emerald-400" : "text-rose-400"}>
              {r.ok === undefined ? "·" : r.ok ? "✓" : "✕"}
            </motion.span>
          </motion.div>
        ))}
        {live && n < rows.length && <div className="mt-1 animate-pulse text-slate-500">computing…</div>}
      </div>
    </motion.div>
  );
}

// Counts up from 0 once the card scrolls into view.
function CountUp({ to, duration = 1.6 }: { to: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!inView) return;
    const c = animate(0, to, { duration, ease: "easeOut", onUpdate: (v) => setN(Math.round(v)) });
    return () => c.stop();
  }, [inView, to, duration]);
  return <span ref={ref}>{n.toLocaleString("en-IN")}</span>;
}

// Superscript digits for exponents in live numbers.
const SUP: Record<string, string> = { "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹" };
const sci = (x: number) => {
  const [m, e] = x.toExponential(1).split("e");
  return `${m} × 10${e.replace("+", "").split("").map((c) => SUP[c] ?? c).join("")}`;
};
const randHex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

// A live, illustrative brute-force attempt at 10^18 hashes per second.
function BruteForce() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const [t, setT] = useState(0);
  const [hex, setHex] = useState(randHex);
  useEffect(() => {
    if (!inView) return;
    const start = performance.now() - t * 1000;
    const id = setInterval(() => { setT((performance.now() - start) / 1000); setHex(randHex()); }, 90);
    return () => clearInterval(id);
  }, [inView]); // eslint-disable-line react-hooks/exhaustive-deps
  const tried = Math.max(t, 0.001) * 1e18;
  const pct = (tried / 2 ** 128) * 100;
  return (
    <div ref={ref} className="relative rounded-2xl bg-black/25 p-5 ring-1 ring-white/15">
      <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-indigo-200">
        <span className="flex items-center gap-2">
          <motion.span className="h-2 w-2 rounded-full bg-emerald-400" animate={{ opacity: [1, 0.2, 1] }} transition={{ duration: 1, repeat: Infinity }} />
          live brute-force attempt
        </span>
        <span className="tabular-nums">{t.toFixed(1)} s</span>
      </div>
      <div className="mt-3 truncate font-mono text-sm text-emerald-300">
        <span className="text-indigo-300">trying </span>{hex}…
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div><div className="text-indigo-300">hashes tried</div><div className="text-lg font-bold tabular-nums">{sci(tried)}</div></div>
        <div><div className="text-indigo-300">of 2¹²⁸ needed</div><div className="text-lg font-bold tabular-nums">{sci(pct)} %</div></div>
      </div>
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-white/10">
        <motion.div className="h-full w-6 rounded-full bg-gradient-to-r from-transparent via-emerald-300 to-transparent"
          animate={{ x: [-24, 24, -24] }} transition={{ duration: 2.4, repeat: Infinity, ease: "easeInOut" }} />
      </div>
      <div className="mt-2 text-xs text-indigo-200">Progress bar to scale: it would fill in about 10¹³ years.</div>
    </div>
  );
}

// Why a fake record cannot be made to match the anchored root.
function ImpossibleCard() {
  const stats: { big: React.ReactNode; small: string }[] = [
    { big: <>2<sup>128</sup></>, small: "≈ 3.4 × 10³⁸ tries" },
    { big: <>10<sup>13</sup></>, small: "years at 10¹⁸ hashes/s" },
    { big: <><CountUp to={800} />×</>, small: "the age of the universe" },
  ];
  return (
    <motion.section initial={{ opacity: 0, y: 32 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-60px" }}
      transition={{ type: "spring", stiffness: 200, damping: 24 }}
      className="relative mt-6 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-indigo-800 to-violet-900 p-7 text-white shadow-lg">
      <motion.div aria-hidden className="pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-fuchsia-400/20 blur-3xl"
        animate={{ x: [0, -40, 0], y: [0, 30, 0] }} transition={{ duration: 9, repeat: Infinity, ease: "easeInOut" }} />
      <motion.div aria-hidden className="pointer-events-none absolute -bottom-24 left-1/3 h-64 w-64 rounded-full bg-sky-400/15 blur-3xl"
        animate={{ x: [0, 50, 0], y: [0, -20, 0] }} transition={{ duration: 11, repeat: Infinity, ease: "easeInOut" }} />
      <div className="relative grid items-center gap-7 lg:grid-cols-[1.15fr_1fr]">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-indigo-200">
            <motion.span initial={{ rotate: -20, scale: 0.6 }} whileInView={{ rotate: 0, scale: 1 }} viewport={{ once: true }}
              transition={{ type: "spring", stiffness: 300, damping: 12, delay: 0.15 }}>
              <ShieldCheck className="h-4 w-4" />
            </motion.span>
            why faking it is computationally impossible
          </div>
          <p className="mt-3 text-[15px] leading-relaxed text-indigo-50">
            <b className="text-white">A fake record that still matches the real root.</b> The record is hashed with Poseidon and climbs
            13 tree levels to the anchored root, so a fake record needs a <i>hash collision</i>: two different inputs with the same hash.
          </p>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {stats.map((s, i) => (
              <motion.div key={i} initial={{ opacity: 0, y: 14, scale: 0.95 }} whileInView={{ opacity: 1, y: 0, scale: 1 }} viewport={{ once: true }}
                transition={{ type: "spring", stiffness: 260, damping: 20, delay: 0.2 + i * 0.12 }}
                whileHover={{ y: -4, backgroundColor: "rgba(255,255,255,0.18)" }}
                className="rounded-xl bg-white/10 px-2 py-3 text-center ring-1 ring-white/15">
                <div className="text-2xl font-bold tabular-nums">{s.big}</div>
                <div className="mt-0.5 text-xs leading-tight text-indigo-200">{s.small}</div>
              </motion.div>
            ))}
          </div>
          <p className="mt-4 text-sm leading-relaxed text-indigo-100">
            Poseidon targets <b className="text-white">~128-bit security</b>: about 2<sup>128</sup> ≈ 3.4 × 10<sup>38</sup> tries. Even at
            10<sup>18</sup> hashes per second (far more than every computer on Earth combined) that's about <b className="text-white">10<sup>13</sup> years</b>,
            roughly <b className="text-white">800 × the age of the universe</b>.
          </p>
        </div>
        <BruteForce />
      </div>
    </motion.section>
  );
}

function ForgeEditor({ pkg, onApply, onCancel }: { pkg: ProofPackage; onApply: (p: ProofPackage) => void; onCancel: () => void }) {
  const [value, setValue] = useState(String(pkg.claim.value));
  const [pk, setPk] = useState(String(pkg.claim.pk));
  return (
    <div className="mt-3 space-y-3 rounded-2xl border border-amber-300 bg-amber-50 p-4">
      <div className="text-sm text-amber-800">Change what the package <i>says</i> — the proof itself stays the same.</div>
      <div className="flex flex-wrap gap-3">
        <label className="text-sm">primary key<input className="mt-1 block rounded-lg border border-slate-300 px-3 py-2 font-mono" value={pk} onChange={(e) => setPk(e.target.value)} /></label>
        <label className="text-sm">value<input className="mt-1 block rounded-lg border border-slate-300 px-3 py-2 font-mono" value={value} onChange={(e) => setValue(e.target.value)} /></label>
      </div>
      <div className="flex gap-2">
        <button className="rounded-xl bg-amber-600 px-4 py-2 text-white hover:bg-amber-700"
          onClick={() => {
            const asNum = (orig: any, v: string) => (typeof orig === "number" && /^\d+$/.test(v) ? Number(v) : v);
            const claim = { ...pkg.claim, value: asNum(pkg.claim.value, value), pk: asNum(pkg.claim.pk, pk) };
            onApply({ ...pkg, claim, claim_text: `${claim.table} #${claim.pk}: ${claim.field} ${opText[claim.op]} ${claim.value}` });
          }}>Verify forged package</button>
        <button className="rounded-xl border border-slate-300 px-4 py-2" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
