/**
 * Generates the README charts as static SVG files in ../docs/images/. Every number is computed here:
 *  - failure-timeline, probes, posterior: from the recorded live run (docs/evidence/live-run-2026-11-29/run3/incident.json).
 *    The posterior is REPLAYED with the bisect package's own priors() and update(); the script fails if the replay does not
 *    reproduce the confidence the live run recorded.
 *  - blast-radius-curve: Rehearsal on the demo fixture with the real Flagsmith engine, one rehearsal per threshold.
 *  - atlas-pairs: Rehearsal's Combination Atlas for each demo proposal.
 * Run: node scripts/readme-charts.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { priors, update } from "../packages/bisect/src/index.ts";
import type { Belief, Suspect } from "../packages/bisect/src/index.ts";
import { demoEnvironment, demoProposals, generatePopulation, rehearse } from "../packages/rehearsal/src/index.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = resolve(ROOT, "docs/images");
mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- tiny SVG chart kit (fixed light palette: readable on GitHub light and dark)
const W = 880;
let H = 420;
const M = { l: 70, r: 30, t: 64, b: 62 };
const C = { bg: "#ffffff", grid: "#e5e7eb", axis: "#374151", text: "#111827", muted: "#6b7280", red: "#dc2626", blue: "#2563eb", green: "#16a34a", amber: "#d97706", violet: "#7c3aed", grey: "#9ca3af" };
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const num = (v: number): string => (Math.round(v * 100) / 100).toString();
interface Frame { x: (v: number) => number; y: (v: number) => number; parts: string[] }

function frame(title: string, subtitle: string, xr: [number, number], yr: [number, number], xTicks: { v: number; label: string }[], yTicks: { v: number; label: string }[], xLabel: string, yLabel: string): Frame {
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const x = (v: number): number => M.l + ((v - xr[0]) / (xr[1] - xr[0])) * pw;
  const y = (v: number): number => M.t + ph - ((v - yr[0]) / (yr[1] - yr[0])) * ph;
  const p: string[] = [
    `<rect width="${W}" height="${H}" fill="${C.bg}" rx="10"/>`,
    `<text x="${M.l}" y="28" font-size="17" font-weight="700" fill="${C.text}">${esc(title)}</text>`,
    `<text x="${M.l}" y="48" font-size="12.5" fill="${C.muted}">${esc(subtitle)}</text>`,
  ];
  for (const t of yTicks) p.push(`<line x1="${M.l}" x2="${W - M.r}" y1="${num(y(t.v))}" y2="${num(y(t.v))}" stroke="${C.grid}"/>`, `<text x="${M.l - 8}" y="${num(y(t.v) + 4)}" font-size="11.5" text-anchor="end" fill="${C.muted}">${esc(t.label)}</text>`);
  for (const t of xTicks) p.push(`<line x1="${num(x(t.v))}" x2="${num(x(t.v))}" y1="${M.t + ph}" y2="${M.t + ph + 5}" stroke="${C.axis}"/>`, `<text x="${num(x(t.v))}" y="${M.t + ph + 19}" font-size="11.5" text-anchor="middle" fill="${C.muted}">${esc(t.label)}</text>`);
  p.push(`<line x1="${M.l}" x2="${W - M.r}" y1="${M.t + ph}" y2="${M.t + ph}" stroke="${C.axis}"/>`, `<line x1="${M.l}" x2="${M.l}" y1="${M.t}" y2="${M.t + ph}" stroke="${C.axis}"/>`);
  p.push(`<text x="${M.l + pw / 2}" y="${H - 14}" font-size="12.5" text-anchor="middle" fill="${C.axis}">${esc(xLabel)}</text>`);
  p.push(`<text transform="translate(18 ${M.t + ph / 2}) rotate(-90)" font-size="12.5" text-anchor="middle" fill="${C.axis}">${esc(yLabel)}</text>`);
  return { x, y, parts: p };
}
const line = (f: Frame, pts: [number, number][], color: string, width = 2.5, dash = ""): string =>
  `<polyline fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ""} points="${pts.map(([a, b]) => `${num(f.x(a))},${num(f.y(b))}`).join(" ")}"/>`;
const dots = (f: Frame, pts: [number, number][], color: string, r = 3.5): string => pts.map(([a, b]) => `<circle cx="${num(f.x(a))}" cy="${num(f.y(b))}" r="${r}" fill="${color}"/>`).join("");
const vmark = (f: Frame, xv: number, label: string, color: string, row = 0): string =>
  `<line x1="${num(f.x(xv))}" x2="${num(f.x(xv))}" y1="${M.t}" y2="${H - M.b}" stroke="${color}" stroke-width="1.5" stroke-dasharray="4 3"/><text x="${num(f.x(xv) + 4)}" y="${M.t + 12 + row * 14}" font-size="11" fill="${color}">${esc(label)}</text>`;
/** Legend in a white box at (x, y) inside the plot, so it never sits on top of a data line. */
const legend = (items: [string, string][], x = W - M.r - 260, y = M.t + 6): string => {
  const w = 12 + 8 + Math.max(...items.map(([, l]) => l.length)) * 6.6 + 12;
  return `<rect x="${x - 8}" y="${y - 6}" width="${num(w)}" height="${items.length * 18 + 8}" fill="${C.bg}" stroke="${C.grid}" rx="5"/>` +
    items.map(([c, l], i) => `<rect x="${x}" y="${y + i * 18}" width="12" height="12" rx="2" fill="${c}"/><text x="${x + 18}" y="${y + 10 + i * 18}" font-size="12" fill="${C.text}">${esc(l)}</text>`).join("");
};
/** Splits text into lines of at most `max` characters at spaces/commas. */
const wrap = (t: string, max: number): string[] => { const out: string[] = []; let cur = ""; for (const w of t.split(" ")) { if ((cur + " " + w).trim().length > max && cur) { out.push(cur); cur = w; } else cur = (cur + " " + w).trim(); } if (cur) out.push(cur); return out; };
function write(name: string, title: string, desc: string, f: Frame, extra: string[]): void {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="-apple-system, Segoe UI, Helvetica, Arial, sans-serif" role="img" aria-labelledby="t d"><title id="t">${esc(title)}</title><desc id="d">${esc(desc)}</desc>${[...f.parts, ...extra].join("")}</svg>\n`;
  writeFileSync(resolve(OUT, name), svg);
  console.log(`wrote docs/images/${name}`);
}

// ---------------------------------------------------------------- the recorded live run
interface Probe { round: number; revert: string[]; startedAt: number; endedAt: number; verdict: "healed" | "not_healed" | "inconclusive"; judgement: { canaryRate: number; mainRate: number } }
interface Incident { onsetAt: number; openedAt: number; baselineRate: number; suspects: Suspect[]; probes: Probe[]; series: { start: number; n: number; failures: number }[]; envelopeApproval: { at: number }; messages: { ts: number; kind: string }[]; hypotheses: { key: string; p: number }[] }
const inc = (JSON.parse(readFileSync(resolve(ROOT, "docs/evidence/live-run-2026-11-29/run3/incident.json"), "utf8")) as { incident: Incident }).incident;
const name = new Map(inc.suspects.map((s) => [s.id, s.feature]));
const t0 = inc.series[0]!.start;
const min = (ms: number): number => (ms - t0) / 60_000;

{ // 1. failure-rate timeline
  const pts = inc.series.map((b) => [min(b.start) + 0.5, b.n ? (100 * b.failures) / b.n : 0] as [number, number]);
  const maxX = Math.ceil(pts[pts.length - 1]![0]);
  const f = frame("Live run: failure rate per minute, from regression to fix", "Real sample-shop exceptions on Flagsmith's published image, 29 Nov 2026 (docs/evidence/live-run-2026-11-29/run3)",
    [0, maxX], [0, 14], Array.from({ length: Math.floor(maxX / 4) + 1 }, (_, i) => ({ v: i * 4, label: `${i * 4}` })), [0, 2, 4, 6, 8, 10, 12, 14].map((v) => ({ v, label: `${v}%` })), "minutes into the recording", "failed checkouts");
  const shade = inc.probes.map((p) => `<rect x="${num(f.x(min(p.startedAt)))}" y="${M.t}" width="${num(f.x(min(p.endedAt)) - f.x(min(p.startedAt)))}" height="${H - M.t - M.b}" fill="${p.verdict === "healed" ? C.green : C.amber}" opacity="0.10"/><text x="${num(f.x(min(p.startedAt)) + 3)}" y="${H - M.b - 6}" font-size="11" fill="${C.text}">P${p.round}</text>`).join("");
  const fixed = inc.messages.find((m) => m.kind === "remediated");
  write("failure-timeline.svg", "Failure rate per minute during the live incident", "Failure rate jumps from about 1% to about 9% at onset, four canary probes run, and it falls back after the culprit is restored.", f, [
    shade,
    `<line x1="${M.l}" x2="${W - M.r}" y1="${num(f.y(100 * inc.baselineRate))}" y2="${num(f.y(100 * inc.baselineRate))}" stroke="${C.grey}" stroke-dasharray="6 4"/><text x="${W - M.r - 4}" y="${num(f.y(100 * inc.baselineRate) - 5)}" font-size="11" text-anchor="end" fill="${C.muted}">baseline ${(100 * inc.baselineRate).toFixed(2)}%</text>`,
    line(f, pts, C.red), dots(f, pts, C.red, 3),
    vmark(f, min(inc.onsetAt), "onset (CUSUM)", C.violet, 0), vmark(f, min(inc.envelopeApproval.at), "gate 1: alice", C.blue, 1),
    fixed ? vmark(f, min(fixed.ts), "gate 2: bob → fix", C.green, 2) : "",
    legend([[C.red, "failure rate (per minute)"], [C.green, "probe that healed the canary"], [C.amber, "probe that did not heal"]], M.l + 16, M.t + 10),
  ]);
}

{ // 2. probes: canary vs everyone else
  H = 480; M.b = 118;
  const f = frame("Each probe: canary vs everyone else", "Reverting a subset for the 10% canary only. Healed = the canary's failure rate drops back to baseline.",
    [0.4, 4.6], [0, 12], inc.probes.map((p) => ({ v: p.round, label: `P${p.round}: ${p.verdict === "healed" ? "healed" : "not healed"}` })), [0, 2, 4, 6, 8, 10, 12].map((v) => ({ v, label: `${v}%` })), "probe; the flags it reverted for the canary are listed under each pair", "failure rate");
  const bw = 46, bars: string[] = [];
  for (const p of inc.probes) {
    const cx = f.x(p.round);
    for (const [k, v, c] of [[-1, p.judgement.canaryRate, C.blue], [1, p.judgement.mainRate, C.grey]] as [number, number, string][]) {
      const x0 = cx + (k < 0 ? -bw - 3 : 3), top = f.y(100 * v);
      bars.push(`<rect x="${num(x0)}" y="${num(top)}" width="${bw}" height="${num(H - M.b - top)}" fill="${c}" rx="3"/><text x="${num(x0 + bw / 2)}" y="${num(top - 5)}" font-size="11" text-anchor="middle" fill="${C.text}">${(100 * v).toFixed(2)}%</text>`);
    }
    const lbl = p.revert.map((r) => (name.get(r) ?? r).replace(/_/g, " ")).join(", ");
    const ls = wrap(`reverted: ${lbl}`, 30);
    bars.push(`<text x="${num(cx)}" y="${H - M.b + 36}" font-size="10.5" text-anchor="middle" fill="${p.revert.includes("fs:5") ? C.red : C.muted}">${ls.map((t, k) => `<tspan x="${num(cx)}" dy="${k ? 13 : 0}">${esc(t)}</tspan>`).join("")}</text>`);
  }
  write("probes.svg", "Canary versus main failure rate for each probe", "In probes 1, 2 and 4 the canary heals; each of them reverted new_tax_engine. Probe 3 left it on and did not heal.", f, [...bars, legend([[C.blue, "canary (flags reverted)"], [C.grey, "everyone else"]], M.l + 16, M.t + 8)]);
  H = 420; M.b = 62;
}

{ // 3. posterior replay
  const prior = priors(inc.suspects, inc.onsetAt + 60_000).beliefs;
  const series: Belief[][] = [prior];
  for (const p of inc.probes) series.push(update(series[series.length - 1]!, p.revert, p.verdict));
  const final = series[series.length - 1]!.find((b) => b.key === "fs:5")!.p;
  const recorded = inc.hypotheses.find((h) => h.key === "fs:5")!.p;
  if (Math.abs(final - recorded) > 1e-9) throw new Error(`replay ${final} does not match the recorded posterior ${recorded}`);
  const track = (key: string): [number, number][] => series.map((bs, i) => [i, 100 * (bs.find((b) => b.key === key)?.p ?? 0)]);
  const pairMax = (): [number, number][] => series.map((bs, i) => [i, 100 * Math.max(...bs.filter((b) => b.hypothesis.kind === "pair").map((b) => b.p))]);
  const f = frame("Judge's belief after each probe (replayed)", `Bayes update with the package's own priors() and update(); reproduces the live run's ${(100 * recorded).toFixed(2)}% exactly`,
    [0, 4], [0, 100], [0, 1, 2, 3, 4].map((v) => ({ v, label: v === 0 ? "prior" : `after P${v}` })), [0, 20, 40, 60, 80, 100].map((v) => ({ v, label: `${v}%` })), "investigation step", "probability of the explanation");
  const other = ["fs:6", "fs:2", "fs:1"];
  write("posterior.svg", "Posterior probability per hypothesis after each probe", "new_tax_engine rises from 13% to 98%; other single changes and every pair fall towards zero.", f, [
    `<line x1="${M.l}" x2="${W - M.r}" y1="${num(f.y(95))}" y2="${num(f.y(95))}" stroke="${C.violet}" stroke-dasharray="6 4"/><text x="${M.l + 6}" y="${num(f.y(95) - 6)}" font-size="11" fill="${C.violet}">95%: confirm before acting</text>`,
    ...other.map((k) => line(f, track(k), C.grey, 1.8)), line(f, pairMax(), C.amber, 2, "5 4"), line(f, track("fs:5"), C.red, 3), dots(f, track("fs:5"), C.red, 4.5),
    ...track("fs:5").map(([a, b], i, all) => `<text x="${num(f.x(a) + (i === 0 ? 6 : i === all.length - 1 ? -6 : 0))}" y="${num(f.y(b) - 10)}" font-size="11.5" font-weight="700" text-anchor="${i === 0 ? "start" : i === all.length - 1 ? "end" : "middle"}" fill="${C.red}">${b.toFixed(1)}%</text>`),
    legend([[C.red, "new_tax_engine (the culprit)"], [C.grey, "other single changes"], [C.amber, "most likely pair"]], M.l + 16, M.t + 40),
  ]);
}

{ // 4. Rehearsal: blast radius vs proposed VIP threshold
  const pop = generatePopulation();
  const xs = Array.from({ length: 51 }, (_, i) => i * 100);
  const curve: [number, number][] = [], seg: [number, number][] = [];
  for (const v of xs) {
    const r = rehearse(demoEnvironment(), { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", operator: "GREATER_THAN", value: v }] }, { population: pop, keepIdentities: 0 });
    curve.push([v, r.totals.blastRadiusPct]);
    seg.push([v, (100 * (r.bySegment.VIP!.gained + r.bySegment.VIP!.lost)) / r.totals.evaluated]);
  }
  const at1500 = curve.find(([v]) => v === 1500)![1];
  const f = frame("Rehearsal: who changes as the VIP threshold moves", "5,004 synthetic identities, Flagsmith engine (flagsmith-nodejs 6.2.0), demo environment. Current rule: lifetime_value > 1000",
    [0, 5000], [0, 60], [0, 1000, 2000, 3000, 4000, 5000].map((v) => ({ v, label: `₹${v.toLocaleString("en-IN")}` })), [0, 10, 20, 30, 40, 50, 60].map((v) => ({ v, label: `${v}%` })), "proposed VIP threshold (lifetime value)", "identities affected");
  write("blast-radius-curve.svg", "Blast radius as a function of the proposed VIP threshold", "Zero at the current threshold of 1000, rising on both sides; 10.57% at 1500. Segment movement is always at least the blast radius.", f, [
    `<rect x="${num(f.x(0))}" y="${num(f.y(15))}" width="${num(f.x(5000) - f.x(0))}" height="${num(f.y(0) - f.y(15))}" fill="${C.green}" opacity="0.07"/><text x="${W - M.r - 6}" y="${num(f.y(15) + 14)}" font-size="11" text-anchor="end" fill="${C.green}">CI gate passes (--max-blast 15)</text>`,
    line(f, seg, C.amber, 2, "5 4"), line(f, curve, C.red, 3),
    vmark(f, 1000, "current: 1000 → 0%", C.muted, 0), vmark(f, 1500, `proposed: 1500 → ${at1500}%`, C.red, 1), dots(f, [[1500, at1500]], C.red, 5),
    legend([[C.red, "blast radius (served value changes)"], [C.amber, "segment membership changes"]], f.x(2650), M.t + 8),
  ]);
}

{ // 5. Combination Atlas per demo proposal
  const pop = generatePopulation();
  const rows = Object.entries(demoProposals).map(([k, p]) => { const r = rehearse(demoEnvironment(), p, { population: pop, keepIdentities: 0 }); return { k, blast: r.totals.blastRadiusPct, pairs: r.atlas.novelPairs.length, exposed: (100 * r.atlas.identitiesOnNovelPairs) / r.totals.evaluated }; });
  const f = frame("Blast radius vs interaction risk, per proposed change", "Combination Atlas: identities that would receive a pair of flag states nobody receives today",
    [0.4, rows.length + 0.6], [0, 60], rows.map((r, i) => ({ v: i + 1, label: r.k })), [0, 10, 20, 30, 40, 50, 60].map((v) => ({ v, label: `${v}%` })), "demo proposal", "share of the 5,004 identities");
  const bw = 60, bars: string[] = [];
  rows.forEach((r, i) => {
    const cx = f.x(i + 1);
    for (const [k, v, c, l] of [[-1, r.blast, C.red, `${r.blast}%`], [1, r.exposed, C.violet, r.pairs ? `${r.exposed.toFixed(2)}%` : "0 new pairs"]] as [number, number, string, string][]) {
      const x0 = cx + (k < 0 ? -bw - 3 : 3), top = f.y(v);
      bars.push(`<rect x="${num(x0)}" y="${num(top)}" width="${bw}" height="${num(Math.max(1, H - M.b - top))}" fill="${c}" rx="3"/><text x="${num(x0 + bw / 2)}" y="${num(top - 5)}" font-size="11" text-anchor="middle" fill="${C.text}">${esc(l)}</text>`);
    }
  });
  rows.forEach((r, i) => { if (r.pairs) bars.push(`<text x="${num(f.x(i + 1) + 3 + bw / 2)}" y="${num(f.y(r.exposed) - 19)}" font-size="11" text-anchor="middle" fill="${C.violet}">${r.pairs} new pair${r.pairs > 1 ? "s" : ""}</text>`); });
  write("atlas-pairs.svg", "Blast radius and new flag-state pairs per demo proposal", "The CTA rollout changes the most identities but creates no new pairs; the priority swap changes fewer identities but serves a never-seen pair.", f, [...bars, legend([[C.red, "blast radius"], [C.violet, "identities on a new flag-state pair"]], f.x(2.45), M.t + 8)]);
}
