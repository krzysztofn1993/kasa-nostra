// Reads the tags: all of them with the number of their transactions, whether
// there is any, one, those of given names and those of given transactions. The
// writes and the pages share them.
//
// Takes the database handle as a parameter and knows nothing about Next, so
// the database tests can load it. Imports only packages and relative `.ts`
// paths.

import { asc, count, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { tags, transactionTags } from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { TagId, TransactionId } from "../ids.ts";
import type { TagColor } from "./colors.ts";
import { compareTags, tagNameKey } from "./tag-name.ts";

type DbHandle = NodePgDatabase | DbTransaction;

/** What every view shows of a tag. */
export type TagSummary = { id: TagId; name: string; color: TagColor };

/** A tag with the number of transactions that have it. */
export type TagWithCount = TagSummary & { transactionCount: number };

const tagSummary = { id: tags.id, name: tags.name, color: tags.color };

/** Every tag with the number of its transactions, in Polish order of the names. */
export async function listTags(db: DbHandle): Promise<TagWithCount[]> {
  const rows = await db
    .select({ ...tagSummary, transactionCount: count(transactionTags.transactionId) })
    .from(tags)
    .leftJoin(transactionTags, eq(transactionTags.tagId, tags.id))
    .groupBy(tags.id);
  return rows.sort(compareTags);
}

/** Whether there is any tag, also one of no transaction. */
export async function hasTags(db: DbHandle): Promise<boolean> {
  const rows = await db.select({ id: tags.id }).from(tags).limit(1);
  return rows.length > 0;
}

/** The tag `id` with the number of its transactions, or null when there is none. */
export async function getTag(db: DbHandle, id: TagId): Promise<TagWithCount | null> {
  const [row] = await db
    .select({ ...tagSummary, transactionCount: count(transactionTags.transactionId) })
    .from(tags)
    .leftJoin(transactionTags, eq(transactionTags.tagId, tags.id))
    .where(eq(tags.id, id))
    .groupBy(tags.id);
  return row ?? null;
}

/** The IDs of the tags of `names`, regardless of case and Polish diacritics. */
export async function tagIdsOfNames(db: DbHandle, names: readonly string[]): Promise<TagId[]> {
  const rows = await db
    .select({ id: tags.id })
    .from(tags)
    .where(inArray(tags.nameKey, names.map(tagNameKey)));
  return rows.map((row) => row.id);
}

/**
 * The tags of each of the transactions `ids`, in Polish order of the names; a
 * transaction without tags, or one that is not there, is not in the map.
 */
export async function readTransactionTags(
  db: DbHandle,
  ids: readonly TransactionId[],
): Promise<Map<TransactionId, TagSummary[]>> {
  const byTransaction = new Map<TransactionId, TagSummary[]>();
  if (ids.length === 0) {
    return byTransaction;
  }
  const rows = await db
    .select({ transactionId: transactionTags.transactionId, ...tagSummary })
    .from(transactionTags)
    .innerJoin(tags, eq(tags.id, transactionTags.tagId))
    .where(uuidIn(transactionTags.transactionId, ids));
  for (const { transactionId, ...tag } of rows.sort(compareTags)) {
    const own = byTransaction.get(transactionId);
    if (own === undefined) {
      byTransaction.set(transactionId, [tag]);
    } else {
      own.push(tag);
    }
  }
  return byTransaction;
}

/**
 * Locks the tags `ids` by ascending ID (`FOR KEY SHARE`) and gives those that
 * are there, inside a write that has locked its transactions and is about to
 * put them on, take them off or suggest them: a deletion of one of them waits
 * until that write ends, or has ended before and its tag is not here.
 */
export async function lockTags(tx: DbTransaction, ids: readonly TagId[]): Promise<TagId[]> {
  const rows = await tx
    .select({ id: tags.id })
    .from(tags)
    .where(uuidIn(tags.id, ids))
    .orderBy(asc(tags.id))
    .for("key share");
  return rows.map((row) => row.id);
}

/**
 * Locks the tags of the transaction `transactionId` by ascending ID (`FOR KEY
 * SHARE`) and gives their IDs, inside a write that has locked the transaction
 * and takes its tags away with it or moves them: a deletion of one of them
 * waits until that write ends, or has ended before and its tag is not here.
 */
export async function lockTagsOfTransaction(
  tx: DbTransaction,
  transactionId: TransactionId,
): Promise<TagId[]> {
  const rows = await tx
    .select({ id: tags.id })
    .from(tags)
    .innerJoin(transactionTags, eq(transactionTags.tagId, tags.id))
    .where(eq(transactionTags.transactionId, transactionId))
    .orderBy(asc(tags.id))
    .for("key share", { of: tags });
  return rows.map((row) => row.id);
}
