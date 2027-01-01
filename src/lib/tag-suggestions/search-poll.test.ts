// How the page follows a search: the answer of the endpoint as the registry
// gives it, anything else no answer; it waits while a job runs, longer than the
// deadline of a search, and refreshes once none does, also after a failure.

import { describe, expect, it } from "vitest";

import { TAG_SEARCH_DEADLINE_MS } from "@/lib/tag-suggestions/model-pass";
import {
  nextTagSearchPollStep,
  readTagSearchResponse,
  TAG_SEARCH_POLL_MAX_MS,
  type TagSearchPollOutcome,
} from "@/lib/tag-suggestions/search-poll";
import type { TagJobState } from "@/lib/tag-suggestions/search-state";

const period = { from: "2025-07-01", to: "2025-07-31" };
const running: TagJobState = { state: "running", period, done: 4, total: 12 };
const finished: TagJobState = {
  state: "finished",
  period,
  counts: { questions: 12, suggested: 0, proposals: 1, extended: 0, failed: 0 },
};
const failed: TagJobState = { state: "failed", period, code: "model-busy" };

const jobs = (
  search: TagJobState | null,
  download: TagJobState | null = null,
): TagSearchPollOutcome => ({ kind: "jobs", jobs: { search, download } });

describe("nextTagSearchPollStep", () => {
  it("waits while a job runs and refreshes once none does", () => {
    const wait = { kind: "wait", failures: 0 };
    expect(nextTagSearchPollStep(jobs(running), 2, 2_000)).toEqual(wait);
    expect(nextTagSearchPollStep(jobs(finished, running), 0, 2_000)).toEqual(wait);
    for (const ended of [jobs(finished), jobs(failed), jobs(null), jobs(null, finished)]) {
      expect(nextTagSearchPollStep(ended, 0, 2_000)).toEqual({ kind: "refresh" });
    }
  });

  it("asks for 32 minutes, longer than a search may take", () => {
    expect(TAG_SEARCH_POLL_MAX_MS).toBe(32 * 60 * 1000);
    expect(TAG_SEARCH_DEADLINE_MS).toBe(30 * 60 * 1000);
    expect(nextTagSearchPollStep(jobs(running), 0, TAG_SEARCH_POLL_MAX_MS - 1)).toMatchObject({
      kind: "wait",
    });
    expect(nextTagSearchPollStep(jobs(running), 0, TAG_SEARCH_POLL_MAX_MS)).toEqual({
      kind: "stop",
    });
  });

  it("stops on the sign-in page and after the third failed poll in a row", () => {
    expect(nextTagSearchPollStep({ kind: "not-json" }, 0, 2_000)).toEqual({ kind: "stop" });
    expect(nextTagSearchPollStep({ kind: "error" }, 1, 2_000)).toEqual({
      kind: "wait",
      failures: 2,
    });
    expect(nextTagSearchPollStep({ kind: "error" }, 2, 2_000)).toEqual({ kind: "stop" });
  });
});

describe("readTagSearchResponse", () => {
  it("reads every state of a job", async () => {
    for (const search of [running, finished, failed, null]) {
      const body = { search, download: null };
      await expect(readTagSearchResponse(Response.json(body))).resolves.toEqual({
        kind: "jobs",
        jobs: body,
      });
    }
  });

  it("takes another body or a page of HTML for no answer, and an HTTP error for a failed poll", async () => {
    await expect(readTagSearchResponse(Response.json({ search: null }))).resolves.toEqual({
      kind: "not-json",
    });
    const html = new Response("<!DOCTYPE html>", { headers: { "Content-Type": "text/html" } });
    await expect(readTagSearchResponse(html)).resolves.toEqual({ kind: "not-json" });
    await expect(readTagSearchResponse(new Response(null, { status: 500 }))).resolves.toEqual({
      kind: "error",
    });
  });
});
