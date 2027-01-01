// The state the actions about a card of the page "Propozycje tagów" give it,
// and the Polish message of each outcome. Apart from the actions because a
// "use server" file may export async functions only, while the card needs the
// initial state too; and so the messages can be tested without a request.
//
// Loaded by the unit tests and by the browser, so it imports relative `.ts`
// paths and the Polish texts of `src/i18n/pl.ts`, and from the write modules
// only types.

import { tagProposalTexts, tagTexts } from "@/i18n/pl";

import { TAG_NAME_MAX_LENGTH } from "../tags/tag-name.ts";
import {
  DATABASE_NOT_CONFIGURED_MESSAGE,
  WRITE_FAILED_MESSAGE,
} from "../transactions/approval-action-state.ts";
import type {
  AcceptTagProposalResult,
  DecideTagSuggestionsResult,
  RejectTagProposalResult,
} from "./proposal-write.ts";

export type TagProposalActionState =
  | { status: "idle" }
  | { status: "saved"; message: string }
  | {
      status: "error";
      message: string;
      /** Set when the name was refused, for its field. */
      field?: "name";
    };

export const initialTagProposalActionState: TagProposalActionState = { status: "idle" };

/** Why a decision about a card wrote nothing: a refusal of its write, no database, or a failure. */
export type TagProposalActionProblem =
  | Extract<AcceptTagProposalResult, { ok: false }>["reason"]
  | Extract<RejectTagProposalResult, { ok: false }>["reason"]
  | Extract<DecideTagSuggestionsResult, { ok: false }>["reason"]
  | "database-not-configured"
  | "write-failed";

function describeProblem(problem: TagProposalActionProblem): { message: string; field?: "name" } {
  switch (problem) {
    case "name-required":
      return { message: tagTexts.nameRequired, field: "name" };
    case "name-too-long":
      return { message: tagTexts.nameTooLong(TAG_NAME_MAX_LENGTH), field: "name" };
    case "nothing-ticked":
      return { message: tagProposalTexts.nothingTicked };
    case "not-found":
      return { message: tagProposalTexts.gone };
    case "not-pending":
      return { message: tagProposalTexts.decided };
    case "items-changed":
      return { message: tagProposalTexts.itemsChanged };
    case "database-not-configured":
      return { message: DATABASE_NOT_CONFIGURED_MESSAGE };
    case "write-failed":
      return { message: WRITE_FAILED_MESSAGE };
  }
}

/** The error state for this problem. */
export function tagProposalErrorState(problem: TagProposalActionProblem): TagProposalActionState {
  return { status: "error", ...describeProblem(problem) };
}

/** Whether the refusal means that the page shows a card as it no longer is. */
export function isStaleCard(problem: TagProposalActionProblem): boolean {
  return problem === "not-found" || problem === "not-pending" || problem === "items-changed";
}

/** The state after the tag was put on `changed` transactions and rejected for `rejected`. */
export function tagGroupDecidedState(
  name: string,
  { changed, rejected, ticked }: { changed: number; rejected: number; ticked: number },
): TagProposalActionState {
  return {
    status: "saved",
    message:
      ticked === 0
        ? tagProposalTexts.rejectedExisting(name, rejected)
        : tagProposalTexts.accepted(name, changed, rejected),
  };
}

/** The state after the proposal of the new tag `name` was rejected. */
export function tagProposalRejectedState(name: string): TagProposalActionState {
  return { status: "saved", message: tagProposalTexts.rejectedNew(name) };
}
