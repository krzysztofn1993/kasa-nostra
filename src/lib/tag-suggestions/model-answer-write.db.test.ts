// The answers of the model about tags on made-up data: what each leaves on
// suggestions, proposals and the record of the questions, that it appends no
// entry, makes no tag and moves no version, and that two answers about one
// trip written at the same time make one proposal. The model is never asked.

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
  type TagProposalId,
  type TransactionId,
  TransactionIdSchema,
} from "@/lib/ids";
import { recordTagModelAnswer } from "@/lib/tag-suggestions/model-answer-write";
import { transactionVersion } from "@/lib/transactions/approval-sql";

const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 4 });
const db = drizzle({ client: pool });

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

/** The answer that names the group `ids` as `name`, about `asked`. */
const record = (ids: TransactionId[], name = "wyprawa", asked: TransactionId[] = ids) =>
  recordTagModelAnswer(db, { asked, groups: [{ name, transactionIds: ids }] });

const NOTHING = { suggested: 0, proposals: 0, extended: 0, dropped: 0 };

/** Every proposal, the oldest first, with its transactions. */
async function proposals() {
  const rows = await db
    .select()
    .from(tagProposals)
    .orderBy(asc(tagProposals.createdAt), asc(tagProposals.id));
  const items = await db.select().from(tagProposalItems);
  return rows.map(({ id, name, status }) => ({
    name,
    status,
    items: items
      .filter((item) => item.proposalId === id)
      .map((item) => item.transactionId)
      .sort(),
  }));
}

const suggestions = () =>
  db
    .select({
      transactionId: tagSuggestions.transactionId,
      tagId: tagSuggestions.tagId,
      source: tagSuggestions.source,
      status: tagSuggestions.status,
    })
    .from(tagSuggestions)
    .orderBy(asc(tagSuggestions.transactionId));

const attempted = async () =>
  (await db.select({ id: tagModelAttempts.transactionId }).from(tagModelAttempts))
    .map((row) => row.id)
    .sort();

async function onlyProposal(): Promise<TagProposalId> {
  const [row] = await db.select({ id: tagProposals.id }).from(tagProposals);
  return row.id;
}

/** The proposal accepted as a new tag for all but `leftOut`, as its card does it. */
async function accept(leftOut: TransactionId[] = []): Promise<TagId> {
  const tagId = await insertTag(db, "wyprawa 05.2026");
  const id = await onlyProposal();
  const items = await db.select().from(tagProposalItems);
  for (const { transactionId } of items) {
    if (leftOut.includes(transactionId)) {
      await db
        .update(tagProposalItems)
        .set({ leftOut: true })
        .where(eq(tagProposalItems.transactionId, transactionId));
      await db
        .insert(tagSuggestions)
        .values({ transactionId, tagId, status: "rejected", decidedAt: sql`now()` });
    } else {
      await db.insert(transactionTags).values({ transactionId, tagId });
    }
  }
  await db
    .update(tagProposals)
    .set({ status: "accepted", tagId, decidedAt: sql`now()` })
    .where(eq(tagProposals.id, id));
  return tagId;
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

describe("recordTagModelAnswer", () => {
  it("stores a proposal and the questions, and changes nothing else", async () => {
    const ids = await insertDays(3, 5);
    const versions = () =>
      db
        .select({ id: transactions.id, version: transactionVersion })
        .from(transactions)
        .orderBy(asc(transactions.id));
    const before = await versions();
    expect(await record(ids.slice(0, 4), "wyprawa", ids)).toEqual({ ...NOTHING, proposals: 1 });
    expect(await proposals()).toEqual([
      { name: "wyprawa 05.2026", status: "pending", items: ids.slice(0, 4) },
    ]);
    expect(await attempted()).toEqual(ids);
    expect(await versions()).toEqual(before);
    expect(await db.select().from(tags)).toEqual([]);
    expect(await db.select().from(historyEntries)).toEqual([]);
  });

  it("goes by the day of the operation", async () => {
    const ids = await insertDays(1, 3);
    await db.update(transactions).set({ operationDate: "2026-04-30" });
    await record(ids);
    expect(await proposals()).toMatchObject([{ name: "wyprawa 04.2026" }]);
  });

  it("records the questions also without a group, and again", async () => {
    const ids = await insertDays(3, 2);
    expect(await recordTagModelAnswer(db, { asked: ids, groups: [] })).toEqual(NOTHING);
    await db.update(tagModelAttempts).set({ askedAt: new Date("2026-01-01T00:00:00Z") });
    expect(await recordTagModelAnswer(db, { asked: ids, groups: [] })).toEqual(NOTHING);
    const rows = await db.select().from(tagModelAttempts);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.askedAt > new Date("2026-01-02T00:00:00Z"))).toBe(true);
  });

  it("leaves out a transaction deleted since the question", async () => {
    const ids = await insertDays(3, 4);
    await db.delete(transactions).where(eq(transactions.id, ids[0]));
    expect(await record(ids)).toEqual({ ...NOTHING, proposals: 1 });
    expect(await proposals()).toMatchObject([{ items: ids.slice(1) }]);
    const gone = TransactionIdSchema.parse("0190a000-0000-7000-8000-0000000000d1");
    expect(await record([gone])).toEqual(NOTHING);
    expect(await attempted()).toEqual(ids.slice(1));
  });

  it("puts 3 later transactions on the proposal of 8 that waits, which keeps its name", async () => {
    const trip = await insertDays(3, 8);
    await record(trip);
    const later = await insertDays(11, 3);
    expect(await record([...trip.slice(5), ...later], "urlop")).toEqual({ ...NOTHING, extended: 1 });
    expect(await proposals()).toEqual([
      { name: "wyprawa 05.2026", status: "pending", items: [...trip, ...later] },
    ]);
    // The same answer again changes nothing.
    expect(await record([...trip.slice(5), ...later])).toEqual(NOTHING);
  });

  it("suggests the tag of an accepted proposal for 3 later transactions, by its name and by its card", async () => {
    const trip = await insertDays(3, 8);
    await record(trip);
    const tagId = await accept();
    const later = await insertDays(11, 3);
    expect(await record(later)).toEqual({ ...NOTHING, suggested: 3 });
    const expected = later.map((transactionId) => ({
      transactionId,
      tagId,
      source: "model",
      status: "pending",
    }));
    expect(await suggestions()).toEqual(expected);
    await db.delete(tagSuggestions);
    expect(await record([...trip.slice(5), ...later], "urlop")).toEqual({ ...NOTHING, suggested: 3 });
    expect(await suggestions()).toEqual(expected);
    expect(await proposals()).toHaveLength(1);
  });

  it("does not bring a trip accepted for 4 of 11 back", async () => {
    const trip = await insertDays(3, 11);
    await record(trip);
    await accept(trip.slice(4));
    const rejected = await suggestions();
    expect(await record(trip, "urlop")).toEqual(NOTHING);
    // By the name of its tag: the rejections of the unticked ones stay.
    expect(await record(trip)).toEqual(NOTHING);
    expect(await suggestions()).toEqual(rejected);
    expect(await proposals()).toHaveLength(1);
  });

  it("keeps a rejected group away under another name, also with later transactions", async () => {
    const trip = await insertDays(3, 8);
    await record(trip);
    await db.update(tagProposals).set({ status: "rejected", decidedAt: sql`now()` });
    expect(await record(trip, "urlop")).toEqual({ ...NOTHING, dropped: 1 });
    const later = await insertDays(11, 3);
    expect(await record([...trip.slice(5), ...later], "urlop")).toEqual({ ...NOTHING, dropped: 1 });
    expect(await proposals()).toMatchObject([{ status: "rejected", items: trip }]);
    expect(await attempted()).toEqual([...trip, ...later]);
  });

  it("drops a group whose tag was deleted after it was accepted", async () => {
    const trip = await insertDays(3, 4);
    await record(trip);
    const tagId = await accept();
    await db.delete(tags).where(eq(tags.id, tagId));
    expect(await record(trip)).toEqual({ ...NOTHING, dropped: 1 });
  });

  it("never replaces a rejection, a suggestion of the history or a tag that is on", async () => {
    const ids = await insertDays(3, 4);
    const tagId = await insertTag(db, "wyjazd A");
    await db.insert(tagSuggestions).values([
      { transactionId: ids[0], tagId, status: "rejected", decidedAt: sql`now()` },
      { transactionId: ids[1], tagId, source: "exact_history", status: "pending" },
    ]);
    await db.insert(transactionTags).values({ transactionId: ids[2], tagId });
    expect(await record(ids, "Wyjazd A")).toEqual({ ...NOTHING, suggested: 1 });
    expect(await suggestions()).toEqual([
      { transactionId: ids[0], tagId, source: null, status: "rejected" },
      { transactionId: ids[1], tagId, source: "exact_history", status: "pending" },
      { transactionId: ids[3], tagId, source: "model", status: "pending" },
    ]);
  });

  it("puts a transaction on one pending proposal, also within one answer", async () => {
    const ids = await insertDays(3, 6);
    expect(
      await recordTagModelAnswer(db, {
        asked: ids,
        groups: [
          { name: "wyprawa", transactionIds: ids.slice(0, 4) },
          { name: "remont", transactionIds: ids.slice(3) },
        ],
      }),
    ).toEqual({ ...NOTHING, proposals: 1, extended: 1 });
    expect(await proposals()).toMatchObject([{ name: "wyprawa 05.2026", items: ids }]);
  });

  it("writes nothing when a part of it fails", async () => {
    const ids = await insertDays(3, 3);
    // A character no column of text takes; `readTagAnswer` lets none through.
    await expect(record(ids, `2026 ${"a".repeat(10)}\u0000`)).rejects.toThrow();
    expect(await proposals()).toEqual([]);
    expect(await attempted()).toEqual([]);
  });

  it.each([
    ["share no transaction", 4],
    ["share transactions", 2],
  ])("makes one proposal of two answers written at the same time that %s", async (_, second) => {
    const ids = await insertDays(3, 8);
    let answers: Promise<Awaited<ReturnType<typeof record>>>[] = [];
    await db.transaction(async (tx) => {
      // Stops the first answer at its last write, with its proposal stored and
      // not committed, and the second one while the first is there.
      await tx.execute(sql`LOCK TABLE ${tagModelAttempts} IN SHARE ROW EXCLUSIVE MODE`);
      answers = [record(ids.slice(0, 4))];
      await waiting(1);
      answers.push(record(ids.slice(second)));
      await waiting(2);
    });
    expect(await Promise.all(answers)).toEqual([
      { ...NOTHING, proposals: 1 },
      { ...NOTHING, extended: 1 },
    ]);
    expect(await proposals()).toEqual([
      { name: "wyprawa 05.2026", status: "pending", items: ids },
    ]);
  });
});
