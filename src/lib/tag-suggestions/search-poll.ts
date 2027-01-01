// How the page of the proposals follows the jobs that ask the model about
// tags: the answer of `GET /api/tag-search`, read where it enters, and the
// limit of its polls. The pause between two and when they stop are those of
// the card of a suggested category (`nextModelPollStep`).
//
// Loaded by the browser and the unit tests, so it imports only packages and
// relative `.ts` paths.

import { z } from "zod";

import {
  type ModelPollOutcome,
  type ModelPollStep,
  nextModelPollStep,
  readPollJson,
} from "../category-suggestions/model-poll.ts";
import { tagJobRuns, type TagJobStates } from "./search-state.ts";

/** The page stops asking this long after it started: longer than the deadline of a search. */
export const TAG_SEARCH_POLL_MAX_MS = 1_920_000;

const PeriodSchema = z.strictObject({ from: z.iso.date(), to: z.iso.date() });
const CountSchema = z.int().nonnegative();

const JobStateSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("running"),
    period: PeriodSchema,
    done: CountSchema,
    total: CountSchema,
  }),
  z.strictObject({
    state: z.literal("finished"),
    period: PeriodSchema,
    counts: z.strictObject({
      questions: CountSchema,
      suggested: CountSchema,
      proposals: CountSchema,
      extended: CountSchema,
      failed: CountSchema,
    }),
  }),
  z.strictObject({ state: z.literal("failed"), period: PeriodSchema, code: z.string() }),
]);

/** The body of the answer of the endpoint. */
const TagJobStatesSchema: z.ZodType<TagJobStates> = z.strictObject({
  search: JobStateSchema.nullable(),
  download: JobStateSchema.nullable(),
});

/** What one poll gave: the jobs, or why there are none. */
export type TagSearchPollOutcome =
  | { kind: "jobs"; jobs: TagJobStates }
  | Extract<ModelPollOutcome, { kind: "not-json" | "error" }>;

/** Reads the answer of a poll. */
export async function readTagSearchResponse(response: Response): Promise<TagSearchPollOutcome> {
  const read = await readPollJson(response, TagJobStatesSchema);
  return read.kind === "json" ? { kind: "jobs", jobs: read.body } : read;
}

/**
 * What the page does after a poll: it waits while a job runs and refreshes
 * once none does, also after a failure, since the questions before it may have
 * left new cards.
 */
export function nextTagSearchPollStep(
  outcome: TagSearchPollOutcome,
  failures: number,
  elapsedMs: number,
): Exclude<ModelPollStep, { kind: "failed" }> {
  const step = nextModelPollStep(
    outcome.kind === "jobs"
      ? { kind: "state", state: tagJobRuns(outcome.jobs) ? "pending" : "none" }
      : outcome,
    failures,
    elapsedMs,
    TAG_SEARCH_POLL_MAX_MS,
  );
  // Never the step of a failed question: no such state is given above.
  return step.kind === "failed" ? { kind: "refresh" } : step;
}
