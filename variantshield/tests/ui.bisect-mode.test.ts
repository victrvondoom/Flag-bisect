import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type Page } from "playwright";
import { loadConfig } from "../apps/api/src/config.ts";
import { Db } from "../apps/api/src/db.ts";
import { createApp, type App } from "../apps/api/src/app.ts";

process.env.VARIANTSHIELD_LOG = "off";
const ADMIN = "ui-admin-token-0123456789", ALICE = "ui-alice-token-0123456789", BOB = "ui-bob-token-012345678901";
let app: App, base: string, browser: Browser;
const problems: string[] = [];

before(async () => {
  const cfg = loadConfig({
    VARIANTSHIELD_ADMIN_TOKEN: ADMIN, VARIANTSHIELD_INGEST_KEY: "ui-ingest-key-0123456789", VARIANTSHIELD_IDENTITY_ISSUER_KEY: "ui-issuer-key-0123456789",
    VARIANTSHIELD_IDENTITY_SECRET: "ui-identity-secret-0123456789abcdef", VARIANTSHIELD_DB_PATH: ":memory:", PORT: "0",
    VARIANTSHIELD_PRODUCT: "bisect", VARIANTSHIELD_APPROVERS: `alice:${ALICE},bob:${BOB}`,
  });
  app = createApp({ cfg, db: new Db(":memory:"), now: () => Date.now(), flagsmith: null });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
after(async () => { await browser.close(); app.server.closeAllConnections(); await new Promise<void>((r) => app.server.close(() => r())); app.ctx.db.close(); });

async function open(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(base);
  return page;
}

describe("bisect mode with named approvers", () => {
  it("login__asks_for_a_personal_token_only__and_lands_on_the_incident_room", async () => {
    const page = await open();
    await page.getByRole("heading", { name: "FLAG BISECT" }).waitFor();
    assert.equal(await page.locator("#actor").count(), 0, "the name field must not exist: the server knows who you are from the token");
    await page.getByLabel("Your personal token").fill(ALICE);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Incident Room" }).waitFor();
    assert.match(page.url(), /#\/incidents$/);
    assert.equal(await page.title(), "Incident Room · Flag Bisect");
  });

  it("shell__shows_only_the_flag_bisect_screens_and_who_is_signed_in", async () => {
    const page = await open();
    await page.getByLabel("Your personal token").fill(BOB);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Incident Room" }).waitFor();
    const links = await page.getByRole("navigation").getByRole("link").allTextContents();
    assert.deepEqual(links, ["Incident Room", "Integration"]);
    await page.getByText("Signed in as bob").waitFor();
    assert.equal(await page.getByText("VARIANTSHIELD", { exact: true }).count(), 0, "the other product's name must not appear");
  });

  it("login__a_wrong_token__is_refused_with_a_clear_message", async () => {
    const page = await open();
    await page.getByLabel("Your personal token").fill("not-a-known-token-0123456789");
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByRole("heading", { name: "Incident Room" }).count(), 0);
  });

  it("console__no_errors_were_logged_by_the_page", () => {
    // A refused sign-in is a 401 on purpose; nothing else may log an error.
    const unexpected = problems.filter((p) => !/status of 401/.test(p));
    assert.deepEqual(unexpected, []);
  });
});
