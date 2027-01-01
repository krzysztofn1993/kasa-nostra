// The questions to the model about tags, one list of transactions after
// another: a period cut into windows (`windows.ts`), the newest first, each
// asked about (`model.ts`) and its answer written (`model-answer-write.ts`).
// This only leads the pass and writes nothing itself. The bank scheduler runs
// it after the pass of the categories, and the app after "Pobierz teraz", for
// the windows with new transactions only (`runTagModelNow`), and for a period
// the user chose, every window again (`runTagSearch`).
//
// - Before the first question the model must be in the home network
//   (`assertLocalModel`).
// - A window is asked about while one of its transactions has no answer, or
//   always with `askAgain`; the windows are chosen once, at the start.
// - Each question is one job of the model queue with the gate across
//   processes, so the chat waits for one question at most, with a pause of
//   `pauseMs` between two. The answer is written after the gate is freed.
// - A question the model server answers with an error (`model-failed`) is
//   counted as `failed` and leaves no record, and the pass goes on, so one bad
//   list does not keep the older ones from being asked; two in a row end it.
// - A model that cannot be reached, is busy past the limit of waiting, refuses
//   or times out, an abort of `signal` and an error of the database end the
//   pass at once, without a record of that question.
//
// It never throws: what it did and why it stopped come back as numbers and a
// code, which is all its callers log.
//
// Imports only packages and relative `.ts` paths, so plain `node` (the
// scheduler) and the database tests load it.

import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { stopCode } from "../category-suggestions/model-pass.ts";
import { dayInWarsaw } from "../dates/day.ts";
import { loggableErrorCode } from "../error-code.ts";
import { addDays } from "../fixed-plan/recurrence.ts";
import type { TransactionId } from "../ids.ts";
import type { ModelClient } from "../model/client.ts";
import type { ModelConfig, ModelConfigResult } from "../model/config.ts";
import { pause } from "../model/gpu-lock.ts";
import { assertLocalModel, type HostLookup } from "../model/private-network.ts";
import { type ModelGate, ModelGateTimeoutError, type ModelQueue } from "../model/queue.ts";
import { askTagModel, buildTagRequest, type CheckedTagAnswer, offeredTagNames } from "./model.ts";
import { recordTagModelAnswer } from "./model-answer-write.ts";
import {
  readTagQuestionRows,
  readTagsWithUses,
  type TagPeriod,
  type TagPeriodRow,
} from "./model-queries.ts";
import { type TagJob, trackTagJob } from "./search-state.ts";
import { tagWindowsToAsk } from "./windows.ts";

/** The most questions of a pass of the scheduler. */
export const TAG_MODEL_PASS_LIMIT = 20;

/** The pause between two questions of a pass, so the GPU is not held without a break. */
export const TAG_MODEL_PASS_PAUSE_MS = 5_000;

/** The most questions after one download. */
export const TAG_MODEL_NOW_LIMIT = 5;

/** The deadline of a search in a chosen period, from its start. */
export const TAG_SEARCH_DEADLINE_MS = 1_800_000;

/** The days the model looks at by itself, today included. */
export const TAG_MODEL_PERIOD_DAYS = 90;

/** The failed questions in a row that end a pass. */
const MAX_FAILED_IN_ROW = 2;

/** The last `TAG_MODEL_PERIOD_DAYS` days in Poland at `now`. */
export function recentTagPeriod(now: Date): TagPeriod {
  const today = dayInWarsaw(now);
  return { from: addDays(today, 1 - TAG_MODEL_PERIOD_DAYS), to: today };
}

/** How many of the questions of a pass are over, answered or failed. */
export type TagModelProgress = { done: number; total: number };

export type TagModelPassOptions = {
  /** The place of the model, checked before the first question. */
  config: Pick<ModelConfig, "baseUrl" | "model">;
  client: ModelClient;
  queue: ModelQueue;
  /** The gate across processes, shared with the chat; none in tests without one. */
  gate?: ModelGate;
  period: TagPeriod;
  limit?: number;
  pauseMs?: number;
  /** Asks only about windows that hold one of these transactions. */
  onlyWith?: readonly TransactionId[];
  /** Asks also about windows whose every transaction has an answer. */
  askAgain?: boolean;
  /** Called once the windows are chosen, and after each question. */
  onProgress?: (progress: TagModelProgress) => void;
  signal?: AbortSignal;
  /** The lookup of the host of the model; the system's unless a test gives one. */
  lookup?: HostLookup;
  /** Waits `ms` or until `signal` aborts; a test may give its own. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

/**
 * What a pass did: the questions answered, what the answers left (as
 * `TagModelAnswerSummary`), the answers without a valid group though the model
 * named one (`invalidAnswer`), the questions the model server answered with an
 * error (`failed`, not among `questions`), and why it stopped early (a code),
 * or null.
 */
export type TagModelPassResult = {
  questions: number;
  suggested: number;
  proposals: number;
  extended: number;
  dropped: number;
  invalidAnswer: number;
  failed: number;
  stopped: string | null;
};

/**
 * The code an error outside a question to the model ends the pass with: an
 * abort, a gate busy for too long, else a failure of the database, by its code
 * only, never its message.
 */
function errorCode(error: unknown, signal: AbortSignal | undefined): string {
  return signal?.aborted === true || error instanceof ModelGateTimeoutError
    ? stopCode(error, signal)
    : `failed:${loggableErrorCode(error)}`;
}

/** Asks one question as one job of the queue; gives the error of the model as a value. */
async function ask(
  window: readonly TagPeriodRow[],
  tagNames: readonly string[],
  { client, queue, gate, signal }: TagModelPassOptions,
): Promise<{ answer: CheckedTagAnswer } | { error: unknown }> {
  const built = buildTagRequest(window, tagNames);
  // An error of the gate (its database) is thrown, so it is never taken for
  // one of the model.
  return queue.run(
    async () => {
      try {
        return { answer: await askTagModel(client, built, signal) };
      } catch (error) {
        return { error };
      }
    },
    { signal, gate },
  );
}

/** Asks the model about the tags of the transactions of a period, one list at a time. */
export async function runTagModelPass(
  db: NodePgDatabase,
  options: TagModelPassOptions,
): Promise<TagModelPassResult> {
  const { signal } = options;
  const limit = options.limit ?? TAG_MODEL_PASS_LIMIT;
  const pauseMs = options.pauseMs ?? TAG_MODEL_PASS_PAUSE_MS;
  const wait = options.wait ?? pause;
  const result: TagModelPassResult = {
    questions: 0,
    suggested: 0,
    proposals: 0,
    extended: 0,
    dropped: 0,
    invalidAnswer: 0,
    failed: 0,
    stopped: null,
  };
  if (signal?.aborted === true) {
    return { ...result, stopped: "aborted" };
  }

  try {
    await assertLocalModel(options.config, options.lookup);
  } catch (error) {
    return { ...result, stopped: stopCode(error, signal) };
  }

  try {
    const rows = await readTagQuestionRows(db, options.period);
    const windows = tagWindowsToAsk(rows, {
      onlyWith: options.onlyWith,
      askAgain: options.askAgain,
    }).slice(0, limit);
    options.onProgress?.({ done: 0, total: windows.length });
    let failedInRow = 0;
    for (const [index, window] of windows.entries()) {
      if (index > 0) {
        try {
          await wait(pauseMs, signal);
        } catch {
          return { ...result, stopped: "aborted" };
        }
      }
      // Read for each question: the user may tag while the pass runs.
      const tagNames = offeredTagNames(
        await readTagsWithUses(db),
        window.map((row) => row.day),
      );
      const asked = await ask(window, tagNames, options);
      if ("error" in asked) {
        const code = stopCode(asked.error, signal);
        if (code !== "model-failed") {
          return { ...result, stopped: code };
        }
        result.failed += 1;
        failedInRow += 1;
        if (failedInRow === MAX_FAILED_IN_ROW) {
          return { ...result, stopped: code };
        }
      } else {
        failedInRow = 0;
        const written = await recordTagModelAnswer(db, {
          asked: window.map((row) => row.id),
          groups: asked.answer.groups,
        });
        result.questions += 1;
        result.suggested += written.suggested;
        result.proposals += written.proposals;
        result.extended += written.extended;
        result.dropped += written.dropped;
        result.invalidAnswer += asked.answer.outcome === "invalid" ? 1 : 0;
      }
      options.onProgress?.({ done: index + 1, total: windows.length });
    }
  } catch (error) {
    return { ...result, stopped: errorCode(error, signal) };
  }
  return result;
}

/** The numbers of a pass for a log, `key=value…`: counts and a code only. */
export function describeTagModelPass(result: TagModelPassResult): string {
  return [
    `questions=${result.questions}`,
    `suggested=${result.suggested}`,
    `proposals=${result.proposals}`,
    `extended=${result.extended}`,
    `dropped=${result.dropped}`,
    `invalid_answer=${result.invalidAnswer}`,
    `failed=${result.failed}`,
    ...(result.stopped === null ? [] : [`stopped code=${result.stopped}`]),
  ].join(" ");
}

/** What a pass of the app is given; it chooses the windows itself, and tells `job` how it goes. */
type TagJobOptions = Omit<
  TagModelPassOptions,
  "onlyWith" | "askAgain" | "limit" | "pauseMs" | "onProgress"
>;

/**
 * The pass after a download of the transactions `ids`: the windows of the last
 * days that hold one of them, at most `TAG_MODEL_NOW_LIMIT`, without a pause.
 * Logs its numbers; never throws.
 */
export async function runTagModelNow(
  db: NodePgDatabase,
  job: TagJob,
  ids: readonly TransactionId[],
  options: TagJobOptions,
): Promise<TagModelPassResult> {
  const result = await trackTagJob(job, (onProgress) =>
    runTagModelPass(db, {
      ...options,
      onProgress,
      onlyWith: ids,
      limit: TAG_MODEL_NOW_LIMIT,
      pauseMs: 0,
    }),
  );
  console.log(`Tags from the model after a download: ${describeTagModelPass(result)}`);
  return result;
}

/**
 * The search in a period the user chose: every window of it, also one the
 * model answered before, without a limit or a pause. Logs its numbers; never
 * throws.
 */
export async function runTagSearch(
  db: NodePgDatabase,
  job: TagJob,
  options: TagJobOptions,
): Promise<TagModelPassResult> {
  const result = await trackTagJob(job, (onProgress) =>
    runTagModelPass(db, { ...options, onProgress, askAgain: true, limit: Infinity, pauseMs: 0 }),
  );
  console.log(`Tags from the model in a chosen period: ${describeTagModelPass(result)}`);
  return result;
}

/** The pass of an hour of the scheduler by the model setting, as `ScheduledModelPass`. */
export type ScheduledTagModelPass =
  | { state: "off" }
  | { state: "misconfigured"; variables: string[] }
  | { state: "ran"; result: TagModelPassResult };

/** Runs the pass of an hour of the scheduler, when the model setting allows it. */
export async function runScheduledTagModelPass(
  db: NodePgDatabase,
  config: ModelConfigResult,
  options: Omit<TagModelPassOptions, "config" | "client"> & {
    createClient: (config: ModelConfig) => ModelClient;
  },
): Promise<ScheduledTagModelPass> {
  if (!config.ok) {
    return config.disabled
      ? { state: "off" }
      : { state: "misconfigured", variables: config.variables };
  }
  const { createClient, ...rest } = options;
  return {
    state: "ran",
    result: await runTagModelPass(db, { ...rest, config, client: createClient(config) }),
  };
}
