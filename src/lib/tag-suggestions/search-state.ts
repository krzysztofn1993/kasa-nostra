// The jobs of the app that ask the local model about tags, in the memory of
// this server process: a search in a period the user chose (`search`) and the
// questions after "Pobierz teraz" (`download`), each `running` with its
// progress, then `finished` with its numbers or `failed` with a code for a
// while. The page of the proposals and the endpoint it polls read it. It is
// lost on a restart, together with the jobs it stands for; the pass of the
// bank scheduler is never in it.
//
// - One search at a time: another is refused while one runs. A download is
//   never held back: the newer one takes the place of the one before, whose
//   later news are then ignored.
// - `trackTagJob` ends the state however the job ends, so none stays
//   `running` without a job, and a job that could not be queued leaves none.
//
// Loaded by the unit and database tests, so it imports only relative `.ts`
// paths, and from the pass only types.

import { loggableErrorCode } from "../error-code.ts";
import type { TagModelPassResult, TagModelProgress } from "./model-pass.ts";
import type { TagPeriod } from "./model-queries.ts";

/** How long the end of a job is remembered, in milliseconds. */
export const TAG_JOB_NOTE_MS = 600_000;

/** What a finished job did, of the numbers of its pass. */
export type TagJobCounts = Pick<
  TagModelPassResult,
  "questions" | "suggested" | "proposals" | "extended" | "failed"
>;

/** A job of the app; `total` is 0 until its lists are chosen. */
export type TagJobState =
  | { state: "running"; period: TagPeriod; done: number; total: number }
  | { state: "finished"; period: TagPeriod; counts: TagJobCounts }
  | { state: "failed"; period: TagPeriod; code: string };

export type TagJobKind = "search" | "download";

/** The state of each kind of job, null for none. */
export type TagJobStates = Record<TagJobKind, TagJobState | null>;

export const NO_TAG_JOBS: TagJobStates = { search: null, download: null };

/** Tells the registry about one job. */
export type TagJob = {
  progress: (progress: TagModelProgress) => void;
  /** The pass is over: finished, or failed when it stopped with a code. */
  end: (result: TagModelPassResult, now: number) => void;
  fail: (code: string, now: number) => void;
  /** The job will not run. */
  forget: () => void;
};

/** `job` tells the entry of a job from one that took its place. */
type Entry = { job: symbol; state: TagJobState; until: number };

// Kept on globalThis so that every copy of this module in one server process
// (the Server Action, the page and the Route Handler may load their own)
// shares one registry, as `modelQueue` is shared.
const GLOBAL_KEY = "__knTagJobs";

type RegistryHolder = { [GLOBAL_KEY]?: Map<TagJobKind, Entry> };

function registry(): Map<TagJobKind, Entry> {
  const holder = globalThis as typeof globalThis & RegistryHolder;
  holder[GLOBAL_KEY] ??= new Map();
  return holder[GLOBAL_KEY];
}

function stateOf(kind: TagJobKind, now: number): TagJobState | null {
  const entries = registry();
  const entry = entries.get(kind);
  if (entry === undefined) {
    return null;
  }
  if (entry.until <= now) {
    entries.delete(kind);
    return null;
  }
  return entry.state;
}

/** The jobs at `now`; the end of one is forgotten after `TAG_JOB_NOTE_MS`. */
export function tagJobStates(now: number): TagJobStates {
  return { search: stateOf("search", now), download: stateOf("download", now) };
}

/** Whether a job runs. */
export function tagJobRuns(states: TagJobStates): boolean {
  return states.search?.state === "running" || states.download?.state === "running";
}

function openJob(kind: TagJobKind, period: TagPeriod): TagJob {
  const entries = registry();
  const job = Symbol(kind);
  entries.set(kind, {
    job,
    state: { state: "running", period, done: 0, total: 0 },
    until: Infinity,
  });
  const own = () => entries.get(kind)?.job === job;
  const set = (state: TagJobState, until: number) => {
    if (own()) {
      entries.set(kind, { job, state, until });
    }
  };
  const fail = (code: string, now: number) =>
    set({ state: "failed", period, code }, now + TAG_JOB_NOTE_MS);
  return {
    progress: ({ done, total }) => set({ state: "running", period, done, total }, Infinity),
    end: (result, now) => {
      if (result.stopped !== null) {
        fail(result.stopped, now);
        return;
      }
      const { questions, suggested, proposals, extended, failed } = result;
      set(
        {
          state: "finished",
          period,
          counts: { questions, suggested, proposals, extended, failed },
        },
        now + TAG_JOB_NOTE_MS,
      );
    },
    fail,
    forget: () => {
      if (own()) {
        entries.delete(kind);
      }
    },
  };
}

/**
 * Marks a job running and gives it to `schedule`, which queues it; a
 * `schedule` that throws leaves no mark, and its error goes on.
 */
function openScheduled(
  kind: TagJobKind,
  period: TagPeriod,
  schedule: (job: TagJob) => void,
): void {
  const job = openJob(kind, period);
  try {
    schedule(job);
  } catch (error) {
    job.forget();
    throw error;
  }
}

/** Starts a search, or gives false when one runs already. */
export function openTagSearch(
  period: TagPeriod,
  now: number,
  schedule: (job: TagJob) => void,
): boolean {
  if (stateOf("search", now)?.state === "running") {
    return false;
  }
  openScheduled("search", period, schedule);
  return true;
}

/** Starts the questions after a download, in place of those of the one before. */
export function openTagDownload(period: TagPeriod, schedule: (job: TagJob) => void): void {
  openScheduled("download", period, schedule);
}

/** Runs the pass of `job` and keeps its state, which ends whether the pass gives a result or throws. */
export async function trackTagJob(
  job: TagJob,
  pass: (onProgress: TagJob["progress"]) => Promise<TagModelPassResult>,
): Promise<TagModelPassResult> {
  try {
    const result = await pass(job.progress);
    job.end(result, Date.now());
    return result;
  } catch (error) {
    job.fail(`failed:${loggableErrorCode(error)}`, Date.now());
    throw error;
  }
}
