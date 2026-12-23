// The suggestions of tags from the history after a write: the one entry point
// after a download from a bank ("Pobierz teraz" and the hours of the
// scheduler), after a write that adds a transaction or changes its description
// or date, and after a change of the tags of transactions, which changes what
// the history gives for the others. That last one is narrowed to the changed
// tags, since the action waits for the run.
//
// It runs after the write, outside its database transaction, and never breaks
// its caller: the write is done whatever happens here. A failure is logged by
// its code only (never a description, a name or the message of the database,
// which may carry them) and given as `{ failed: true }`; the next run catches
// up. The model is not asked here.
//
// Loaded by plain `node` (the scheduler) and by the database tests, so it
// imports only packages and relative `.ts` paths.

import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { loggableErrorCode } from "../error-code.ts";
import {
  applyTagSuggestions,
  type ApplyTagSuggestionsInput,
  type ApplyTagSuggestionsSummary,
} from "./apply-write.ts";

/** What added or changed the transactions, or changed their tags. */
export type TagSuggestionTrigger =
  | "bank_sync"
  | "scheduled"
  | "held_record"
  | "settings"
  | "manual_entry"
  | "tags_changed";

/** What a run did, or that it failed, with the code it was logged with. */
export type TagSuggestionRunResult = ApplyTagSuggestionsSummary | { failed: true; code: string };

/**
 * Runs the suggestions of the history (`applyTagSuggestions`) and gives what
 * the run did; a failure is logged with its code and given as
 * `{ failed: true }`, never thrown.
 */
export async function suggestTags(
  db: NodePgDatabase,
  input: ApplyTagSuggestionsInput,
  trigger: TagSuggestionTrigger,
): Promise<TagSuggestionRunResult> {
  try {
    return await applyTagSuggestions(db, input);
  } catch (error) {
    const code = loggableErrorCode(error);
    console.error(`Suggesting tags failed: trigger=${trigger} code=${code}`);
    return { failed: true, code };
  }
}

/** Whether a run failed. */
export function tagSuggestionsFailed(
  result: TagSuggestionRunResult,
): result is { failed: true; code: string } {
  return "failed" in result;
}
