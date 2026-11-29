import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mulberry32 } from "../../../packages/bisect/src/simulate.ts";
import { GATEWAY_FAILURE_RATE, GIFT_CARD, GIFT_CARD_SHARE, cartFor, checkout, computeTaxV1, computeTaxV2, createShop, type FlagMap, type Signal } from "./shop.ts";

const on: FlagMap = { new_tax_engine: { enabled: true, value: null } };
const off: FlagMap = { new_tax_engine: { enabled: false, value: null } };
const identities = Array.from({ length: 20_000 }, (_, i) => `shopper-${i}`);
const hasGiftCard = (id: string): boolean => cartFor(id).includes(GIFT_CARD);
const withGift = identities.find(hasGiftCard)!, withoutGift = identities.find((id) => !hasGiftCard(id))!;

function shopWith(flags: FlagMap | Error, random = () => 0.5) {
  const reports: Signal[] = [];
  const shop = createShop({ lookupFlags: async () => { if (flags instanceof Error) throw flags; return flags; }, report: (s) => reports.push(s), random, now: () => 1_800_000_000_000 });
  return { shop, reports };
}

describe("demo shop: the baskets", () => {
  it("cart__the_same_shopper_always_gets_the_same_basket", () => {
    assert.deepEqual(cartFor("shopper-7"), cartFor("shopper-7"));
  });

  it("cart__about_eight_percent_of_shoppers_have_a_gift_card", () => {
    const share = identities.filter(hasGiftCard).length / identities.length;
    assert.ok(Math.abs(share - GIFT_CARD_SHARE) < 0.01, `share was ${share}`);
  });

  it("cart__every_basket_has_between_one_and_four_items", () => {
    for (const id of identities.slice(0, 2000)) assert.ok(cartFor(id).length >= 1 && cartFor(id).length <= 4);
  });
});

describe("demo shop: the new tax engine is the bug", () => {
  it("tax__v2_matches_v1_for_every_basket_without_a_gift_card", () => {
    for (const id of identities.filter((i) => !hasGiftCard(i)).slice(0, 5000)) assert.equal(computeTaxV2(cartFor(id)), computeTaxV1(cartFor(id)), id);
  });

  it("tax__v1_handles_a_gift_card_and_v2_throws_a_type_error", () => {
    assert.doesNotThrow(() => computeTaxV1(cartFor(withGift)));
    assert.throws(() => computeTaxV2(cartFor(withGift)), TypeError);
  });

  it("checkout__the_flag_off__never_fails_on_a_gift_card", () => {
    assert.doesNotThrow(() => checkout(withGift, off));
  });
});

describe("demo shop: what a request reports", () => {
  it("handle__flag_on_and_a_gift_card__is_a_500_reported_as_failed_with_the_flags_served", async () => {
    const { shop, reports } = shopWith(on);
    const r = await shop.handle(withGift);
    assert.equal(r.status, 500);
    assert.deepEqual(reports, [{ identity: withGift, ok: false, flags: on, ts: 1_800_000_000_000 }]);
  });

  it("handle__flag_on_but_no_gift_card__is_fine", async () => {
    const { shop, reports } = shopWith(on);
    assert.equal((await shop.handle(withoutGift)).status, 200);
    assert.equal(reports[0]!.ok, true);
  });

  it("handle__flag_off_and_a_gift_card__is_fine", async () => {
    const { shop, reports } = shopWith(off);
    assert.equal((await shop.handle(withGift)).status, 200);
    assert.equal(reports[0]!.ok, true);
  });

  it("handle__a_gateway_timeout__is_a_502_whatever_the_flags_say", async () => {
    const { shop, reports } = shopWith(off, () => 0);
    const r = await shop.handle(withoutGift);
    assert.equal(r.status, 502);
    assert.equal(reports[0]!.ok, false);
  });

  it("handle__no_flags_exist_yet__is_served_but_not_reported_because_it_cannot_be_grouped", async () => {
    const { shop, reports } = shopWith({});
    assert.equal((await shop.handle(withoutGift)).status, 200);
    assert.deepEqual(reports, []);
  });

  it("handle__flagsmith_unreachable__is_a_503_and_is_not_reported_as_a_regression", async () => {
    const { shop, reports } = shopWith(new Error("connect ECONNREFUSED"));
    assert.equal((await shop.handle(withoutGift)).status, 503);
    assert.deepEqual(reports, []);
  });
});

describe("demo shop: the failure rates the demo relies on", () => {
  async function failureRate(flags: FlagMap): Promise<number> {
    const rnd = mulberry32(2026);
    const { shop, reports } = shopWith(flags, rnd);
    for (let i = 0; i < 20_000; i++) await shop.handle(`shopper-${Math.floor(rnd() * 8000)}`);
    return reports.filter((s) => !s.ok).length / reports.length;
  }

  it("rate__flag_off__is_about_the_gateway_noise", async () => {
    const rate = await failureRate(off);
    assert.ok(Math.abs(rate - GATEWAY_FAILURE_RATE) < 0.006, `rate was ${rate}`);
  });

  it("rate__flag_on__is_about_nine_percent", async () => {
    const rate = await failureRate(on);
    assert.ok(rate > 0.075 && rate < 0.105, `rate was ${rate}`);
  });
});
