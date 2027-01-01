// The registry of the jobs that ask the model about tags: one search at a
// time, whose end is remembered for 10 minutes from the clock given; a job that
// could not be queued, failed or threw never stays running and never holds up
// the next one; and a download that starts while another runs takes its place.

import { beforeEach, describe, expect, it } from "vitest";

import type { TagModelPassResult } from "@/lib/tag-suggestions/model-pass";
import {
  NO_TAG_JOBS,
  openTagDownload,
  openTagSearch,
  TAG_JOB_NOTE_MS,
  type TagJob,
  tagJobRuns,
  tagJobStates,
  trackTagJob,
} from "@/lib/tag-suggestions/search-state";

const PERIOD = { from: "2025-07-01", to: "2025-07-31" };
const OTHER = { from: "2024-07-01", to: "2024-07-31" };
const NOW = 1_800_000_000_000;

const RESULT: TagModelPassResult = {
  questions: 3,
  suggested: 2,
  proposals: 1,
  extended: 0,
  dropped: 4,
  invalidAnswer: 1,
  failed: 1,
  stopped: null,
};
const FINISHED = {
  state: "finished",
  period: PERIOD,
  counts: { questions: 3, suggested: 2, proposals: 1, extended: 0, failed: 1 },
};
const RUNNING = { state: "running", period: PERIOD, done: 0, total: 0 };

beforeEach(() => {
  // The registry lives on globalThis for the whole process: each test starts empty.
  (globalThis as { __knTagJobs?: Map<unknown, unknown> }).__knTagJobs?.clear();
});

/** Starts a search and gives its job, or null when it was refused. */
function search(period = PERIOD, now = NOW): TagJob | null {
  let opened: TagJob | null = null;
  const started = openTagSearch(period, now, (job) => {
    opened = job;
  });
  expect(started).toBe(opened !== null);
  return opened;
}

function download(period = PERIOD): TagJob {
  const jobs: TagJob[] = [];
  openTagDownload(period, (job) => jobs.push(job));
  return jobs[0];
}

describe("the search", () => {
  it("runs with its progress, and a second one is refused meanwhile", () => {
    expect(tagJobStates(NOW)).toEqual(NO_TAG_JOBS);
    const job = search();
    expect(tagJobStates(NOW).search).toEqual(RUNNING);
    job?.progress({ done: 4, total: 12 });
    const later = NOW + 10 * TAG_JOB_NOTE_MS;
    expect(tagJobStates(later).search).toEqual({ ...RUNNING, done: 4, total: 12 });
    expect(search(OTHER, later)).toBeNull();
    expect(tagJobStates(later).search).toMatchObject({ period: PERIOD, done: 4 });

    job?.end(RESULT, later);
    expect(search(OTHER, later)).not.toBeNull();
    expect(tagJobStates(later).search).toMatchObject({ state: "running", period: OTHER });
  });

  it("is remembered for 10 minutes after its end", () => {
    expect(TAG_JOB_NOTE_MS).toBe(600_000);
    search()?.end(RESULT, NOW);
    expect(tagJobStates(NOW + TAG_JOB_NOTE_MS - 1).search).toEqual(FINISHED);
    expect(tagJobStates(NOW + TAG_JOB_NOTE_MS).search).toBeNull();
    // Gone for good, whatever clock asks next.
    expect(tagJobStates(NOW).search).toBeNull();
  });

  it("is failed when its pass stopped early", () => {
    search()?.end({ ...RESULT, stopped: "model-busy" }, NOW);
    expect(tagJobStates(NOW).search).toEqual({
      state: "failed",
      period: PERIOD,
      code: "model-busy",
    });
    expect(tagJobStates(NOW + TAG_JOB_NOTE_MS).search).toBeNull();
  });

  it("leaves no mark when it cannot be queued, so the next one starts", () => {
    const broken = new Error("Made-up: no request to run after.");
    expect(() =>
      openTagSearch(PERIOD, NOW, () => {
        throw broken;
      }),
    ).toThrow(broken);
    expect(tagJobStates(NOW).search).toBeNull();
    expect(search()).not.toBeNull();
  });
});

describe("trackTagJob", () => {
  it("ends the state with the result of the pass", async () => {
    const job = search() as TagJob;
    const result = await trackTagJob(job, async (onProgress) => {
      onProgress({ done: 1, total: 4 });
      expect(tagJobStates(Date.now()).search).toMatchObject({ done: 1, total: 4 });
      return RESULT;
    });
    expect(result).toBe(RESULT);
    expect(tagJobStates(Date.now()).search).toEqual(FINISHED);
  });

  it("ends the state also when the pass throws, without its message", async () => {
    const error = Object.assign(new Error("Made-up detail."), { code: "57P01" });
    await expect(
      trackTagJob(search() as TagJob, () => Promise.reject(error)),
    ).rejects.toBe(error);
    expect(tagJobStates(Date.now()).search).toEqual({
      state: "failed",
      period: PERIOD,
      code: "failed:57P01",
    });
  });
});

describe("the questions after a download", () => {
  it("run next to a search and never hold it up", () => {
    download();
    expect(tagJobStates(NOW)).toEqual({ search: null, download: RUNNING });
    expect(tagJobRuns(tagJobStates(NOW))).toBe(true);
    expect(search()).not.toBeNull();
  });

  it("take the place of those of an earlier download, whose news are ignored", () => {
    const first = download();
    const second = download(OTHER);
    first.progress({ done: 1, total: 2 });
    first.end(RESULT, NOW);
    first.forget();
    expect(tagJobStates(NOW).download).toEqual({ ...RUNNING, period: OTHER });
    second.end(RESULT, NOW);
    expect(tagJobStates(NOW).download).toMatchObject({ state: "finished", period: OTHER });
    expect(tagJobRuns(tagJobStates(NOW))).toBe(false);
  });
});
