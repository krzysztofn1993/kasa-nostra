import { describe, expect, it } from "vitest";

import { TagIdSchema, TransactionIdSchema } from "@/lib/ids";
import {
  historyTagCandidates,
  type TaggedTransaction,
  type TagHistoryTransaction,
  tagReach,
  tagsNear,
} from "@/lib/tag-suggestions/history";

const TRIP = TagIdSchema.parse("019a1b2c-3d4e-7f00-8a00-0000000000e1");
const CAR = TagIdSchema.parse("019a1b2c-3d4e-7f00-8a00-0000000000e2");

let next = 0;

/** A made-up expense of 1.00 PLN on 2026-05-05, "sklep przy plaży" unless `fields` say otherwise. */
function transaction(fields: Partial<TagHistoryTransaction> = {}): TagHistoryTransaction {
  next += 1;
  return {
    transactionId: TransactionIdSchema.parse(
      `019a1b2c-3d4e-7f00-8a00-${String(next).padStart(12, "0")}`,
    ),
    day: "2026-05-05",
    description: "sklep przy plaży",
    currency: "PLN",
    amountMinor: -100n,
    ...fields,
  };
}

/** Another transaction with the tag, or with the tag rejected for it. */
function tagged(
  tagId: TaggedTransaction["tagId"],
  fields: Partial<TagHistoryTransaction> = {},
): TaggedTransaction {
  return { ...transaction(fields), tagId };
}

/** The tags suggested for one transaction, each with its source. */
function suggested(
  one: TagHistoryTransaction,
  uses: readonly TaggedTransaction[],
  rejections: readonly TaggedTransaction[] = [],
) {
  return historyTagCandidates([one], uses, rejections).map(({ transactionId, tagId, source }) => {
    expect(transactionId).toBe(one.transactionId);
    return [tagId, source];
  });
}

describe("tagReach", () => {
  it("widens the days of a short use by seven days on both sides", () => {
    expect(tagReach([{ day: "2026-05-07" }, { day: "2026-05-03" }])).toEqual({
      first: "2026-04-26",
      last: "2026-05-14",
    });
    expect(tagReach([{ day: "2026-05-05" }])).toEqual({ first: "2026-04-28", last: "2026-05-12" });
  });

  it("widens a longer use by as many days as it lasted, at most 90", () => {
    // 1 to 31 March is 30 days.
    expect(tagReach([{ day: "2026-03-01" }, { day: "2026-03-31" }])).toEqual({
      first: "2026-01-30",
      last: "2026-04-30",
    });
    expect(tagReach([{ day: "2024-01-01" }, { day: "2026-01-01" }])).toEqual({
      first: "2023-10-03",
      last: "2026-04-01",
    });
  });

  it("is none for a tag with no use", () => {
    expect(tagReach([])).toBeNull();
  });
});

describe("historyTagCandidates", () => {
  it("suggests a tag used 3.–7.05 on 14.05 and not on 15.05, nor before 26.04", () => {
    const uses = [tagged(TRIP, { day: "2026-05-03" }), tagged(TRIP, { day: "2026-05-07" })];
    expect(suggested(transaction({ day: "2026-05-14" }), uses)).toEqual([[TRIP, "exact_history"]]);
    expect(suggested(transaction({ day: "2026-05-15" }), uses)).toEqual([]);
    expect(suggested(transaction({ day: "2026-04-26" }), uses)).toEqual([[TRIP, "exact_history"]]);
    expect(suggested(transaction({ day: "2026-04-25" }), uses)).toEqual([]);
  });

  it("suggests a tag used from January to April 90 days after its last use and not 91", () => {
    const uses = [tagged(CAR, { day: "2026-01-05" }), tagged(CAR, { day: "2026-04-10" })];
    expect(suggested(transaction({ day: "2026-07-09" }), uses)).toEqual([[CAR, "exact_history"]]);
    expect(suggested(transaction({ day: "2026-07-10" }), uses)).toEqual([]);
  });

  it("counts every use of the tag for its reach, also one with another or no description", () => {
    const uses = [
      tagged(TRIP, { day: "2026-05-03" }),
      tagged(TRIP, { day: "2026-05-13", description: null }),
    ];
    // Ten days of use reach ten days further.
    expect(suggested(transaction({ day: "2026-05-23" }), uses)).toEqual([[TRIP, "exact_history"]]);
    expect(suggested(transaction({ day: "2026-05-24" }), uses)).toEqual([]);
  });

  it("compares descriptions regardless of case and spaces", () => {
    expect(suggested(transaction({ description: " SKLEP  przy Plaży " }), [tagged(TRIP)])).toEqual([
      [TRIP, "exact_history"],
    ]);
  });

  it("takes a similar description from 85 % of common words", () => {
    // Six common words of seven are 8571, five of six 8333.
    const seven = tagged(TRIP, { description: "raz dwa trzy cztery pięć sześć siedem" });
    expect(
      suggested(transaction({ description: "raz dwa trzy cztery pięć sześć" }), [seven]),
    ).toEqual([[TRIP, "similar_history"]]);
    const six = tagged(TRIP, { description: "raz dwa trzy cztery pięć sześć" });
    expect(suggested(transaction({ description: "raz dwa trzy cztery pięć" }), [six])).toEqual([]);
  });

  it("does not take one shared word as similar", () => {
    // The digit is no word, so both are the word "zakupy" alone.
    const uses = [tagged(TRIP, { description: "Zakupy 3" })];
    expect(suggested(transaction({ description: "Zakupy 4" }), uses)).toEqual([]);
    // The very same text is enough, however short.
    expect(suggested(transaction({ description: "zakupy 3" }), uses)).toEqual([
      [TRIP, "exact_history"],
    ]);
    // Two words are.
    expect(
      suggested(transaction({ description: "Zakupy domowe 4" }), [
        tagged(TRIP, { description: "Zakupy domowe 3" }),
      ]),
    ).toEqual([[TRIP, "similar_history"]]);
  });

  it("compares only within one currency and direction", () => {
    const uses = [tagged(TRIP)];
    expect(suggested(transaction({ currency: "EUR" }), uses)).toEqual([]);
    expect(suggested(transaction({ amountMinor: 100n }), uses)).toEqual([]);
    expect(suggested(transaction({ amountMinor: 0n }), [tagged(TRIP, { amountMinor: 0n })])).toEqual(
      [],
    );
  });

  it("gives nothing without a description", () => {
    expect(
      suggested(transaction({ description: null }), [tagged(TRIP, { description: null })]),
    ).toEqual([]);
    expect(
      suggested(transaction({ description: "  " }), [tagged(TRIP, { description: "" })]),
    ).toEqual([]);
  });

  it("leaves out a tag that is on the transaction, and gives every other one that fits", () => {
    const one = transaction();
    const uses = [
      { ...one, tagId: TRIP },
      tagged(TRIP),
      tagged(CAR),
      tagged(CAR, { description: "sklep plaży przy" }),
    ];
    // The same description comes before a similar one.
    expect(suggested(one, uses)).toEqual([[CAR, "exact_history"]]);
    expect(suggested(transaction(), uses)).toEqual([
      [TRIP, "exact_history"],
      [CAR, "exact_history"],
    ]);
  });

  it("leaves out a tag rejected for the transaction, also under a description it is still given for", () => {
    const one = transaction();
    const uses = [tagged(TRIP), tagged(TRIP), tagged(CAR)];
    expect(suggested(one, uses, [{ ...one, tagId: TRIP }])).toEqual([[CAR, "exact_history"]]);
  });

  it("silences a description by one rejection with one use, not with two", () => {
    const rejections = [tagged(TRIP)];
    expect(suggested(transaction(), [tagged(TRIP)], rejections)).toEqual([]);
    const twoUses = [tagged(TRIP), tagged(TRIP)];
    expect(suggested(transaction(), twoUses, rejections)).toEqual([[TRIP, "exact_history"]]);
    expect(suggested(transaction(), twoUses, [...rejections, tagged(TRIP)])).toEqual([]);
  });

  it("silences a description that was only similar by one rejection, and no other tag or text", () => {
    const uses = [
      tagged(TRIP, { description: "zakupy domowe 1" }),
      tagged(CAR, { description: "zakupy domowe 1" }),
    ];
    const rejections = [tagged(TRIP, { description: "zakupy domowe 2" })];
    expect(suggested(transaction({ description: "zakupy domowe 2" }), uses, rejections)).toEqual([
      [CAR, "similar_history"],
    ]);
    expect(suggested(transaction({ description: "zakupy domowe 3" }), uses, rejections)).toEqual([
      [TRIP, "similar_history"],
      [CAR, "similar_history"],
    ]);
    // A rejection of money in says nothing about money out.
    expect(
      suggested(transaction(), [tagged(TRIP)], [tagged(TRIP, { amountMinor: 100n })]),
    ).toEqual([[TRIP, "exact_history"]]);
  });

  it("goes through 20 000 transactions with 500 uses in under 10 s", () => {
    // Six words each, all different texts, so no pair is ruled out by its size.
    const words = (n: number) =>
      [n % 7, n % 11, n % 13, n % 17, n % 19].map((rest, index) => `w${index}x${rest}`).join(" ");
    const transactions = Array.from({ length: 20_000 }, (_, n) =>
      transaction({ description: `${words(n)} nr${n}` }),
    );
    const uses = Array.from({ length: 500 }, (_, n) =>
      tagged(n % 2 === 0 ? TRIP : CAR, { description: `${words(n)} nr${n}` }),
    );
    const start = performance.now();
    const candidates = historyTagCandidates(transactions, uses, []);
    expect(performance.now() - start).toBeLessThan(10_000);
    // The transactions with the very text of a use, and no other.
    expect(candidates).toHaveLength(500);
  }, 30_000);
});

describe("tagsNear", () => {
  it("keeps the tags that reach one of the days, and those without a use", () => {
    const trip = { uses: [{ day: "2026-05-03" }, { day: "2026-05-07" }] };
    const lastYear = { uses: [{ day: "2025-05-03" }, { day: "2025-05-07" }] };
    const unused = { uses: [] };
    const tags = [lastYear, unused, trip];
    expect(tagsNear(tags, ["2026-05-14"])).toEqual([unused, trip]);
    expect(tagsNear(tags, ["2026-05-15"])).toEqual([unused]);
    // One day of the list is enough.
    expect(tagsNear(tags, ["2026-07-01", "2026-04-26"])).toEqual([unused, trip]);
    expect(tagsNear(tags, ["2025-05-14"])).toEqual([lastYear, unused]);
  });
});
