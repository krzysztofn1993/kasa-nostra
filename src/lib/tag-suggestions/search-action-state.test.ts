// The answers of "Szukaj" in Polish: a refused day at its field, a search that
// runs already with the jobs the page then follows, and the other refusals.

import { describe, expect, it } from "vitest";

import {
  tagSearchErrorState,
  tagSearchPeriodErrorState,
  tagSearchStartedState,
} from "@/lib/tag-suggestions/search-action-state";
import type { TagJobStates } from "@/lib/tag-suggestions/search-state";

const JOBS: TagJobStates = {
  search: {
    state: "running",
    period: { from: "2025-07-01", to: "2025-07-31" },
    done: 0,
    total: 0,
  },
  download: null,
};

describe("the answers of a search", () => {
  it("say what is wrong with the period at the field to correct", () => {
    expect(tagSearchPeriodErrorState({ reason: "dates-missing", field: "from" })).toEqual({
      status: "error",
      message: "Podaj pierwszy dzień okresu.",
      field: "from",
    });
    expect(tagSearchPeriodErrorState({ reason: "dates-missing", field: "to" })).toEqual({
      status: "error",
      message: "Podaj ostatni dzień okresu.",
      field: "to",
    });
    expect(tagSearchPeriodErrorState({ reason: "dates-reversed", field: "to" })).toEqual({
      status: "error",
      message: "Ostatni dzień okresu nie może być wcześniejszy niż pierwszy.",
      field: "to",
    });
    expect(tagSearchPeriodErrorState({ reason: "period-too-long", field: "to" })).toEqual({
      status: "error",
      message: "Okres może mieć najwyżej 12 miesięcy. Wybierz wcześniejszy ostatni dzień.",
      field: "to",
    });
  });

  it("give the jobs to follow after a start and when a search runs already", () => {
    expect(tagSearchStartedState(JOBS)).toMatchObject({ status: "saved", jobs: JOBS });
    expect(tagSearchErrorState("already-running", JOBS)).toEqual({
      status: "error",
      message: "Szukanie już trwa. Poczekaj, aż się skończy.",
      jobs: JOBS,
    });
  });

  it("have a message for every other refusal, and nothing to follow", () => {
    for (const problem of ["model-off", "start-failed", "database-not-configured"] as const) {
      const state = tagSearchErrorState(problem, JOBS);
      expect(state).toEqual({ status: "error", message: expect.stringMatching(/\.$/) });
    }
  });
});
