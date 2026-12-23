// The reads of the suggestions and the proposals of tags the views and the
// writes share: the pending ones of given transactions, and the groups of the
// page of the proposals, a card each: the pending proposals of new tags, and
// the pending suggestions of each existing tag. One that was rejected or
// accepted is never read here.
//
// Takes the database handle as a parameter and knows nothing about Next, so
// the database tests can load it. Imports only packages and relative `.ts`
// paths.

import { and, countDistinct, desc, eq, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import {
  accounts,
  tagProposalItems,
  tagProposals,
  tags,
  tagSuggestions,
  transactions,
} from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { TagProposalId, TransactionId } from "../ids.ts";
import { readTransactionTags, type TagSummary } from "../tags/queries.ts";
import { compareTags } from "../tags/tag-name.ts";
import { effectiveDay } from "./effective-day.ts";
import type { TagSuggestionSource } from "./sources.ts";

/** A tag suggested for a transaction, as the views show it. */
export type TagSuggestionMark = { tag: TagSummary; source: TagSuggestionSource };

/**
 * The pending suggestions of each of the transactions `ids`, in Polish order
 * of the names of the tags; a transaction without one is not in the map.
 */
export async function readTagSuggestions(
  db: NodePgDatabase | DbTransaction,
  ids: readonly TransactionId[],
): Promise<Map<TransactionId, TagSuggestionMark[]>> {
  const byTransaction = new Map<TransactionId, TagSuggestionMark[]>();
  if (ids.length === 0) {
    return byTransaction;
  }
  const rows = await db
    .select({
      transactionId: tagSuggestions.transactionId,
      source: tagSuggestions.source,
      id: tags.id,
      name: tags.name,
      color: tags.color,
    })
    .from(tagSuggestions)
    .innerJoin(tags, eq(tags.id, tagSuggestions.tagId))
    .where(and(eq(tagSuggestions.status, "pending"), uuidIn(tagSuggestions.transactionId, ids)));
  for (const { transactionId, source, ...tag } of rows.sort(compareTags)) {
    if (source === null) {
      // A pending suggestion always has a source (`tag_suggestions_source_check`).
      throw new Error("A pending suggestion of a tag has no source.");
    }
    const own = byTransaction.get(transactionId);
    if (own === undefined) {
      byTransaction.set(transactionId, [{ tag, source }]);
    } else {
      own.push({ tag, source });
    }
  }
  return byTransaction;
}

/** The pending proposal of a new tag a transaction is on. */
export type TagProposalMark = {
  id: TagProposalId;
  /** The proposed name. */
  name: string;
};

/**
 * The pending proposal of each of the transactions `ids`, which is on at most
 * one; a transaction on none is not in the map.
 */
export async function readTagProposalMarks(
  db: NodePgDatabase | DbTransaction,
  ids: readonly TransactionId[],
): Promise<Map<TransactionId, TagProposalMark>> {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({
      transactionId: tagProposalItems.transactionId,
      id: tagProposals.id,
      name: tagProposals.name,
    })
    .from(tagProposalItems)
    .innerJoin(tagProposals, eq(tagProposals.id, tagProposalItems.proposalId))
    .where(and(eq(tagProposals.status, "pending"), uuidIn(tagProposalItems.transactionId, ids)));
  return new Map(rows.map(({ transactionId, ...mark }) => [transactionId, mark]));
}

/** The most transactions of the card of an existing tag; the others come after its decision. */
export const TAG_GROUP_LIMIT = 50;

/** A transaction as a card shows it. */
export type TagGroupTransaction = {
  id: TransactionId;
  /** The day of the operation, or of the booking without one. */
  day: string;
  description: string | null;
  accountName: string;
  amountMinor: bigint;
  currency: string;
  /** The tags it has, in Polish order of the names. */
  tags: TagSummary[];
};

/** A pending proposal of a new tag with all its transactions, the newest first. */
export type TagProposalGroup = TagProposalMark & { transactions: TagGroupTransaction[] };

/** An existing tag with the transactions it is suggested for, the newest first. */
export type TagSuggestionGroup = {
  tag: TagSummary;
  /** At most `TAG_GROUP_LIMIT`. */
  transactions: TagGroupTransaction[];
  /** The number of all of them. */
  total: number;
};

const groupTransactionFields = {
  id: transactions.id,
  day: effectiveDay,
  description: transactions.description,
  accountName: accounts.name,
  amountMinor: transactions.amountMinor,
  currency: accounts.currency,
};

/** The pending proposals that still have transactions, the newest first. */
export async function listTagProposals(db: NodePgDatabase): Promise<TagProposalGroup[]> {
  const rows = await db
    .select({ proposal: { id: tagProposals.id, name: tagProposals.name }, ...groupTransactionFields })
    .from(tagProposals)
    .innerJoin(tagProposalItems, eq(tagProposalItems.proposalId, tagProposals.id))
    .innerJoin(transactions, eq(transactions.id, tagProposalItems.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(eq(tagProposals.status, "pending"))
    .orderBy(
      desc(tagProposals.createdAt),
      desc(tagProposals.id),
      desc(effectiveDay),
      desc(transactions.id),
    );
  const tagsOf = await readTransactionTags(
    db,
    rows.map((row) => row.id),
  );
  const groups = new Map<TagProposalId, TagProposalGroup>();
  for (const { proposal, ...transaction } of rows) {
    const group = groups.get(proposal.id) ?? { ...proposal, transactions: [] };
    group.transactions.push({ ...transaction, tags: tagsOf.get(transaction.id) ?? [] });
    groups.set(proposal.id, group);
  }
  return [...groups.values()];
}

/**
 * Each tag with pending suggestions, in Polish order of the names, with the
 * `TAG_GROUP_LIMIT` newest of the transactions it is suggested for.
 */
export async function listTagSuggestionGroups(db: NodePgDatabase): Promise<TagSuggestionGroup[]> {
  const ranked = db
    .select({
      tagId: tagSuggestions.tagId,
      transactionId: tagSuggestions.transactionId,
      position: sql<number>`(row_number() over (
        partition by ${tagSuggestions.tagId}
        order by ${effectiveDay} desc, ${transactions.id} desc
      ))::int`.as("position"),
      total: sql<number>`(count(*) over (partition by ${tagSuggestions.tagId}))::int`.as("total"),
    })
    .from(tagSuggestions)
    .innerJoin(transactions, eq(transactions.id, tagSuggestions.transactionId))
    .where(eq(tagSuggestions.status, "pending"))
    .as("ranked");
  const rows = await db
    .select({
      tag: { id: tags.id, name: tags.name, color: tags.color },
      total: ranked.total,
      ...groupTransactionFields,
    })
    .from(ranked)
    .innerJoin(tags, eq(tags.id, ranked.tagId))
    .innerJoin(transactions, eq(transactions.id, ranked.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(lte(ranked.position, TAG_GROUP_LIMIT))
    .orderBy(tags.id, ranked.position);
  const tagsOf = await readTransactionTags(
    db,
    rows.map((row) => row.id),
  );
  const groups = new Map<TagSummary["id"], TagSuggestionGroup>();
  for (const { tag, total, ...transaction } of rows) {
    const group = groups.get(tag.id) ?? { tag, total, transactions: [] };
    group.transactions.push({ ...transaction, tags: tagsOf.get(transaction.id) ?? [] });
    groups.set(tag.id, group);
  }
  return [...groups.values()].sort((a, b) => compareTags(a.tag, b.tag));
}

/** The number of cards the page of the proposals has: of new tags and of existing ones. */
export async function countTagProposals(db: NodePgDatabase): Promise<number> {
  const [proposals] = await db
    .select({ count: countDistinct(tagProposals.id) })
    .from(tagProposals)
    .innerJoin(tagProposalItems, eq(tagProposalItems.proposalId, tagProposals.id))
    .where(eq(tagProposals.status, "pending"));
  const [suggested] = await db
    .select({ count: countDistinct(tagSuggestions.tagId) })
    .from(tagSuggestions)
    .where(eq(tagSuggestions.status, "pending"));
  return proposals.count + suggested.count;
}
