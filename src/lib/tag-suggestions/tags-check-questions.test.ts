// The lists of `npm run tags:check` and its verdicts on made-up answers; the
// model is never asked.

import { describe, expect, it } from "vitest";

import type { TransactionId } from "@/lib/ids";
import type { CheckedTagAnswer } from "@/lib/tag-suggestions/model";

import { type TagCheckList, tagCheckLists, tagCheckProblems } from "../../../scripts/tags-check-questions";

function listOf(kind: TagCheckList["expected"]["kind"]): TagCheckList {
  const found = tagCheckLists.find((list) => list.expected.kind === kind);
  if (found === undefined) {
    throw new Error(`No list expects ${kind}.`);
  }
  return found;
}

const answer = (name: string, transactionIds: Iterable<TransactionId>): CheckedTagAnswer => ({
  outcome: "groups",
  groups: [{ name, transactionIds: [...transactionIds] }],
});
const none: CheckedTagAnswer = { outcome: "none", groups: [] };

const trip = listOf("group");
const ordinary = listOf("none");
const late = listOf("existing");
const others = (list: TagCheckList) =>
  list.rows.map((row) => row.id).filter((id) => !list.marked.has(id));

describe("tagCheckProblems", () => {
  it("passes a trip only with exactly its transactions in one group", () => {
    expect(tagCheckProblems(trip, answer("wyjazd", trip.marked))).toEqual([]);
    expect(tagCheckProblems(trip, answer("wyjazd", [...trip.marked].slice(1)))).toEqual([
      "1 transactions of the trip are missing",
    ]);
    expect(tagCheckProblems(trip, answer("wyjazd", [...trip.marked, others(trip)[0]]))).toEqual([
      "1 other transactions are added",
    ]);
    expect(tagCheckProblems(trip, none)).toEqual(["no group"]);
    expect(tagCheckProblems(trip, { outcome: "invalid", groups: [] })).toEqual([
      "the answer is invalid",
    ]);
  });

  it("passes ordinary expenses only without a group", () => {
    expect(ordinary.marked.size).toBe(0);
    expect(tagCheckProblems(ordinary, none)).toEqual([]);
    expect(tagCheckProblems(ordinary, answer("zakupy", others(ordinary)))).toHaveLength(1);
  });

  it("passes late expenses only under the name of the existing tag", () => {
    const [name] = late.tagNames;
    expect(tagCheckProblems(late, answer(name, late.marked))).toEqual([]);
    expect(tagCheckProblems(late, answer("wyjazd", late.marked))).toEqual([
      "the name of the existing tag is not used",
    ]);
    expect(tagCheckProblems(late, answer(name, [...late.marked].slice(1)))).toHaveLength(1);
  });
});
