import { describe, expect, it } from "vitest";

import {
  chooseSpreadCurrency,
  parseTagPageParams,
  tagSpreadHref,
} from "@/lib/tags/spread-params";

describe("parseTagPageParams", () => {
  it("shows the list without parameters", () => {
    expect(parseTagPageParams({})).toEqual({ view: "list" });
  });

  it("reads the tab, the dates and the currency", () => {
    expect(
      parseTagPageParams({
        view: "spread",
        from: "2026-03-01",
        to: "2026-03-31",
        currency: "EUR",
        page: "2",
      }),
    ).toEqual({ view: "spread", from: "2026-03-01", to: "2026-03-31", currency: "EUR" });
  });

  it.each([["list"], ["Spread"], [""], [["spread", "spread"]]])(
    "falls back to the list for the tab %j",
    (view) => {
      expect(parseTagPageParams({ view })).toEqual({ view: "list" });
    },
  );

  it.each([[""], ["2026-02-30"], ["03.2026"], ["0001-01-01"], [["2026-03-01", "2026-03-02"]]])(
    "takes %j for no bound",
    (date) => {
      expect(parseTagPageParams({ view: "spread", from: date, to: date })).toEqual({
        view: "spread",
      });
    },
  );

  it("keeps one good date next to a malformed one", () => {
    expect(parseTagPageParams({ view: "spread", from: "x", to: "2026-03-31" })).toEqual({
      view: "spread",
      to: "2026-03-31",
    });
  });

  it.each([[""], [["PLN", "EUR"]]])("takes %j for no currency", (currency) => {
    expect(parseTagPageParams({ view: "spread", currency })).toEqual({ view: "spread" });
  });
});

describe("chooseSpreadCurrency", () => {
  it("takes the requested currency when an account has it", () => {
    expect(chooseSpreadCurrency(["EUR", "PLN"], "EUR")).toBe("EUR");
  });

  it("falls back to PLN, then to the first currency", () => {
    expect(chooseSpreadCurrency(["EUR", "PLN"], undefined)).toBe("PLN");
    expect(chooseSpreadCurrency(["EUR", "PLN"], "USD")).toBe("PLN");
    expect(chooseSpreadCurrency(["EUR", "USD"], "PLN")).toBe("EUR");
  });
});

describe("tagSpreadHref", () => {
  it("writes only what is set, always in the same order", () => {
    expect(tagSpreadHref()).toBe("/tags?view=spread");
    expect(tagSpreadHref({ currency: "EUR" })).toBe("/tags?view=spread&currency=EUR");
    expect(tagSpreadHref({ currency: "PLN", to: "2026-03-31", from: "2026-03-01" })).toBe(
      "/tags?view=spread&from=2026-03-01&to=2026-03-31&currency=PLN",
    );
  });

  it("gives an address that reads back as the same selection", () => {
    const selection = { from: "2026-03-01", currency: "EUR" };
    const query = new URL(tagSpreadHref(selection), "http://localhost").searchParams;
    expect(parseTagPageParams(Object.fromEntries(query))).toEqual({ view: "spread", ...selection });
  });
});
