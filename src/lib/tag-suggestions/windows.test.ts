import { describe, expect, it } from "vitest";

import { TransactionIdSchema } from "@/lib/ids";
import { tagWindows, tagWindowsToAsk } from "@/lib/tag-suggestions/windows";

const rows = (count: number, answered: (index: number) => boolean = () => false) =>
  Array.from({ length: count }, (_, index) => ({
    id: TransactionIdSchema.parse(`0190a000-0000-7000-8000-${String(index).padStart(12, "0")}`),
    index,
    answered: answered(index),
  }));

/** The first and the last row of each window. */
const ends = (windows: { index: number }[][]) =>
  windows.map((window) => [window[0].index, window[window.length - 1].index]);

describe("tagWindows", () => {
  it.each([0, 1, 29, 30, 31, 49, 50, 51, 70, 101])(
    "puts each of %i transactions in a window, and 10 in two neighbours",
    (count) => {
      const all = rows(count);
      const windows = tagWindows(all);
      expect(new Set(windows.flat())).toEqual(new Set(all));
      for (const [index, window] of windows.entries()) {
        expect(window.length).toBeLessThanOrEqual(30);
        const next = windows[index + 1];
        if (next !== undefined) {
          expect(window).toHaveLength(30);
          expect(next.slice(0, 10)).toEqual(window.slice(-10));
          // Never only what its neighbour holds already.
          expect(next.length).toBeGreaterThan(10);
        }
      }
    },
  );

  it("cuts lists of 30 with 10 shared", () => {
    expect(ends(tagWindows(rows(30)))).toEqual([[0, 29]]);
    expect(ends(tagWindows(rows(31)))).toEqual([
      [0, 29],
      [20, 30],
    ]);
    expect(tagWindows([])).toEqual([]);
  });
});

describe("tagWindowsToAsk", () => {
  it("gives the windows with a transaction without an answer, the newest first", () => {
    expect(ends(tagWindowsToAsk(rows(70)))).toEqual([
      [40, 69],
      [20, 49],
      [0, 29],
    ]);
    // Only the last one is new.
    expect(ends(tagWindowsToAsk(rows(70, (index) => index < 69)))).toEqual([[40, 69]]);
    expect(tagWindowsToAsk(rows(70, () => true))).toEqual([]);
  });

  it("narrows to the windows with given transactions, and asks again on request", () => {
    const all = rows(70);
    // The transaction 25 is in two windows.
    expect(ends(tagWindowsToAsk(all, { onlyWith: [all[25].id] }))).toEqual([
      [20, 49],
      [0, 29],
    ]);
    expect(tagWindowsToAsk(all, { onlyWith: [] })).toEqual([]);
    const answered = rows(70, () => true);
    expect(tagWindowsToAsk(answered, { onlyWith: [answered[5].id] })).toEqual([]);
    expect(tagWindowsToAsk(answered, { askAgain: true })).toHaveLength(3);
    expect(ends(tagWindowsToAsk(answered, { askAgain: true, onlyWith: [answered[5].id] }))).toEqual([
      [0, 29],
    ]);
  });
});
