import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "./config.ts";

describe("start-up secret logging", () => {
  it("records only the secrets it generated, never operator-supplied ones", () => {
    const cfg = loadConfig({ VARIANTSHIELD_ADMIN_TOKEN: "operator-admin-token-0123456789", VARIANTSHIELD_INGEST_KEY: "operator-ingest-key-0123456789" });
    assert.equal(cfg.ephemeralSecrets, true);
    assert.ok(!cfg.generatedSecrets.includes("VARIANTSHIELD_ADMIN_TOKEN"));
    assert.ok(!cfg.generatedSecrets.includes("VARIANTSHIELD_INGEST_KEY"));
    assert.ok(cfg.generatedSecrets.includes("VARIANTSHIELD_IDENTITY_SECRET"));
  });
  it("reads FLAGSMITH_SERVER_KEY without exposing it anywhere else in the config", () => {
    const cfg = loadConfig({ FLAGSMITH_SERVER_KEY: "ser.secret-value-xyz" });
    assert.equal(cfg.flagsmith.serverKey, "ser.secret-value-xyz");
    assert.equal(cfg.flagsmith.environmentKey, null);
  });
});
