import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";
import { createApp } from "./app.ts";
import { buildFlagsmith, type Ctx } from "./context.ts";
import { clearReportCache } from "./contracts.ts";

const cfg = loadConfig();
const db = new Db(cfg.dbPath);
const ctx: Ctx = { cfg, db, now: () => Date.now(), flagsmith: buildFlagsmith(cfg) };
const { server } = createApp(ctx);
ctx.bisect?.start(250);

const purge = (): void => {
  const removed = db.purgeEventsOlderThan(Date.now() - cfg.retentionDays * 86_400_000);
  if (removed > 0) console.log(JSON.stringify({ msg: "retention.purged", removed }));
  const day = 86_400_000;
  const contracts = db.purgeContractData(Date.now() - cfg.retentionDays * day, Date.now() - cfg.historyRetentionDays * day);
  clearReportCache();
  if (Object.values(contracts).some((n) => n > 0)) console.log(JSON.stringify({ msg: "retention.purged_contract_data", ...contracts }));
};
purge();
setInterval(purge, 3_600_000).unref();

server.listen(cfg.port, cfg.host, () => {
  console.log(`VariantShield API listening on http://${cfg.host}:${cfg.port}`);
  console.log(ctx.flagsmith ? `Flagsmith: ${JSON.stringify(ctx.flagsmith.describe())}` : "Flagsmith: not configured (set FLAGSMITH_URL, FLAGSMITH_ENVIRONMENT_KEY, FLAGSMITH_ADMIN_API_KEY)");
  if (cfg.ephemeralSecrets) {
    // Print only secrets this process generated: a secret the operator supplied must never reach the logs.
    console.log(`Using ephemeral development secrets for: ${cfg.generatedSecrets.join(", ")} (regenerated each start).`);
    const show: Record<string, string> = { VARIANTSHIELD_ADMIN_TOKEN: cfg.adminToken, VARIANTSHIELD_INGEST_KEY: cfg.ingestKey, VARIANTSHIELD_IDENTITY_ISSUER_KEY: cfg.identityIssuerKey };
    for (const [name, value] of Object.entries(show)) if (cfg.generatedSecrets.includes(name)) console.log(`  ${name}: ${value}`);
    console.log("  Surface keys are derived per surface: run `npm run vs -- contract surface-keys --contract <id>`.");
  }
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => { ctx.bisect?.stop(); server.closeAllConnections(); server.close(() => { db.close(); process.exit(0); }); });
}
