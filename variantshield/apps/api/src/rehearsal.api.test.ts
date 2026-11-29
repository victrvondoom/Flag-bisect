import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";
import { createApp, type App } from "./app.ts";
import { demoEnvironment } from "../../../packages/rehearsal/src/index.ts";

process.env.VARIANTSHIELD_LOG = "off";
const ADMIN = "pf-admin-token-0123456789";
const VIEWER = "pf-viewer-token-0123456789";
let app: App, base: string, live: Server, liveUrl: string, liveHits: string[] = [];

const call = async (method: string, path: string, body?: unknown, token = ADMIN) => {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
};

before(async () => {
  // a stand-in Flagsmith that only serves the environment document, and records every request it gets
  live = createServer((req, res) => {
    liveHits.push(`${req.method} ${req.url} ${req.headers["x-environment-key"]}`);
    if (req.method === "GET" && req.url === "/api/v1/environment-document/" && req.headers["x-environment-key"] === "ser.good") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...demoEnvironment(), name: "live-test" })); return; }
    res.writeHead(401, { "content-type": "application/json" }); res.end("{}");
  });
  await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
  liveUrl = `http://127.0.0.1:${(live.address() as AddressInfo).port}`;
  const cfg = loadConfig({ VARIANTSHIELD_VIEWER_TOKEN: VIEWER, VARIANTSHIELD_ADMIN_TOKEN: ADMIN, VARIANTSHIELD_INGEST_KEY: "pf-ingest-key-0123456789", VARIANTSHIELD_DB_PATH: ":memory:", PORT: "0", FLAGSMITH_URL: liveUrl, FLAGSMITH_ENVIRONMENT_KEY: "client-key", FLAGSMITH_SERVER_KEY: "ser.good" });
  app = createApp({ cfg, db: new Db(":memory:"), now: () => Date.now(), flagsmith: null });
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
after(async () => { await new Promise<void>((r) => app.server.close(() => r())); app.ctx.db.close(); await new Promise<void>((r) => live.close(() => r())); });

describe("rehearsal API", () => {
  it("viewer may rehearse and explain but not record evidence", async () => {
    const p = { ops: [{ op: "set_feature", feature: "vip_checkout", enabled: true }] };
    assert.equal((await call("POST", "/api/rehearsal/rehearse", { proposal: p }, VIEWER)).status, 200);
    assert.equal((await call("POST", "/api/rehearsal/explain", { identifier: "synthetic-00001" }, VIEWER)).status, 200);
    assert.equal((await call("POST", "/api/rehearsal/record", { proposal: p }, VIEWER)).status, 403);
  });
  it("never echoes the server-side key in responses or errors", async () => {
    const r = await call("GET", "/api/rehearsal/catalog?source=live");
    assert.equal(JSON.stringify(r.json).includes("ser.good"), false);
    assert.equal(r.json.liveConfigured, true);
  });
  it("rejects malformed bodies and proposals with 400, not 500", async () => {
    for (const body of [[], "x", { proposal: { ops: [{ op: "set_override_priority", segment: "VIP", feature: "vip_checkout", priority: "high" }] } }, { proposal: { ops: [{ op: "set_multivariate", feature: "checkout_cta", allocations: { "Buy with one tap": 80 } }] } }]) {
      const r = await call("POST", "/api/rehearsal/rehearse", body);
      assert.ok(r.status === 400 || r.status === 422, `${JSON.stringify(body)} → ${r.status}`);
      assert.ok(r.json.error?.message);
    }
  });
  it("requires auth", async () => {
    assert.equal((await call("POST", "/api/rehearsal/rehearse", {}, "nope")).status, 401);
  });
  it("rehearses the demo proposal with compact points and a gate", async () => {
    const cat = await call("GET", "/api/rehearsal/catalog");
    assert.equal(cat.status, 200);
    const r = await call("POST", "/api/rehearsal/rehearse", { proposal: cat.json.demoProposals["vip-threshold"], maxBlast: 5 });
    assert.equal(r.status, 200);
    assert.equal(r.json.totals.evaluated, 5004);
    assert.equal(r.json.points.id.length, 5004);
    assert.equal(r.json.gate.pass, false);
    assert.equal(r.json.mutatedLiveEnvironment, false);
  });
  it("rejects invalid and non-applicable proposals", async () => {
    assert.equal((await call("POST", "/api/rehearsal/rehearse", { proposal: { ops: [{ op: "rm" }] } })).status, 400);
    assert.equal((await call("POST", "/api/rehearsal/rehearse", { proposal: { ops: [{ op: "set_condition", segment: "Nope", property: "x", value: 1 }] } })).status, 422);
    assert.equal((await call("POST", "/api/rehearsal/rehearse", { proposal: { ops: [{ op: "set_feature", feature: "vip_checkout", value: 1 }] }, sample: 5 })).status, 400);
  });
  it("reports interaction risk and gates on new flag-state pairs", async () => {
    const swap = { ops: [{ op: "set_override_priority", segment: "VIP", feature: "vip_checkout", priority: -1 }] };
    const r = await call("POST", "/api/rehearsal/rehearse", { proposal: swap, maxBlast: 100, maxNovelPairs: 0 });
    assert.equal(r.status, 200);
    assert.ok(r.json.atlas.novelPairs.length > 0);
    assert.equal(r.json.gate.pass, false);
    assert.equal((await call("POST", "/api/rehearsal/rehearse", { proposal: swap, maxNovelPairs: -1 })).status, 400);
  });
  it("records a server-recomputed rehearsal in the hash-chained ledger", async () => {
    const rec = await call("POST", "/api/rehearsal/record", { proposal: { title: "swap", ops: [{ op: "set_override_priority", segment: "VIP", feature: "vip_checkout", priority: -1 }] } });
    assert.equal(rec.status, 200);
    const led = await call("GET", "/api/ledger?kind=rehearsal.recorded");
    const e = led.json.entries[0];
    assert.equal(e.kind, "rehearsal.recorded");
    assert.equal(e.source, "simulation");
    assert.equal(e.payload.proposal.hash, rec.json.proposalHash);
    assert.ok(e.payload.atlas.novelPairs.length > 0);
    assert.equal((await call("GET", "/api/ledger/verify")).json.ok, true);
  });
  it("explains one identity before and after", async () => {
    const r = await call("POST", "/api/rehearsal/explain", { identifier: "synthetic-00007", proposal: { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", value: 1500 }] } });
    assert.equal(r.status, 200);
    assert.ok(r.json.before.segments.some((s: any) => s.name === "VIP"));
    assert.ok(!r.json.after.segments.some((s: any) => s.name === "VIP"));
    assert.equal((await call("POST", "/api/rehearsal/explain", { identifier: "nobody" })).status, 404);
  });
  it("live mode reads the environment document with the server key and only ever issues GETs", async () => {
    liveHits = [];
    const r = await call("POST", "/api/rehearsal/rehearse", { source: "live", proposal: { ops: [{ op: "set_condition", segment: "VIP", property: "lifetime_value", value: 1500 }] } });
    assert.equal(r.status, 200);
    assert.equal(r.json.source, "live");
    assert.equal(r.json.environment.name, "live-test");
    assert.ok(liveHits.length >= 1 && liveHits.every((x) => x.startsWith("GET /api/v1/environment-document/ ser.good")));
  });
  it("fails closed when Flagsmith is unreachable instead of substituting demo data", async () => {
    await new Promise<void>((r) => live.close(() => r()));
    const r = await call("POST", "/api/rehearsal/rehearse", { source: "live", proposal: { ops: [{ op: "set_feature", feature: "vip_checkout", value: "x" }] } });
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, "flagsmith_unavailable");
    live = createServer(); await new Promise<void>((res) => live.listen(0, "127.0.0.1", res));
  });
});
