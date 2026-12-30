import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, ChevronDown, Cpu, Loader2, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { Layer, TraceRow, VerifyResult } from "../lib/api";
import { cx } from "./ui";

export const EXPLAIN: Record<string, string> = {
  "1": "Each stored record still hashes (SHA-256) to its content address.",
  "2": "Each Merkle leaf recomputes (Poseidon) from the record + its hiding salt.",
  "3": "The leaves rebuild the Merkle root that PostgreSQL recorded for the commit.",
  "4": "The transparency log is an unbroken hash chain and holds the same root.",
  "5": "The anchor entry matches the copy published outside our infrastructure.",
};

const FORMULA: Record<string, string> = {
  "1": "blob_id = SHA-256(canonical_json({table, pk, fields})) == ztdb.trees.entries[].blob",
  "2": "leaf = Poseidon(tableTag, pk, slot_0..7, salt) == ztdb.trees.entries[].leaf  (BN254)",
  "3": "merkle_root(ztdb.trees.entries[].leaf) == vcs.commits.merkle_root == ztdb.trees.root",
  "4": "entry_hash = SHA-256(prev_hash | commit_id | merkle_root | anchored_at)  (vcs.anchors)",
  "5": "external_anchor(seq, entry_hash) == vcs.anchors(seq, entry_hash)",
};

const ROW_MS = 28;        // playback speed of the trace rows
const short = (v: string, a = 10, b = 6) => (v && v.length > a + b + 1 ? `${v.slice(0, a)}…${v.slice(-b)}` : v);

/** How long a layer's playback takes before its verdict appears. */
function playMs(l: Layer, stagger: number) {
  if (!l.trace) return stagger;
  const n = l.layer.startsWith("3.") ? 13 : l.trace.rows.length;
  return Math.max(stagger, 450 + n * ROW_MS);
}

/** The verification layers, revealed one by one. Each layer plays back the real
 *  stored-vs-recomputed values the server computed, then shows its verdict. */
export function Layers({ result, stagger = 550 }: { result: VerifyResult; stagger?: number }) {
  const [shown, setShown] = useState(0);          // layers with a verdict
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const ends = useMemo(() => {
    let t = 250;
    return result.layers.map((l) => (t += playMs(l, stagger)));
  }, [result, stagger]);
  useEffect(() => {
    setShown(0);
    const timers = ends.map((t, i) => setTimeout(() => setShown(i + 1), t));
    return () => timers.forEach(clearTimeout);
  }, [ends]);
  const done = shown >= result.layers.length;

  return (
    <div className="space-y-3">
      <div className="relative space-y-3">
        <span className="absolute bottom-8 left-[27px] top-8 w-0.5 overflow-hidden rounded-full bg-white/[0.08]">
          <motion.span className={cx("block h-full w-full origin-top", result.ok ? "bg-gradient-to-b from-ok to-brand-cyan" : "bg-gradient-to-b from-ok via-amber-300 to-bad")}
            initial={{ scaleY: 0 }} animate={{ scaleY: Math.max(0, shown - 1) / Math.max(1, result.layers.length - 1) }} transition={{ duration: 0.45 }} />
        </span>
        {result.layers.map((l, i) => {
          const visible = i < shown;
          const running = i === shown;
          const [n, ...rest] = l.layer.split(". ");
          const name = rest.join(". ") || l.layer;
          const hasDetails = Boolean(l.trace || FORMULA[n]);
          const isOpen = expanded[l.layer] ?? (running || (visible && !l.ok));
          return (
            <motion.div key={l.layer} layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05, layout: { duration: 0.3 } }}
              className={cx("relative rounded-2xl border px-4 py-4 backdrop-blur transition-colors duration-500",
                running ? "border-brand-cyan/40 bg-brand-cyan/[0.04]"
                  : !visible ? "border-white/[0.06] bg-white/[0.02]"
                    : l.ok ? "border-ok/30 bg-ok/[0.06] shadow-[0_0_30px_-12px_rgb(var(--ok)/0.5)]"
                      : "border-bad/50 bg-bad/[0.09] shadow-[0_0_40px_-10px_rgb(var(--bad)/0.6)]")}>
              <div className="flex items-center gap-4">
                <span className={cx("relative z-10 ml-[3px] grid h-6 w-6 shrink-0 place-items-center rounded-full border text-[11px] font-bold",
                  !visible ? "border-white/15 bg-ink-900 text-slate-500" : l.ok ? "border-ok bg-ok text-ink-950" : "border-bad bg-bad text-paper")}>{n}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-[17px] font-semibold text-white">{name}</div>
                  <div className="text-sm text-slate-400">{EXPLAIN[n]}</div>
                </div>
                {hasDetails && (running || visible) && (
                  <button type="button" onClick={() => setExpanded((e) => ({ ...e, [l.layer]: !isOpen }))}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/15 bg-white/[0.05] px-2.5 py-1 text-xs font-medium text-slate-300 hover:bg-white/10">
                    {isOpen ? "Hide" : "Details"}
                    <ChevronDown className={cx("h-3.5 w-3.5 transition-transform", isOpen && "rotate-180")} />
                  </button>
                )}
                <AnimatePresence mode="wait">
                  {!visible ? (
                    <motion.span key="wait" exit={{ opacity: 0 }} className="flex items-center gap-2 text-sm text-slate-500">
                      {running && <span className="hidden sm:inline">computing…</span>}
                      <Loader2 className={cx("h-7 w-7 animate-spin", running ? "text-brand-cyan" : "text-slate-600")} />
                    </motion.span>
                  ) : (
                    <motion.span key="done" initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 500, damping: 22 }}
                      className={cx("flex items-center gap-2 rounded-full px-3 py-1 text-sm font-bold", l.ok ? "bg-ok/15 text-ok" : "bg-bad/20 text-bad")}>
                      {l.ok ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}{l.ok ? "OK" : "BAD"}
                    </motion.span>
                  )}
                </AnimatePresence>
              </div>

              {isOpen && (running || visible) && (
                <>
                  {FORMULA[n] && (
                    <div className="mt-2.5 pl-[46px] font-mono text-[12px] text-brand-cyan/90">
                      {FORMULA[n]}
                    </div>
                  )}
                  {l.trace && <Trace layer={l} n={n} live={running} />}
                </>
              )}

              <AnimatePresence>
                {visible && !l.ok && l.issues.length > 0 && (
                  <motion.ul initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} className="mt-3 space-y-1 overflow-hidden pl-[46px] font-mono text-sm text-rose-200">
                    {l.issues.slice(0, 8).map((x, j) => (
                      <li key={j} className="flex gap-2"><span className="text-bad">✕</span><span>{x.key ? <b className="text-white">{x.key}</b> : null}{x.key ? " — " : ""}{x.problem}{x.seq ? ` (anchor #${x.seq})` : ""}</span></li>
                    ))}
                    {l.issues.length > 8 && <li>… {l.issues.length - 8} more</li>}
                  </motion.ul>
                )}
              </AnimatePresence>
            </motion.div>
          );
        })}
      </div>
      <AnimatePresence>
        {done && (
          <motion.div initial={{ opacity: 0, scale: 0.94, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: "spring", stiffness: 260, damping: 22 }}
            className={cx("relative overflow-hidden rounded-2xl border px-6 py-6",
              result.ok ? "border-ok/50 bg-gradient-to-r from-ok/[0.16] via-ok/[0.06] to-brand-cyan/[0.08]"
                : "hazard border-bad/60 bg-bad/[0.12]")}>
            <div className={cx("pointer-events-none absolute -right-10 -top-16 h-48 w-48 rounded-full blur-3xl", result.ok ? "bg-ok/30" : "bg-bad/40")} />
            <div className="relative flex items-center gap-5">
              <motion.div initial={{ rotate: -12, scale: 0.6 }} animate={{ rotate: 0, scale: 1 }} transition={{ type: "spring", stiffness: 300, damping: 14 }}
                className={cx("grid h-16 w-16 shrink-0 place-items-center rounded-2xl", result.ok ? "bg-ok text-ink-950 shadow-glow" : "bg-bad text-paper shadow-glow-bad")}>
                {result.ok ? <ShieldCheck className="h-9 w-9" /> : <ShieldAlert className="h-9 w-9" />}
              </motion.div>
              <div className="min-w-0">
                <div className={cx("font-display text-[1.75rem] font-bold tracking-tight", result.ok ? "text-white" : "text-rose-100")}>
                  {result.ok ? "History is intact" : "Tampering detected"}
                </div>
                <div className={cx("text-[15px]", result.ok ? "text-emerald-200/90" : "text-rose-200")}>
                  {result.ok ? <>commit <span className="font-mono">{result.commit_id}</span> verifies on every layer</>
                    : result.tampered_records.length ? <>pinpointed: <span className="font-mono font-semibold text-white">{result.tampered_records.join(", ")}</span></>
                      : "the commit metadata / anchor log was rewritten"}
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** A terminal-style panel playing back one layer's real comparisons. */
function Trace({ layer, n, live }: { layer: Layer; n: string; live: boolean }) {
  const t = layer.trace!;
  const [count, setCount] = useState(live ? 0 : t.rows.length);
  useEffect(() => {
    if (!live) { setCount(t.rows.length); return; }
    setCount(0);
    const id = setInterval(() => setCount((c) => (c >= t.rows.length ? c : c + 1)), ROW_MS);
    return () => clearInterval(id);
  }, [live, t.rows.length]);
  const rows = t.rows.slice(0, count);
  const matched = t.rows.filter((r) => r.ok).length;
  const labels = n === "4" ? ["stored entry", "recomputed"] : n === "3" ? ["stored root", "rebuilt root"]
    : n === "2" ? ["stored leaf", "Poseidon()"] : ["content address", "SHA-256()"];

  return (
    <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} transition={{ duration: 0.3 }}
      className="mt-3 overflow-hidden pl-[46px]">
      <div className="rounded-xl border border-white/[0.08] bg-ink-950/80 p-3 font-mono text-[12.5px] leading-relaxed">
        <div className="flex items-center gap-2 text-brand-cyan">
          <Cpu className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t.op}</span>
        </div>

        {n === "3" && <MerkleLevels live={live} ok={layer.ok} />}

        <div className="mt-2 grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_1.25rem] gap-x-3 border-b border-white/[0.06] pb-1 text-[11px] uppercase tracking-wider text-slate-500">
          <span>{n === "4" ? "anchor" : "record"}</span><span>{labels[0]}</span><span>{labels[1]}</span><span />
        </div>
        <div className="max-h-44 overflow-y-auto">
          {rows.map((r, i) => <Row key={r.key + i} r={r} />)}
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] pt-2 text-[12px]">
          <span className="text-slate-300 tabular-nums">
            {n === "3" ? `${t.checked} leaves hashed into one root`
              : `${t.checked} recomputed${t.rows.length < t.checked ? ` (showing ${t.rows.length})` : ""}`}
          </span>
          <span className="text-slate-500 tabular-nums">server time {t.ms} ms</span>
          {!live && (
            <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} className={layer.ok ? "text-ok" : "text-bad"}>
              {layer.ok ? "all values match" : `${t.rows.length - matched} mismatch${t.rows.length - matched === 1 ? "" : "es"} found`}
            </motion.span>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function Row({ r }: { r: TraceRow }) {
  return (
    <motion.div initial={{ opacity: 0, x: -6, backgroundColor: "rgba(56,189,248,0.18)" }} animate={{ opacity: 1, x: 0, backgroundColor: "rgba(0,0,0,0)" }}
      transition={{ duration: 0.35 }}
      className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_1.25rem] items-center gap-x-3 rounded py-0.5">
      <span className="truncate text-slate-300" title={r.key}>{r.key}</span>
      <span className="truncate text-slate-400" title={r.stored}>{short(r.stored)}</span>
      <span className={cx("truncate", r.ok ? "text-emerald-300" : "text-rose-300")} title={r.computed}>{short(r.computed)}</span>
      <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 600, damping: 18, delay: 0.08 }}
        className={r.ok ? "text-ok" : "text-bad"} title={r.link_ok === false ? "prev_hash link broken" : r.root_ok === false ? "root differs from commit" : undefined}>
        {r.ok ? "✓" : "✕"}
      </motion.span>
    </motion.div>
  );
}

/** The 13 hashing levels of the fixed-depth tree, lighting up bottom to top. */
function MerkleLevels({ live, ok }: { live: boolean; ok: boolean }) {
  const [lit, setLit] = useState(live ? 0 : 13);
  useEffect(() => {
    if (!live) { setLit(13); return; }
    setLit(0);
    const id = setInterval(() => setLit((x) => Math.min(13, x + 1)), ROW_MS);
    return () => clearInterval(id);
  }, [live]);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1 text-[11px]">
      {Array.from({ length: 13 }, (_, i) => {
        const nodes = 2 ** (12 - i);
        return (
          <motion.span key={i} animate={{ opacity: i < lit ? 1 : 0.3, scale: i < lit ? 1 : 0.92 }}
            className={cx("rounded px-1.5 py-0.5 tabular-nums", i < lit ? (i === 12 ? (ok ? "bg-ok/25 text-ok" : "bg-bad/25 text-bad") : "bg-brand-cyan/15 text-brand-cyan") : "bg-white/[0.04] text-slate-500")}>
            {nodes.toLocaleString("en-IN")}
          </motion.span>
        );
      })}
      <span className="ml-1 text-slate-500">nodes per level → root</span>
    </div>
  );
}
