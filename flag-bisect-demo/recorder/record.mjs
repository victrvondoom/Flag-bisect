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
 * Writes `demo-draft.mp4` and `demo-draft.webm` to `$OUT` (default: ./demo-out). There is no voice: the captions carry it.
 */
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, existsSync, renameSync, rmSync } from "node:fs";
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
const dockerPs = () => spawnSync("docker", ["compose", "--profile", "demo", "ps", "-a", "--format", "table {{.Service}}\t{{.Status}}"], { encoding: "utf8" }).stdout.trim();

/* ---------------------------------------------------------------------------------------------- on-screen helpers */
const CAP = `
  (() => {
    if (document.getElementById("__cap")) return;
    const style = document.createElement("style");
    style.textContent = "#__cap{position:fixed;left:0;right:0;bottom:0;padding:14px 28px;background:rgba(15,23,42,.94);color:#fff;font:600 22px/1.35 Inter,system-ui,sans-serif;z-index:2147483647}#__tag{position:fixed;top:14px;right:14px;padding:6px 14px;border-radius:999px;background:#f59e0b;color:#111;font:700 18px Inter,system-ui,sans-serif;z-index:2147483647;display:none}#__card{position:fixed;inset:0;background:#0f172a;color:#e2e8f0;z-index:2147483646;display:none;padding:56px 72px;font:500 26px/1.5 Inter,system-ui,sans-serif}#__card h1{font-size:46px;margin:0 0 18px;color:#fff}#__card pre{background:#020617;border-radius:10px;padding:18px 22px;font:500 20px/1.5 ui-monospace,Menlo,monospace;color:#a7f3d0;white-space:pre-wrap;margin:14px 0}#__card .sub{color:#94a3b8;font-size:20px}";
    document.head.appendChild(style);
    for (const [id] of [["__cap"], ["__tag"], ["__card"]]) { const d = document.createElement("div"); d.id = id; document.body.appendChild(d); }
    document.getElementById("__cap").style.display = "none";
  })();`;
async function ui(page) { await page.evaluate(CAP); }
async function caption(page, text) { await ui(page); await page.evaluate((t) => { const c = document.getElementById("__cap"); c.textContent = t; c.style.display = t ? "block" : "none"; }, text); }
async function tag(page, text) { await ui(page); await page.evaluate((t) => { const c = document.getElementById("__tag"); c.textContent = t; c.style.display = t ? "block" : "none"; }, text); }
async function card(page, html) { await ui(page); await page.evaluate((h) => { const c = document.getElementById("__card"); c.innerHTML = h; c.style.display = h ? "block" : "none"; }, html); }
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

/* ---------------------------------------------------------------------------------------------- Flagsmith sign-in (off camera) */
async function flagsmithSession(browser) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const page = await ctx.newPage();
  const link = spawnSync("sh", ["-c", "docker compose --profile demo logs --no-color flagsmith 2>&1 | grep -o 'http://localhost:8000/password-reset/confirm/[^ ]*' | head -1"], { encoding: "utf8" }).stdout.trim();
  if (link) {
    await page.goto(link, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(5000);
    await page.locator("#password1").fill(FLAGSMITH_PASSWORD); await page.locator("#password2").fill(FLAGSMITH_PASSWORD);
    await page.getByRole("button", { name: "Set password" }).click(); await page.waitForTimeout(5000);
  }
  await page.goto(`${FLAGSMITH}/login`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(4000);
  await page.locator("#email").fill("admin@example.com"); await page.locator("#password").fill(FLAGSMITH_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click(); await page.waitForTimeout(6000);
  const state = await ctx.storageState();
  await ctx.close();
  return state;
}

/* ---------------------------------------------------------------------------------------------- main */
async function main() {
  if (!ENV_KEY) throw new Error("Set FLAGSMITH_ENVIRONMENT_KEY (the 22-character client-side key printed by the flagsmith-keys job).");
  const browser = await chromium.launch();
  log("signing in to Flagsmith off camera");
  const storageState = await flagsmithSession(browser);
  log("waiting for the incident to open (the Sentinel needs two full minutes of bad traffic)");
  await waitForState(["AWAITING_APPROVAL"], 12 * 60_000, "the incident to open");

  const ctx = await browser.newContext({ viewport: { width: W, height: H }, storageState, recordVideo: { dir: OUT, size: { width: W, height: H } } });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const marks = [];
  const mark = (label, speed) => marks.push({ t: (Date.now() - t0) / 1000, label, speed });
  const hold = (s) => page.waitForTimeout(s * 1000);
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
  await page.goto(featuresUrl, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(6000);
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
  await page.locator("#env-reason").fill("10% canary is acceptable");
  await hold(5);
  await page.getByRole("button", { name: "Approve and start probing" }).click();
  await page.locator(".probe").first().waitFor({ timeout: 60_000 });
  await caption(page, "Each probe reverts a few of the changes for a small canary of shoppers only. Everyone else keeps today's flags.");
  await hold(6);

  // 7. Flagsmith shows the canary segment (real time)
  await page.goto(`${FLAGSMITH}/project/1/segments`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(6000);
  await caption(page, "In Flagsmith: the canary is a real percentage-split segment, with segment overrides. Flagsmith decides who is in it.");
  await hold(7);

  // 8. Probing, time-lapse
  await page.goto(BISECT, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "Incident Room" }).waitFor();
  await tag(page, "TIME-LAPSE");
  await caption(page, "Probing. Real time: about five minutes. Sped up here.");
  mark("probing", "fast");
  await waitForState(["IDENTIFIED"], 20 * 60_000, "the culprit to be identified");
  await page.getByRole("heading", { name: "Propose the remediation" }).waitFor({ timeout: 60_000 });
  mark("probing-end");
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
  await waitForState(["RESOLVED"], 10 * 60_000, "the incident to resolve");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".hero .chip", { hasText: "RESOLVED" }).waitFor({ timeout: 30_000 });
  await caption(page, "Resolved. The failure rate is back near its baseline. The other five changes stayed live.");
  await hold(7);
  await page.goto(featuresUrl, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(6000);
  await caption(page, "Flagsmith is the source of truth: only new_tax_engine is off. The other five changes are still on.");
  await hold(7);
  await page.goto(`${FLAGSMITH}/project/1/segments`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(5000);
  await caption(page, "And the canary segment is gone. Nothing was left behind.");
  await hold(5);
  const fixed = await shop(GIFT_SHOPPER);
  await caption(page, ""); await card(page, `<h1>The same request, after the fix</h1><pre>$ curl -X POST localhost:8080/checkout -d '{"identity":"${GIFT_SHOPPER}"}'
${esc(fixed)}</pre><p class="sub">Real output, read live just now.</p>`);
  await hold(6);

  // 12. Close
  await card(page, `<h1>Use it on your own Flagsmith</h1><p>1. Build the sidecar.<br>2. Give it your Flagsmith URL, the environment key, a Master API key, and one token per approver.<br>3. Have your servers report each request's outcome and the flags it was served.</p><p class="sub">github.com/victrvondoom/rollout-guard &middot; BSD-3-Clause &middot; SETUP.md has the commands.<br>Simulated load, real failures. Not run on production traffic.</p>`);
  await hold(8);
  mark("end");
  const total = (Date.now() - t0) / 1000;
  const video = await page.video().path();
  await ctx.close();
  await browser.close();

  /* ------------------------------------------------------------------------------------------ edit */
  const raw = resolve(OUT, "demo-raw.webm");
  if (existsSync(raw)) rmSync(raw);
  renameSync(video, raw);
  const fast = marks.find((m) => m.label === "probing"), fastEnd = marks.find((m) => m.label === "probing-end");
  const fastLen = fastEnd.t - fast.t, normalLen = total - fastLen;
  const TARGET = 172;                                           // seconds, under the 3 minute limit
  const factor = Math.max(1, Math.ceil(fastLen / Math.max(8, TARGET - normalLen)));
  const parts = [{ a: 0, b: fast.t, f: 1 }, { a: fast.t, b: fastEnd.t, f: factor }, { a: fastEnd.t, b: total, f: 1 }];
  const filter = parts.map((p, i) => `[0:v]trim=start=${p.a.toFixed(2)}:end=${p.b.toFixed(2)},setpts=(PTS-STARTPTS)/${p.f}[v${i}]`).join(";") + `;${parts.map((_, i) => `[v${i}]`).join("")}concat=n=${parts.length}:v=1:a=0[out]`;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-filter_complex", filter, "-map", "[out]", "-r", "30", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", resolve(OUT, "demo-draft.mp4")]);
  const length = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", resolve(OUT, "demo-draft.mp4")], { encoding: "utf8" }));
  log(`raw ${total.toFixed(0)} s; time-lapse x${factor} on ${fastLen.toFixed(0)} s; draft is ${length.toFixed(1)} s`);
  if (length >= 180) log("WARNING: the draft is not under 3 minutes. Shorten the holds or raise the speed-up.");
  log(`wrote ${resolve(OUT, "demo-draft.mp4")}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
