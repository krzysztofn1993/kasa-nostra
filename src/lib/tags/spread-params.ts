// The address of the page "Tagi" in one place: which of its two tabs is shown,
// and the dates and the currency of the spread of the tags. The links of the
// tabs, the form and the links to other currencies all follow it.
//
// Each parameter is one value: a repeated key (an array), an empty or a
// malformed value falls back to the list for the tab, and to no bound for a
// date. The form sends an empty date as an empty value. Imports only packages
// and relative `.ts` paths.

import { z } from "zod";

import { DateParamSchema, type SearchParamValues } from "../transactions/filters.ts";
import type { TagSpreadSelection } from "./spread-queries.ts";

/** The tabs of the page: the list of the tags, and the spread of their expenses. */
export type TagView = "list" | "spread";

/** What the address says; the currency is not checked against the accounts yet. */
export type TagPageParams = { view: TagView } & Partial<TagSpreadSelection>;

const DEFAULT_CURRENCY = "PLN";

const ParamsSchema = z.object({
  view: z.literal("spread").optional().catch(undefined),
  from: DateParamSchema.optional().catch(undefined),
  to: DateParamSchema.optional().catch(undefined),
  currency: z.string().min(1).optional().catch(undefined),
});

/** The tab and the selection in the query string; anything not understood is left out. */
export function parseTagPageParams(params: SearchParamValues): TagPageParams {
  const { view, from, to, currency } = ParamsSchema.parse({
    view: params.view,
    from: params.from,
    to: params.to,
    currency: params.currency,
  });
  return {
    view: view ?? "list",
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(currency === undefined ? {} : { currency }),
  };
}

/**
 * The currency of the spread: the requested one when an account has it, else
 * PLN when an account has it, else the first of `currencies` (at least one).
 */
export function chooseSpreadCurrency(
  currencies: readonly string[],
  requested: string | undefined,
): string {
  if (requested !== undefined && currencies.includes(requested)) {
    return requested;
  }
  return currencies.includes(DEFAULT_CURRENCY) ? DEFAULT_CURRENCY : currencies[0];
}

/**
 * The address of the spread with this selection: only what is set, always in
 * the same order, so equal selections give one address.
 */
export function tagSpreadHref({ from, to, currency }: Partial<TagSpreadSelection> = {}): string {
  const params = new URLSearchParams({ view: "spread" });
  for (const [name, value] of Object.entries({ from, to, currency })) {
    if (value !== undefined) {
      params.append(name, value);
    }
  }
  return `/tags?${params.toString()}`;
}
