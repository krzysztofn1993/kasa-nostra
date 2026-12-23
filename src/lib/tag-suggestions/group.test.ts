// What a group of the model becomes, rule by rule, and the name with its
// months. The members are the transactions 1, 2, 3, … of May 2026.

import { describe, expect, it } from "vitest";

import {
  type TagId,
  TagIdSchema,
  TagProposalIdSchema,
  type TransactionId,
  TransactionIdSchema,
} from "@/lib/ids";
import {
  datedTagName,
  type GroupProposal,
  type GroupTag,
  resolveTagGroup,
  type TagGroupState,
} from "@/lib/tag-suggestions/group";

const tx = (n: number): TransactionId =>
  TransactionIdSchema.parse(`0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`);
const txs = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => tx(first + index));
const tagId = (n: number): TagId =>
  TagIdSchema.parse(`0190a000-0000-7000-8000-0000000f${String(n).padStart(4, "0")}`);
const proposalId = (n: number) =>
  TagProposalIdSchema.parse(`0190a000-0000-7000-8000-0000000e${String(n).padStart(4, "0")}`);

const tag = (n: number, name: string, ...days: string[]): GroupTag => ({
  id: tagId(n),
  name,
  uses: days.map((day) => ({ day })),
});

/** A proposal with the given members of the group, `leftOut` among them. */
function proposal(
  n: number,
  status: GroupProposal["status"],
  members: TransactionId[],
  fields: Partial<GroupProposal> & { leftOut?: TransactionId[] } = {},
): GroupProposal {
  const { leftOut = [], ...rest } = fields;
  return {
    id: proposalId(n),
    name: `propozycja ${n} 05.2026`,
    status,
    tagId: null,
    size: members.length,
    items: new Map(members.map((id) => [id, { leftOut: leftOut.includes(id) }])),
    ...rest,
  };
}

function state(fields: Partial<TagGroupState> = {}): TagGroupState {
  return {
    days: new Map(
      txs(1, 28).map((id, index) => [id, `2026-05-${String(index + 1).padStart(2, "0")}`]),
    ),
    tags: [],
    tagsOf: new Map(),
    proposals: [],
    ...fields,
  };
}

const carrying = (id: TagId, members: TransactionId[]) =>
  new Map(members.map((member) => [member, new Set([id])]));

const group = (transactionIds: TransactionId[], name = "wyjazd") => ({ name, transactionIds });

describe("datedTagName", () => {
  it.each([
    [["2026-05-03", "2026-05-07"], "wyjazd 05.2026"],
    [["2026-05-02", "2026-04-29"], "wyjazd 04–05.2026"],
    [["2026-12-30", "2027-01-02"], "wyjazd 12.2026–01.2027"],
  ])("adds the months of %j", (days, name) => {
    expect(datedTagName("wyjazd", days)).toBe(name);
  });

  it("adds them once, and not to a name with a year", () => {
    const once = datedTagName("wyjazd", ["2026-05-03"]);
    expect(datedTagName(once, ["2026-06-03"])).toBe(once);
    expect(datedTagName("wyjazd 2026", ["2026-05-03"])).toBe("wyjazd 2026");
    expect(datedTagName("lot 20260", ["2026-05-03"])).toBe("lot 20260 05.2026");
  });

  it("cuts a name of 60 characters at a word, so it fits with its months", () => {
    // 52 characters stay beside " 05.2026".
    const words = `${"a".repeat(50)} ${"b".repeat(9)}`;
    expect(words).toHaveLength(60);
    expect(datedTagName(words, ["2026-05-03"])).toBe(`${"a".repeat(50)} 05.2026`);
    const border = `${"a".repeat(52)} ${"b".repeat(7)}`;
    expect(datedTagName(border, ["2026-05-03"])).toBe(`${"a".repeat(52)} 05.2026`);
    const oneWord = "ż".repeat(60);
    const cut = datedTagName(oneWord, ["2026-12-30", "2027-01-02"]);
    expect(cut).toBe(`${"ż".repeat(44)} 12.2026–01.2027`);
    expect(cut).toHaveLength(60);
  });
});

describe("resolveTagGroup: an existing tag", () => {
  it("suggests the tag of the name as given, for the members without it", () => {
    const known = tag(1, "Wyjazd", "2026-05-01", "2026-05-02");
    expect(
      resolveTagGroup(group(txs(1, 4)), state({ tags: [known], tagsOf: carrying(known.id, [tx(1)]) })),
    ).toEqual({ kind: "suggest", tagId: known.id, transactionIds: txs(2, 4) });
  });

  it("suggests the tag of the name with its months, and one without a use", () => {
    const known = tag(1, "wyjazd 05.2026");
    expect(resolveTagGroup(group([tx(1)]), state({ tags: [known] }))).toEqual({
      kind: "suggest",
      tagId: known.id,
      transactionIds: [tx(1)],
    });
  });

  it("does not match the tag of a trip a year earlier", () => {
    const old = tag(1, "wyjazd", "2025-05-03", "2025-05-07");
    expect(resolveTagGroup(group(txs(1, 3)), state({ tags: [old] }))).toEqual({
      kind: "create",
      name: "wyjazd 05.2026",
      transactionIds: txs(1, 3),
    });
  });

  it("gives nothing when every member has it", () => {
    const known = tag(1, "wyjazd", "2026-05-01", "2026-05-03");
    expect(
      resolveTagGroup(group(txs(1, 3)), state({ tags: [known], tagsOf: carrying(known.id, txs(1, 3)) })),
    ).toEqual({ kind: "nothing" });
  });

  it("suggests the tag half of the group carries, under any name, and makes no proposal", () => {
    const trip = tag(1, "Portugalia", "2026-05-01", "2026-05-03");
    const tagsOf = carrying(trip.id, txs(1, 3));
    expect(resolveTagGroup(group(txs(1, 6)), state({ tags: [trip], tagsOf }))).toEqual({
      kind: "suggest",
      tagId: trip.id,
      transactionIds: txs(4, 6),
    });
    // 3 of 7 is less than half.
    expect(resolveTagGroup(group(txs(1, 7)), state({ tags: [trip], tagsOf }))).toMatchObject({
      kind: "create",
    });
  });

  it("does not take a lasting tag for the one of the event", () => {
    const tagsOf = carrying(tagId(1), txs(1, 6));
    // 90 days between the first and the last use, then 91.
    const event = tag(1, "Auto", "2026-02-01", "2026-05-02");
    const lasting = tag(1, "Auto", "2026-01-31", "2026-05-02");
    expect(resolveTagGroup(group(txs(1, 6)), state({ tags: [event], tagsOf }))).toEqual({
      kind: "nothing",
    });
    expect(resolveTagGroup(group(txs(1, 6)), state({ tags: [lasting], tagsOf }))).toMatchObject({
      kind: "create",
    });
  });

  it("takes the tag on the most members, then the one used last", () => {
    const early = tag(1, "wcześniejszy", "2026-05-01", "2026-05-02");
    const late = tag(2, "późniejszy", "2026-05-01", "2026-05-09");
    const both = new Map(txs(1, 2).map((id) => [id, new Set([early.id, late.id])]));
    const resolve = (tagsOf: Map<TransactionId, Set<TagId>>) =>
      resolveTagGroup(group(txs(1, 4)), state({ tags: [early, late], tagsOf }));
    expect(resolve(both)).toMatchObject({ kind: "suggest", tagId: late.id });
    expect(resolve(new Map([...both, [tx(3), new Set([early.id])]]))).toMatchObject({
      kind: "suggest",
      tagId: early.id,
      transactionIds: [tx(4)],
    });
  });
});

describe("resolveTagGroup: decided proposals", () => {
  const accepted = (ticked: number, of: number, id: TagId | null = tagId(1)) =>
    proposal(1, "accepted", txs(1, of), { tagId: id, leftOut: txs(ticked + 1, of) });

  it("makes no new proposal of a trip accepted for 4 of 11", () => {
    const known = [tag(1, "wyjazd A 05.2026", "2026-05-01", "2026-05-04")];
    const base = { tags: known, tagsOf: carrying(tagId(1), txs(1, 4)), proposals: [accepted(4, 11)] };
    expect(resolveTagGroup(group(txs(1, 11), "urlop"), state(base))).toEqual({ kind: "nothing" });
    // Two that were not on the card get its tag, the unticked ones do not.
    expect(resolveTagGroup(group(txs(1, 13), "urlop"), state(base))).toEqual({
      kind: "suggest",
      tagId: tagId(1),
      transactionIds: txs(12, 13),
    });
  });

  it("lets the unticked ones alone become another proposal", () => {
    expect(
      resolveTagGroup(group(txs(5, 11), "remont"), {
        ...state(),
        proposals: [
          proposal(1, "accepted", txs(5, 11), { tagId: tagId(1), leftOut: txs(5, 11), size: 11 }),
        ],
      }),
    ).toEqual({ kind: "create", name: "remont 05.2026", transactionIds: txs(5, 11) });
  });

  it("drops a group whose tag was deleted, and not one of its unticked ones alone", () => {
    expect(
      resolveTagGroup(group(txs(1, 11), "urlop"), state({ proposals: [accepted(4, 11, null)] })),
    ).toEqual({ kind: "dropped" });
    expect(
      resolveTagGroup(group(txs(1, 7), "urlop"), state({ proposals: [accepted(0, 7, null)] })),
    ).toMatchObject({ kind: "create" });
  });

  it("drops a group with 3 of 6 rejected, whatever its name", () => {
    expect(
      resolveTagGroup(group(txs(1, 6), "inna nazwa"), state({ proposals: [proposal(1, "rejected", txs(1, 3))] })),
    ).toEqual({ kind: "dropped" });
    // From two rejected proposals together.
    expect(
      resolveTagGroup(
        group(txs(1, 6)),
        state({ proposals: [proposal(1, "rejected", txs(1, 2)), proposal(2, "rejected", [tx(3)])] }),
      ),
    ).toEqual({ kind: "dropped" });
  });

  it("takes the rejected ones out of a group with 2 of 6", () => {
    expect(
      resolveTagGroup(group(txs(1, 6)), state({ proposals: [proposal(1, "rejected", txs(1, 2))] })),
    ).toEqual({ kind: "create", name: "wyjazd 05.2026", transactionIds: txs(3, 6) });
  });

  it("still suggests an existing tag for rejected ones", () => {
    const known = tag(1, "wyjazd", "2026-05-01");
    expect(
      resolveTagGroup(
        group(txs(1, 3)),
        state({ tags: [known], proposals: [proposal(1, "rejected", txs(1, 3))] }),
      ),
    ).toMatchObject({ kind: "suggest", transactionIds: txs(1, 3) });
  });
});

describe("resolveTagGroup: proposals that wait", () => {
  it("puts the others on the one that shares the most, under any name", () => {
    expect(
      resolveTagGroup(
        group(txs(1, 5), "inna nazwa"),
        state({ proposals: [proposal(1, "pending", [tx(1)]), proposal(2, "pending", txs(2, 3))] }),
      ),
    ).toEqual({ kind: "extend", proposalId: proposalId(2), transactionIds: txs(4, 5) });
  });

  it("joins the older of two that share 2 each, and leaves the other as it was", () => {
    expect(
      resolveTagGroup(
        group(txs(1, 5)),
        state({ proposals: [proposal(1, "pending", txs(1, 2)), proposal(2, "pending", txs(3, 4))] }),
      ),
    ).toEqual({ kind: "extend", proposalId: proposalId(1), transactionIds: [tx(5)] });
  });

  it("joins the one with the same dated name when none shares a member", () => {
    const waiting = proposal(1, "pending", [], { name: "Wyjazd 05.2026", size: 8 });
    expect(resolveTagGroup(group([tx(9)]), state({ proposals: [waiting] }))).toEqual({
      kind: "extend",
      proposalId: waiting.id,
      transactionIds: [tx(9)],
    });
    expect(
      resolveTagGroup(group(txs(9, 11), "remont"), state({ proposals: [waiting] })),
    ).toMatchObject({ kind: "create" });
  });

  it("changes nothing for a group that is on it already, and holds at most 200", () => {
    expect(
      resolveTagGroup(group(txs(1, 3)), state({ proposals: [proposal(1, "pending", txs(1, 3))] })),
    ).toEqual({ kind: "nothing" });
    const resolve = (size: number) =>
      resolveTagGroup(
        group(txs(1, 5)),
        state({ proposals: [proposal(1, "pending", [tx(1)], { size })] }),
      );
    expect(resolve(198)).toMatchObject({ kind: "extend", transactionIds: txs(2, 3) });
    expect(resolve(200)).toEqual({ kind: "nothing" });
  });
});

describe("resolveTagGroup: a new proposal", () => {
  it("needs 3 members", () => {
    expect(resolveTagGroup(group(txs(1, 2)), state())).toEqual({ kind: "nothing" });
    expect(resolveTagGroup(group([tx(3), tx(1), tx(2), tx(1)]), state())).toEqual({
      kind: "create",
      name: "wyjazd 05.2026",
      transactionIds: txs(1, 3),
    });
  });

  it("does not count a member that is gone", () => {
    expect(resolveTagGroup(group([...txs(1, 2), tx(99)]), state())).toEqual({ kind: "nothing" });
    expect(resolveTagGroup(group([tx(99)]), state())).toEqual({ kind: "nothing" });
  });
});
