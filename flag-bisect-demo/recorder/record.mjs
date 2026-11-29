/**
 * Records a draft demo video of one real Flag Bisect run, with captions, and edits it down to under three minutes.
 *
 * It drives two real UIs in a headless browser: the Flag Bisect Incident Room (as alice, then as bob) and Flagsmith's own
 * web UI. Nothing is faked. The command output, the curl results and the flag states shown on cards are read live from
 * the running stack. The long wait while the probes run is sped up in the edit and labelled "TIME-LAPSE" on screen.
 *
 * Needs the demo stack running and the incident not yet approved:
 *   docker compose --profile demo up --build -d
 *   cd variantshield && node ../flag-bisect-demo/recorder/record.mjs
 * Needs Playwright with Chromium (`npx playwright install chromium`) and ffmpeg on the PATH.
 * Writes `demo-draft.mp4`, the raw recording and the timeline (`demo-marks.json`) to `$OUT` (default: ./demo-out). There is no voice:
 * the captions carry it. If the edit fails, redo only the edit with `node ../flag-bisect-demo/recorder/record.mjs --edit`.
 */
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require("playwright");

const BISECT = process.env.BISECT_URL ?? "http://localhost:8787";
const FLAGSMITH = process.env.FLAGSMITH_URL ?? "http://localhost:8000";
const SHOP = process.env.SHOP_URL ?? "http://localhost:8080";
const ALICE = process.env.ALICE_TOKEN ?? "flag-bisect-demo-alice-token";   // local demo values from compose.yaml
const BOB = process.env.BOB_TOKEN ?? "flag-bisect-demo-bob-token";
const FLAGSMITH_PASSWORD = "Demo-only-Passw0rd!2026";                       // for a throwaway local Flagsmith
const OUT = resolve(process.env.OUT ?? "demo-out");
const ENV_KEY = process.env.FLAGSMITH_ENVIRONMENT_KEY ?? "";
const GIFT_SHOPPER = process.env.GIFT_SHOPPER ?? "shopper-5", PLAIN_SHOPPER = process.env.PLAIN_SHOPPER ?? "shopper-1";
const W = 1280, H = 720;

mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)}  ${m}`);

/* ---------------------------------------------------------------------------------------------- live reads */
const api = async (path, token = ALICE) => (await fetch(BISECT + path, { headers: { authorization: `Bearer ${token}` } })).json();
const incident = async () => ((await api("/api/incidents?source=real")).incidents ?? [])[0] ?? null;
async function waitForState(states, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { const i = await incident(); if (i && states.includes(i.state)) return i; await sleep(2000); }
  throw new Error(`timed out waiting for ${label ?? states.join("/")}`);
}
const shop = async (identity) => {
  try {
    const res = await fetch(`${SHOP}/checkout`, { method: "POST", body: JSON.stringify({ identity }) });
    return `HTTP ${res.status}  ${(await res.text()).slice(0, 70)}`;
  } catch (e) { return `error: ${e.message}`; }
};
const COMPOSE_DIR = process.env.COMPOSE_DIR ?? resolve(process.cwd(), "..");   // the repository root, where compose.yaml is
const dockerPs = () => spawnSync("docker", ["compose", "--profile", "demo", "ps", "-a", "--format", "table {{.Service}}\t{{.Status}}"], { encoding: "utf8", cwd: COMPOSE_DIR }).stdout.trim() || "(run the recorder from the variantshield folder, or set COMPOSE_DIR)";

/* ---------------------------------------------------------------------------------------------- on-screen helpers */
// The dashboard sends a strict Content-Security-Policy, which blocks inline <style> elements and style attributes. Styling through
// the DOM API (element.style.x = ...) is allowed, so captions and the badge use that. Full-screen cards are shown on about:blank,
// which has no policy, so they can use a <style> element.
const CAP = `
  (() => {
    if (document.getElementById("__cap")) return;
    const font = "Inter, system-ui, sans-serif";
    const make = (id, css) => { const d = document.createElement("div"); d.id = id; Object.assign(d.style, css); document.body.appendChild(d); };
    make("__cap", { position: "fixed", left: "0", right: "0", bottom: "0", padding: "14px 28px", background: "rgba(15,23,42,.94)", color: "#fff", font: "600 22px/1.35 " + font, zIndex: "2147483647", display: "none" });
    make("__tag", { position: "fixed", top: "14px", right: "14px", padding: "6px 14px", borderRadius: "999px", background: "#f59e0b", color: "#111", font: "700 18px " + font, zIndex: "2147483647", display: "none" });
    make("__card", { position: "fixed", top: "0", left: "0", right: "0", bottom: "0", background: "#0f172a", color: "#e2e8f0", zIndex: "2147483646", display: "none", padding: "56px 72px", font: "500 26px/1.5 " + font, boxSizing: "border-box", overflow: "hidden" });
    const style = document.createElement("style");
    style.textContent = "#__card h1{font-size:46px;margin:0 0 18px;color:#fff}#__card pre{background:#020617;border-radius:10px;padding:18px 22px;font:500 20px/1.5 ui-monospace,Menlo,monospace;color:#a7f3d0;white-space:pre-wrap;margin:14px 0}#__card .sub{color:#94a3b8;font-size:20px}";
    document.head.appendChild(style);
  })();`;
async function ui(page) { await page.evaluate(CAP); }
async function caption(page, text) { await ui(page); await page.evaluate((t) => { const c = document.getElementById("__cap"); c.textContent = t; c.style.display = t ? "block" : "none"; }, text); }
async function tag(page, text) { await ui(page); await page.evaluate((t) => { const c = document.getElementById("__tag"); c.textContent = t; c.style.display = t ? "block" : "none"; }, text); }
async function card(page, html) { if (html) await page.goto("about:blank"); await ui(page); await page.evaluate((h) => { const c = document.getElementById("__card"); c.innerHTML = h; c.style.display = h ? "block" : "none"; }, html); }
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

/* ---------------------------------------------------------------------------------------------- Flagsmith sign-in */
// Done in the recorded page itself (a saved session does not carry over), and cut from the edit with `speed(0)`.
async function flagsmithSignIn(page) {
  const link = spawnSync("sh", ["-c", "docker compose --profile demo logs --no-color flagsmith 2>&1 | grep -o 'http://localhost:8000/password-reset/confirm/[^ ]*' | head -1"], { encoding: "utf8", cwd: COMPOSE_DIR }).stdout.trim();
  if (link) {
    await page.goto(link, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(5000);
    await page.locator("#password1").fill(FLAGSMITH_PASSWORD); await page.locator("#password2").fill(FLAGSMITH_PASSWORD);
    await page.getByRole("button", { name: "Set password" }).click(); await page.waitForTimeout(5000);
  }
  await page.goto(`${FLAGSMITH}/login`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(4000);
  await page.locator("#email").fill("admin@example.com"); await page.locator("#password").fill(FLAGSMITH_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click(); await page.waitForTimeout(6000);
}

/* ---------------------------------------------------------------------------------------------- main */
async function main() {
  if (!ENV_KEY) throw new Error("Set FLAGSMITH_ENVIRONMENT_KEY (the 22-character client-side key printed by the flagsmith-keys job).");
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const marks = [];
  // `speed(f)` sets the playback speed of the edited video from this moment on. "auto" picks the factor that fits the time limit.
  const speed = (f) => marks.push({ t: (Date.now() - t0) / 1000, speed: f });
  const hold = (s) => page.waitForTimeout(s * 1000);
  // Everything until the next speed mark is cut from the edit (speed 0): signing in to Flagsmith and waiting for the incident.
  speed(0);
  log("signing in to Flagsmith (cut from the video)");
  await flagsmithSignIn(page);
  log("waiting for the incident to open (the Sentinel needs two full minutes of bad traffic)");
  await waitForState(["AWAITING_APPROVAL"], 12 * 60_000, "the incident to open");
  speed(1);
  const featuresUrl = `${FLAGSMITH}/project/1/environment/${ENV_KEY}/features`;

  // 1. Title and the problem
  await page.goto("about:blank"); await ui(page);
  await card(page, `<h1>Flag Bisect</h1><p>Six flags changed and checkout broke.<br>Which one did it?</p><p class="sub">A dashboard and integration for self-hosted Flagsmith. Toggle Wars, Track 03.<br>The load is simulated. The bug, the flags, the canary and the restore are real.</p>`);
  await hold(6);

  // 2. One command
  await card(page, `<h1>One command</h1><pre>$ docker compose --profile demo up --build</pre><p class="sub">Output of <code>docker compose ps</code>, read live from this run:</p><pre>${esc(dockerPs())}</pre>`);
  await hold(8);

  // 3. The bug is real
  const bad = await shop(GIFT_SHOPPER), good = await shop(PLAIN_SHOPPER);
  await card(page, `<h1>The bug is real code</h1><p>A small sample shop. Its new tax code, behind the flag <b>new_tax_engine</b>, throws for baskets with a gift card.</p><pre>$ curl -X POST localhost:8080/checkout -d '{"identity":"${GIFT_SHOPPER}"}'   (gift card)
${esc(bad)}

$ curl -X POST localhost:8080/checkout -d '{"identity":"${PLAIN_SHOPPER}"}'  (no gift card)
${esc(good)}</pre><p class="sub">Real output, read live just now.</p>`);
  await hold(9);

  // 4. Flagsmith: six flags just changed
  await card(page, "");
  await page.goto(featuresUrl, { waitUntil: "domcontentloaded" }); speed(4); await page.waitForTimeout(6000); speed(1);
  await caption(page, "In Flagsmith itself: six flags were just changed. Which one broke checkout?");
  await hold(6);

  // 5. The Incident Room
  await page.goto(BISECT, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Your personal token").fill(ALICE);
  await caption(page, "Flag Bisect. Alice signs in with her own token. The server knows who she is from it.");
  await hold(3);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Approve the envelope" }).waitFor({ timeout: 30_000 });
  await caption(page, "Failures jumped from about 1% to about 9% right after the six changes. Six suspects. Nothing has changed in Flagsmith yet.");
  await hold(7);

  // 6. Gate 1
  const confirm = await page.locator("#env-confirm").getAttribute("placeholder");
  await caption(page, "Gate 1. A person approves what Flag Bisect may touch: which flags, how big a canary, how many rounds.");
  await page.locator("#env-confirm").fill(confirm);
  await page.locator("#env-canary").fill("10");   // the documented demo uses a 10% canary: a smaller one decides more slowly
  await page.locator("#env-reason").fill("10% canary is acceptable");
  await hold(5);
  await page.getByRole("button", { name: "Approve and start probing" }).click();
  await page.locator(".probe").first().waitFor({ timeout: 60_000 });
  await caption(page, "Each probe reverts a few of the changes for a small canary of shoppers only. Everyone else keeps today's flags.");
  await hold(6);

  // 7. Flagsmith shows the canary segment (real time)
  await page.goto(`${FLAGSMITH}/project/1/segments`, { waitUntil: "domcontentloaded" }); speed(4); await page.waitForTimeout(6000); speed(1);
  await caption(page, "In Flagsmith: the canary is a real percentage-split segment, with segment overrides. Flagsmith decides who is in it.");
  await hold(7);

  // 8. Probing, time-lapse
  await page.goto(BISECT, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Incident Room" }).waitFor();
  await tag(page, "TIME-LAPSE");
  await caption(page, "Probing. Real time: about five minutes. Sped up here.");
  speed("auto");
  await waitForState(["IDENTIFIED"], 20 * 60_000, "the culprit to be identified");
  await page.getByRole("heading", { name: "Propose the remediation" }).waitFor({ timeout: 60_000 });
  speed(1);
  await tag(page, "");
  await caption(page, "The culprit is named: new_tax_engine. Confirmed by a probe that reverts only that flag.");
  await hold(7);

  // 9. Gate 2: alice proposes, tries to approve herself, is refused
  await page.locator("#rem-reason").fill("Restore new_tax_engine to off for everyone");
  await caption(page, "Gate 2. Restoring the flag for everyone needs a second person. Alice proposes it.");
  await hold(3);
  await page.getByRole("button", { name: "Propose remediation" }).click();
  await page.getByRole("heading", { name: "Second-person approval" }).waitFor();
  const confirm2 = await page.locator("#rem-confirm").getAttribute("placeholder");
  await page.locator("#rem-confirm").fill(confirm2);
  await page.locator("#rem-approve-reason").fill("approving my own proposal");
  await caption(page, "Alice tries to approve her own proposal...");
  await hold(3);
  await page.getByRole("button", { name: "Approve and apply" }).click();
  await page.getByRole("alert").filter({ hasText: "self_approval_forbidden" }).waitFor();
  await caption(page, "...refused: self_approval_forbidden. The server takes the person from the token, not from a name in the request.");
  await hold(7);

  // 10. Bob
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Your personal token").fill(BOB);
  await caption(page, "Bob signs in with his own token.");
  await hold(3);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Second-person approval" }).waitFor({ timeout: 30_000 });
  const confirm3 = await page.locator("#rem-confirm").getAttribute("placeholder");
  await page.locator("#rem-confirm").fill(confirm3);
  await page.locator("#rem-approve-reason").fill("Reviewed the confirmation probe");
  await hold(3);
  await page.getByRole("button", { name: "Approve and apply" }).click();
  await caption(page, "Bob approves. Flag Bisect restores new_tax_engine in Flagsmith, reads it back, and removes the canary.");
  await hold(6);

  // 11. Resolved
  await tag(page, "TIME-LAPSE");
  await caption(page, "Waiting for the failure rate to settle after the fix. Sped up.");
  speed(10);
  await waitForState(["RESOLVED"], 10 * 60_000, "the incident to resolve");
  speed(1);
  await tag(page, "");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".hero .chip", { hasText: "RESOLVED" }).waitFor({ timeout: 30_000 });
  await caption(page, "Resolved. The failure rate is back near its baseline. The other five changes stayed live.");
  await hold(7);
  await page.goto(featuresUrl, { waitUntil: "domcontentloaded" }); speed(4); await page.waitForTimeout(6000); speed(1);
  await caption(page, "Flagsmith is the source of truth: only new_tax_engine is off. The other five changes are still on.");
  await hold(7);
  await page.goto(`${FLAGSMITH}/project/1/segments`, { waitUntil: "domcontentloaded" }); speed(4); await page.waitForTimeout(5000); speed(1);
  await caption(page, "And the canary segment is gone. Nothing was left behind.");
  await hold(5);
  const fixed = await shop(GIFT_SHOPPER);
  await caption(page, ""); await card(page, `<h1>The same request, after the fix</h1><pre>$ curl -X POST localhost:8080/checkout -d '{"identity":"${GIFT_SHOPPER}"}'
${esc(fixed)}</pre><p class="sub">Real output, read live just now.</p>`);
  await hold(6);

  // 12. Close
  await card(page, `<h1>Use it on your own Flagsmith</h1><p>1. Build the sidecar.<br>2. Give it your Flagsmith URL, the environment key, a Master API key, and one token per approver.<br>3. Have your servers report each request's outcome and the flags it was served.</p><p class="sub">github.com/victrvondoom/rollout-guard &middot; BSD-3-Clause &middot; SETUP.md has the commands.<br>Simulated load, real failures. Not run on production traffic.</p>`);
  await hold(8);
  const total = (Date.now() - t0) / 1000;
  const video = await page.video().path();
  await ctx.close();
  await browser.close();
  const raw = resolve(OUT, "demo-raw.webm");
  if (existsSync(raw)) rmSync(raw);
  renameSync(video, raw);
  // Save the timeline first, so a failed edit can be redone with `--edit` without recording again.
  writeFileSync(resolve(OUT, "demo-marks.json"), JSON.stringify({ total, marks }, null, 1));
  edit();
}

/* ---------------------------------------------------------------------------------------------- edit */
/** Cuts the raw recording into three parts, speeds up the probing wait, and joins them. Each part is encoded on its own
 *  (a single trim-and-concat filter over a long video buffers the whole video in memory and can be killed). */
function edit() {
  const { total, marks } = JSON.parse(readFileSync(resolve(OUT, "demo-marks.json"), "utf8"));
  const raw = resolve(OUT, "demo-raw.webm");
  const TARGET = 172;                                           // seconds, under the 3 minute limit
  // Turn the speed marks into segments: [a, b) played at factor f.
  const segs = [];
  let at = 0, current = 1;
  for (const m of marks.filter((x) => x.speed !== undefined).sort((x, y) => x.t - y.t)) { if (m.t > at) segs.push({ a: at, b: m.t, f: current }); at = Math.max(at, m.t); current = m.speed; }
  segs.push({ a: at, b: total, f: current });
  const fixed = segs.filter((s) => s.f !== "auto" && s.f !== 0).reduce((sum, s) => sum + (s.b - s.a) / s.f, 0);
  const autoLen = segs.filter((s) => s.f === "auto").reduce((sum, s) => sum + (s.b - s.a), 0);
  const factor = autoLen > 0 ? Math.max(1, Math.ceil(autoLen / Math.max(8, TARGET - fixed))) : 1;
  const parts = segs.map((s) => ({ ...s, f: s.f === "auto" ? factor : s.f })).filter((s) => s.f !== 0 && s.b - s.a > 0.2);
  const files = parts.map((p, i) => {
    const out = resolve(OUT, `part-${i}.mp4`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", p.a.toFixed(2), "-to", p.b.toFixed(2), "-i", raw, "-vf", `setpts=PTS/${p.f}`, "-r", "30", "-an", "-c:v", "libx264", "-preset", "veryfast", "-threads", "2", "-pix_fmt", "yuv420p", "-crf", "23", out]);
    return out;
  });
  const list = resolve(OUT, "parts.txt");
  writeFileSync(list, files.map((f) => `file '${f}'`).join("\n"));
  const draft = resolve(OUT, "demo-draft.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", draft]);
  const length = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", draft], { encoding: "utf8" }));
  log(`raw ${total.toFixed(0)} s in ${parts.length} parts; probing sped up x${factor}; draft is ${length.toFixed(1)} s`);
  if (length >= 180) log("WARNING: the draft is not under 3 minutes. Shorten the holds or raise the speed-up.");
  log(`wrote ${draft}`);
}

if (process.argv.includes("--edit")) edit(); else main().catch((e) => { console.error(e); process.exit(1); });
