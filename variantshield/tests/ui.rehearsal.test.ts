import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { loadConfig } from "../apps/api/src/config.ts";
import { Db } from "../apps/api/src/db.ts";
import { createApp, type App } from "../apps/api/src/app.ts";
import { demoEnvironment, demoProposals, generatePopulation, rehearse } from "../packages/rehearsal/src/index.ts";

process.env.VARIANTSHIELD_LOG = "off";
const ADMIN = "ui-admin-token-0123456789";
let app: App, base: string, browser: Browser, page: Page;
const problems: string[] = [];

before(async () => {
  const cfg = loadConfig({ VARIANTSHIELD_ADMIN_TOKEN: ADMIN, VARIANTSHIELD_INGEST_KEY: "ui-ingest-key-0123456789", VARIANTSHIELD_DB_PATH: ":memory:", PORT: "0" });
  app = createApp({ cfg, db: new Db(":memory:"), now: () => Date.now(), flagsmith: null });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 })).newPage();
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
});
after(async () => { await browser.close(); await new Promise<void>((r) => app.server.close(() => r())); app.ctx.db.close(); });

describe("Rehearsal in a real browser", () => {
  it("shows the engine-computed impact, the 3D population, and explains a clicked identity", { timeout: 120_000 }, async () => {
    const expected = rehearse(demoEnvironment(), demoProposals["vip-threshold"]!, { population: generatePopulation() });
    await page.goto(`${base}/#/rehearsal`);
    await page.getByLabel("Admin token").fill(ADMIN);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("navigation").getByRole("link", { name: "Rehearsal" }).waitFor();
    await page.waitForFunction(() => location.hash === "#/command");
    await page.getByRole("navigation").getByRole("link", { name: "Rehearsal" }).click();
    await page.getByRole("heading", { name: "Rehearsal", exact: true }).waitFor();
    await page.getByText(`${expected.totals.blastRadiusPct}%`, { exact: true }).waitFor();
    // regression: a conditional child once rendered as the literal text "null" under the toolbar
    const stray = await page.evaluate(() => { const w = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT); let n, k = 0; while ((n = w.nextNode())) if (/^(null|undefined|NaN)$/.test(n.textContent!.trim())) k++; return k; });
    assert.equal(stray, 0, "no text node may read null/undefined/NaN");
    const statsText = await page.locator(".pf-stats").innerText();
    assert.match(statsText, /5,004/);
    assert.match(statsText, new RegExp(expected.totals.changed.toLocaleString("en-US")));
    assert.match(statsText, /REVIEW/);
    // the canvas is drawn and describes the same counts for assistive tech
    const label = await page.locator("canvas.pf-canvas").getAttribute("aria-label");
    assert.match(label ?? "", /5004 identities/);
    assert.match(label ?? "", new RegExp(`${expected.points.filter((p) => p.state === "lost").length} leave a segment`));
    const nonBlank = await page.locator("canvas.pf-canvas").evaluate((c: HTMLCanvasElement) => { const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; let k = 0; for (let i = 3; i < d.length; i += 4 * 97) if (d[i]! > 0) k++; return k; });
    assert.ok(nonBlank > 100, "canvas has rendered content");

    // click an affected identity from the table → explanation panel with the evaluation ladder
    const first = expected.changedIdentities[0]!;
    await page.getByRole("button", { name: first.identifier, exact: true }).first().click();
    await page.locator(".pf-side").getByText("Evaluation ladder (current → proposed)").waitFor();
    const side = await page.locator(".pf-side").innerText();
    assert.match(side, /Left segment "VIP" because lifetime_value threshold 1000 → 1500/);
    assert.match(side, /segment “VIP”/);

    // click a point on the canvas itself: pick the projected position of an affected identity
    // (switch to affected-only + 2D so the point is unobstructed and the camera is static)
    await page.getByRole("button", { name: "Affected only" }).click();
    await page.getByRole("button", { name: "2D view" }).click();
    await page.waitForTimeout(150);
    // the search box selects and explains an identity
    await page.getByLabel("Find identity").fill(first.identifier);
    await page.getByLabel("Find identity").press("Enter");
    await page.locator(".pf-side h3").filter({ hasText: first.identifier }).waitFor();

    // what-if: move the slider → numbers recompute from the server
    await page.getByLabel("Proposed change").selectOption("custom");
    await page.getByLabel("Threshold to change").selectOption({ label: "VIP: lifetime_value greater than 1000" });
    await page.getByLabel("Proposed threshold value").fill("2500");
    const what = rehearse(demoEnvironment(), { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", operator: "GREATER_THAN", value: 2500 }] }, { population: generatePopulation() });
    await page.locator(".pf-stats").getByText(`${what.totals.blastRadiusPct}%`, { exact: true }).waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Difference" }).click();
    await page.getByRole("button", { name: "2D view" }).click();

    // interaction risk: the priority swap serves a pair nobody has today; recording it lands in the ledger
    await page.getByLabel("Proposed change").selectOption("priority-swap");
    await page.getByText(/flag-state pair\(s\) never served before will reach/).waitFor({ timeout: 15_000 });
    assert.match(await page.locator(".card", { hasText: "Combination atlas" }).innerText(), /free_shipping_min = 0/);
    await page.getByRole("button", { name: "Record as evidence" }).click();
    await page.getByRole("button", { name: "Recorded ✓" }).waitFor();
    // a demo multivariate rollout breaches the CI limit and the UI says BLOCK
    await page.getByLabel("Proposed change").selectOption("cta-winner");
    await page.locator(".pf-stats").getByText("BLOCK", { exact: true }).waitFor({ timeout: 15_000 });

    // free-form proposal: invalid JSON is rejected in place, a valid one is rehearsed by the server
    await page.getByLabel("Proposed change").selectOption("editor");
    await page.getByLabel("Proposal JSON").fill("{ not json");
    await page.getByRole("button", { name: "Rehearse this proposal" }).click();
    await page.getByText(/^Not valid:/).waitFor();
    const ops = [{ op: "set_feature" as const, feature: "vip_checkout", enabled: true }];
    const own = rehearse(demoEnvironment(), { ops }, { population: generatePopulation() });
    await page.getByLabel("Proposal JSON").fill(JSON.stringify({ title: "Turn on VIP checkout for everyone", ops }));
    await page.getByRole("button", { name: "Rehearse this proposal" }).click();
    await page.locator(".pf-stats").getByText(`${own.totals.blastRadiusPct}%`, { exact: true }).waitFor({ timeout: 15_000 });
    // a proposal the server cannot apply surfaces the server's error, not made-up numbers
    await page.getByLabel("Proposal JSON").fill(JSON.stringify({ ops: [{ op: "set_feature", feature: "no_such_flag", enabled: true }] }));
    await page.getByRole("button", { name: "Rehearse this proposal" }).click();
    await page.getByText(/Rehearsal failed: feature not found: no_such_flag/).waitFor();
    // live source is offered but disabled because this server has no Flagsmith configured
    assert.equal(await page.locator("#pf-source option[value=live]").isDisabled(), true);

    assert.deepEqual(problems.filter((x) => !/status of 422/.test(x)), []);
  });
});
