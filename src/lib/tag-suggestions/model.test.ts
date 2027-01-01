// The question to the model about tags and the check of its answer, with a
// scripted client: the request holds only the allowed fields, whatever the
// rows given hold, with long numbers masked, and each kind of answer becomes
// groups, none or an invalid answer. No real model is called.

import { describe, expect, it } from "vitest";

import { type TransactionId, TransactionIdSchema } from "@/lib/ids";
import type {
  ModelClient,
  ModelTurnEvent,
  ModelTurnMessage,
  ModelTurnRequest,
} from "@/lib/model/client";
import {
  askTagModel,
  buildTagRequest,
  isAskable,
  offeredTagNames,
  PROPOSE_TAG_TOOL,
  readTagAnswer,
  TAG_NAMES_MAX,
  TAG_SYSTEM_PROMPT,
  type TagQuestionRow,
} from "@/lib/tag-suggestions/model";

const id = (n: number): TransactionId =>
  TransactionIdSchema.parse(`0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`);

const row = (n: number, fields: Partial<TagQuestionRow> = {}): TagQuestionRow => ({
  id: id(n),
  day: "2026-05-03",
  description: `Wyprawa próbna ${n}`,
  counterpartyName: null,
  amountMinor: -45987n,
  currency: "PLN",
  ...fields,
});

const content = (rows: TagQuestionRow[], names: string[] = []) =>
  buildTagRequest(rows, names).messages[0].content as string;

const lines = (rows: TagQuestionRow[]) =>
  content(rows)
    .split("\n")
    .filter((line) => /^t\d+ \|/.test(line));

describe("buildTagRequest", () => {
  it("sends the allowed fields only, whatever the rows hold", () => {
    const full = {
      ...row(1, { counterpartyName: "Sklep 1", amountMinor: -45987n }),
      accountId: "0190a000-0000-7000-8000-00000000acc1",
      accountName: "konto osoby A",
      comment: "tajny komentarz",
    };
    const built = buildTagRequest(
      [full, row(2, { day: "2026-05-04", amountMinor: 1n, currency: "EUR" })],
      ["wyjazd A", "remont"],
    );
    expect(built.messages).toEqual([
      {
        role: "user",
        content: [
          "Existing tags:",
          "- wyjazd A",
          "- remont",
          "",
          "Transactions:",
          "key | date | description | counterparty | direction | currency",
          "t1 | 2026-05-03 | Wyprawa próbna 1 | Sklep 1 | out | PLN",
          "t2 | 2026-05-04 | Wyprawa próbna 2 |  | in | EUR",
        ].join("\n"),
      },
    ]);
    expect([...built.keys]).toEqual([
      ["t1", id(1)],
      ["t2", id(2)],
    ]);
    const sent = JSON.stringify(built.messages);
    for (const secret of ["45987", "459,87", "0190a000", "konto osoby A", "tajny komentarz"]) {
      expect(sent).not.toContain(secret);
    }
  });

  it("masks long numbers, also one split by a separator of the list", () => {
    expect(
      lines([
        row(1, { description: "Karta 1234 5678 9012 3456", counterpartyName: "Tel. 600-100-200" }),
        row(2, { description: "Przelew PL61109010140000071219812874" }),
        row(3, { description: "Nr 1234|5678" }),
        // A full-width separator becomes a plain one when normalised.
        row(4, { description: "Nr 1234\uff5c5678" }),
      ]),
    ).toEqual([
      "t1 | 2026-05-03 | Karta *** | Tel. *** | out | PLN",
      "t2 | 2026-05-03 | Przelew *** |  | out | PLN",
      "t3 | 2026-05-03 | Nr *** |  | out | PLN",
      "t4 | 2026-05-03 | Nr *** |  | out | PLN",
    ]);
  });

  it("keeps each transaction on one line, with every text cut at 120 characters", () => {
    expect(
      lines([row(1, { description: "Sklep\nt9 | out |\r\nobcy", counterpartyName: "ż".repeat(121) })]),
    ).toEqual([
      `t1 | 2026-05-03 | Sklep t9 out obcy | ${"ż".repeat(120)} | out | PLN`,
    ]);
  });

  it("gives no example of a name in the instructions or the tool", () => {
    const quoted = `${TAG_SYSTEM_PROMPT} ${JSON.stringify(PROPOSE_TAG_TOOL.input_schema)}`.match(/(?<!\w)'[^']+'/g);
    // The word of an answer without a group, and nothing else.
    expect(quoted).toEqual(["'brak'"]);
    expect(TAG_SYSTEM_PROMPT).not.toMatch(/\d{4}|wyjazd|remont/i);
    expect(JSON.stringify(PROPOSE_TAG_TOOL)).not.toMatch(/\d{4}|wyjazd|remont|e\.g\./i);
  });
});

describe("isAskable", () => {
  it("needs a direction and a text", () => {
    expect(isAskable(row(1))).toBe(true);
    expect(isAskable(row(1, { description: null, counterpartyName: "Sklep 1" }))).toBe(true);
    expect(isAskable(row(1, { amountMinor: 0n }))).toBe(false);
    expect(isAskable(row(1, { description: null }))).toBe(false);
    expect(isAskable(row(1, { description: " | ", counterpartyName: "\u00a0" }))).toBe(false);
  });
});

describe("offeredTagNames", () => {
  const used = (name: string, ...days: string[]) => ({ name, uses: days.map((day) => ({ day })) });

  it("offers the tags near the list, the most recently used first and those without a use last", () => {
    expect(
      offeredTagNames(
        [
          used("bez użycia"),
          used("Auto", "2026-01-10", "2026-04-20"),
          used("wyjazd A", "2026-05-01", "2026-05-02"),
          // The trip a year earlier.
          used("wyjazd B 05.2025", "2025-05-03", "2025-05-07"),
        ],
        ["2026-05-04", "2026-05-10"],
      ),
    ).toEqual(["wyjazd A", "Auto", "bez użycia"]);
  });

  it("offers at most 100", () => {
    const tags = Array.from({ length: 101 }, (_, index) =>
      used(`tag ${index}`, index === 100 ? "2026-05-04" : "2026-05-03"),
    );
    const names = offeredTagNames(tags, ["2026-05-04"]);
    expect(names).toHaveLength(TAG_NAMES_MAX);
    expect(names[0]).toBe("tag 100");
  });
});

const KEYS = new Map([1, 2, 3].map((n) => [`t${n}`, id(n)]));

const call = (input: unknown, name = "propose_tag"): ModelTurnMessage["content"][number] => ({
  type: "tool_use",
  id: "call-1",
  name,
  input,
});

const read = (...blocks: ModelTurnMessage["content"]) =>
  readTagAnswer({ content: blocks, stopReason: "end_turn" }, KEYS);

const INVALID = { outcome: "invalid", groups: [] };

describe("readTagAnswer", () => {
  it("reads a group, its name normalised and each key once", () => {
    expect(read(call({ name: "  wyjazd   za granicę ", keys: ["t1", "t3", "t1"] }))).toEqual({
      outcome: "groups",
      groups: [{ name: "wyjazd za granicę", transactionIds: [id(1), id(3)] }],
    });
  });

  it("reads an answer without a call of the tool as none", () => {
    expect(read({ type: "text", text: "brak" })).toEqual({ outcome: "none", groups: [] });
    expect(read(call({ name: "wyjazd", keys: ["t1"] }, "other_tool"))).toEqual({
      outcome: "none",
      groups: [],
    });
  });

  it.each([
    ["a key that was not offered", { name: "wyjazd", keys: ["t1", "t4"] }],
    ["no key", { name: "wyjazd", keys: [] }],
    ["no list of keys", { name: "wyjazd", keys: "t1" }],
    ["no name", { keys: ["t1"] }],
    ["a blank name", { name: " \n ", keys: ["t1"] }],
    ["a name of 61 characters", { name: "a".repeat(61), keys: ["t1"] }],
    ["Chinese characters", { name: "wyjazd 旅行", keys: ["t1"] }],
    ["Cyrillic letters", { name: "поездка", keys: ["t1"] }],
    ["a character no column of text takes", { name: "wyjazd\u0000", keys: ["t1"] }],
  ])("refuses a group with %s", (_, input) => {
    expect(read(call(input))).toEqual(INVALID);
  });

  it("takes a name of 60 characters with Polish letters, digits and signs", () => {
    const name = `Żółć – ąęśź 2 ${"a".repeat(46)}`;
    expect(name).toHaveLength(60);
    expect(read(call({ name, keys: ["t1"] }))).toMatchObject({ outcome: "groups", groups: [{ name }] });
  });

  it("keeps the valid groups beside an invalid one, at most 3", () => {
    const good = (n: number) => call({ name: `grupa ${n}`, keys: ["t1"] });
    const answer = read(call({ name: "x", keys: ["t9"] }), good(1), good(2), good(3), good(4));
    expect(answer.outcome).toBe("groups");
    expect(answer.groups.map((group) => group.name)).toEqual(["grupa 1", "grupa 2", "grupa 3"]);
  });
});

describe("askTagModel", () => {
  it("asks once with the one tool, and gives the checked answer", async () => {
    const requests: ModelTurnRequest[] = [];
    const client: ModelClient = {
      async *streamTurn(request): AsyncGenerator<ModelTurnEvent> {
        requests.push(request);
        yield { type: "message", content: [call({ name: "wyjazd", keys: ["t2"] })], stopReason: null };
      },
    };
    const built = buildTagRequest([row(1), row(2)], []);
    expect(await askTagModel(client, built)).toEqual({
      outcome: "groups",
      groups: [{ name: "wyjazd", transactionIds: [id(2)] }],
    });
    expect(requests).toEqual([
      {
        system: TAG_SYSTEM_PROMPT,
        messages: built.messages,
        tools: [PROPOSE_TAG_TOOL],
        toolChoice: "auto",
        maxTokens: 1024,
      },
    ]);
  });
});
