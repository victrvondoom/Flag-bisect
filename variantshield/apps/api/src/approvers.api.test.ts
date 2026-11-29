import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { loadConfig, parseApprovers } from "./config.ts";
import { Db } from "./db.ts";
import { createApp, type App } from "./app.ts";

process.env.VARIANTSHIELD_LOG = "off";
const ADMIN = "admin-token-for-tests-0123", VIEWER = "viewer-token-for-tests-0123", INGEST = "ingest-key-for-tests-0123", ISSUER = "issuer-key-for-tests-0123", SECRET = "identity-secret-for-tests-0123456789";
const ALICE = "alice-token-for-tests-0123456", BOB = "bob-token-for-tests-012345678";
const baseEnv = { VARIANTSHIELD_ADMIN_TOKEN: ADMIN, VARIANTSHIELD_VIEWER_TOKEN: VIEWER, VARIANTSHIELD_INGEST_KEY: INGEST, VARIANTSHIELD_IDENTITY_ISSUER_KEY: ISSUER, VARIANTSHIELD_IDENTITY_SECRET: SECRET, VARIANTSHIELD_DB_PATH: ":memory:", PORT: "0" };

let app: App | undefined, base: string;
async function start(extra: Record<string, string> = {}): Promise<void> {
  const created = createApp({ cfg: loadConfig({ ...baseEnv, ...extra }), db: new Db(":memory:"), now: () => 1_800_000_000_000, flagsmith: null });
  app = created;
  await new Promise<void>((r) => created.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(created.server.address() as AddressInfo).port}`;
}
const as = (token: string, claimedActor?: string): Record<string, string> => ({ authorization: `Bearer ${token}`, ...(claimedActor ? { "x-variantshield-actor": claimedActor } : {}), "content-type": "application/json" });
async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const whoami = async (headers: Record<string, string>) => (await call("GET", "/api/whoami", headers)).json?.actor;

afterEach(async () => {
  if (!app) return; // the configuration tests below never start a server
  const running = app;
  app = undefined;
  await new Promise<void>((r) => running.server.close(() => r()));
  running.ctx.db.close();
});

describe("approvers: identity comes from the credential", () => {
  it("whoami__approver_token_with_a_forged_actor_header__is_the_approver_not_the_claimed_name", async () => {
    await start({ VARIANTSHIELD_APPROVERS: `alice:${ALICE},bob:${BOB}` });
    assert.equal(await whoami(as(ALICE)), "alice");
    assert.equal(await whoami(as(BOB, "alice")), "bob");
    assert.equal(await whoami(as(ALICE, "bob")), "alice");
  });

  it("whoami__shared_admin_token_in_strict_mode__is_admin_whatever_name_it_claims", async () => {
    await start({ VARIANTSHIELD_APPROVERS: `alice:${ALICE},bob:${BOB}` });
    assert.equal(await whoami(as(ADMIN, "alice")), "admin");
    assert.equal(await whoami(as(VIEWER, "alice")), "viewer");
  });

  it("whoami__no_approvers_configured__keeps_the_older_self_declared_name", async () => {
    await start();
    assert.equal(await whoami(as(ADMIN, "carol")), "carol");
    assert.equal(await whoami(as(ADMIN)), "admin");
    const config = (await call("GET", "/api/public-config", {})).json;
    assert.equal(config.identity, "self-declared");
    assert.equal(config.product, "full");
  });

  it("auth__unknown_token_in_strict_mode__is_refused", async () => {
    await start({ VARIANTSHIELD_APPROVERS: `alice:${ALICE}` });
    assert.equal((await call("GET", "/api/whoami", as("not-a-known-token-0123456789"))).status, 401);
    assert.equal((await call("GET", "/api/whoami", {})).status, 401);
  });

  it("public_config__reports_credential_identity_and_product_mode", async () => {
    await start({ VARIANTSHIELD_APPROVERS: `alice:${ALICE}`, VARIANTSHIELD_PRODUCT: "bisect" });
    const config = (await call("GET", "/api/public-config", {})).json;
    assert.equal(config.identity, "credential");
    assert.equal(config.product, "bisect");
    assert.equal(JSON.stringify(config).includes(ALICE), false, "a credential must never appear in public config");
  });
});

describe("approvers: the second gate cannot be passed by claiming another name", () => {
  const propose = (planId: number, headers: Record<string, string>) =>
    call("POST", "/api/ledger/decisions", headers, { scope: { type: "plan", id: String(planId) }, decision: "pause", rationale: "Payment failures regressed on the treatment variant." });
  const resolve = (seq: number, headers: Record<string, string>) =>
    call("POST", `/api/ledger/decisions/${seq}/resolve`, headers, { action: "approve", confirmation: `APPROVE ${seq}`, reason: "Reviewed the evidence" });

  it("gate__proposer_claims_to_be_someone_else__is_still_refused_and_the_other_person_can_approve", async () => {
    await start({ VARIANTSHIELD_APPROVERS: `alice:${ALICE},bob:${BOB}` });
    const plan = (await call("POST", "/api/simulate/dangerous-winner", as(ALICE))).json.plan.id;
    const proposal = await propose(plan, as(ALICE));
    assert.equal(proposal.status, 200, JSON.stringify(proposal.json));
    const seq = proposal.json.entry.seq;
    // Alice puts Bob's name in the header. The server must still see Alice.
    const forged = await resolve(seq, as(ALICE, "bob"));
    assert.equal(forged.status, 403);
    assert.equal(forged.json.error.code, "self_approval_forbidden");
    // Bob, with his own credential, can approve.
    const approved = await resolve(seq, as(BOB));
    assert.equal(approved.status, 200);
    assert.equal(approved.json.entry.kind, "decision.approved");
    assert.equal(approved.json.entry.actor, "bob");
  });

  it("gate__shared_admin_token_claiming_to_be_bob__is_recorded_as_admin_not_bob", async () => {
    await start({ VARIANTSHIELD_APPROVERS: `alice:${ALICE},bob:${BOB}` });
    const plan = (await call("POST", "/api/simulate/dangerous-winner", as(ALICE))).json.plan.id;
    const seq = (await propose(plan, as(ALICE))).json.entry.seq;
    const approved = await resolve(seq, as(ADMIN, "bob"));
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(approved.json.entry.actor, "admin", "the shared credential is its own identity and cannot pose as a named person");
  });
});

describe("approvers: configuration is validated", () => {
  const prod = (approvers: string) => () => parseApprovers(approvers, true, [ADMIN, VIEWER]);
  const dev = (approvers: string, others: (string | undefined)[] = [ADMIN, VIEWER]) => () => parseApprovers(approvers, false, others);

  it("parse__empty_or_missing__means_the_older_mode", () => {
    assert.deepEqual(parseApprovers(undefined, false, []), []);
    assert.deepEqual(parseApprovers("  ", true, []), []);
  });

  it("parse__valid_entries__keeps_names_and_tokens_in_order", () => {
    assert.deepEqual(parseApprovers(`alice:${ALICE}, bob:${BOB}`, false, []), [{ name: "alice", token: ALICE }, { name: "bob", token: BOB }]);
  });

  it("parse__bad_entries__throw_without_printing_a_token", () => {
    assert.throws(dev("alice"), /name:token/);
    assert.throws(dev(`:${ALICE}`), /name:token/);
    assert.throws(dev(`ad/min:${ALICE}`), /not a valid name/);
    assert.throws(dev(`Admin:${ALICE}`), /reserved/);
    assert.throws(dev("alice:short"), /at least 16/);
    assert.throws(dev(`alice:${ALICE},ALICE:${BOB}`), /appears twice/);
    assert.throws(dev(`alice:${ALICE},bob:${ALICE}`), /already used/);
    assert.throws(dev(`alice:${ADMIN}`), /already used/);
    assert.throws(dev(`alice:${VIEWER}`), /already used/);
    try { dev(`alice:${ADMIN}`)(); } catch (e) { assert.equal(String(e).includes(ADMIN), false, "an error must never contain a token"); }
  });

  it("parse__production__refuses_weak_tokens", () => {
    assert.throws(prod("alice:aaaaaaaaaaaaaaaaaaaaaaaaaaaa"), /too weak for production/);
    assert.throws(prod("alice:short-but-over-16-chars"), /too weak for production/);
    assert.doesNotThrow(prod("alice:Zk3vQ8mT1xR7pL2wN9cB5yHd4sFgJ6aE"));
  });

  it("config__rejects_an_unknown_product_mode", () => {
    assert.throws(() => loadConfig({ ...baseEnv, VARIANTSHIELD_PRODUCT: "everything" }), /must be "bisect" or "full"/);
  });
});
