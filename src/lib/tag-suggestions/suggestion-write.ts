// The decisions about one tag suggested for one transaction: accepted, which
// puts the tag on as a tag chosen by hand (`putTagsOnInTx`), with one entry
// that keeps the source of the suggestion, and ends the suggestion; or
// rejected, which changes no tag and records no decision, and keeps the tag
// from being suggested for the transaction again. Neither moves the version of
// the transaction, and a refusal, given as a value, writes nothing.
//
// Locks, in the order of every write of tags
// (`src/lib/tags/transaction-tag-write.ts`): the transaction (`FOR NO KEY
// UPDATE`), the tag (`FOR KEY SHARE`), and only then the suggestion. The
// deletion of the tag takes the tag first and its suggestions after it, so
// the two wait for each other in one order.
//
// Takes the database handle as a parameter and is loaded by the database
// tests, so it imports only packages and relative `.ts` paths.

import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { tagSuggestions, transactions } from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import type { TagId, TransactionId } from "../ids.ts";
import { lockTags, readTransactionTags, type TagSummary } from "../tags/queries.ts";
import { putTagsOnInTx } from "../tags/transaction-tag-write.ts";
import { readTagSuggestions, type TagSuggestionMark } from "./queries.ts";

/** The suggestion of the tag `tagId` for the transaction `transactionId`. */
export type TagSuggestionKey = { transactionId: TransactionId; tagId: TagId };

/**
 * The tags and the suggestions left of the transaction after the write, both
 * in Polish order; or why nothing was written: the transaction or the tag is
 * gone, or the tag is no longer suggested for it (`not-pending`).
 */
export type TagSuggestionDecisionResult =
  | { ok: true; tags: TagSummary[]; suggestions: TagSuggestionMark[] }
  | { ok: false; reason: "transaction-not-found" | "tag-not-found" | "not-pending" };

type Refusal = Extract<TagSuggestionDecisionResult, { ok: false }>;

/** Locks the transaction, then the tag; gives the refusal when one of them is gone. */
async function lockBoth(
  tx: DbTransaction,
  { transactionId, tagId }: TagSuggestionKey,
): Promise<Refusal | null> {
  const locked = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .for("no key update");
  if (locked.length === 0) {
    return { ok: false, reason: "transaction-not-found" };
  }
  if ((await lockTags(tx, [tagId])).length === 0) {
    return { ok: false, reason: "tag-not-found" };
  }
  return null;
}

/** The condition that a row is the pending suggestion `key`. */
function isPending({ transactionId, tagId }: TagSuggestionKey) {
  return and(
    eq(tagSuggestions.transactionId, transactionId),
    eq(tagSuggestions.tagId, tagId),
    eq(tagSuggestions.status, "pending"),
  );
}

async function resultAfter(
  tx: DbTransaction,
  transactionId: TransactionId,
): Promise<TagSuggestionDecisionResult> {
  const tags = await readTransactionTags(tx, [transactionId]);
  const suggestions = await readTagSuggestions(tx, [transactionId]);
  return {
    ok: true,
    tags: tags.get(transactionId) ?? [],
    suggestions: suggestions.get(transactionId) ?? [],
  };
}

/**
 * Accepts the pending suggestion: puts the tag on the transaction, with one
 * `transaction_tags_changed` entry that names the source of the suggestion.
 */
export async function acceptTagSuggestion(
  db: NodePgDatabase,
  key: TagSuggestionKey,
): Promise<TagSuggestionDecisionResult> {
  const { transactionId, tagId } = key;
  return db.transaction(async (tx): Promise<TagSuggestionDecisionResult> => {
    const refusal = await lockBoth(tx, key);
    if (refusal !== null) {
      return refusal;
    }
    // Every write of the suggestion holds the lock of its transaction, so the
    // row needs none until it is deleted.
    const [suggestion] = await tx
      .select({ source: tagSuggestions.source })
      .from(tagSuggestions)
      .where(isPending(key));
    if (suggestion === undefined || suggestion.source === null) {
      return { ok: false, reason: "not-pending" };
    }
    await putTagsOnInTx(tx, {
      transactionIds: [transactionId],
      tagIds: [tagId],
      sources: new Map([[transactionId, suggestion.source]]),
    });
    return resultAfter(tx, transactionId);
  });
}

/** Rejects the pending suggestion for good. The tag can still be put on by hand. */
export async function rejectTagSuggestion(
  db: NodePgDatabase,
  key: TagSuggestionKey,
): Promise<TagSuggestionDecisionResult> {
  return db.transaction(async (tx): Promise<TagSuggestionDecisionResult> => {
    const refusal = await lockBoth(tx, key);
    if (refusal !== null) {
      return refusal;
    }
    const rejected = await tx
      .update(tagSuggestions)
      .set({ status: "rejected", decidedAt: sql`now()` })
      .where(isPending(key))
      .returning({ tagId: tagSuggestions.tagId });
    if (rejected.length === 0) {
      return { ok: false, reason: "not-pending" };
    }
    return resultAfter(tx, key.transactionId);
  });
}
