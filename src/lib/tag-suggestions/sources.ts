// The sources of the suggestions of tags. Loaded by plain `node` scripts and
// the database tests, so it imports only relative `.ts` paths.

import type { tagSuggestionSource } from "../db/schema.ts";

/** Where a suggestion of a tag comes from. */
export type TagSuggestionSource = (typeof tagSuggestionSource.enumValues)[number];

/** The sources of the history, the only ones a run of the history adds and withdraws. */
export const HISTORY_TAG_SOURCES = ["exact_history", "similar_history"] as const satisfies readonly TagSuggestionSource[];
