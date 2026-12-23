// A run of the suggestions of tags from the history: brings the pending
// suggestions of the history in line with its rules (`history.ts`). It reads
// the tagged transactions, the rejections and the transactions once, finds the
// tags to suggest (`historyTagCandidates`), and writes each transaction whose
// suggestions change in a short database transaction of its own, so a long run
// never holds the locks of many transactions. Every trigger goes through
// `suggestTags` (`run.ts`), which never throws.
//
// It adds a pending row where there is none for the transaction and the tag: a
// rejection stays, and so does a suggestion of the model, which the history
// never replaces or withdraws. It takes back only pending rows of the history
// that no longer hold. It never puts a tag on and never moves the version of a
// transaction, and a suggestion is no decision about data, so the run appends
// no history entry.
//
// Between the reads and the write of a transaction anything may change. The
// write locks the transaction (`FOR NO KEY UPDATE`), then the tags (`FOR KEY
// SHARE`, by ascending ID), before any row of `tag_suggestions`, in the order
// of every write of tags (`src/lib/tags/transaction-tag-write.ts`). It skips a
// transaction whose version moved since the read (`skippedChanged`), and under
// the locks leaves out a tag that is gone or is on the transaction by now: a
// tag moves no version.
//
// Takes the database handle as a parameter and is loaded by the database
// tests, so it imports only packages and relative `.ts` paths.

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { accounts, tagSuggestions, transactions, transactionTags } from "../db/schema.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { TagId, TransactionId } from "../ids.ts";
import { lockTags } from "../tags/queries.ts";
import { transactionVersion } from "../transactions/approval-sql.ts";
import { type TagCandidate, historyTagCandidates, type TaggedTransaction } from "./history.ts";
import { HISTORY_TAG_SOURCES } from "./sources.ts";

export type ApplyTagSuggestionsInput = {
  /** Every transaction, or only these. The history learns from all of them either way. */
  scope: "all" | readonly TransactionId[];
  /** Only these tags; every tag when left out. */
  tagIds?: readonly TagId[];
};

/**
 * What a run did: the suggestions added (`created`), those of the history
 * taken back (`withdrawn`) and those that still hold (`unchanged`), one count
 * per transaction and tag, and the transactions changed between the reads and
 * the write, left for the next run (`skippedChanged`).
 */
export type ApplyTagSuggestionsSummary = {
  created: number;
  withdrawn: number;
  unchanged: number;
  skippedChanged: number;
};

/** The day of a transaction: of the operation, or of the booking without one. */
const effectiveDay = sql<string>`coalesce(${transactions.operationDate}, ${transactions.bookingDate})::text`;

/** What the history compares of a transaction (`TagHistoryTransaction`). */
const comparedFields = {
  transactionId: transactions.id,
  day: effectiveDay,
  description: transactions.description,
  currency: accounts.currency,
  amountMinor: transactions.amountMinor,
};

/** The transactions that have each of the tags, or every tag. */
async function readUses(
  db: NodePgDatabase,
  tagIds: readonly TagId[] | undefined,
): Promise<TaggedTransaction[]> {
  return db
    .select({ ...comparedFields, tagId: transactionTags.tagId })
    .from(transactionTags)
    .innerJoin(transactions, eq(transactions.id, transactionTags.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(tagIds === undefined ? undefined : uuidIn(transactionTags.tagId, tagIds));
}

/** The transactions each of the tags, or every tag, was rejected for. */
async function readRejections(
  db: NodePgDatabase,
  tagIds: readonly TagId[] | undefined,
): Promise<TaggedTransaction[]> {
  return db
    .select({ ...comparedFields, tagId: tagSuggestions.tagId })
    .from(tagSuggestions)
    .innerJoin(transactions, eq(transactions.id, tagSuggestions.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(tagSuggestions.status, "rejected"),
        tagIds === undefined ? undefined : uuidIn(tagSuggestions.tagId, tagIds),
      ),
    );
}

/** What the run changes about one transaction, from the reads. */
type Plan = {
  transactionId: TransactionId;
  version: string;
  add: TagCandidate[];
  withdraw: TagId[];
};

/**
 * Runs the suggestions of the history for the transactions of `scope`, about
 * every tag or only `tagIds`, and gives what it did, as counts.
 */
export async function applyTagSuggestions(
  db: NodePgDatabase,
  { scope, tagIds }: ApplyTagSuggestionsInput,
): Promise<ApplyTagSuggestionsSummary> {
  const summary: ApplyTagSuggestionsSummary = {
    created: 0,
    withdrawn: 0,
    unchanged: 0,
    skippedChanged: 0,
  };
  if ((scope !== "all" && scope.length === 0) || tagIds?.length === 0) {
    return summary;
  }

  // 1. The reads. The transactions come first: one changed after its read has
  // another version under the lock.
  const rows = await db
    .select({ ...comparedFields, version: transactionVersion })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(scope === "all" ? undefined : uuidIn(transactions.id, scope))
    .orderBy(asc(transactions.id));
  const uses = await readUses(db, tagIds);
  const rejections = await readRejections(db, tagIds);
  const pending = await db
    .select({
      transactionId: tagSuggestions.transactionId,
      tagId: tagSuggestions.tagId,
      source: tagSuggestions.source,
    })
    .from(tagSuggestions)
    .where(
      and(
        eq(tagSuggestions.status, "pending"),
        scope === "all" ? undefined : uuidIn(tagSuggestions.transactionId, scope),
        tagIds === undefined ? undefined : uuidIn(tagSuggestions.tagId, tagIds),
      ),
    );

  // 2. The decisions.
  const pendingOf = new Map<TransactionId, typeof pending>();
  for (const row of pending) {
    pendingOf.set(row.transactionId, [...(pendingOf.get(row.transactionId) ?? []), row]);
  }
  const candidatesOf = new Map<TransactionId, TagCandidate[]>();
  for (const candidate of historyTagCandidates(rows, uses, rejections)) {
    candidatesOf.set(candidate.transactionId, [
      ...(candidatesOf.get(candidate.transactionId) ?? []),
      candidate,
    ]);
  }
  const plans: Plan[] = [];
  for (const { transactionId, version } of rows) {
    const candidates = candidatesOf.get(transactionId) ?? [];
    const own = pendingOf.get(transactionId) ?? [];
    const ofHistory = own.filter((row) => row.source !== "model");
    const withdraw = ofHistory
      .filter((row) => !candidates.some((candidate) => candidate.tagId === row.tagId))
      .map((row) => row.tagId);
    const add = candidates.filter(
      (candidate) => !own.some((row) => row.tagId === candidate.tagId),
    );
    summary.unchanged += ofHistory.length - withdraw.length;
    if (add.length > 0 || withdraw.length > 0) {
      plans.push({ transactionId, version, add, withdraw });
    }
  }

  // 3. The writes, one short database transaction per transaction.
  for (const plan of plans) {
    const written = await writePlan(db, plan);
    if (written === null) {
      summary.skippedChanged += 1;
    } else {
      summary.created += written.created;
      summary.withdrawn += written.withdrawn;
    }
  }
  return summary;
}

/** Writes the plan of one transaction, or gives null when it is gone or changed since the read. */
async function writePlan(
  db: NodePgDatabase,
  { transactionId, version, add, withdraw }: Plan,
): Promise<{ created: number; withdrawn: number } | null> {
  return db.transaction(async (tx) => {
    const [transaction] = await tx
      .select({ current: sql<boolean>`${transactionVersion} = ${version}::text` })
      .from(transactions)
      .where(eq(transactions.id, transactionId))
      .for("no key update");
    if (transaction?.current !== true) {
      return null;
    }
    const locked = new Set(
      await lockTags(tx, [...add.map((candidate) => candidate.tagId), ...withdraw]),
    );
    // Read in a statement of its own, which sees what was committed while the
    // locks were awaited; every write of these links locks the transaction.
    const links = await tx
      .select({ tagId: transactionTags.tagId })
      .from(transactionTags)
      .where(eq(transactionTags.transactionId, transactionId));
    const on = new Set(links.map((link) => link.tagId));
    const values = add
      .filter(({ tagId }) => locked.has(tagId) && !on.has(tagId))
      .map(({ tagId, source }) => ({ transactionId, tagId, source, status: "pending" as const }));
    const created =
      values.length === 0
        ? []
        : await tx
            .insert(tagSuggestions)
            .values(values)
            .onConflictDoNothing()
            .returning({ tagId: tagSuggestions.tagId });
    const withdrawn =
      withdraw.length === 0
        ? []
        : await tx
            .delete(tagSuggestions)
            .where(
              and(
                eq(tagSuggestions.transactionId, transactionId),
                uuidIn(tagSuggestions.tagId, withdraw),
                eq(tagSuggestions.status, "pending"),
                inArray(tagSuggestions.source, [...HISTORY_TAG_SOURCES]),
              ),
            )
            .returning({ tagId: tagSuggestions.tagId });
    return { created: created.length, withdrawn: withdrawn.length };
  });
}
