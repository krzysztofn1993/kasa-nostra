// The state the action that starts a search for tags gives its form, and the
// Polish message of each refusal. Apart from the action because a "use server"
// file may export async functions only, while the form needs the initial state
// too; and so the messages can be tested without a request.
//
// Loaded by the unit tests and by the browser, so it imports relative `.ts`
// paths and the Polish texts of `src/i18n/pl.ts`.

import { tagSearchTexts } from "@/i18n/pl";

import { DATABASE_NOT_CONFIGURED_MESSAGE } from "../transactions/approval-action-state.ts";
import {
  TAG_SEARCH_MAX_MONTHS,
  type TagSearchField,
  type TagSearchPeriodProblem,
} from "./search-period.ts";
import type { TagJobStates } from "./search-state.ts";

export type TagSearchActionState =
  | { status: "idle" }
  /** The search started; `jobs` is what the page follows from now on. */
  | { status: "saved"; message: string; jobs: TagJobStates }
  | {
      status: "error";
      message: string;
      /** Set when a date was refused, for its field. */
      field?: TagSearchField;
      /** Set when a search runs already, so the page follows that one. */
      jobs?: TagJobStates;
    };

export const initialTagSearchActionState: TagSearchActionState = { status: "idle" };

/** The state after a search started. */
export function tagSearchStartedState(jobs: TagJobStates): TagSearchActionState {
  return { status: "saved", message: tagSearchTexts.started, jobs };
}

/** Why no search started, apart from the dates. */
export type TagSearchProblem =
  | "already-running"
  | "model-off"
  | "start-failed"
  | "database-not-configured";

/** The refusal of the period, at the field to correct. */
export function tagSearchPeriodErrorState({
  reason,
  field,
}: {
  reason: TagSearchPeriodProblem;
  field: TagSearchField;
}): TagSearchActionState {
  const messages: Record<TagSearchPeriodProblem, string> = {
    "dates-missing": tagSearchTexts.dateMissing[field],
    "dates-reversed": tagSearchTexts.datesReversed,
    "period-too-long": tagSearchTexts.periodTooLong(TAG_SEARCH_MAX_MONTHS),
  };
  return { status: "error", message: messages[reason], field };
}

/** Any other refusal, with the jobs when a search runs already. */
export function tagSearchErrorState(
  problem: TagSearchProblem,
  jobs: TagJobStates,
): TagSearchActionState {
  switch (problem) {
    case "already-running":
      return { status: "error", message: tagSearchTexts.alreadyRunning, jobs };
    case "model-off":
      return { status: "error", message: tagSearchTexts.modelOff };
    case "start-failed":
      return { status: "error", message: tagSearchTexts.startFailed };
    case "database-not-configured":
      return { status: "error", message: DATABASE_NOT_CONFIGURED_MESSAGE };
  }
}
