// Reads how the money spent with each tag is spread over the categories, in
// one currency and a range of dates. The tree of the tags (`spread.ts`) is
// built from it.
//
// The rules follow the sums under the transaction list ("Wydatki", "Wpływy",
// `listTransactions`) and not the reports, so the amount of a tag is the one
// its list shows and the cost of a trip is complete:
// - A tagged transaction of a negative amount counts, whatever its
//   classification state, the kind of its categories and its reporting scope:
//   also one that waits for approval and a transfer between own accounts. Both
//   dates are inclusive, by booking date, and the currency is that of the
//   account.
// - Each part adds minus its amount to its own category, so a positive part
//   (a split of -100 into -120 and 20) lowers it. In a labeled category it
//   adds to its label, by the rule of the category matrix (`countedPartLabel`).
// - A transaction without parts adds its whole amount to `uncategorized`. The
//   difference between a transaction and the sum of its parts, when they do
//   not add up, goes to `remainder`; it may be below zero.
// - So the leaves of a tag add up to its expense exactly. What came in with a
//   tag is a number next to it and never a leaf.
// - A transaction with several tags counts in each of them, so the tags must
//   not be added up as money spent: `currencyTotals` takes each tagged
//   transaction once.
//
// The reads start from the links of the tags and need no classification state,
// whose subquery aggregates every transaction. Sums leave PostgreSQL as
// `numeric` read through text and become bigint. Takes the database handle as
// a parameter; imports only packages and relative `.ts` paths.

import { and, asc, eq, exists, gte, lte, type SQL, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { alias, QueryBuilder } from "drizzle-orm/pg-core";

import { labelKeySql } from "../catalog/label-sql.ts";
import {
  accounts,
  categories,
  tags,
  transactionParts,
  transactions,
  transactionTags,
} from "../db/schema.ts";
import { subqueryColumn } from "../db/subquery-column.ts";
import type { CategoryId, TagId } from "../ids.ts";
import { countedPartLabel } from "../reporting/part-rules-sql.ts";
import type { TagSummary } from "./queries.ts";

export type TagSpreadSelection = {
  /** The currency of the accounts. */
  currency: string;
  /** Booking date from, inclusive, as `YYYY-MM-DD`; no bound when left out. */
  from?: string;
  /** Booking date to, inclusive, as `YYYY-MM-DD`; no bound when left out. */
  to?: string;
};

/**
 * What one tag spent in one place; in minor units, positive for money spent.
 * It may be zero or below, where positive parts outweigh the others.
 */
export type TagSpreadLeaf = { tagId: TagId; amountMinor: bigint } & (
  | {
      kind: "category";
      /** The root category: the category of the parts, or the root above it. */
      rootId: CategoryId;
      rootName: string;
      /** The own category of the parts. */
      categoryId: CategoryId;
      categoryName: string;
      /** The key of the label (`labelKey`); null outside a `labeled` category. */
      labelKey: string | null;
      /** The spelling of the label, the same for every tag; null outside a `labeled` category. */
      label: string | null;
    }
  | {
      /** `uncategorized`: transactions without parts; `remainder`: what the parts miss. */
      kind: "uncategorized" | "remainder";
      rootId: null;
      rootName: null;
      categoryId: null;
      categoryName: null;
      labelKey: null;
      label: null;
    }
);

/** A tag of the selection with the sum of the positive amounts of its transactions. */
export type TagSpreadTag = TagSummary & { inflowMinor: bigint };

/** What the tagged transactions of one currency spent, each taken once; above zero. */
export type TagSpreadCurrencyTotal = { currency: string; expenseMinor: bigint };

export type TagSpreadData = {
  /** One row per tag and place, in no order. */
  leaves: TagSpreadLeaf[];
  /** Every tag with a transaction in the selection, also with inflows only, in no order. */
  tags: TagSpreadTag[];
  /** Every currency with tagged expenses in the dates, not only the chosen one, by code. */
  currencyTotals: TagSpreadCurrencyTotal[];
};

type DateRange = Pick<TagSpreadSelection, "from" | "to">;

/** The transaction is booked in the dates, both inclusive. */
function inDates({ from, to }: DateRange): SQL | undefined {
  return and(
    from === undefined ? undefined : gte(transactions.bookingDate, from),
    to === undefined ? undefined : lte(transactions.bookingDate, to),
  );
}

/** The transaction is in the selection; the query must join `accounts`. */
function inSelection(selection: TagSpreadSelection): SQL | undefined {
  return and(eq(accounts.currency, selection.currency), inDates(selection));
}

/** The transaction took money out, so it makes leaves. */
const isExpense: SQL = sql`${transactions.amountMinor} < 0`;

/** The transaction has a tag; several of them still give one transaction. */
const isTagged: SQL = exists(
  new QueryBuilder()
    .select({ one: sql`1` })
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, transactions.id)),
);

/** What the parts add, by tag, category and label. */
function categoryLeaves(selection: TagSpreadSelection) {
  // Summed by the label as it is written first, so the rule and the key of the
  // label are worked out once per group and not once per part.
  const parts = new QueryBuilder()
    .select({
      tagId: sql<TagId>`${transactionTags.tagId}`.as("tag_id"),
      categoryId: sql<CategoryId>`${transactionParts.categoryId}`.as("category_id"),
      label: countedPartLabel.as("label"),
      amount: sql`sum(${transactionParts.amountMinor})`.as("amount"),
    })
    .from(transactionTags)
    .innerJoin(transactions, eq(transactions.id, transactionTags.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .innerJoin(transactionParts, eq(transactionParts.transactionId, transactions.id))
    .innerJoin(categories, eq(categories.id, transactionParts.categoryId))
    .where(and(isExpense, inSelection(selection)))
    // By the ID of `categories`, on which the type in the rule depends.
    .groupBy(transactionTags.tagId, transactionParts.categoryId, categories.id, transactionParts.label)
    .as("tagged_parts");
  const tagId = subqueryColumn(parts, parts.tagId);
  const categoryId = subqueryColumn(parts, parts.categoryId);
  const label = subqueryColumn(parts, parts.label);
  const key = labelKeySql(label);

  return new QueryBuilder()
    .select({
      kind: sql<TagSpreadLeaf["kind"]>`'category'::text`.as("kind"),
      tagId: sql<TagId>`${tagId}`.as("tag_id"),
      categoryId: sql<CategoryId | null>`${categoryId}`.as("category_id"),
      labelKey: sql<string | null>`${key}`.as("label_key"),
      // The same text under every tag: the lowest spelling of the selection.
      label: sql<
        string | null
      >`min(min(${label})) OVER (PARTITION BY ${categoryId}, ${key})`.as("label"),
      amount: sql`-sum(${subqueryColumn(parts, parts.amount)})`.as("amount"),
    })
    .from(parts)
    .groupBy(tagId, categoryId, key);
}

/** What no part covers, by tag: transactions without parts, and parts that do not add up. */
function uncoveredLeaves(selection: TagSpreadSelection) {
  // Each transaction once, and only then its tags: few transactions remain.
  const uncovered = new QueryBuilder()
    .select({
      transactionId: sql`${transactions.id}`.as("transaction_id"),
      kind: sql<TagSpreadLeaf["kind"]>`CASE WHEN count(${transactionParts.id}) = 0
        THEN 'uncategorized' ELSE 'remainder' END`.as("kind"),
      amount: sql`coalesce(sum(${transactionParts.amountMinor}), 0)
        - ${transactions.amountMinor}`.as("amount"),
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(transactionParts, eq(transactionParts.transactionId, transactions.id))
    .where(and(isExpense, inSelection(selection), isTagged))
    .groupBy(transactions.id)
    // Without parts the sum is null, which is distinct from every amount.
    .having(sql`sum(${transactionParts.amountMinor}) IS DISTINCT FROM ${transactions.amountMinor}`)
    .as("uncovered");
  const kind = subqueryColumn(uncovered, uncovered.kind);

  return new QueryBuilder()
    .select({
      kind: sql<TagSpreadLeaf["kind"]>`${kind}`.as("kind"),
      tagId: sql<TagId>`${transactionTags.tagId}`.as("tag_id"),
      categoryId: sql<CategoryId | null>`NULL::uuid`.as("category_id"),
      labelKey: sql<string | null>`NULL::text`.as("label_key"),
      label: sql<string | null>`NULL::text`.as("label"),
      amount: sql`sum(${subqueryColumn(uncovered, uncovered.amount)})`.as("amount"),
    })
    .from(uncovered)
    .innerJoin(
      transactionTags,
      eq(transactionTags.transactionId, subqueryColumn(uncovered, uncovered.transactionId)),
    )
    .groupBy(kind, transactionTags.tagId);
}

const parentCategories = alias(categories, "parent_categories");

/**
 * The leaves of every tag, in one statement, so those of a tag add up to its
 * expense whatever is written meanwhile.
 */
async function readLeaves(
  db: NodePgDatabase,
  selection: TagSpreadSelection,
): Promise<TagSpreadLeaf[]> {
  const leaves = categoryLeaves(selection).unionAll(uncoveredLeaves(selection)).as("leaves");
  const categoryId = subqueryColumn(leaves, leaves.categoryId);
  const rows = await db
    .select({
      kind: subqueryColumn(leaves, leaves.kind),
      tagId: subqueryColumn(leaves, leaves.tagId),
      rootId: sql<CategoryId | null>`coalesce(${categories.parentId}, ${categories.id})`,
      rootName: sql<string | null>`coalesce(${parentCategories.name}, ${categories.name})`,
      categoryId,
      categoryName: sql<string | null>`${categories.name}`,
      labelKey: subqueryColumn(leaves, leaves.labelKey),
      label: subqueryColumn(leaves, leaves.label),
      amountMinor: sql`${subqueryColumn(leaves, leaves.amount)}::text`.mapWith(BigInt),
    })
    .from(leaves)
    .leftJoin(categories, eq(categories.id, categoryId))
    .leftJoin(parentCategories, eq(parentCategories.id, categories.parentId));
  // A row has a category exactly when its kind is `category`: the two halves of
  // the union say so, and a part always points at a category that is there.
  return rows as TagSpreadLeaf[];
}

/** Every tag with a transaction in the selection, with what came in. */
async function readTags(
  db: NodePgDatabase,
  selection: TagSpreadSelection,
): Promise<TagSpreadTag[]> {
  return db
    .select({
      id: tags.id,
      name: tags.name,
      color: tags.color,
      inflowMinor: sql`coalesce(sum(${transactions.amountMinor})
        FILTER (WHERE ${transactions.amountMinor} > 0), 0)::text`.mapWith(BigInt),
    })
    .from(transactionTags)
    .innerJoin(tags, eq(tags.id, transactionTags.tagId))
    .innerJoin(transactions, eq(transactions.id, transactionTags.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(inSelection(selection))
    .groupBy(tags.id);
}

/** What was spent with any tag in the dates, by currency, each transaction once. */
async function readCurrencyTotals(
  db: NodePgDatabase,
  dates: DateRange,
): Promise<TagSpreadCurrencyTotal[]> {
  return db
    .select({
      currency: accounts.currency,
      expenseMinor: sql`(-sum(${transactions.amountMinor}))::text`.mapWith(BigInt),
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(isExpense, inDates(dates), isTagged))
    .groupBy(accounts.currency)
    .orderBy(asc(accounts.currency));
}

/**
 * The spread of every tag in the selection, for `buildTagSpread`. The three
 * reads share no snapshot, so after a write between them a leaf may name a tag
 * that is not in `tags`.
 *
 * On 20 000 made-up transactions with 40 000 links to 40 tags, without dates,
 * the medians of three runs of EXPLAIN ANALYZE were about 86 ms for the
 * leaves, 28 ms for the tags and 15 ms for the totals of the currencies; with
 * the dates of one year, between 50 and 70 ms for the three together.
 */
export async function readTagSpread(
  db: NodePgDatabase,
  selection: TagSpreadSelection,
): Promise<TagSpreadData> {
  const [leaves, tagRows, currencyTotals] = await Promise.all([
    readLeaves(db, selection),
    readTags(db, selection),
    readCurrencyTotals(db, selection),
  ]);
  return { leaves, tags: tagRows, currencyTotals };
}
