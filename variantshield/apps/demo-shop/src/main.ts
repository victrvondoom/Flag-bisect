/**
 * The demo shop as an HTTP service.
 *
 *   POST /checkout  {"identity": "shopper-42"}   ask for a checkout as that shopper
 *   GET  /health
 *
 * For every checkout it asks Flagsmith which flags that shopper gets, runs the shop, and reports the outcome together with
 * the flags served to Flag Bisect (`POST /api/bisect/signals`). Those two steps are all an application needs to use Flag Bisect.
 */
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createShop, type FlagMap, type Signal } from "./shop.ts";

const required = (name: string): string => { const v = process.env[name]; if (!v) { console.error(`${name} is required`); process.exit(2); } return v; };
const FLAGSMITH = required("FLAGSMITH_URL").replace(/\/+$/, ""), ENVIRONMENT_KEY = required("FLAGSMITH_ENVIRONMENT_KEY");
const BISECT = required("VARIANTSHIELD_URL").replace(/\/+$/, ""), INGEST_KEY = required("VARIANTSHIELD_INGEST_KEY");
const PORT = Number(process.env.PORT ?? 8080), HOST = process.env.HOST ?? "0.0.0.0";
const log = (m: string): void => console.log(`${new Date().toISOString().slice(11, 19)}  ${m}`);

/** Reads are safe to repeat, and a keep-alive connection that Flagsmith has just closed fails once (ECONNRESET). */
async function lookupFlags(identity: string): Promise<FlagMap> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${FLAGSMITH}/api/v1/identities/?identifier=${encodeURIComponent(identity)}`, { headers: { "x-environment-key": ENVIRONMENT_KEY } });
      if (!res.ok) throw new Error(`Flagsmith answered ${res.status}`);
      const body = (await res.json()) as { flags: { enabled: boolean; feature_state_value: unknown; feature: { name: string } }[] };
      const flags: FlagMap = {};
      for (const f of body.flags) flags[f.feature.name] = { enabled: f.enabled === true, value: f.feature_state_value === "" || f.feature_state_value == null ? null : String(f.feature_state_value) };
      return flags;
    } catch (e) {
      if (attempt >= 3) throw e;
      await sleep(200 * (attempt + 1));
    }
  }
}

// Report in small batches. If Flag Bisect is briefly unreachable, keep the signals and send them with the next batch.
let pending: Signal[] = [];
let sending = false;
async function flush(): Promise<void> {
  if (sending || pending.length === 0) return;
  sending = true;
  const batch = pending.splice(0, 500);
  try {
    const res = await fetch(`${BISECT}/api/bisect/signals`, { method: "POST", headers: { "content-type": "application/json", "x-ingest-key": INGEST_KEY }, body: JSON.stringify({ signals: batch }) });
    // A 4xx means Flag Bisect rejected this batch as invalid. Sending it again cannot help and would block every later batch,
    // so drop it. A network error, a 5xx or a 429 may pass, so those are kept and retried.
    if (res.status >= 400 && res.status < 500 && res.status !== 429) { log(`Flag Bisect rejected ${batch.length} signals (${res.status}: ${(await res.text()).slice(0, 120)}); dropped`); return; }
    if (!res.ok) throw new Error(`Flag Bisect answered ${res.status}`);
  } catch (e) {
    pending = [...batch, ...pending].slice(-20_000);
    log(`could not report to Flag Bisect (${String(e).slice(0, 80)}); keeping ${pending.length} signals`);
  } finally { sending = false; }
}
setInterval(() => void flush(), 1000).unref();

const shop = createShop({ lookupFlags, report: (s) => { pending.push(s); if (pending.length >= 50) void flush(); } });

const server = createServer((req, res) => {
  const send = (status: number, body: unknown): void => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method === "GET" && req.url === "/health") return send(200, { status: "ok" });
  if (req.method === "POST" && req.url === "/checkout") {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
    req.on("end", () => {
      let identity: unknown;
      try { identity = (JSON.parse(raw) as { identity?: unknown }).identity; } catch { return send(400, { error: "body must be JSON" }); }
      if (typeof identity !== "string" || !/^[\w.@:-]{1,128}$/.test(identity)) return send(400, { error: "identity must be 1 to 128 characters: letters, digits and . @ : _ -" });
      void shop.handle(identity).then((r) => send(r.status, r.body));
    });
    return;
  }
  send(404, { error: "try POST /checkout" });
});
server.listen(PORT, HOST, () => log(`demo shop on http://${HOST}:${PORT}; flags from ${FLAGSMITH}; reporting to ${BISECT}`));
