import { describe, expect, it } from "vitest";

import { tagProposalTexts, tagTexts, termGlossary } from "@/i18n/pl";
import {
  isStaleCard,
  tagGroupDecidedState,
  type TagProposalActionProblem,
  tagProposalErrorState,
  tagProposalRejectedState,
} from "@/lib/tag-suggestions/proposal-action-state";
import {
  DATABASE_NOT_CONFIGURED_MESSAGE,
  WRITE_FAILED_MESSAGE,
} from "@/lib/transactions/approval-action-state";

const problems: [TagProposalActionProblem, string, stale: boolean][] = [
  ["name-required", tagTexts.nameRequired, false],
  ["name-too-long", tagTexts.nameTooLong(60), false],
  ["nothing-ticked", tagProposalTexts.nothingTicked, false],
  ["not-found", tagProposalTexts.gone, true],
  ["not-pending", tagProposalTexts.decided, true],
  ["items-changed", tagProposalTexts.itemsChanged, true],
  ["database-not-configured", DATABASE_NOT_CONFIGURED_MESSAGE, false],
  ["write-failed", WRITE_FAILED_MESSAGE, false],
];

describe("the answer of a decision about a card of the proposals of tags", () => {
  it.each(problems)("gives %s its message", (problem, message, stale) => {
    const state = tagProposalErrorState(problem);
    // Only a refused name goes under its field.
    expect(state).toEqual(
      problem === "name-required" || problem === "name-too-long"
        ? { status: "error", message, field: "name" }
        : { status: "error", message },
    );
    expect(isStaleCard(problem)).toBe(stale);
  });

  it("gives each refusal a message of its own", () => {
    expect(new Set(problems.map(([, message]) => message)).size).toBe(problems.length);
  });

  it.each([
    [
      { changed: 4, rejected: 7, ticked: 4 },
      "Dodano tag „wyjazd A” do 4 transakcji. Odrzucono go dla 7 transakcji.",
    ],
    [{ changed: 1, rejected: 0, ticked: 1 }, "Dodano tag „wyjazd A” do 1 transakcji."],
    [
      { changed: 0, rejected: 0, ticked: 2 },
      "Bez zmian: zaznaczone transakcje mają już tag „wyjazd A”.",
    ],
    [
      { changed: 0, rejected: 3, ticked: 0 },
      "Odrzucono tag „wyjazd A” dla 3 transakcji. Nie wróci do nich jako podpowiedź.",
    ],
  ])("says what %o did", (counts, message) => {
    expect(tagGroupDecidedState("wyjazd A", counts)).toEqual({ status: "saved", message });
  });

  it("says that a rejected new tag does not come back", () => {
    expect(tagProposalRejectedState("wyjazd A")).toEqual({
      status: "saved",
      message: "Odrzucono propozycję tagu „wyjazd A”. Ta grupa nie wróci.",
    });
  });

  it("explains the proposals of tags in the glossary", () => {
    expect(termGlossary.tagProposal).toContain("dopóki nie zatwierdzisz");
  });
});

describe("the sentence over the buttons of a card", () => {
  it.each([
    ["new", 4, 7, ["utworzy ten tag", "do 4 transakcji", "Niezaznaczone (7)", "odrzucony"]],
    ["existing", 4, 7, ["doda ten tag do 4 transakcji", "Niezaznaczone (7)", "odrzucony"]],
  ] as const)("says for a %s tag what happens to the unticked ones", (kind, ticked, unticked, parts) => {
    for (const part of parts) {
      expect(tagProposalTexts.effect(kind, ticked, unticked)).toContain(part);
    }
  });

  it("speaks of no rejection when all are ticked, and asks for a tick when none is", () => {
    expect(tagProposalTexts.effect("new", 11, 0)).not.toContain("odrzucony");
    expect(tagProposalTexts.effect("existing", 0, 3)).toContain("zaznacz co najmniej jedną");
  });
});
