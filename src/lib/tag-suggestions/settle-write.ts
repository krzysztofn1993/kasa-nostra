// What becomes of the suggestions of tags when tags get on or off
// transactions, as the last step of the write that did it, which has locked
// the transactions and the tags and appends its own entry: a tag put on ends
// the row of its transaction and tag, also a rejection, and a tag taken off
// leaves a rejection, so it is not suggested straight back. When a transaction
// added by hand is replaced with its copy from the bank, its suggestions,
// rejections and places in proposals go over to the copy, or a rejected tag
// would come back.
//
// The rows of `tag_suggestions`, then those of the proposals, are the last
// locks of a write of tags (`src/lib/tags/transaction-tag-write.ts`).
//
// Loaded by the database tests, so it imports only packages and relative
// `.ts` paths.

import { eq, sql } from "drizzle-orm";

import { tagProposalItems, tagSuggestions } from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import type { TagId, TransactionId } from "../ids.ts";

/** A tag that a write put on a transaction, or took off it. */
export type TagLink = { transactionId: TransactionId; tagId: TagId };

/** The links as rows of (transaction, tag), in two parameters however many there are. */
function linkRows(links: readonly TagLink[]) {
  return sql`unnest(${sql.param(links.map((link) => link.transactionId))}::uuid[], ${sql.param(
    links.map((link) => link.tagId),
  )}::uuid[])`;
}

/** Ends the suggestions and rejections of the tags just put on. */
export async function settleTagsAdded(
  tx: DbTransaction,
  links: readonly TagLink[],
): Promise<void> {
  if (links.length === 0) {
    return;
  }
  await tx
    .delete(tagSuggestions)
    .where(
      sql`(${tagSuggestions.transactionId}, ${tagSuggestions.tagId}) IN (SELECT * FROM ${linkRows(links)})`,
    );
}

/**
 * Keeps each tag as rejected for its transaction: one just taken off, or one
 * turned down there by a decision about a group (`proposal-write.ts`).
 */
export async function settleTagsRemoved(
  tx: DbTransaction,
  links: readonly TagLink[],
): Promise<void> {
  if (links.length === 0) {
    return;
  }
  await tx
    .insert(tagSuggestions)
    .select(
      sql`SELECT link.transaction_id, link.tag_id, NULL::tag_suggestion_source, 'rejected'::tag_suggestion_status, now(), now()
        FROM ${linkRows(links)} AS link (transaction_id, tag_id)`,
    )
    .onConflictDoUpdate({
      target: [tagSuggestions.transactionId, tagSuggestions.tagId],
      set: { status: "rejected", decidedAt: sql`now()` },
    });
}

/**
 * Moves the suggestions and rejections of the transaction `fromId`, and its
 * places in the proposals of new tags, to the transaction `toId`, inside the
 * write that replaces a transaction added by hand with its copy from the bank
 * (`toId` new, so it has none of its own) and has locked `fromId`. That lock
 * keeps every other write of these rows out, so the advisory lock of the
 * catalogue of tags, which comes before the tags this write has locked, is
 * not taken.
 */
export async function moveTagSuggestions(
  tx: DbTransaction,
  { fromId, toId }: { fromId: TransactionId; toId: TransactionId },
): Promise<void> {
  await tx
    .update(tagSuggestions)
    .set({ transactionId: toId })
    .where(eq(tagSuggestions.transactionId, fromId));
  await tx
    .update(tagProposalItems)
    .set({ transactionId: toId })
    .where(eq(tagProposalItems.transactionId, fromId));
}
