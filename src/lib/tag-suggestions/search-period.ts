// The period of a search for tags the user asks for: two days, both included,
// the last one at most 12 months after the first.
//
// Imports only packages and relative `.ts` paths, and from the reads a type.

import { z } from "zod";

import type { TagPeriod } from "./model-queries.ts";

/** How many months after the first day the last one may be. */
export const TAG_SEARCH_MAX_MONTHS = 12;

/** A field of the form of the search. */
export type TagSearchField = "from" | "to";

/** Why a period cannot be searched. */
export type TagSearchPeriodProblem = "dates-missing" | "dates-reversed" | "period-too-long";

/** The period, or why it is refused and the field to correct. */
export type TagSearchPeriodResult =
  | { ok: true; period: TagPeriod }
  | { ok: false; reason: TagSearchPeriodProblem; field: TagSearchField };

const DateSchema = z.iso.date();

/**
 * The same day a year after `date`, as text to compare days with. The one day
 * another year may lack, 29 February, then sorts after its 28 February and
 * before its 1 March, as it should.
 */
function yearAfter(date: string): string {
  return `${String(Number(date.slice(0, 4)) + 1).padStart(4, "0")}${date.slice(4)}`;
}

/** The period of the two days, `YYYY-MM-DD` as the form gives them; a day that does not exist is missing. */
export function checkSearchPeriod(from: string, to: string): TagSearchPeriodResult {
  if (!DateSchema.safeParse(from).success) {
    return { ok: false, reason: "dates-missing", field: "from" };
  }
  if (!DateSchema.safeParse(to).success) {
    return { ok: false, reason: "dates-missing", field: "to" };
  }
  if (to < from) {
    return { ok: false, reason: "dates-reversed", field: "to" };
  }
  if (to > yearAfter(from)) {
    return { ok: false, reason: "period-too-long", field: "to" };
  }
  return { ok: true, period: { from, to } };
}
