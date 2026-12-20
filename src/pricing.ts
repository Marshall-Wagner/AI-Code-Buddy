/**
 * Cost estimates for chats. A model's price comes from, in order: what the user typed in (per million
 * tokens, or per thousand in the editor, in any currency), the price the provider publishes in its model list
 * (OpenRouter, LiteLLM; in US dollars), free for LM Studio and servers on this computer or the local network,
 * or else the user is asked. There is no built-in price table: provider prices change too often for one to
 * stay right. When the server reports a request's cost itself (OpenRouter does, in US dollars), that amount
 * is used instead.
 *
 * A chat keeps token counts per model rather than amounts of money, so setting or changing a price later
 * updates the chat's total too. Totals are kept per currency and converted to the currency the user wants to
 * see with exchange rates the user enters (nothing is fetched); without a rate, amounts are shown side by side.
 */
import { TokenUsage } from './types';

export interface ModelPrice {
  /** Price per million prompt tokens. */
  input: number;
  /** Price per million completion tokens. */
  output: number;
  /** Price per million prompt tokens read from the provider's cache; defaults to the input price. */
  cachedInput?: number;
  /** ISO 4217 code of the prices, such as CNY or JPY; US dollars when missing. */
  currency?: string;
}

export const BASE_CURRENCY = 'USD';

/** How much of each currency one US dollar buys, e.g. { CNY: 7.1, JPY: 150 }. */
export type ExchangeRates = Record<string, number>;

/** A three-letter currency code in capitals, or undefined. */
export function parseCurrency(v: unknown): string | undefined {
  return typeof v === 'string' && /^\s*[A-Za-z]{3}\s*$/.test(v) ? v.trim().toUpperCase() : undefined;
}

export function parseRates(v: unknown): ExchangeRates {
  const out: ExchangeRates = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, rate] of Object.entries(v as Record<string, unknown>)) {
    const code = parseCurrency(key);
    if (code && code !== BASE_CURRENCY && typeof rate === 'number' && Number.isFinite(rate) && rate > 0) out[code] = rate;
  }
  return out;
}

/** Units of `currency` per US dollar (1 for US dollars), or undefined without a rate. */
function rateOf(currency: string, rates: ExchangeRates): number | undefined {
  return currency === BASE_CURRENCY ? 1 : rates[currency];
}

/**
 * Where a model's price comes from: typed in by the user, published by the provider in its model list,
 * free because the server is local, or not known (the user is asked once).
 */
export type PriceSource = 'custom' | 'provider' | 'local' | 'unknown';

/** Token counts of one model within a chat. */
export interface ModelUsage {
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  /** Tokens of requests without a server-reported cost: these are priced with the current price. */
  pricedInput: number;
  pricedCached: number;
  pricedOutput: number;
  /** Sum of the costs the server reported. */
  reportedUsd: number;
  /** Some requests had no usage report, so their tokens were estimated. */
  estimated: boolean;
}

/** A chat's usage, keyed by "profileId::model". */
export type ChatUsage = Record<string, ModelUsage>;

export interface CostTotal {
  /** The cost per currency (server-reported costs and provider prices are in US dollars). */
  amounts: Record<string, number>;
  requests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  estimated: boolean;
  /** Some tokens belong to a model without a price, so the total is incomplete. */
  unpriced: boolean;
}

export function usageKey(profileId: string, model: string): string {
  return `${profileId}::${model}`;
}

export function parsePrice(v: unknown): ModelPrice | undefined {
  const p = v as Partial<ModelPrice> | undefined;
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < 1_000_000;
  if (!p || typeof p !== 'object' || !ok(p.input) || !ok(p.output)) return undefined;
  if (p.currency !== undefined && !parseCurrency(p.currency)) return undefined;
  const out: ModelPrice = { input: p.input!, output: p.output! };
  if (ok(p.cachedInput)) out.cachedInput = p.cachedInput;
  // US dollars are the default and are not stored.
  const currency = parseCurrency(p.currency);
  if (currency && currency !== BASE_CURRENCY) out.currency = currency;
  return out;
}

/** Cost of the given tokens at a price, in the price's currency. */
export function tokensCost(input: number, cached: number, output: number, price: ModelPrice): number {
  const c = Math.min(cached, input);
  return ((input - c) * price.input + c * (price.cachedInput ?? price.input) + output * price.output) / 1_000_000;
}

/** Adds one request to a chat's usage. `estimated`: the token counts are guesses (no usage report). */
export function addUsage(chat: ChatUsage, key: string, usage: TokenUsage, estimated: boolean): ChatUsage {
  const m: ModelUsage = chat[key] ?? {
    requests: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    pricedInput: 0,
    pricedCached: 0,
    pricedOutput: 0,
    reportedUsd: 0,
    estimated: false,
  };
  const cached = Math.min(usage.cachedTokens ?? 0, usage.promptTokens);
  const reported = usage.cost !== undefined;
  return {
    ...chat,
    [key]: {
      requests: m.requests + 1,
      inputTokens: m.inputTokens + usage.promptTokens,
      cachedTokens: m.cachedTokens + cached,
      outputTokens: m.outputTokens + usage.completionTokens,
      pricedInput: m.pricedInput + (reported ? 0 : usage.promptTokens),
      pricedCached: m.pricedCached + (reported ? 0 : cached),
      pricedOutput: m.pricedOutput + (reported ? 0 : usage.completionTokens),
      reportedUsd: m.reportedUsd + (usage.cost ?? 0),
      estimated: m.estimated || (estimated && !reported),
    },
  };
}

/** The chat's total with today's prices, per currency. `priceOf` returns undefined for a model without a price. */
export function totalCost(chat: ChatUsage, priceOf: (key: string) => ModelPrice | undefined): CostTotal {
  const t: CostTotal = { amounts: {}, requests: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, estimated: false, unpriced: false };
  const add = (currency: string, amount: number) => (t.amounts[currency] = (t.amounts[currency] ?? 0) + amount);
  for (const [key, m] of Object.entries(chat)) {
    t.requests += m.requests;
    t.inputTokens += m.inputTokens;
    t.cachedTokens += m.cachedTokens;
    t.outputTokens += m.outputTokens;
    t.estimated ||= m.estimated;
    if (m.reportedUsd > 0) add(BASE_CURRENCY, m.reportedUsd);
    const pending = m.pricedInput + m.pricedOutput > 0;
    if (!pending) continue;
    const price = priceOf(key);
    if (price) add(price.currency ?? BASE_CURRENCY, tokensCost(m.pricedInput, m.pricedCached, m.pricedOutput, price));
    else t.unpriced = true;
  }
  return t;
}

/** Amounts in several currencies, converted to one where exchange rates allow it. */
export interface Converted {
  currency: string;
  /** The total in `currency`. */
  amount: number;
  /** Amounts that could not be converted for lack of an exchange rate, by currency. */
  unconverted: Record<string, number>;
  /** Currencies whose exchange rate is needed to show one total. */
  missingRates: string[];
}

export function convertAmounts(amounts: Record<string, number>, to: string, rates: ExchangeRates): Converted {
  const out: Converted = { currency: to, amount: 0, unconverted: {}, missingRates: [] };
  const missing = new Set<string>();
  for (const [currency, value] of Object.entries(amounts)) {
    if (!(value > 0)) continue; // nothing to convert (free models)
    if (currency === to) {
      out.amount += value;
      continue;
    }
    const from = rateOf(currency, rates);
    const target = rateOf(to, rates);
    if (from && target) {
      out.amount += (value / from) * target;
    } else {
      out.unconverted[currency] = (out.unconverted[currency] ?? 0) + value;
      if (!from) missing.add(currency);
      if (!target) missing.add(to);
    }
  }
  out.missingRates = [...missing].sort();
  return out;
}

/** "CN¥12.00", or "CN¥12.00 + $0.40" when an exchange rate is missing. */
export function formatConverted(c: Converted): string {
  const others = Object.entries(c.unconverted)
    .filter(([, v]) => v > 0)
    .map(([currency, v]) => formatMoney(v, currency));
  if (c.amount > 0 || !others.length) others.unshift(formatMoney(c.amount, c.currency));
  return others.join(' + ');
}

export function parseUsage(v: unknown): ChatUsage {
  if (!v || typeof v !== 'object') return {};
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);
  const out: ChatUsage = {};
  for (const [key, raw] of Object.entries(v as Record<string, Partial<ModelUsage>>)) {
    if (!raw || typeof raw !== 'object' || !key.includes('::')) continue;
    out[key] = {
      requests: num(raw.requests),
      inputTokens: num(raw.inputTokens),
      cachedTokens: num(raw.cachedTokens),
      outputTokens: num(raw.outputTokens),
      pricedInput: num(raw.pricedInput),
      pricedCached: num(raw.pricedCached),
      pricedOutput: num(raw.pricedOutput),
      reportedUsd: num(raw.reportedUsd),
      estimated: raw.estimated === true,
    };
  }
  return out;
}

/** "950", "12.3k", "1.2M" (as in the chat view). */
export function formatTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return String(Math.round(n));
}

/**
 * "$0.00", "$0.0042", "$1.23", "CN¥8.50", "¥63", "€1,235": small amounts keep two significant digits so they
 * don't read as zero, and large ones drop the cents.
 */
export function formatMoney(amount: number, currency: string = BASE_CURRENCY): string {
  const code = parseCurrency(currency) ?? BASE_CURRENCY;
  let base: Intl.NumberFormat;
  try {
    base = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
  } catch {
    // A code Intl does not know: plain number and code.
    const n = amount > 0 && amount < 0.01 ? Number(amount.toPrecision(2)) : Math.round(Math.max(0, amount) * 100) / 100;
    return `${n} ${code}`;
  }
  const format = (n: number, options: Intl.NumberFormatOptions) => new Intl.NumberFormat('en-US', { style: 'currency', currency: code, ...options }).format(n);
  if (!(amount > 0)) return base.format(0);
  // The smallest unit with the currency's usual decimals: 0.01 for dollars, 1 for yen.
  const smallest = 10 ** -(base.resolvedOptions().maximumFractionDigits ?? 2);
  if (amount < smallest / 100) return `<${format(smallest / 100, { maximumSignificantDigits: 1 })}`;
  if (amount < smallest) return format(amount, { maximumSignificantDigits: 2 });
  if (amount >= 1000) return format(amount, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  return base.format(amount);
}

/** formatMoney in US dollars. */
export function formatUsd(usd: number): string {
  return formatMoney(usd, BASE_CURRENCY);
}
