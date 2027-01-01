// The decisions about one suggested tag and the read of the suggestions, on
// made-up data: what each leaves, its entry or none, that no version moves,
// and that a decision and the deletion of its tag never lock each other out.

import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  historyEntries,
  historyEntrySubjects,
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
  type TransactionId,
  TransactionIdSchema,
} from "@/lib/ids";
import { applyTagSuggestions } from "@/lib/tag-suggestions/apply-write";
import { readTagSuggestions } from "@/lib/tag-suggestions/queries";
import type { TagSuggestionSource } from "@/lib/tag-suggestions/sources";
import { acceptTagSuggestion, rejectTagSuggestion } from "@/lib/tag-suggestions/suggestion-write";
import { deleteTag } from "@/lib/tags/tag-write";
import { transactionVersion } from "@/lib/transactions/approval-sql";

const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 4 });
const db = drizzle({ client: pool });

const missingTag = TagIdSchema.parse("0190a000-0000-7000-8000-0000000000f1");
const missingTransaction = TransactionIdSchema.parse("0190a000-0000-7000-8000-0000000000d1");

let accountId: AccountId;

beforeEach(async () => {
  await truncateTables(pool);
  accountId = await insertAccount(db);
});

afterAll(async () => {
  await pool.end();
});

/** Waits until exactly `waiting` sessions of the test database wait for a lock. */
async function waiting(waiting: number): Promise<void> {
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
    .toBe(waiting);
}

async function insertTransaction(): Promise<TransactionId> {
  const [row] = await db
    .insert(transactions)
    .values({
      accountId,
      bookingDate: "2026-05-05",
      amountMinor: -100n,
      description: "sklep przy plaży",
      origin: "manual",
    })
    .returning({ id: transactions.id });
  return row.id;
}

async function suggest(
  transactionId: TransactionId,
  tagId: TagId,
  source: TagSuggestionSource = "exact_history",
): Promise<void> {
  await db.insert(tagSuggestions).values({ transactionId, tagId, source, status: "pending" });
}

/** Everything a decision may change, and what it must not. */
async function everything() {
  return {
    versions: await db
      .select({ id: transactions.id, version: transactionVersion })
      .from(transactions)
      .orderBy(asc(transactions.id)),
    links: await db.select().from(transactionTags).orderBy(asc(transactionTags.tagId)),
    suggestions: await db
      .select()
      .from(tagSuggestions)
      .orderBy(asc(tagSuggestions.transactionId), asc(tagSuggestions.tagId)),
    history: await db.select().from(historyEntries).orderBy(asc(historyEntries.id)),
  };
}

describe("acceptTagSuggestion", () => {
  it("puts the tag on with one entry that names the source, and ends the suggestion", async () => {
    const transactionId = await insertTransaction();
    const trip = await insertTag(db, "wyjazd A");
    const repair = await insertTag(db, "remont", "tag_2");
    await suggest(transactionId, trip, "similar_history");
    await suggest(transactionId, repair, "model");
    const before = await everything();

    expect(await acceptTagSuggestion(db, { transactionId, tagId: trip })).toEqual({
      ok: true,
      tags: [{ id: trip, name: "wyjazd A", color: "tag_1" }],
      suggestions: [{ tag: { id: repair, name: "remont", color: "tag_2" }, source: "model" }],
    });

    const after = await everything();
    expect(after.versions).toEqual(before.versions);
    expect(after.links.map((link) => [link.transactionId, link.tagId])).toEqual([
      [transactionId, trip],
    ]);
    expect(after.suggestions.map((row) => row.tagId)).toEqual([repair]);
    expect(after.history).toMatchObject([
      {
        kind: "transaction_tags_changed",
        source: "manual",
        transactionId,
        batchId: null,
        details: { added: [trip], removed: [], suggestion: { source: "similar_history" } },
      },
    ]);
    expect(
      await db
        .select({ kind: historyEntrySubjects.subjectKind, id: historyEntrySubjects.subjectId })
        .from(historyEntrySubjects),
    ).toEqual([{ kind: "tag", id: trip }]);
  });

  it("refuses what is missing, rejected or accepted already, writing nothing", async () => {
    const transactionId = await insertTransaction();
    const other = await insertTransaction();
    const tagId = await insertTag(db, "wyjazd A");
    await suggest(transactionId, tagId);
    expect(await acceptTagSuggestion(db, { transactionId, tagId })).toMatchObject({ ok: true });
    await suggest(other, tagId);
    expect(await rejectTagSuggestion(db, { transactionId: other, tagId })).toMatchObject({
      ok: true,
    });
    const before = await everything();
    for (const decide of [acceptTagSuggestion, rejectTagSuggestion]) {
      expect(await decide(db, { transactionId: missingTransaction, tagId })).toEqual({
        ok: false,
        reason: "transaction-not-found",
      });
      expect(await decide(db, { transactionId, tagId: missingTag })).toEqual({
        ok: false,
        reason: "tag-not-found",
      });
      for (const id of [transactionId, other]) {
        expect(await decide(db, { transactionId: id, tagId })).toEqual({
          ok: false,
          reason: "not-pending",
        });
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("waits for a deletion of the tag that came first, without a deadlock", async () => {
    const transactionId = await insertTransaction();
    const tagId = await insertTag(db, "wyjazd A");
    await suggest(transactionId, tagId);
    let accepted: ReturnType<typeof acceptTagSuggestion> | undefined;
    await db.transaction(async (tx) => {
      // As `deleteTag`: the tag first, and its suggestions with it afterwards.
      // An accept that held the suggestion before the tag would lock both out.
      await tx.select().from(tags).where(eq(tags.id, tagId)).for("update");
      accepted = acceptTagSuggestion(db, { transactionId, tagId });
      await waiting(1);
      await tx.delete(tags).where(eq(tags.id, tagId));
    });
    expect(await accepted).toEqual({ ok: false, reason: "tag-not-found" });
    expect(await everything()).toMatchObject({ links: [], suggestions: [], history: [] });
  });

  it("holds back a deletion of the tag that came later, without a deadlock", async () => {
    const transactionId = await insertTransaction();
    const tagId = await insertTag(db, "wyjazd A");
    await suggest(transactionId, tagId);
    let accepted: ReturnType<typeof acceptTagSuggestion> | undefined;
    let deleted: ReturnType<typeof deleteTag> | undefined;
    await db.transaction(async (tx) => {
      // Stops the accept at its last lock, with the transaction and the tag held.
      await tx.select().from(tagSuggestions).for("update");
      accepted = acceptTagSuggestion(db, { transactionId, tagId });
      await waiting(1);
      deleted = deleteTag(db, { id: tagId, expectedCount: 1 });
      await waiting(2);
    });
    expect(await accepted).toMatchObject({ ok: true, tags: [{ id: tagId }] });
    expect(await deleted).toMatchObject({ ok: true, transactions: 1 });
    expect(await everything()).toMatchObject({ links: [], suggestions: [] });
  });

  it("ends in one of the two orders each time it meets a deletion of its tag", async () => {
    for (let round = 0; round < 20; round += 1) {
      const transactionId = await insertTransaction();
      const tagId = await insertTag(db, `wyjazd ${round}`);
      await suggest(transactionId, tagId);
      const [accepted, deleted] = await Promise.all([
        acceptTagSuggestion(db, { transactionId, tagId }),
        deleteTag(db, { id: tagId, expectedCount: 0 }),
      ]);
      expect([accepted.ok || accepted.reason, deleted.ok || deleted.reason]).toEqual(
        accepted.ok ? [true, "count-changed"] : ["tag-not-found", true],
      );
    }
  });
});

describe("rejectTagSuggestion", () => {
  it("keeps the rejection with its source, without an entry, a tag or a new version", async () => {
    const transactionId = await insertTransaction();
    const trip = await insertTag(db, "wyjazd A");
    const repair = await insertTag(db, "remont", "tag_2");
    await db.insert(transactionTags).values({ transactionId, tagId: repair });
    await suggest(transactionId, trip);
    const before = await everything();

    expect(await rejectTagSuggestion(db, { transactionId, tagId: trip })).toEqual({
      ok: true,
      tags: [{ id: repair, name: "remont", color: "tag_2" }],
      suggestions: [],
    });
    const after = await everything();
    expect(after).toEqual({ ...before, suggestions: after.suggestions });
    expect(after.history).toEqual([]);
    expect(after.suggestions).toMatchObject([
      { tagId: trip, source: "exact_history", status: "rejected", decidedAt: expect.any(Date) },
    ]);
  });

  it("keeps the tag from being suggested for the transaction again", async () => {
    const tagId = await insertTag(db, "wyjazd A");
    // Three uses, so one rejection does not silence the description.
    for (let index = 0; index < 3; index += 1) {
      await db.insert(transactionTags).values({ transactionId: await insertTransaction(), tagId });
    }
    const transactionId = await insertTransaction();
    expect(await applyTagSuggestions(db, { scope: "all" })).toMatchObject({ created: 1 });
    expect(await rejectTagSuggestion(db, { transactionId, tagId })).toMatchObject({ ok: true });
    expect(await applyTagSuggestions(db, { scope: "all" })).toMatchObject({ created: 0 });
    expect(await readTagSuggestions(db, [transactionId])).toEqual(new Map());
  });
});

describe("readTagSuggestions", () => {
  it("gives the pending ones of the transactions asked about, in Polish order", async () => {
    const first = await insertTransaction();
    const second = await insertTransaction();
    const third = await insertTransaction();
    const sail = await insertTag(db, "żagle", "tag_1");
    const boat = await insertTag(db, "łódka", "tag_2");
    const summer = await insertTag(db, "lato", "tag_3");
    await suggest(first, sail, "model");
    await suggest(first, boat, "similar_history");
    await suggest(first, summer);
    await suggest(second, boat);
    await db.insert(tagSuggestions).values({
      transactionId: third,
      tagId: boat,
      source: null,
      status: "rejected",
      decidedAt: sql`now()`,
    });

    expect(await readTagSuggestions(db, [])).toEqual(new Map());
    expect(await readTagSuggestions(db, [first, third])).toEqual(
      new Map([
        [
          first,
          [
            { tag: { id: summer, name: "lato", color: "tag_3" }, source: "exact_history" },
            { tag: { id: boat, name: "łódka", color: "tag_2" }, source: "similar_history" },
            { tag: { id: sail, name: "żagle", color: "tag_1" }, source: "model" },
          ],
        ],
      ]),
    );
  });
});
