// The decisions about whole groups of transactions and the reads of their
// cards, on made-up data: what each decision leaves, its entries and their
// batch, that a refusal leaves nothing, a new tag neither, that no version
// moves, and that a decision about a proposal and an answer of the model that
// extends it, at the same time, never decide about a transaction not shown.

import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  historyEntries,
  tagModelAttempts,
  tagProposalItems,
  tagProposals,
  tags,
  tagSuggestions,
  transactions,
  transactionTags,
} from "@/lib/db/schema";
import { testDatabaseUrl, truncateTables } from "@/lib/db/test-database";
import { insertAccount, insertTag } from "@/lib/db/test-rows";
import {
  type AccountId,
  type TagId,
  TagIdSchema,
  type TagProposalId,
  TagProposalIdSchema,
  type TransactionId,
} from "@/lib/ids";
import { recordTagModelAnswer } from "@/lib/tag-suggestions/model-answer-write";
import {
  acceptTagProposal,
  decideTagSuggestions,
  rejectTagProposal,
} from "@/lib/tag-suggestions/proposal-write";
import {
  countTagProposals,
  listTagProposals,
  listTagSuggestionGroups,
  readTagProposalMarks,
  TAG_GROUP_LIMIT,
} from "@/lib/tag-suggestions/queries";
import type { TagSuggestionSource } from "@/lib/tag-suggestions/sources";
import { deleteTag } from "@/lib/tags/tag-write";
import { transactionVersion } from "@/lib/transactions/approval-sql";

const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 5 });
const db = drizzle({ client: pool });

const missingTag = TagIdSchema.parse("0190a000-0000-7000-8000-0000000000f1");
const missingProposal = TagProposalIdSchema.parse("0190a000-0000-7000-8000-0000000000e1");

let accountId: AccountId;

beforeEach(async () => {
  await truncateTables(pool);
  accountId = await insertAccount(db);
});

afterAll(async () => {
  await pool.end();
});

/** `count` expenses, one on each day from the `firstDay` of May 2026. */
async function insertDays(firstDay: number, count: number): Promise<TransactionId[]> {
  const ids: TransactionId[] = [];
  for (let day = firstDay; day < firstDay + count; day += 1) {
    const [row] = await db
      .insert(transactions)
      .values({
        accountId,
        bookingDate: `2026-05-${String(day).padStart(2, "0")}`,
        amountMinor: -100n,
        description: `Wyprawa próbna ${day}`,
        origin: "manual",
      })
      .returning({ id: transactions.id });
    ids.push(row.id);
  }
  return ids;
}

/** The answer of the model that names the group `ids`. */
const record = (ids: TransactionId[], name = "wyprawa") =>
  recordTagModelAnswer(db, { asked: ids, groups: [{ name, transactionIds: ids }] });

const NOTHING = { suggested: 0, proposals: 0, extended: 0, dropped: 0 };

/** Writes a pending proposal as the model does, and gives its ID. */
async function propose(ids: TransactionId[], name = "wyprawa"): Promise<TagProposalId> {
  await record(ids, name);
  const [item] = await db
    .select({ id: tagProposalItems.proposalId })
    .from(tagProposalItems)
    .innerJoin(tagProposals, eq(tagProposals.id, tagProposalItems.proposalId))
    .where(sql`${tagProposalItems.transactionId} = ${ids[0]} AND ${tagProposals.status} = 'pending'`);
  return item.id;
}

async function suggest(
  tagId: TagId,
  ids: readonly TransactionId[],
  source: TagSuggestionSource = "exact_history",
): Promise<void> {
  await db
    .insert(tagSuggestions)
    .values(ids.map((transactionId) => ({ transactionId, tagId, source, status: "pending" as const })));
}

/** Everything a decision may change, and what it must not. */
async function everything() {
  return {
    versions: await db
      .select({ id: transactions.id, version: transactionVersion })
      .from(transactions)
      .orderBy(asc(transactions.id)),
    tags: await db.select().from(tags).orderBy(asc(tags.id)),
    links: await db
      .select({ transactionId: transactionTags.transactionId, tagId: transactionTags.tagId })
      .from(transactionTags)
      .orderBy(asc(transactionTags.transactionId), asc(transactionTags.tagId)),
    suggestions: await db
      .select()
      .from(tagSuggestions)
      .orderBy(asc(tagSuggestions.transactionId), asc(tagSuggestions.tagId)),
    proposals: await db.select().from(tagProposals).orderBy(asc(tagProposals.id)),
    items: await db.select().from(tagProposalItems).orderBy(asc(tagProposalItems.transactionId)),
    history: await db.select().from(historyEntries).orderBy(asc(historyEntries.id)),
  };
}

/** Waits until exactly `count` sessions of the test database wait for a lock. */
async function waiting(count: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const result = await pool.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return result.rows[0].waiting;
      },
      { timeout: 5000, interval: 20 },
    )
    .toBe(count);
}

describe("acceptTagProposal", () => {
  it("puts a new tag on the 10 ticked of 11 in one batch and rejects it for the other", async () => {
    const shown = await insertDays(3, 11);
    const proposalId = await propose(shown);
    const before = await everything();
    const ticked = shown.slice(0, 10);

    const result = await acceptTagProposal(db, { proposalId, name: " wyjazd  A ", shown, ticked });

    const after = await everything();
    const [tag] = after.tags;
    expect(result).toEqual({
      ok: true,
      tag: { id: tag.id, name: "wyjazd A", color: tag.color },
      changed: 10,
      rejected: 1,
    });
    expect(after.tags).toHaveLength(1);
    expect(after.versions).toEqual(before.versions);
    expect(after.links).toEqual(ticked.map((transactionId) => ({ transactionId, tagId: tag.id })));
    expect(after.suggestions).toMatchObject([
      { transactionId: shown[10], tagId: tag.id, source: null, status: "rejected" },
    ]);
    // The proposed name stays, and every transaction of the card.
    expect(after.proposals).toMatchObject([
      {
        id: proposalId,
        name: "wyprawa 05.2026",
        status: "accepted",
        tagId: tag.id,
        decidedAt: expect.any(Date),
      },
    ]);
    expect(after.items.map((item) => [item.transactionId, item.leftOut])).toEqual(
      shown.map((id, index) => [id, index === 10]),
    );

    const [created, ...changes] = after.history;
    expect(created).toMatchObject({ kind: "tag_created", batchId: null, transactionId: null });
    expect(changes.map((entry) => entry.transactionId).sort()).toEqual(ticked);
    expect(new Set(changes.map((entry) => entry.batchId)).size).toBe(1);
    expect(changes[0].batchId).not.toBeNull();
    for (const entry of changes) {
      expect(entry).toMatchObject({
        kind: "transaction_tags_changed",
        source: "manual",
        details: { added: [tag.id], removed: [], suggestion: { source: "model" } },
      });
    }
  });

  it("gives one ticked transaction an entry without a batch", async () => {
    const shown = await insertDays(3, 3);
    const proposalId = await propose(shown);
    expect(
      await acceptTagProposal(db, { proposalId, name: "wyjazd A", shown, ticked: [shown[1]] }),
    ).toMatchObject({ ok: true, changed: 1, rejected: 2 });
    const { history } = await everything();
    expect(history.map((entry) => [entry.kind, entry.transactionId, entry.batchId])).toEqual([
      ["tag_created", null, null],
      ["transaction_tags_changed", shown[1], null],
    ]);
  });

  it("uses the tag that has the name by now, and keeps it where it is", async () => {
    const shown = await insertDays(3, 4);
    const proposalId = await propose(shown);
    const tagId = await insertTag(db, "Wyjazd A", "tag_3");
    // On a ticked and on an unticked one.
    await db.insert(transactionTags).values([
      { transactionId: shown[0], tagId },
      { transactionId: shown[3], tagId },
    ]);
    expect(
      await acceptTagProposal(db, {
        proposalId,
        name: "wyjazd a",
        shown,
        ticked: shown.slice(0, 2),
      }),
    ).toEqual({
      ok: true,
      tag: { id: tagId, name: "Wyjazd A", color: "tag_3" },
      changed: 1,
      rejected: 1,
    });
    const after = await everything();
    expect(after.tags).toHaveLength(1);
    expect(after.links.map((link) => link.transactionId)).toEqual([shown[0], shown[1], shown[3]]);
    expect(after.suggestions.map((row) => [row.transactionId, row.status])).toEqual([
      [shown[2], "rejected"],
    ]);
    expect(after.history.map((entry) => entry.kind)).toEqual(["transaction_tags_changed"]);
  });

  it("refuses a proposal that grew since it was shown and leaves no tag", async () => {
    const shown = await insertDays(3, 4);
    const proposalId = await propose(shown);
    expect(await record([...shown.slice(1), ...(await insertDays(7, 1))])).toMatchObject({
      extended: 1,
    });
    const before = await everything();
    expect(await acceptTagProposal(db, { proposalId, name: "nowy", shown, ticked: shown })).toEqual({
      ok: false,
      reason: "items-changed",
    });
    expect(await rejectTagProposal(db, { proposalId, shown })).toEqual({
      ok: false,
      reason: "items-changed",
    });
    expect(await everything()).toEqual(before);
  });

  it("refuses a proposal that lost a transaction or swapped one since it was shown", async () => {
    const shown = await insertDays(3, 4);
    const proposalId = await propose(shown);
    await db.delete(transactions).where(eq(transactions.id, shown[3]));
    const [other] = await insertDays(9, 1);
    const before = await everything();
    for (const seen of [shown, [...shown.slice(0, 2), other]]) {
      expect(
        await acceptTagProposal(db, { proposalId, name: "nowy", shown: seen, ticked: [shown[0]] }),
      ).toEqual({ ok: false, reason: "items-changed" });
    }
    // A ticked one that the card did not show.
    expect(
      await acceptTagProposal(db, {
        proposalId,
        name: "nowy",
        shown: shown.slice(0, 3),
        ticked: [other],
      }),
    ).toEqual({ ok: false, reason: "items-changed" });
    expect(await everything()).toEqual(before);
  });

  it("refuses a bad name, nothing ticked and a missing or decided proposal, and writes nothing", async () => {
    const shown = await insertDays(3, 3);
    const proposalId = await propose(shown);
    const input = { proposalId, name: "nowy", shown, ticked: shown };
    const before = await everything();
    for (const [changed, reason] of [
      [{ name: "  " }, "name-required"],
      [{ name: "a".repeat(61) }, "name-too-long"],
      [{ ticked: [] }, "nothing-ticked"],
      [{ proposalId: missingProposal }, "not-found"],
    ] as const) {
      expect(await acceptTagProposal(db, { ...input, ...changed })).toEqual({ ok: false, reason });
    }
    expect(await everything()).toEqual(before);

    expect(await rejectTagProposal(db, { proposalId, shown })).toMatchObject({ ok: true });
    const rejected = await everything();
    expect(await acceptTagProposal(db, input)).toEqual({ ok: false, reason: "not-pending" });
    expect(await rejectTagProposal(db, { proposalId, shown })).toEqual({
      ok: false,
      reason: "not-pending",
    });
    expect(await everything()).toEqual(rejected);
  });

  it("does not bring a trip accepted for 4 of 11 under a changed name back", async () => {
    const shown = await insertDays(3, 11);
    const proposalId = await propose(shown);
    await acceptTagProposal(db, { proposalId, name: "nad morze", shown, ticked: shown.slice(0, 4) });
    const before = await everything();
    for (const name of ["wyprawa", "urlop", "nad morze"]) {
      expect(await record(shown, name)).toEqual(NOTHING);
    }
    expect(await everything()).toEqual(before);
    expect(await countTagProposals(db)).toBe(0);
  });

  it("lets the unticked transactions alone join a later proposal", async () => {
    const shown = await insertDays(3, 11);
    const proposalId = await propose(shown);
    await acceptTagProposal(db, { proposalId, name: "nad morze", shown, ticked: shown.slice(0, 4) });
    expect(await record(shown.slice(4), "remont")).toEqual({ ...NOTHING, proposals: 1 });
    expect(await listTagProposals(db)).toMatchObject([
      { name: "remont 05.2026", transactions: shown.slice(4).reverse().map((id) => ({ id })) },
    ]);
  });

  it("does not bring the proposal back when its tag is deleted", async () => {
    const shown = await insertDays(3, 4);
    const proposalId = await propose(shown);
    const result = await acceptTagProposal(db, { proposalId, name: "nad morze", shown, ticked: shown });
    if (!result.ok) {
      throw new Error(result.reason);
    }
    expect(await deleteTag(db, { id: result.tag.id, expectedCount: 4 })).toMatchObject({ ok: true });
    expect(await db.select().from(tags)).toEqual([]);
    expect(await countTagProposals(db)).toBe(0);
    expect((await readTagProposalMarks(db, shown)).size).toBe(0);
    expect(await record(shown, "urlop")).toEqual({ ...NOTHING, dropped: 1 });
    expect(await listTagProposals(db)).toEqual([]);
  });

  it("is refused as changed when an answer that extends the card comes first", async () => {
    const shown = await insertDays(3, 8);
    const proposalId = await propose(shown);
    const later = await insertDays(11, 3);
    let answer: ReturnType<typeof record> | undefined;
    let accepted: ReturnType<typeof acceptTagProposal> | undefined;
    await db.transaction(async (tx) => {
      // Stops the answer at its last write, with the card extended and not
      // committed, and the acceptance while the answer is there.
      await tx.execute(sql`LOCK TABLE ${tagModelAttempts} IN SHARE ROW EXCLUSIVE MODE`);
      // Shares no transaction with the card, so only the lock of the
      // catalogue stands between them: the dated name leads the answer to it.
      answer = record(later);
      await waiting(1);
      accepted = acceptTagProposal(db, { proposalId, name: "nad morze", shown, ticked: shown });
      await waiting(2);
    });
    expect(await answer).toEqual({ ...NOTHING, extended: 1 });
    expect(await accepted).toEqual({ ok: false, reason: "items-changed" });
    const after = await everything();
    expect(after.tags).toEqual([]);
    expect(after.links).toEqual([]);
    expect(after.history).toEqual([]);
    expect(after.proposals).toMatchObject([{ status: "pending" }]);
    expect(after.items).toHaveLength(11);
  });

  it("covers the shown transactions when it comes before such an answer", async () => {
    const shown = await insertDays(3, 8);
    const proposalId = await propose(shown);
    const later = await insertDays(11, 3);
    let answer: ReturnType<typeof record> | undefined;
    let accepted: ReturnType<typeof acceptTagProposal> | undefined;
    await db.transaction(async (tx) => {
      // Stops the acceptance at its last write, the proposal itself.
      await tx.execute(sql`LOCK TABLE ${tagProposals} IN SHARE ROW EXCLUSIVE MODE`);
      accepted = acceptTagProposal(db, { proposalId, name: "nad morze", shown, ticked: shown });
      await waiting(1);
      answer = record([...shown.slice(5), ...later]);
      await waiting(2);
    });
    expect(await accepted).toMatchObject({ ok: true, changed: 8, rejected: 0 });
    // The later ones get the new tag as a suggestion.
    expect(await answer).toEqual({ ...NOTHING, suggested: 3 });
    const after = await everything();
    expect(after.links.map((link) => link.transactionId)).toEqual(shown);
    expect(after.items.map((item) => item.transactionId)).toEqual(shown);
    expect(after.suggestions.map((row) => [row.transactionId, row.status])).toEqual(
      later.map((id) => [id, "pending"]),
    );
  });
});

describe("rejectTagProposal", () => {
  it("keeps the transactions of the rejected proposal and changes nothing else", async () => {
    const shown = await insertDays(3, 3);
    const proposalId = await propose(shown);
    const before = await everything();
    expect(await rejectTagProposal(db, { proposalId, shown })).toEqual({
      ok: true,
      name: "wyprawa 05.2026",
    });
    const after = await everything();
    expect(after).toEqual({ ...before, proposals: after.proposals });
    expect(after.proposals).toMatchObject([
      { status: "rejected", tagId: null, decidedAt: expect.any(Date) },
    ]);
    expect(after.history).toEqual([]);
    expect(await countTagProposals(db)).toBe(0);
    expect(await rejectTagProposal(db, { proposalId: missingProposal, shown })).toEqual({
      ok: false,
      reason: "not-found",
    });
  });
});

describe("decideTagSuggestions", () => {
  it("puts the tag on the ticked ones, each with the source of its suggestion, and rejects the others", async () => {
    const shown = await insertDays(3, 4);
    const [other] = await insertDays(9, 1);
    const tagId = await insertTag(db, "wyjazd A");
    const repair = await insertTag(db, "remont", "tag_2");
    await suggest(tagId, [shown[0], shown[3]], "similar_history");
    await suggest(tagId, [shown[1], shown[2], other], "model");
    await suggest(repair, [shown[3]]);
    const before = await everything();

    expect(await decideTagSuggestions(db, { tagId, shown, ticked: shown.slice(0, 2) })).toEqual({
      ok: true,
      changed: 2,
      rejected: 2,
    });

    const after = await everything();
    expect(after.versions).toEqual(before.versions);
    expect(after.links).toEqual(shown.slice(0, 2).map((transactionId) => ({ transactionId, tagId })));
    // The one the card did not show, and the other tag, still wait.
    expect(
      after.suggestions.map((row) => [row.transactionId, row.tagId, row.source, row.status]),
    ).toEqual([
      [shown[2], tagId, "model", "rejected"],
      [shown[3], tagId, "similar_history", "rejected"],
      [shown[3], repair, "exact_history", "pending"],
      [other, tagId, "model", "pending"],
    ]);
    expect(
      after.history
        .map((entry) => [entry.transactionId, entry.details])
        .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
    ).toMatchObject([
      [shown[0], { added: [tagId], suggestion: { source: "similar_history" } }],
      [shown[1], { added: [tagId], suggestion: { source: "model" } }],
    ]);
    expect(after.history[0].batchId).not.toBeNull();
    expect(after.history[1].batchId).toBe(after.history[0].batchId);
  });

  it("rejects the tag for all without a ticked one, and leaves no entry", async () => {
    const shown = await insertDays(3, 3);
    const tagId = await insertTag(db, "wyjazd A");
    await suggest(tagId, shown);
    expect(await decideTagSuggestions(db, { tagId, shown, ticked: [] })).toEqual({
      ok: true,
      changed: 0,
      rejected: 3,
    });
    const after = await everything();
    expect(after.suggestions.map((row) => row.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(after.links).toEqual([]);
    expect(after.history).toEqual([]);
  });

  it("refuses when one shown has no pending suggestion any more, or the tag is gone, and writes nothing", async () => {
    const shown = await insertDays(3, 3);
    const tagId = await insertTag(db, "wyjazd A");
    await suggest(tagId, shown.slice(0, 2));
    const before = await everything();
    expect(await decideTagSuggestions(db, { tagId, shown, ticked: shown })).toEqual({
      ok: false,
      reason: "items-changed",
    });
    expect(await decideTagSuggestions(db, { tagId, shown: [], ticked: [] })).toEqual({
      ok: false,
      reason: "items-changed",
    });
    expect(
      await decideTagSuggestions(db, { tagId, shown: shown.slice(0, 2), ticked: [shown[2]] }),
    ).toEqual({ ok: false, reason: "items-changed" });
    expect(await decideTagSuggestions(db, { tagId: missingTag, shown, ticked: shown })).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await everything()).toEqual(before);
  });
});

describe("the cards", () => {
  it("lists the pending proposals with transactions, the newest first, with what a card shows", async () => {
    const older = await insertDays(3, 3);
    const olderId = await propose(older);
    const rejected = await insertDays(10, 3);
    const rejectedId = await propose(rejected, "remont");
    await rejectTagProposal(db, { proposalId: rejectedId, shown: rejected });
    const newer = await insertDays(20, 3);
    const newerId = await propose(newer, "festiwal");
    await db.insert(tagProposals).values({ name: "bez transakcji" });
    // Its day is that of the operation, before the others of its card.
    await db
      .update(transactions)
      .set({ operationDate: "2026-05-01", description: null })
      .where(eq(transactions.id, older[2]));
    const tagId = await insertTag(db, "wyjazd A");
    await db.insert(transactionTags).values({ transactionId: older[0], tagId });

    const cards = await listTagProposals(db);
    expect(cards.map((card) => [card.id, card.name])).toEqual([
      [newerId, "festiwal 05.2026"],
      [olderId, "wyprawa 05.2026"],
    ]);
    expect(cards[1].transactions).toEqual([
      expect.objectContaining({ id: older[1], day: "2026-05-04", tags: [] }),
      {
        id: older[0],
        day: "2026-05-03",
        description: "Wyprawa próbna 3",
        accountName: expect.any(String),
        amountMinor: -100n,
        currency: "PLN",
        tags: [{ id: tagId, name: "wyjazd A", color: "tag_1" }],
      },
      expect.objectContaining({ id: older[2], day: "2026-05-01", description: null }),
    ]);
    expect(await countTagProposals(db)).toBe(2);

    const marks = await readTagProposalMarks(db, [older[0], rejected[0], newer[0]]);
    expect([...marks]).toEqual(
      expect.arrayContaining([
        [older[0], { id: olderId, name: "wyprawa 05.2026" }],
        [newer[0], { id: newerId, name: "festiwal 05.2026" }],
      ]),
    );
    expect(marks.size).toBe(2);
  });

  it("lists each tag with pending suggestions, cut at its newest ones, and counts both kinds", async () => {
    const rows = await db
      .insert(transactions)
      .values(
        Array.from({ length: TAG_GROUP_LIMIT + 2 }, (_, index) => ({
          accountId,
          bookingDate: new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10),
          amountMinor: -100n,
          description: "Paliwo próbne",
          origin: "manual" as const,
        })),
      )
      .returning({ id: transactions.id, bookingDate: transactions.bookingDate });
    const many = await insertTag(db, "zlot");
    const few = await insertTag(db, "łódź", "tag_2");
    const none = await insertTag(db, "remont", "tag_3");
    await suggest(many, rows.map((row) => row.id));
    await suggest(few, [rows[0].id]);
    await db
      .insert(tagSuggestions)
      .values({ transactionId: rows[0].id, tagId: none, status: "rejected", decidedAt: sql`now()` });
    await propose(await insertDays(3, 3));

    const groups = await listTagSuggestionGroups(db);
    expect(groups.map((group) => [group.tag.name, group.transactions.length, group.total])).toEqual([
      ["łódź", 1, 1],
      ["zlot", TAG_GROUP_LIMIT, TAG_GROUP_LIMIT + 2],
    ]);
    expect(groups[1].transactions.map((transaction) => transaction.day)).toEqual(
      rows
        .slice(2)
        .map((row) => row.bookingDate)
        .reverse(),
    );
    expect(await countTagProposals(db)).toBe(3);
  });
});
