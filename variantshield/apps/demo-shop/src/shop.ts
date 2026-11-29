/**
 * A tiny shop whose behaviour depends on six Flagsmith flags. It exists so the Flag Bisect demo breaks for a real reason:
 * one flag switches on a new tax calculation that has a genuine bug, and the failures are exceptions thrown by that code,
 * not a random number.
 *
 * It also shows the pattern a real application follows to use Flag Bisect: for every request, report the outcome and the
 * flags that request was served (see `main.ts`).
 */

export interface FlagValue { enabled: boolean; value: string | null }
export type FlagMap = Record<string, FlagValue>;
export interface Signal { identity: string; ok: boolean; flags: FlagMap; ts: number }

export interface Item { sku: string; name: string; priceCents: number; taxClass?: { name: string; rate: number } }

const STANDARD = { name: "standard", rate: 0.2 };
const REDUCED = { name: "reduced", rate: 0.05 };
export const CATALOG: readonly Item[] = [
  { sku: "tee", name: "T-shirt", priceCents: 2500, taxClass: STANDARD },
  { sku: "mug", name: "Mug", priceCents: 1200, taxClass: STANDARD },
  { sku: "book", name: "Paperback", priceCents: 1800, taxClass: REDUCED },
  { sku: "cap", name: "Cap", priceCents: 2000, taxClass: STANDARD },
  { sku: "poster", name: "Poster", priceCents: 900, taxClass: STANDARD },
];
/** Gift cards are not taxed, so they have no tax class. */
export const GIFT_CARD: Item = { sku: "giftcard-50", name: "Gift card", priceCents: 5000 };

/** Share of shoppers (by identity) who have a gift card in their basket. */
export const GIFT_CARD_SHARE = 0.08;
/** Share of requests the payment gateway times out on, whatever the flags. This is the baseline noise. */
export const GATEWAY_FAILURE_RATE = 0.01;

/** FNV-1a, so a given shopper always gets the same basket. */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

export function cartFor(identity: string): Item[] {
  const h = hash(identity);
  const count = 1 + (h % 3);
  const items = Array.from({ length: count }, (_, i) => CATALOG[(h >>> (3 + i * 5)) % CATALOG.length]!);
  // A different slice of the hash decides the gift card, so it does not depend on how many items there are.
  if ((hash(`gift:${identity}`) % 10_000) / 10_000 < GIFT_CARD_SHARE) items.push(GIFT_CARD);
  return items;
}

/** The current tax engine. Items without a tax class (gift cards) are not taxed. */
export function computeTaxV1(cart: readonly Item[]): number {
  return cart.reduce((sum, item) => sum + Math.round(item.priceCents * (item.taxClass?.rate ?? 0)), 0);
}

/**
 * The new tax engine, behind the flag `new_tax_engine`.
 *
 * THE BUG, on purpose: it assumes every item has a tax class. For a basket with a gift card, `item.taxClass` is undefined and
 * this throws a TypeError. Everything else about it matches the current engine. This is the kind of regression a flag change
 * ships on a Friday.
 */
export function computeTaxV2(cart: readonly Item[]): number {
  return cart.reduce((sum, item) => sum + Math.round(item.priceCents * (item.taxClass as { rate: number }).rate), 0);
}

export class GatewayTimeout extends Error {}

const titleCase = (s: string): string => s.replace(/\b\w/g, (c) => c.toUpperCase());
const rawAddress = (identity: string): string => `${hash(identity) % 400} main street, springfield`;
/** `address_autocomplete`: tidy the address before it is saved. */
export const normaliseAddress = (address: string): string => titleCase(address.trim().replace(/\s+/g, " "));
/** `search_reranker`: order the suggestions. */
export function rerank(strategy: string | null): string[] {
  const items = [...CATALOG];
  if (strategy === "hybrid_v2") items.sort((a, b) => b.priceCents - a.priceCents);
  else items.sort((a, b) => a.name.localeCompare(b.name));
  return items.slice(0, 3).map((i) => i.name);
}

export function checkout(identity: string, flags: FlagMap): Record<string, unknown> {
  const cart = cartFor(identity);
  const subtotalCents = cart.reduce((sum, item) => sum + item.priceCents, 0);
  const taxCents = flags.new_tax_engine?.enabled ? computeTaxV2(cart) : computeTaxV1(cart);
  const address = flags.address_autocomplete?.enabled ? normaliseAddress(rawAddress(identity)) : rawAddress(identity);
  return {
    identity,
    items: cart.map((i) => i.sku),
    subtotalCents, taxCents, totalCents: subtotalCents + taxCents,
    address,
    steps: flags.fast_checkout?.enabled ? ["pay"] : ["review", "pay"],
    theme: flags.dark_mode_default?.enabled ? "dark" : "light",
    banner: flags.promo_banner?.value ?? null,
    suggestions: rerank(flags.search_reranker?.value ?? null),
  };
}

export interface ShopDeps {
  /** Which flags does Flagsmith serve this shopper? Throws if Flagsmith cannot be reached. */
  lookupFlags: (identity: string) => Promise<FlagMap>;
  /** Tell Flag Bisect how the request went and which flags it was served. */
  report: (signal: Signal) => void;
  random?: () => number;
  now?: () => number;
}

export function createShop(deps: ShopDeps): { handle: (identity: string) => Promise<{ status: number; body: Record<string, unknown> }> } {
  const random = deps.random ?? Math.random, now = deps.now ?? Date.now;
  return {
    async handle(identity) {
      let flags: FlagMap;
      try { flags = await deps.lookupFlags(identity); } catch {
        // Flagsmith being unreachable is not the shop's regression, so it is not reported as one.
        return { status: 503, body: { error: "flags_unavailable" } };
      }
      let status = 200;
      let body: Record<string, unknown>;
      try {
        body = checkout(identity, flags);
        if (random() < GATEWAY_FAILURE_RATE) throw new GatewayTimeout("payment gateway timed out");
      } catch (e) {
        status = e instanceof GatewayTimeout ? 502 : 500;
        body = { error: e instanceof GatewayTimeout ? "payment_gateway_timeout" : "internal_error" };
      }
      // Flag Bisect needs at least one flag per report to put a request in a group. A request served before any flag exists
      // (for example right after Flagsmith starts) has nothing to group by, so it is not reported.
      if (Object.keys(flags).length > 0) deps.report({ identity, ok: status === 200, flags, ts: now() });
      return { status, body };
    },
  };
}
