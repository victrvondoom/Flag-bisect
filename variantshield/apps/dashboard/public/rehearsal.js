// Rehearsal: "You are about to change a flag. Here are the people who will be affected."
// Every number and every point on this page comes from POST /api/rehearsal/rehearse, which evaluates the SAME identity
// sample against the current and the proposed environment document with the official Flagsmith engine. Nothing is
// hardcoded, and nothing here writes to Flagsmith.
import { api } from "./api.js";
import { chip, h, table, toast } from "./ui.js";

const reducedMotion = () => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; } };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
/** replaceChildren/append render a null child as the text "null"; conditional children go through this instead. */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
const fmt = (v) => (v === null || v === undefined ? "—" : typeof v === "string" ? v : JSON.stringify(v));
const n = (x) => Number(x).toLocaleString();
const srcText = (s) => (!s ? "—" : s.kind === "segment_override" ? `segment “${s.segmentName}” (priority ${s.priority ?? "?"})` : s.kind === "identity_override" ? "identity override" : s.kind === "environment_default" ? "environment default" : "unknown");
const STATE_LABEL = { 0: "Unchanged", 1: "Value changes", 2: "Joins a segment", 3: "Leaves a segment" };
const CAUSE_LABEL = { left_segment: "Left a segment", entered_segment: "Entered a segment", priority_changed: "Override priority", override_value_changed: "Override value", default_value_changed: "Default value", multivariate_reassigned: "Multivariate split", identity_override_changed: "Identity override", unknown: "Unattributed" };

/* ------------------------------------------------------------------ 3D scatter (canvas 2D, no dependencies) */
function scatter3d(onPick) {
  const canvas = h("canvas", { class: "pf-canvas", tabindex: "0", role: "img", "aria-label": "3D population: loading" });
  const cam = { yaw: -0.7, pitch: 0.42, zoom: 1, panX: 0, panY: 0 };
  let data = null, prev = null, t = 1, raf = 0, hover = -1, selected = -1, flat = false, filter = () => true, mode = "diff", planes = [];
  let proj = new Float32Array(0);
  const auto = { on: !reducedMotion(), last: performance.now() };

  const axes = (d) => {
    const lx = d.ltv.map((v) => Math.log10(1 + v)), ly = d.orders.map((v) => Math.log10(1 + v));
    const mx = Math.max(...lx), my = Math.max(...ly), nc = Math.max(1, d.countries.length - 1);
    return { X: lx.map((v) => v / mx * 2 - 1), Y: ly.map((v) => v / my * 2 - 1), Z: d.country.map((c) => c / nc * 2 - 1), mx };
  };
  const planeX = (ltv) => (data ? Math.log10(1 + ltv) / data.ax.mx * 2 - 1 : 0);

  function project(x, y, z, W, H) {
    const yaw = flat ? 0 : cam.yaw, pitch = flat ? 0 : cam.pitch;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
    const y1 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
    const d = flat ? 1 : 3.4 / (3.4 + z2);
    const s = Math.min(W, H) * 0.27 * cam.zoom;
    return [W / 2 + cam.panX + x1 * s * d, H / 2 + cam.panY - y1 * s * d, z2, d];
  }

  function visible(i) {
    if (!filter(i)) return false;
    const st = data.state[i];
    return mode === "affected" ? st !== 0 : mode === "unchanged" ? st === 0 : true;
  }

  function draw() {
    raf = 0;
    if (!data) return;
    const dpr = devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== W * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const now = performance.now();
    if (auto.on && !flat) { cam.yaw += (now - auto.last) * 0.00006; }
    auto.last = now;
    const col = { grid: css("--line-2"), muted: css("--muted"), un: css("--s0"), bad: css("--bad"), ok: css("--ok"), warn: css("--warn"), acc: css("--accent"), fg: css("--fg") };

    // axes cube edges + labels
    g.strokeStyle = col.grid; g.lineWidth = 1; g.font = "11px ui-monospace, monospace"; g.fillStyle = col.muted;
    const edges = [[[-1, -1, -1], [1, -1, -1]], [[-1, -1, -1], [-1, 1, -1]], [[-1, -1, -1], [-1, -1, 1]], [[1, -1, -1], [1, -1, 1]], [[-1, -1, 1], [1, -1, 1]], [[-1, 1, -1], [1, 1, -1]]];
    for (const [a, b] of edges) { const p = project(...a, W, H), q = project(...b, W, H); g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); }
    const label = (txt, x, y, z) => { const p = project(x, y, z, W, H); g.fillText(txt, p[0] + 4, p[1] - 4); };
    label("lifetime value ₹ (log) →", 0.3, -1.08, -1);
    label("orders (log) ↑", -1.05, 1.02, -1);
    if (!flat) label("country →", -1, -1.08, 0.6);
    for (const v of [100, 1000, 10000]) { const x = planeX(v); if (x > -1 && x <= 1) label(`₹${n(v)}`, x, -1.16, -1); }
    if (!flat) data.countries.forEach((c, i) => { const z = data.countries.length > 1 ? i / (data.countries.length - 1) * 2 - 1 : 0; label(c, 1.05, -1, z); });

    // threshold planes: baseline (dashed, muted) and proposed (solid, accent)
    for (const pl of planes) {
      const x = planeX(pl.value); if (!(x > -1.01 && x < 1.01)) continue;
      const pts = [[x, -1, -1], [x, 1, -1], [x, 1, 1], [x, -1, 1]].map((p) => project(...p, W, H));
      g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath();
      g.setLineDash(pl.kind === "baseline" ? [5, 4] : []); g.strokeStyle = pl.kind === "baseline" ? col.muted : col.acc; g.lineWidth = pl.kind === "baseline" ? 1 : 2; g.stroke(); g.setLineDash([]);
      g.globalAlpha = 0.06; g.fillStyle = pl.kind === "baseline" ? col.muted : col.acc; g.fill(); g.globalAlpha = 1;
      g.fillStyle = pl.kind === "baseline" ? col.muted : col.acc;
      g.fillText(`${pl.kind === "baseline" ? "current" : "proposed"} ${pl.label}`, pts[1][0] + 4, pts[1][1] + (pl.kind === "baseline" ? 12 : -4));
    }

    // points, back to front; unchanged first so affected identities sit on top
    const N = data.id.length;
    if (proj.length !== N * 4) proj = new Float32Array(N * 4);
    const order = [];
    for (let i = 0; i < N; i++) {
      const p = project(data.ax.X[i], data.ax.Y[i], data.ax.Z[i], W, H);
      proj[i * 4] = p[0]; proj[i * 4 + 1] = p[1]; proj[i * 4 + 2] = p[2]; proj[i * 4 + 3] = visible(i) ? 1 : 0;
      if (proj[i * 4 + 3]) order.push(i);
    }
    order.sort((a, b) => (data.state[a] === 0) - (data.state[b] === 0) || proj[b * 4 + 2] - proj[a * 4 + 2]).reverse();
    const ease = t * t * (3 - 2 * t);
    for (const i of order) {
      const x = proj[i * 4], y = proj[i * 4 + 1], st = data.state[i];
      const was = prev ? prev[i] ?? 0 : 0;
      const shown = st !== 0 ? (was === st ? 1 : ease) : 1 - (was !== 0 ? 1 - ease : 0);
      if (st === 0 || shown < 0.5 && was === 0) { g.globalAlpha = 0.35; g.fillStyle = col.un; g.fillRect(x - 1, y - 1, 2.2, 2.2); g.globalAlpha = 1; if (st === 0) continue; }
      const r = 2 + 1.6 * shown;
      g.globalAlpha = 0.25 + 0.75 * shown;
      if (st === 3) { g.fillStyle = col.bad; g.fillRect(x - r, y - r, r * 2, r * 2); }                  // leaves a segment: red square
      else if (st === 2) { g.fillStyle = col.ok; g.beginPath(); g.moveTo(x, y - r * 1.3); g.lineTo(x + r * 1.2, y + r); g.lineTo(x - r * 1.2, y + r); g.closePath(); g.fill(); } // joins: green triangle
      else { g.fillStyle = col.warn; g.beginPath(); g.moveTo(x, y - r * 1.3); g.lineTo(x + r * 1.3, y); g.lineTo(x, y + r * 1.3); g.lineTo(x - r * 1.3, y); g.closePath(); g.fill(); } // value changes: amber diamond
      g.globalAlpha = 1;
    }
    for (const [i, c] of [[hover, col.fg], [selected, col.acc]]) {
      if (i < 0 || !proj[i * 4 + 3]) continue;
      g.strokeStyle = c; g.lineWidth = 2; g.beginPath(); g.arc(proj[i * 4], proj[i * 4 + 1], 8, 0, Math.PI * 2); g.stroke();
      if (i === hover) { g.fillStyle = c; g.fillText(`${data.id[i]} · ₹${n(data.ltv[i])} · ${data.orders[i]} orders · ${data.countries[data.country[i]]} · ${STATE_LABEL[data.state[i]]}`, proj[i * 4] + 12, proj[i * 4 + 1] - 10); }
    }
    if (t < 1) t = Math.min(1, t + 0.04);
    if (t < 1 || auto.on) raf = requestAnimationFrame(draw);
  }
  const redraw = () => { if (!raf) raf = requestAnimationFrame(draw); };

  const nearest = (mx, my) => {
    if (!data) return -1;
    let best = -1, bd = 81;
    for (let i = 0; i < data.id.length; i++) {
      if (!proj[i * 4 + 3]) continue;
      const dx = proj[i * 4] - mx, dy = proj[i * 4 + 1] - my, d = dx * dx + dy * dy;
      // prefer affected identities when they overlap unchanged ones
      if (d < bd || (d < 81 && data.state[i] !== 0 && best >= 0 && data.state[best] === 0)) { bd = d; best = i; }
    }
    return best;
  };
  let drag = null;
  canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, moved: false, pan: e.shiftKey || e.button === 2 }; canvas.setPointerCapture(e.pointerId); auto.on = false; });
  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      if (drag.pan) { cam.panX += dx; cam.panY += dy; } else if (!flat) { cam.yaw += dx * 0.008; cam.pitch = Math.max(-1.4, Math.min(1.4, cam.pitch + dy * 0.008)); }
      drag.x = e.clientX; drag.y = e.clientY; redraw(); return;
    }
    const i = nearest(e.clientX - rect.left, e.clientY - rect.top);
    if (i !== hover) { hover = i; canvas.style.cursor = i >= 0 ? "pointer" : "grab"; redraw(); }
  });
  canvas.addEventListener("pointerup", (e) => {
    const rect = canvas.getBoundingClientRect();
    if (drag && !drag.moved) { const i = nearest(e.clientX - rect.left, e.clientY - rect.top); if (i >= 0) { selected = i; onPick(data.id[i]); redraw(); } }
    drag = null;
  });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); cam.zoom = Math.max(0.4, Math.min(6, cam.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); redraw(); }, { passive: false });
  canvas.addEventListener("keydown", (e) => {
    const k = { ArrowLeft: () => (cam.yaw -= 0.1), ArrowRight: () => (cam.yaw += 0.1), ArrowUp: () => (cam.pitch -= 0.1), ArrowDown: () => (cam.pitch += 0.1), "+": () => (cam.zoom *= 1.1), "-": () => (cam.zoom /= 1.1) }[e.key];
    if (k) { e.preventDefault(); auto.on = false; k(); redraw(); }
  });
  const ro = new ResizeObserver(redraw); ro.observe(canvas);

  return {
    el: canvas,
    set(points, nextPlanes) {
      prev = data ? data.state : null;
      data = { ...points, ax: axes(points) };
      planes = nextPlanes; t = prev && !reducedMotion() ? 0 : 1;
      const counts = [0, 0, 0, 0]; points.state.forEach((s) => counts[s]++);
      canvas.setAttribute("aria-label", `3D scatter of ${points.id.length} identities by lifetime value, order count and country. ${counts[0]} unchanged, ${counts[3]} leave a segment, ${counts[2]} join a segment, ${counts[1]} change value. The table below lists the same identities.`);
      redraw();
    },
    setMode(m) { mode = m; redraw(); },
    setFilter(f) { filter = f; redraw(); },
    setFlat(v) { flat = v; redraw(); },
    select(id) { if (!data) return false; const i = data.id.indexOf(id); if (i < 0) return false; selected = i; redraw(); return true; },
    reset() { Object.assign(cam, { yaw: -0.7, pitch: 0.42, zoom: 1, panX: 0, panY: 0 }); flat = false; auto.on = !reducedMotion(); redraw(); },
    stop() { cancelAnimationFrame(raf); ro.disconnect(); auto.on = false; },
  };
}

/* ------------------------------------------------------------------ the page */
const SRC_KEY = "vs.rehearsal.source";
const recallSource = (liveOk) => { let v = null; try { v = sessionStorage.getItem(SRC_KEY); } catch { /* storage unavailable */ } return liveOk && v !== "demo" ? "live" : "demo"; };
const rememberSource = (v) => { try { sessionStorage.setItem(SRC_KEY, v); } catch { /* storage unavailable */ } };
export async function rehearsalView(ctx) {
  // Source of truth: the live Flagsmith environment document when the server is configured for it, else the demo fixture.
  const pub = await api("GET", "/api/rehearsal/catalog?source=demo");
  let source = recallSource(pub.liveConfigured);
  let catalog = pub;
  let loadError = null;
  if (source === "live") {
    try { catalog = await api("GET", "/api/rehearsal/catalog?source=live"); }
    catch (e) { loadError = e.message; source = "demo"; }
  }
  const root = h("div", { class: "pf" });
  const ids = Object.keys(catalog.demoProposals);
  let report = null, seq = 0, debounce = 0;

  // numeric thresholds a slider can move (any segment condition with a numeric comparison)
  const thresholds = [];
  const walk = (rules, seg) => { for (const r of rules) { for (const c of r.conditions) if (/THAN/.test(c.operator) && Number.isFinite(Number(c.value)) && c.property_) thresholds.push({ segment: seg, property: c.property_, operator: c.operator, value: Number(c.value) }); walk(r.rules, seg); } };
  catalog.environment.segments.forEach((s) => walk(s.conditions, s.name));
  const firstFeature = catalog.environment.features[0];
  const starter = { title: "My change", ops: firstFeature ? [{ op: "set_feature", feature: firstFeature.name, enabled: !firstFeature.enabled }] : [] };
  let proposal = ids.length ? catalog.demoProposals[ids[0]] : thresholds.length ? null : starter;

  const stats = h("div", { class: "pf-stats", role: "status", "aria-live": "polite" });
  const verdict = h("div", { class: "pf-verdict" });
  const plot = scatter3d((id) => void inspect(id));
  const side = h("aside", { class: "pf-side card", "aria-live": "polite" }, h("p", { class: "muted" }, "Click any point to see exactly why that identity changes."));
  const atlas = h("div"), causes = h("div"), features = h("div"), segments = h("div"), audit = h("div"), diff = h("div"), people = h("div");

  const picker = h("select", { id: "pf-proposal", "aria-label": "Proposed change" },
    ids.map((k) => h("option", { value: k }, catalog.demoProposals[k].title)),
    thresholds.length ? h("option", { value: "custom" }, "Custom threshold (slider)…") : null,
    h("option", { value: "editor" }, "Write a proposal (JSON)…"));
  const sourceSel = h("select", { id: "pf-source", "aria-label": "Environment source" },
    h("option", { value: "live", selected: source === "live", disabled: !pub.liveConfigured }, pub.liveConfigured ? "Live Flagsmith environment" : "Live Flagsmith (not configured)"),
    h("option", { value: "demo", selected: source === "demo" }, "Demo environment (synthetic)"));
  sourceSel.addEventListener("change", () => { rememberSource(sourceSel.value); ctx.navigate("#/rehearsal"); });
  const editorText = h("textarea", { id: "pf-json", rows: 8, class: "pf-json", spellcheck: "false", "aria-label": "Proposal JSON" });
  const editorErr = h("div", { class: "small", role: "alert" });
  const editorBtn = h("button", { class: "primary", onclick: () => {
    try { const p = JSON.parse(editorText.value); if (!p || !Array.isArray(p.ops)) throw new Error("the proposal needs an \"ops\" array"); editorErr.textContent = ""; proposal = p; void run(); }
    catch (e) { editorErr.textContent = `Not valid: ${e.message}`; }
  } }, "Rehearse this proposal");
  const editor = h("div", { class: "card pf-editor", hidden: true },
    h("label", { for: "pf-json" }, "Proposal — ops: set_condition, set_feature, set_segment_override, remove_segment_override, set_override_priority, set_multivariate, set_identity_override"),
    editorText, h("div", { class: "row" }, editorBtn, editorErr));
  const thSel = h("select", { id: "pf-threshold", "aria-label": "Threshold to change" }, thresholds.map((t, i) => h("option", { value: i }, `${t.segment}: ${t.property} ${t.operator.toLowerCase().replaceAll("_", " ")} ${t.value}`)));
  const slider = h("input", { type: "range", id: "pf-slider", min: 0, max: 10000, step: 50, "aria-label": "Proposed threshold value" });
  const sliderOut = h("output", { for: "pf-slider", class: "pf-out" });
  const custom = h("div", { class: "row pf-custom", hidden: true }, thSel, slider, sliderOut);
  const maxNovel = h("input", { type: "number", id: "pf-novel", min: 0, step: 1, placeholder: "off", class: "pf-num", "aria-label": "Maximum new flag-state pairs (blank = no limit)" });
  maxNovel.addEventListener("change", () => void run());
  const recordBtn = h("button", { class: "ghost", disabled: true, onclick: async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = "Recording…";
    try { const r = await api("POST", "/api/rehearsal/record", { source, proposal, maxBlast: Number(maxBlast.value) }); toast(`Recorded in the Decision Ledger: ${r.recommendation} · proposal ${r.proposalHash.slice(0, 10)}`); btn.textContent = "Recorded ✓"; }
    catch (x) { toast(`Not recorded: ${x.message}`); btn.textContent = "Record as evidence"; btn.disabled = false; }
  } }, "Record as evidence");
  const maxBlast = h("input", { type: "number", id: "pf-max", min: 0, max: 100, step: 1, value: 15, class: "pf-num", "aria-label": "CI blast-radius limit (%)" });

  const syncSlider = () => { const t = thresholds[Number(thSel.value)]; if (!t) return; slider.max = String(Math.max(2000, t.value * 4)); slider.value = String(t.value); sliderOut.textContent = `→ ${n(slider.value)}`; };
  const customProposal = () => { const t = thresholds[Number(thSel.value)]; return { title: `${t.segment}: ${t.property} ${t.value} → ${slider.value}`, ops: [{ op: "set_condition", segment: t.segment, property: t.property, operator: t.operator, value: Number(slider.value) }] }; };
  picker.addEventListener("change", () => {
    custom.hidden = picker.value !== "custom"; editor.hidden = picker.value !== "editor";
    if (picker.value === "editor") { editorText.value = JSON.stringify(proposal ?? starter, null, 2); editorText.focus(); return; }
    if (picker.value === "custom") { syncSlider(); proposal = customProposal(); } else proposal = catalog.demoProposals[picker.value];
    void run();
  });
  if (!proposal) { picker.value = "custom"; custom.hidden = false; syncSlider(); proposal = customProposal(); }
  else if (!ids.length && !thresholds.length) { picker.value = "editor"; editor.hidden = false; editorText.value = JSON.stringify(proposal, null, 2); }
  thSel.addEventListener("change", () => { syncSlider(); proposal = customProposal(); void run(); });
  slider.addEventListener("input", () => { sliderOut.textContent = `→ ${n(slider.value)}`; proposal = customProposal(); clearTimeout(debounce); debounce = setTimeout(run, 250); });
  maxBlast.addEventListener("change", () => void run());

  // view controls
  const modeBtns = [["diff", "Difference"], ["affected", "Affected only"], ["unchanged", "Unchanged only"]].map(([m, l]) => h("button", { class: "chipbtn", "aria-pressed": m === "diff" ? "true" : "false", onclick: (e) => { modeBtns.forEach((b) => b.setAttribute("aria-pressed", "false")); e.currentTarget.setAttribute("aria-pressed", "true"); plot.setMode(m); } }, l));
  const planSel = h("select", { "aria-label": "Filter by plan" }, h("option", { value: "" }, "All plans"));
  const countrySel = h("select", { "aria-label": "Filter by country" }, h("option", { value: "" }, "All countries"));
  const search = h("input", { type: "search", placeholder: "Find identity, e.g. synthetic-00007", "aria-label": "Find identity" });
  const applyFilter = () => { if (!report) return; const p = report.points; const pi = planSel.value === "" ? -1 : p.plans.indexOf(planSel.value), ci = countrySel.value === "" ? -1 : p.countries.indexOf(countrySel.value); plot.setFilter((i) => (pi < 0 || p.plan[i] === pi) && (ci < 0 || p.country[i] === ci)); };
  planSel.addEventListener("change", applyFilter); countrySel.addEventListener("change", applyFilter);
  search.addEventListener("keydown", (e) => { if (e.key === "Enter") { const id = search.value.trim(); if (plot.select(id)) void inspect(id); else toast("That identity is not in the evaluated sample."); } });
  const flatBtn = h("button", { class: "chipbtn", "aria-pressed": "false", onclick: (e) => { const on = e.currentTarget.getAttribute("aria-pressed") !== "true"; e.currentTarget.setAttribute("aria-pressed", String(on)); plot.setFlat(on); } }, "2D view");
  ctx.onLeave(() => plot.stop());

  const legend = h("div", { class: "pf-legend", "aria-label": "Legend" },
    h("span", {}, h("i", { class: "pf-k un" }), "Unchanged (dot)"), h("span", {}, h("i", { class: "pf-k lost" }), "Leaves a segment (red square)"),
    h("span", {}, h("i", { class: "pf-k gain" }), "Joins a segment (green triangle)"), h("span", {}, h("i", { class: "pf-k chg" }), "Value changes (amber diamond)"),
    h("span", {}, h("i", { class: "pf-k plane-b" }), "Current threshold"), h("span", {}, h("i", { class: "pf-k plane-p" }), "Proposed threshold"));

  let inspectSeq = 0;
  async function inspect(identifier) {
    const mine = ++inspectSeq; // a later click wins even if its response arrives first
    fill(side, h("p", { class: "muted" }, `Evaluating ${identifier}…`));
    try {
      const r = await api("POST", "/api/rehearsal/explain", { source, identifier, proposal });
      if (mine !== inspectSeq) return;
      const flagsAll = [...new Set([...Object.keys(r.before.flags), ...Object.keys(r.after?.flags ?? {})])];
      const sb = r.before.segments.map((s) => s.name), sa = (r.after?.segments ?? []).map((s) => s.name);
      const why = report?.changedIdentities.find((c) => c.identifier === identifier);
      fill(side, 
        h("h3", {}, identifier, " ", h("span", { class: "tag" }, "synthetic")),
        h("div", { class: "kv" }, Object.entries(r.identity.traits).flatMap(([k, v]) => [h("span", { class: "muted" }, k), h("span", {}, String(v))])),
        h("h4", {}, "Segments"),
        h("p", {}, ...[...new Set([...sb, ...sa])].map((s) => h("span", { class: `tag ${sb.includes(s) && !sa.includes(s) ? "pf-lost" : !sb.includes(s) ? "pf-gain" : ""}` }, `${!sb.includes(s) ? "+ " : !sa.includes(s) ? "− " : ""}${s}`)), sb.length + sa.length === 0 ? "none" : ""),
        h("h4", {}, "Evaluation ladder (current → proposed)"),
        ...flagsAll.map((f) => {
          const b = r.before.flags[f], a = r.after?.flags[f];
          const changed = a && (a.enabled !== b?.enabled || JSON.stringify(a.value) !== JSON.stringify(b?.value));
          return h("div", { class: `pf-ladder ${changed ? "chg" : ""}` },
            h("div", {}, h("code", {}, f), changed ? h("span", { class: "tag pf-lost" }, "changes") : null),
            h("div", { class: "small" }, `${b?.enabled ? "on" : "off"} · ${fmt(b?.value)} ← ${srcText(b?.source)}`),
            a ? h("div", { class: "small" }, `${a.enabled ? "on" : "off"} · ${fmt(a.value)} ← ${srcText(a.source)}`) : null);
        }),
        why ? h("div", { class: "banner" }, why.changes.map((c) => h("div", {}, h("b", {}, `${c.feature}: `), c.reason))) : h("p", { class: "muted" }, "This identity receives the same values under the proposal."),
        h("p", { class: "muted small" }, r.note));
    } catch (e) { if (mine !== inspectSeq) return; fill(side, h("div", { class: "banner bad", role: "alert" }, `Could not explain ${identifier}: ${e.message}`)); }
  }

  async function run() {
    const my = ++seq;
    // the evidence button must only ever record the proposal whose result is on screen
    recordBtn.disabled = true;
    if (!proposal || !(proposal.ops ?? []).length) { fill(stats, h("div", { class: "banner" }, "Write or pick a proposed change to see its impact.")); return; }
    stats.classList.add("pending");
    try {
      const r = await api("POST", "/api/rehearsal/rehearse", { source, proposal, maxBlast: Number(maxBlast.value), ...(maxNovel.value === "" ? {} : { maxNovelPairs: Number(maxNovel.value) }) });
      if (my !== seq) return;
      recordBtn.disabled = false; recordBtn.textContent = "Record as evidence"; // a newer edit superseded this rehearsal
      report = r;
      render(r);
    } catch (e) {
      if (my !== seq) return;
      fill(stats, h("div", { class: "banner bad", role: "alert" }, `Rehearsal failed: ${e.message}. No impact numbers are shown, because none were computed.`));
    } finally { if (my === seq) stats.classList.remove("pending"); }
  }

  function render(r) {
    const g = r.gate, topCause = Object.entries(r.causes).sort((a, b) => b[1] - a[1])[0];
    const high = r.audit.proposed.filter((f) => f.severity === "high").length;
    fill(stats, 
      stat("Identities evaluated", n(r.totals.evaluated), `${r.population.kind}, seed ${r.population.seed}`),
      stat("Users changing", n(r.totals.changed), `${n(r.totals.unchanged)} unchanged`, r.totals.changed ? "bad" : "ok"),
      stat("Blast radius", `${r.totals.blastRadiusPct}%`, `CI limit ${g.maxBlast}%`, r.totals.blastRadiusPct > g.maxBlast ? "bad" : "ok"),
      stat("Main cause", topCause && topCause[1] ? CAUSE_LABEL[topCause[0]] : "None", topCause && topCause[1] ? `${n(topCause[1])} flag decisions` : "no identity changes"),
      stat("New flag pairs", n(r.atlas.novelPairs.length), r.atlas.novelPairs.length ? `${n(r.atlas.identitiesOnNovelPairs)} identities exposed` : "no untested interactions", r.atlas.novelPairs.length ? "bad" : "ok"),
      stat("Targeting findings", String(r.audit.proposed.length), `${high} high · ${r.audit.introduced.length} new`, high ? "warn" : ""),
      stat("Recommendation", g.recommendation, g.pass ? "CI gate would pass" : "CI gate would fail", g.recommendation === "BLOCK" ? "bad" : g.recommendation === "REVIEW" ? "warn" : "ok"));
    fill(verdict, ...[h("strong", {}, r.proposal.title ?? "Proposal"), " — ", r.proposal.ops.join("; "),
      g.reasons.length ? h("div", { class: "small" }, g.reasons.join(" · ")) : null,
      h("div", { class: "muted small" }, `Evaluated with the Flagsmith engine from flagsmith-nodejs ${r.engine.version} · read-only rehearsal, nothing was written to Flagsmith · baseline ${r.environment.baselineHash.slice(0, 12)}`)].filter(Boolean));

    // threshold planes for lifetime_value conditions touched by this proposal
    const planes = [];
    for (const op of proposalOps()) if (op.op === "set_condition" && op.property === "lifetime_value") {
      const base = thresholds.find((t) => t.segment === op.segment && t.property === op.property);
      if (base) planes.push({ kind: "baseline", value: base.value, label: `${op.segment} ${base.value}` });
      planes.push({ kind: "proposed", value: Number(op.value), label: `${op.segment} ${op.value}` });
    }
    plot.set(r.points, planes);
    fill(planSel, h("option", { value: "" }, "All plans"), ...r.points.plans.map((p) => h("option", { value: p }, p)));
    fill(countrySel, h("option", { value: "" }, "All countries"), ...r.points.countries.map((p) => h("option", { value: p }, p)));
    applyFilter();

    const A = r.atlas;
    const stateTxt = (x) => `${x.feature} = ${x.state === "off" ? "off" : x.state.slice(3)}`;
    fill(atlas, 
      h("h3", {}, "Combination atlas — interaction risk"),
      h("p", { class: "muted small" }, `Every distinct combination of flag values the evaluated population receives: ${n(A.baseline.combinations)} today, ${n(A.proposed.combinations)} after the change (${n(A.baseline.pairs)} → ${n(A.proposed.pairs)} co-occurring flag-state pairs). Pair-only failures can only reach users through a pair that is served together, so a pair nobody has ever been served is untested territory.`),
      A.novelPairs.length
        ? h("div", { class: "banner bad" }, `${n(A.novelPairs.length)} flag-state pair(s) never served before will reach ${n(A.identitiesOnNovelPairs)} identities.`)
        : h("div", { class: "banner" }, "No new flag-state pairs: every pair this change serves is already being served to someone today."),
      table(["New pair", { label: "Identities", num: true }, "Examples"], A.novelPairs.slice(0, 15).map((p) => h("tr", {},
        h("td", {}, h("code", {}, stateTxt(p.a)), " + ", h("code", {}, stateTxt(p.b))), h("td", { class: "num" }, n(p.identities)),
        h("td", {}, p.sample.slice(0, 3).map((id) => h("button", { class: "ghost small", onclick: () => { plot.select(id); void inspect(id); } }, id))))), { empty: "None." }),
      A.vanishedCombinations.length ? h("p", { class: "muted small" }, `${n(A.vanishedCombinations.length)} combination(s) will no longer be served to anyone.`) : null);
    const totalC = Object.values(r.causes).reduce((a, b) => a + b, 0) || 1;
    fill(causes, h("h3", {}, "Why identities change"), ...Object.entries(r.causes).filter(([, v]) => v > 0).map(([k, v]) =>
      h("div", { class: "pf-bar" }, h("span", {}, CAUSE_LABEL[k]), h("span", { class: "pf-track" }, (() => { const el = h("span", { class: "pf-fill" }); el.style.width = `${(v / totalC * 100).toFixed(1)}%`; return el; })()), h("span", { class: "num" }, n(v)))),
      r.totals.flagValueChanges === 0 ? h("p", { class: "muted" }, "No flag decision changes for any evaluated identity.") : null);
    fill(features, h("h3", {}, "Flags affected"), table(["Flag", { label: "Identities", num: true }, { label: "on → off", num: true }, { label: "off → on", num: true }, { label: "value", num: true }],
      Object.entries(r.byFeature).map(([f, x]) => h("tr", {}, h("td", {}, h("code", {}, f)), h("td", { class: "num" }, n(x.changed)), h("td", { class: "num" }, n(x.enabledToDisabled)), h("td", { class: "num" }, n(x.disabledToEnabled)), h("td", { class: "num" }, n(x.valueChanged)))), { empty: "No flag changes." }));
    fill(segments, h("h3", {}, "Segment membership"), table(["Segment", { label: "Now", num: true }, { label: "Proposed", num: true }, { label: "Gain", num: true }, { label: "Lose", num: true }],
      Object.entries(r.bySegment).map(([s, x]) => h("tr", {}, h("td", {}, s), h("td", { class: "num" }, n(x.before)), h("td", { class: "num" }, n(x.after)), h("td", { class: "num" }, x.gained ? `+${n(x.gained)}` : "0"), h("td", { class: "num" }, x.lost ? `−${n(x.lost)}` : "0")))),
      r.totals.lostSegment > r.totals.changed ? h("p", { class: "muted small" }, `${n(r.totals.lostSegment)} identities leave a segment, but only those whose served values differ count toward the blast radius; the rest are still served identical values by a higher-priority override.`) : null);
    fill(audit, h("h3", {}, "Targeting audit (proposed configuration)"), table(["Severity", "Finding", "Evidence", "Suggestion"],
      r.audit.proposed.map((f) => h("tr", {}, h("td", {}, chip(f.severity === "high" ? "bad" : f.severity === "medium" ? "warn" : "info", f.severity)), h("td", {}, f.title, r.audit.introduced.some((x) => x.key === f.key) ? h("span", { class: "tag pf-lost" }, "new") : null, h("div", { class: "muted small" }, f.reason)), h("td", {}, h("span", { class: "tag" }, f.basis === "sample" ? "sample-based" : "definitive")), h("td", { class: "small" }, f.suggestion))), { empty: "No targeting findings." }),
      h("p", { class: "muted small" }, "Sample-based findings describe the evaluated sample only; they are not a proof about every possible identity."));
    fill(diff, h("h3", {}, "Configuration diff"), h("pre", { class: "pre" }, JSON.stringify(proposal.ops, null, 2)));
    fill(people, h("h3", {}, `Affected identities (${n(r.totals.changed)}${r.changedIdentities.length < r.totals.changed ? `, first ${n(r.changedIdentities.length)} listed` : ""})`),
      table(["Identity", { label: "LTV ₹", num: true }, { label: "Orders", num: true }, "Flag", "Current → proposed", "Reason"],
        r.changedIdentities.slice(0, 120).flatMap((c) => c.changes.map((ch, j) => h("tr", {},
          h("td", {}, j === 0 ? h("button", { class: "ghost small", onclick: () => { plot.select(c.identifier); void inspect(c.identifier); } }, c.identifier) : ""),
          h("td", { class: "num" }, j === 0 ? n(c.traits.lifetime_value) : ""), h("td", { class: "num" }, j === 0 ? String(c.traits.order_count) : ""),
          h("td", {}, h("code", {}, ch.feature)), h("td", {}, `${fmt(ch.before.value)} → ${fmt(ch.after.value)}`), h("td", { class: "small" }, ch.reason)))), { empty: "Nobody's flag values change." }));
  }
  const proposalOps = () => proposal.ops ?? [];
  const stat = (label, value, sub, tone = "") => h("div", { class: `pf-stat ${tone}` }, h("div", { class: "muted small" }, label), h("div", { class: "pf-big" }, value), h("div", { class: "muted small" }, sub));

  fill(root,
    h("div", { class: "topbar" },
      h("div", {}, h("h1", {}, "Rehearsal"), h("p", { class: "muted sub" }, "You are about to change a flag. Here are the people who will be affected, and why — rehearsed against the real Flagsmith evaluation engine before anything ships.")),
      h("div", { class: "ctl" }, h("label", { for: "pf-source", class: "muted small" }, "Environment"), sourceSel, h("label", { for: "pf-proposal", class: "muted small" }, "Proposed change"), picker, h("label", { for: "pf-max", class: "muted small" }, "CI limit %"), maxBlast, h("label", { for: "pf-novel", class: "muted small" }, "Max new pairs"), maxNovel, recordBtn)),
    custom, editor,
    loadError ? h("div", { class: "banner bad", role: "alert" }, `Could not read the live Flagsmith environment (${loadError}). Showing the demo environment instead — switch back once Flagsmith is reachable.`) : null,
    h("div", { class: `banner ${source === "demo" ? "" : "ok"}` }, `Environment: ${catalog.label}. Identities are deterministic synthetic test users, not customers.${pub.liveConfigured ? "" : " Live mode is off (set FLAGSMITH_URL and FLAGSMITH_SERVER_KEY on the server, or use the CLI with --live)."}`),
    stats, verdict,
    h("div", { class: "pf-main" },
      h("div", { class: "pf-plot card" },
        h("div", { class: "row pf-tools" }, ...modeBtns, flatBtn, planSel, countrySel, search, h("button", { class: "ghost", onclick: () => plot.reset() }, "Reset view")),
        plot.el, legend,
        h("p", { class: "muted small" }, "Drag to rotate · shift-drag to pan · scroll to zoom · arrow keys rotate · click a point to inspect it.")),
      side),
    h("div", { class: "grid pf-grid" }, h("div", { class: "card" }, causes), h("div", { class: "card" }, features), h("div", { class: "card" }, segments), h("div", { class: "card" }, diff)),
    h("div", { class: "card" }, atlas),
    h("div", { class: "card" }, audit),
    h("div", { class: "card" }, people));
  await run();
  return root;
}
