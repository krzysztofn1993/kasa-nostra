// The reads of the question to the model about tags: the transactions of a
// period it can be asked about, and the tags with the days they are used on,
// which the write of its answer reads as well.
//
// Takes the database handle as a parameter and is loaded by plain `node`
// (the scheduler) and the database tests, so it imports only packages and
// relative `.ts` paths.

import { and, asc, eq, gte, lte, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { accounts, tagModelAttempts, tags, transactions, transactionTags } from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import type { TagId } from "../ids.ts";
import { effectiveDay } from "./effective-day.ts";
import { isAskable, type TagQuestionRow } from "./model.ts";

/** Days as `YYYY-MM-DD`, both included. */
export type TagPeriod = { from: string; to: string };

/** A transaction of the period, and whether the model answered a question that held it. */
export type TagPeriodRow = TagQuestionRow & { answered: boolean };

/**
 * The transactions of the period the model can be asked about (`isAskable`),
 * by day and then by ID, whatever their category, state and tags.
 */
export async function readTagQuestionRows(
  db: NodePgDatabase,
  { from, to }: TagPeriod,
): Promise<TagPeriodRow[]> {
  const rows = await db
    .select({
      id: transactions.id,
      day: effectiveDay,
      description: transactions.description,
      counterpartyName: transactions.counterpartyName,
      amountMinor: transactions.amountMinor,
      currency: accounts.currency,
      askedAt: tagModelAttempts.askedAt,
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(tagModelAttempts, eq(tagModelAttempts.transactionId, transactions.id))
    .where(
      and(gte(effectiveDay, from), lte(effectiveDay, to), ne(transactions.amountMinor, 0n)),
    )
    .orderBy(asc(effectiveDay), asc(transactions.id));
  return rows
    .filter(isAskable)
    .map(({ askedAt, ...row }) => ({ ...row, answered: askedAt !== null }));
}

/** A tag with the first and the last day it is used on; no use for a tag on no transaction. */
export type TagWithUses = { id: TagId; name: string; uses: { day: string }[] };

/** Every tag with its first and last use, by ascending ID. */
export async function readTagsWithUses(db: NodePgDatabase | DbTransaction): Promise<TagWithUses[]> {
  const rows = await db
    .select({
      id: tags.id,
      name: tags.name,
      first: sql<string | null>`min(${effectiveDay})`,
      last: sql<string | null>`max(${effectiveDay})`,
    })
    .from(tags)
    .leftJoin(transactionTags, eq(transactionTags.tagId, tags.id))
    .leftJoin(transactions, eq(transactions.id, transactionTags.transactionId))
    .groupBy(tags.id)
    .orderBy(asc(tags.id));
  return rows.map(({ id, name, first, last }) => ({
    id,
    name,
    uses: first === null || last === null ? [] : [{ day: first }, { day: last }],
  }));
}
