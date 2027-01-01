// The period of a search for tags: exactly 12 months are taken and a day more
// is refused, also around 29 February and at the end of a shorter month; days
// in the wrong order, missing or not in the calendar are refused, each at its
// field.

import { describe, expect, it } from "vitest";

import { checkSearchPeriod } from "@/lib/tag-suggestions/search-period";

const TOO_LONG = { ok: false, reason: "period-too-long", field: "to" };

describe("checkSearchPeriod", () => {
  it.each([
    ["2025-07-01", "2026-07-01", "2026-07-02"],
    ["2025-01-31", "2026-01-31", "2026-02-01"],
    ["2024-02-28", "2025-02-28", "2025-03-01"],
    // The year after has no 29 February.
    ["2024-02-29", "2025-02-28", "2025-03-01"],
    // A 29 February inside the 12 months, and one a day past them.
    ["2023-03-01", "2024-03-01", "2024-03-02"],
    ["2023-02-28", "2024-02-28", "2024-02-29"],
    ["2025-12-31", "2026-12-31", "2027-01-01"],
  ])("takes 12 months from %s to %s and refuses %s", (from, last, dayMore) => {
    expect(checkSearchPeriod(from, last)).toEqual({ ok: true, period: { from, to: last } });
    expect(checkSearchPeriod(from, dayMore)).toEqual(TOO_LONG);
  });

  it("takes a single day and refuses days in the wrong order", () => {
    expect(checkSearchPeriod("2026-05-03", "2026-05-03")).toMatchObject({ ok: true });
    expect(checkSearchPeriod("2026-05-03", "2026-05-02")).toEqual({
      ok: false,
      reason: "dates-reversed",
      field: "to",
    });
  });

  it("refuses a missing day, or one the calendar does not have, at its field", () => {
    for (const missing of ["", "2026-02-29", "2026-04-31", "01.05.2026", "20260-05-01"]) {
      expect(checkSearchPeriod(missing, "2026-05-03")).toEqual({
        ok: false,
        reason: "dates-missing",
        field: "from",
      });
      expect(checkSearchPeriod("2026-01-01", missing)).toEqual({
        ok: false,
        reason: "dates-missing",
        field: "to",
      });
    }
  });
});
