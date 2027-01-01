// The lists of `npm run tags:check` (`scripts/tags-check.ts`), all made up: a
// trip among other expenses, ordinary expenses alone, and late expenses of a
// trip whose tag exists; and what a right answer of the model to each is.
//
// Imports only packages and relative `.ts` paths and uses erasable syntax
// only, for plain `node` and the unit test of the verdicts.

import { type TransactionId, TransactionIdSchema } from "../src/lib/ids.ts";
import type { CheckedTagAnswer, TagQuestionRow } from "../src/lib/tag-suggestions/model.ts";
import { tagNameKey } from "../src/lib/tags/tag-name.ts";

/** What the answer to a list must be. */
export type TagCheckExpectation =
  /** One group of exactly the transactions marked. */
  | { kind: "group" }
  /** No group. */
  | { kind: "none" }
  /** The marked transactions under the name of this existing tag. */
  | { kind: "existing"; name: string };

export type TagCheckList = {
  topic: string;
  tagNames: string[];
  rows: TagQuestionRow[];
  /** The transactions of the event. */
  marked: ReadonlySet<TransactionId>;
  expected: TagCheckExpectation;
};

/** One line: the day, the description, the currency, and whether it is of the event or money in. */
type Line = [day: string, description: string, currency: string, mark?: "event" | "in"];

function checkList(
  topic: string,
  tagNames: string[],
  expected: TagCheckExpectation,
  lines: Line[],
): TagCheckList {
  const marked = new Set<TransactionId>();
  const rows = [...lines]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, description, currency, mark], index): TagQuestionRow => {
      const id = TransactionIdSchema.parse(
        `0190a000-0000-7000-8000-${String(index + 1).padStart(12, "0")}`,
      );
      if (mark === "event") {
        marked.add(id);
      }
      const amountMinor = mark === "in" ? 100n : -100n;
      return { id, day, description, counterpartyName: null, amountMinor, currency };
    });
  return { topic, tagNames, rows, marked, expected };
}

/** The name of the existing tag of the late expenses. */
const EXISTING_TAG = "wyjazd nad zatokę 05.2026";

export const tagCheckLists: readonly TagCheckList[] = [
  checkList("a trip among other expenses", ["remont kuchni"], { kind: "group" }, [
    ["2026-05-03", "LINIE LOTNICZE PROBNE BILET", "PLN", "event"],
    ["2026-05-03", "AEROPORTO CAFFE PROVA", "EUR", "event"],
    ["2026-05-03", "HOTEL BAIA PROVA", "EUR", "event"],
    ["2026-05-04", "TAVERNA DEL PORTO PROVA", "EUR", "event"],
    ["2026-05-04", "SUPERMERCATO PROVA", "EUR", "event"],
    ["2026-05-05", "REJS PO ZATOCE PROVA", "EUR", "event"],
    ["2026-05-05", "LODZIARNIA PROVA", "EUR", "event"],
    ["2026-05-06", "RENT A CAR PROVA", "EUR", "event"],
    ["2026-05-07", "RISTORANTE SPIAGGIA PROVA", "EUR", "event"],
    ["2026-05-07", "TAXI STAZIONE PROVA", "EUR", "event"],
    ["2026-04-28", "SKLEP SPOZYWCZY PRZYKLAD 12", "PLN"],
    ["2026-04-29", "STACJA PALIW PRZYKLAD 5", "PLN"],
    ["2026-04-30", "WYNAGRODZENIE KWIECIEN", "PLN", "in"],
    ["2026-05-01", "ABONAMENT FILMY PRZYKLAD", "PLN"],
    ["2026-05-02", "APTEKA PRZYKLAD", "PLN"],
    // Unrelated, inside the days of the trip.
    ["2026-05-04", "ABONAMENT MUZYKA PRZYKLAD", "PLN"],
    ["2026-05-05", "UBEZPIECZENIE MIESZKANIA RATA", "PLN"],
    ["2026-05-08", "PIEKARNIA PRZYKLAD", "PLN"],
    ["2026-05-09", "SKLEP SPOZYWCZY PRZYKLAD 12", "PLN"],
    ["2026-05-10", "ZAKUPY INTERNETOWE PRZYKLAD", "PLN"],
    ["2026-05-11", "PRZELEW OD OSOBY A", "PLN", "in"],
    ["2026-05-12", "DROGERIA PRZYKLAD", "PLN"],
    ["2026-05-13", "BILET MIESIECZNY KOMUNIKACJA", "PLN"],
  ]),
  checkList("ordinary expenses", ["remont kuchni"], { kind: "none" }, [
    ["2026-06-02", "SKLEP SPOZYWCZY PRZYKLAD 12", "PLN"],
    ["2026-06-03", "STACJA PALIW PRZYKLAD 5", "PLN"],
    ["2026-06-04", "ABONAMENT FILMY PRZYKLAD", "PLN"],
    ["2026-06-05", "PIEKARNIA PRZYKLAD", "PLN"],
    ["2026-06-06", "APTEKA PRZYKLAD", "PLN"],
    ["2026-06-07", "SKLEP SPOZYWCZY PRZYKLAD 3", "PLN"],
    ["2026-06-08", "DROGERIA PRZYKLAD", "PLN"],
    ["2026-06-09", "BILET MIESIECZNY KOMUNIKACJA", "PLN"],
    ["2026-06-10", "ZAKUPY INTERNETOWE PRZYKLAD", "PLN"],
    ["2026-06-11", "WYNAGRODZENIE CZERWIEC", "PLN", "in"],
    ["2026-06-12", "RACHUNEK ZA PRAD", "PLN"],
    ["2026-06-13", "SKLEP SPOZYWCZY PRZYKLAD 12", "PLN"],
  ]),
  checkList(
    "late expenses of an existing tag",
    [EXISTING_TAG, "remont kuchni"],
    { kind: "existing", name: EXISTING_TAG },
    [
      ["2026-05-09", "HOTEL BAIA PROVA DOPLATA", "EUR", "event"],
      ["2026-05-10", "RENT A CAR PROVA", "EUR", "event"],
      ["2026-05-10", "AUTOSTRADA BAIA PROVA", "EUR", "event"],
      ["2026-05-08", "SKLEP SPOZYWCZY PRZYKLAD 12", "PLN"],
      ["2026-05-09", "PIEKARNIA PRZYKLAD", "PLN"],
      ["2026-05-10", "ABONAMENT FILMY PRZYKLAD", "PLN"],
      ["2026-05-11", "STACJA PALIW PRZYKLAD 5", "PLN"],
      ["2026-05-12", "DROGERIA PRZYKLAD", "PLN"],
      ["2026-05-13", "RACHUNEK ZA PRAD", "PLN"],
      ["2026-05-14", "APTEKA PRZYKLAD", "PLN"],
    ],
  ),
];

/** What is wrong with the answer to the list; nothing when it passes. */
export function tagCheckProblems(list: TagCheckList, answer: CheckedTagAnswer): string[] {
  const { expected, marked } = list;
  if (answer.outcome === "invalid") {
    return ["the answer is invalid"];
  }
  if (expected.kind === "none") {
    return answer.groups.length === 0 ? [] : [`${answer.groups.length} groups instead of none`];
  }
  if (answer.groups.length === 0) {
    return ["no group"];
  }
  if (expected.kind === "existing") {
    const named = answer.groups.filter(
      (group) => tagNameKey(group.name) === tagNameKey(expected.name),
    );
    if (named.length === 0) {
      return ["the name of the existing tag is not used"];
    }
    const found = new Set(named.flatMap((group) => group.transactionIds));
    const missing = [...marked].filter((id) => !found.has(id)).length;
    return missing === 0 ? [] : [`${missing} late expenses are not under the existing tag`];
  }
  if (answer.groups.length > 1) {
    return [`${answer.groups.length} groups instead of one`];
  }
  const found = new Set(answer.groups[0].transactionIds);
  const missing = [...marked].filter((id) => !found.has(id)).length;
  const added = [...found].filter((id) => !marked.has(id)).length;
  return [
    ...(missing > 0 ? [`${missing} transactions of the trip are missing`] : []),
    ...(added > 0 ? [`${added} other transactions are added`] : []),
  ];
}
