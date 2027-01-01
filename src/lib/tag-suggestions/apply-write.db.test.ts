// The run of the suggestions of tags from the history, on made-up data: what
// it adds, takes back and leaves alone, what it skips when something changed
// while it waited, and that it moves no version and leaves no entry.

import { asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  historyEntries,
  tags,
  tagSuggestions,
  transactions,
  transactionTags,
} from "@/lib/db/schema";
import { testDatabaseUrl, truncateTables } from "@/lib/db/test-database";
import { insertAccount, insertTag } from "@/lib/db/test-rows";
import type { AccountId, TagId, TransactionId } from "@/lib/ids";
import { applyTagSuggestions } from "@/lib/tag-suggestions/apply-write";
import { suggestTags, tagSuggestionsFailed } from "@/lib/tag-suggestions/run";
import { transactionVersion } from "@/lib/transactions/approval-sql";

const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 4 });
const db = drizzle({ client: pool });

/** A trigger that makes every new suggestion fail, as a database error would. */
const FAIL_TRIGGER = "tag_suggestions_fail_test";

let accountId: AccountId;

beforeEach(async () => {
  await truncateTables(pool);
  accountId = await insertAccount(db);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await pool.query(`DROP TRIGGER IF EXISTS ${FAIL_TRIGGER} ON tag_suggestions`);
  await pool.query(`DROP FUNCTION IF EXISTS ${FAIL_TRIGGER}()`);
});

afterAll(async () => {
  await pool.end();
});

/** Waits until exactly one session of the test database waits for a lock. */
async function oneWaiting(): Promise<void> {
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
    .toBe(1);
}

async function insertTransaction(
  fields: Partial<typeof transactions.$inferInsert> = {},
): Promise<TransactionId> {
  const [row] = await db
    .insert(transactions)
    .values({
      accountId,
      bookingDate: "2026-05-05",
      amountMinor: -100n,
      description: "sklep przy plaży",
      origin: "manual",
      ...fields,
    })
    .returning({ id: transactions.id });
  return row.id;
}

/** A transaction with the tag on it. */
async function insertTagged(
  tagId: TagId,
  fields: Partial<typeof transactions.$inferInsert> = {},
): Promise<TransactionId> {
  const transactionId = await insertTransaction(fields);
  await db.insert(transactionTags).values({ transactionId, tagId });
  return transactionId;
}

async function reject(transactionId: TransactionId, tagId: TagId): Promise<void> {
  await db
    .insert(tagSuggestions)
    .values({ transactionId, tagId, source: null, status: "rejected", decidedAt: sql`now()` });
}

/** Every row of the suggestions, by transaction and tag. */
async function rows() {
  return db
    .select({
      transactionId: tagSuggestions.transactionId,
      tagId: tagSuggestions.tagId,
      source: tagSuggestions.source,
      status: tagSuggestions.status,
    })
    .from(tagSuggestions)
    .orderBy(asc(tagSuggestions.transactionId), asc(tagSuggestions.tagId));
}

async function versions() {
  return db
    .select({ id: transactions.id, version: transactionVersion })
    .from(transactions)
    .orderBy(asc(transactions.id));
}

const NOTHING = { created: 0, withdrawn: 0, unchanged: 0, skippedChanged: 0 };

describe("applyTagSuggestions", () => {
  it("adds the tags of the same and a similar description, without an entry or a new version", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    const same = await insertTransaction();
    const similar = await insertTransaction({ description: "sklep przy plaży 2" });
    await insertTransaction({ description: "czynsz za mieszkanie" });
    const before = await versions();

    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual({ ...NOTHING, created: 2 });
    const expected = [
      { transactionId: same, tagId: trip, source: "exact_history", status: "pending" },
      { transactionId: similar, tagId: trip, source: "similar_history", status: "pending" },
    ];
    expect(await rows()).toEqual(expected);

    // A second run finds them right and writes nothing.
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual({ ...NOTHING, unchanged: 2 });
    expect(await rows()).toEqual(expected);
    expect(await versions()).toEqual(before);
    expect(await db.select().from(historyEntries)).toEqual([]);
  });

  it("goes by the day of the operation, and by the booking without one", async () => {
    const trip = await insertTag(db, "wyjazd A");
    // One use on 5.05 reaches to 12.05.
    await insertTagged(trip, { bookingDate: "2026-05-20", operationDate: "2026-05-05" });
    const near = await insertTransaction({ bookingDate: "2026-05-30", operationDate: "2026-05-12" });
    const booked = await insertTransaction({ bookingDate: "2026-05-12" });
    await insertTransaction({ bookingDate: "2026-05-12", operationDate: "2026-05-13" });
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual({ ...NOTHING, created: 2 });
    expect((await rows()).map((row) => row.transactionId)).toEqual([near, booked]);
  });

  it("compares the currency of the accounts", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    const euro = await insertAccount(db, { name: "bank 2", currency: "EUR" });
    await insertTransaction({ accountId: euro });
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual(NOTHING);
  });

  it("takes back a suggestion that no longer holds, and only that", async () => {
    const trip = await insertTag(db, "wyjazd A");
    const repair = await insertTag(db, "remont", "tag_2");
    const use = await insertTagged(trip);
    await insertTagged(repair);
    const id = await insertTransaction();
    expect(await applyTagSuggestions(db, { scope: "all" })).toMatchObject({ created: 4 });

    await db.delete(transactionTags).where(eq(transactionTags.transactionId, use));
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual({
      ...NOTHING,
      // The one with "wyjazd A" for the other tagged transaction and for `id`.
      withdrawn: 2,
      unchanged: 2,
    });
    expect((await rows()).filter((row) => row.transactionId === id)).toEqual([
      { transactionId: id, tagId: repair, source: "exact_history", status: "pending" },
    ]);
  });

  it("leaves a rejection and a suggestion of the model as they are", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    await insertTagged(trip);
    const rejected = await insertTransaction();
    await reject(rejected, trip);
    const ofModel = await insertTransaction();
    // The history gives nothing for this one, and does not take it back.
    const other = await insertTransaction({ description: "czynsz za mieszkanie" });
    await db.insert(tagSuggestions).values([
      { transactionId: ofModel, tagId: trip, source: "model", status: "pending" },
      { transactionId: other, tagId: trip, source: "model", status: "pending" },
    ]);
    const before = await rows();
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual(NOTHING);
    expect(await rows()).toEqual(before);
  });

  it("learns from rejections: one ends the others of a description with one use", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    const first = await insertTransaction();
    const second = await insertTransaction();
    expect(await applyTagSuggestions(db, { scope: "all" })).toMatchObject({ created: 2 });
    await db
      .update(tagSuggestions)
      .set({ status: "rejected", decidedAt: sql`now()` })
      .where(eq(tagSuggestions.transactionId, first));
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual({ ...NOTHING, withdrawn: 1 });
    expect((await rows()).map((row) => row.transactionId)).toEqual([first]);

    // Two uses outweigh it.
    await insertTagged(trip);
    expect(await applyTagSuggestions(db, { scope: "all" })).toEqual({ ...NOTHING, created: 1 });
    expect((await rows()).map((row) => row.transactionId)).toEqual([first, second]);
  });

  it("writes only about the transactions given, learning from all", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    const given = await insertTransaction();
    await insertTransaction();
    expect(await applyTagSuggestions(db, { scope: [] })).toEqual(NOTHING);
    expect(await applyTagSuggestions(db, { scope: [given] })).toEqual({ ...NOTHING, created: 1 });
    expect((await rows()).map((row) => row.transactionId)).toEqual([given]);
  });

  it("writes only about the tags given, leaving the others as they were", async () => {
    const trip = await insertTag(db, "wyjazd A");
    const repair = await insertTag(db, "remont", "tag_2");
    const use = await insertTransaction();
    await db.insert(transactionTags).values([
      { transactionId: use, tagId: trip },
      { transactionId: use, tagId: repair },
    ]);
    const id = await insertTransaction();
    expect(await applyTagSuggestions(db, { scope: "all", tagIds: [] })).toEqual(NOTHING);
    expect(await applyTagSuggestions(db, { scope: "all", tagIds: [trip] })).toEqual({
      ...NOTHING,
      created: 1,
    });
    expect((await rows()).map((row) => row.tagId)).toEqual([trip]);

    await db.delete(transactionTags).where(eq(transactionTags.transactionId, use));
    expect(await applyTagSuggestions(db, { scope: "all", tagIds: [repair] })).toEqual(NOTHING);
    expect(await rows()).toEqual([
      { transactionId: id, tagId: trip, source: "exact_history", status: "pending" },
    ]);
    expect(await applyTagSuggestions(db, { scope: "all", tagIds: [trip] })).toEqual({
      ...NOTHING,
      withdrawn: 1,
    });
  });

  it("skips a transaction changed while the run waited for it", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    const id = await insertTransaction();
    let run: ReturnType<typeof applyTagSuggestions> | undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({ description: "czynsz za mieszkanie", updatedAt: new Date("2030-01-01T00:00:00Z") })
        .where(eq(transactions.id, id));
      run = applyTagSuggestions(db, { scope: "all" });
      await oneWaiting();
    });
    expect(await run).toEqual({ ...NOTHING, skippedChanged: 1 });
    expect(await rows()).toEqual([]);
  });

  it("does not suggest a tag put on, or deleted, while the run waited", async () => {
    const trip = await insertTag(db, "wyjazd A");
    const repair = await insertTag(db, "remont", "tag_2");
    const use = await insertTransaction();
    await db.insert(transactionTags).values([
      { transactionId: use, tagId: trip },
      { transactionId: use, tagId: repair },
    ]);
    const id = await insertTransaction();
    let run: ReturnType<typeof applyTagSuggestions> | undefined;
    await db.transaction(async (tx) => {
      // As a write of tags: the version of the transaction stays.
      await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.id, id))
        .for("no key update");
      run = applyTagSuggestions(db, { scope: "all" });
      await oneWaiting();
      await tx.insert(transactionTags).values({ transactionId: id, tagId: trip });
      await tx.delete(tags).where(eq(tags.id, repair));
    });
    expect(await run).toEqual(NOTHING);
    expect(await rows()).toEqual([]);
  });
});

describe("suggestTags", () => {
  it("gives what the run did", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    await insertTransaction();
    const result = await suggestTags(db, { scope: "all" }, "manual_entry");
    expect(result).toEqual({ ...NOTHING, created: 1 });
    expect(tagSuggestionsFailed(result)).toBe(false);
  });

  it("gives a failure as a result with its code, logged without data, and never throws", async () => {
    const trip = await insertTag(db, "wyjazd A");
    await insertTagged(trip);
    await insertTransaction();
    await pool.query(
      `CREATE FUNCTION ${FAIL_TRIGGER}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'made-up failure'; END $$`,
    );
    await pool.query(
      `CREATE TRIGGER ${FAIL_TRIGGER} BEFORE INSERT ON tag_suggestions FOR EACH ROW EXECUTE FUNCTION ${FAIL_TRIGGER}()`,
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await suggestTags(db, { scope: "all" }, "tags_changed");

    expect(result).toEqual({ failed: true, code: "P0001" });
    expect(tagSuggestionsFailed(result)).toBe(true);
    expect(logged.mock.calls).toEqual([
      ["Suggesting tags failed: trigger=tags_changed code=P0001"],
    ]);
  });
});
