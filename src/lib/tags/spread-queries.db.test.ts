import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { UNLABELED_PART_LABEL } from "@/lib/catalog/labels";
import { transactionParts, transactions, transactionTags } from "@/lib/db/schema";
import { testDatabaseUrl, truncateTables } from "@/lib/db/test-database";
import {
  insertAccount,
  insertRootCategory,
  insertSubcategory,
  insertTag,
  refundsCategoryId,
} from "@/lib/db/test-rows";
import type { AccountId, CategoryId, TagId, TransactionId } from "@/lib/ids";
import { buildTagSpread, type TagSpread, type TagSpreadNode } from "@/lib/tags/spread";
import {
  readTagSpread,
  type TagSpreadLeaf,
  type TagSpreadSelection,
} from "@/lib/tags/spread-queries";
import { tagsFilter, type TransactionFilters } from "@/lib/transactions/filters";
import { listTransactions, type TransactionListSum } from "@/lib/transactions/queries";

const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
const db = drizzle({ client: pool });

beforeEach(async () => {
  await truncateTables(pool);
});

afterAll(async () => {
  await pool.end();
});

type NewPart = Omit<typeof transactionParts.$inferInsert, "transactionId">;

/** An approved part in `categoryId`. */
function part(
  categoryId: CategoryId,
  amountMinor: bigint,
  values: Partial<NewPart> = {},
): NewPart {
  return { categoryId, amountMinor, approved: true, ...values };
}

/** Inserts one transaction with its parts and tags, booked on 2026-03-15 unless given. */
async function insertTransaction(
  accountId: AccountId,
  amountMinor: bigint,
  parts: NewPart[],
  tagIds: TagId[],
  bookingDate = "2026-03-15",
): Promise<TransactionId> {
  const [{ id }] = await db
    .insert(transactions)
    .values({ accountId, amountMinor, bookingDate, origin: "manual" })
    .returning({ id: transactions.id });
  if (parts.length > 0) {
    await db
      .insert(transactionParts)
      .values(parts.map((values) => ({ transactionId: id, ...values })));
  }
  if (tagIds.length > 0) {
    await db
      .insert(transactionTags)
      .values(tagIds.map((tagId) => ({ transactionId: id, tagId })));
  }
  return id;
}

const PLN: TagSpreadSelection = { currency: "PLN" };

async function spreadOf(selection: TagSpreadSelection = PLN): Promise<TagSpread> {
  return buildTagSpread(await readTagSpread(db, selection), selection);
}

/** The sums under the list with the filters; zeros without transactions. */
async function listSums(filters: TransactionFilters): Promise<Omit<TransactionListSum, "currency">> {
  const { sums } = await listTransactions(db, filters, 1);
  expect(sums.length).toBeLessThanOrEqual(1);
  return sums[0] ?? { inflowMinor: 0n, outflowMinor: 0n, totalMinor: 0n };
}

/** The nodes that do not unfold, at any depth. */
function leafNodes(nodes: readonly TagSpreadNode[]): TagSpreadNode[] {
  return nodes.flatMap((node) => (node.children.length === 0 ? [node] : leafNodes(node.children)));
}

function allNodes(nodes: readonly TagSpreadNode[]): TagSpreadNode[] {
  return nodes.flatMap((node) => [node, ...allNodes(node.children)]);
}

function sum(amounts: readonly { amountMinor: bigint }[]): bigint {
  return amounts.reduce((total, { amountMinor }) => total + amountMinor, 0n);
}

/** What the tests compare of a leaf, as a readable row in a fixed order. */
function rowsOf(leaves: readonly TagSpreadLeaf[], tagId: TagId) {
  return leaves
    .filter((leaf) => leaf.tagId === tagId)
    .map((leaf) => [leaf.kind, leaf.rootName, leaf.categoryName, leaf.label, leaf.amountMinor])
    .sort((a, b) => (a.join(" ") < b.join(" ") ? -1 : 1));
}

/**
 * Three tags with transactions of every kind that counts differently, in two
 * currencies, from 2026-01-31 to 2026-04-01, and a tag without transactions.
 */
async function setUp() {
  const account = await insertAccount(db);
  const business = await insertAccount(db, { name: "bank 2", reportingScope: "business" });
  const euro = await insertAccount(db, { name: "bank 3", currency: "EUR" });

  const home = await insertRootCategory(db, { name: "Kategoria 1", kind: "expense" });
  const food = await insertSubcategory(db, home, { name: "Kategoria 1a", kind: "expense" });
  const repairs = await insertSubcategory(db, home, { name: "Kategoria 1b", kind: "expense" });
  const car = await insertRootCategory(db, {
    name: "Kategoria 2",
    kind: "expense",
    type: "labeled",
  });
  const gifts = await insertRootCategory(db, { name: "Kategoria 3", kind: "expense" });
  const transfer = await insertRootCategory(db, { name: "Kategoria 4", kind: "transfer" });
  const refunds = await refundsCategoryId(db);

  const tripA = await insertTag(db, "wyjazd A", "tag_1");
  const tripB = await insertTag(db, "wyjazd B", "tag_2");
  const inflowOnly = await insertTag(db, "zwroty", "tag_3");
  const unused = await insertTag(db, "nieużywany", "tag_4");

  // Approved, on the first and the last day of March, and one day outside each.
  await insertTransaction(account, -1000n, [part(food, -1000n)], [tripA], "2026-03-01");
  await insertTransaction(account, -2000n, [part(food, -2000n)], [tripA], "2026-03-31");
  await insertTransaction(account, -4000n, [part(food, -4000n)], [tripA], "2026-02-28");
  await insertTransaction(account, -8000n, [part(food, -8000n)], [tripA], "2026-04-01");
  await insertTransaction(account, -70n, [part(gifts, -70n)], [tripB], "2026-01-31");
  // Waiting for approval, and without a category.
  await insertTransaction(business, -300n, [part(home, -300n, { approved: false })], [tripA]);
  await insertTransaction(account, -45n, [], [tripA]);
  // A transfer between own accounts.
  await insertTransaction(account, -5000n, [part(transfer, -5000n)], [tripA]);
  // A split over two categories, with both tags.
  await insertTransaction(
    account,
    -600n,
    [part(food, -400n), part(car, -200n, { label: "Paliwo" })],
    [tripA, tripB],
  );
  // A split with a positive part, which outweighs the rest of its category.
  await insertTransaction(account, -100n, [part(gifts, -120n), part(repairs, 20n)], [tripA]);
  // Parts that do not add up: 30 missing, and 7 too much.
  await insertTransaction(account, -130n, [part(gifts, -100n)], [tripA]);
  await insertTransaction(account, -50n, [part(gifts, -57n)], [tripB]);
  // A labeled category: a part without a label.
  await insertTransaction(account, -11n, [part(car, -11n)], [tripA]);
  // Inflows: a refund in the built-in category, and one booked as an expense.
  await insertTransaction(
    account,
    250n,
    [part(refunds, 250n, { label: "Zwrot" })],
    [tripA, inflowOnly],
  );
  await insertTransaction(account, 90n, [part(food, 90n)], [tripB]);
  await insertTransaction(account, 15n, [], [tripB]);
  // The other currency.
  await insertTransaction(euro, -777n, [part(food, -777n)], [tripA]);
  await insertTransaction(euro, -9n, [], [tripA, tripB], "2026-04-01");
  // Without tags.
  await insertTransaction(account, -99_999n, [part(food, -99_999n)], []);
  await insertTransaction(euro, -99_999n, [], []);

  return { account, food, car, tripA, tripB, inflowOnly, unused };
}

describe("readTagSpread", () => {
  it("equals the sums of the list of each tag, in every currency and period", async () => {
    const { tripA, tripB, inflowOnly, unused } = await setUp();
    const tagIds = [tripA, tripB, inflowOnly, unused];
    const periods = [
      {},
      { from: "2026-03-01" },
      { to: "2026-03-31" },
      { from: "2026-03-01", to: "2026-03-31" },
      { from: "2026-04-01", to: "2026-04-01" },
      { from: "2027-01-01" },
    ];
    for (const currency of ["PLN", "EUR", "USD"]) {
      for (const period of periods) {
        const selection = { currency, ...period };
        const name = JSON.stringify(selection);
        const spread = await spreadOf(selection);

        for (const tag of spread.tags) {
          const list = await listSums(tag.filters);
          const about = `${name} ${tag.name}`;
          expect(sum(leafNodes(tag.children)), `${about} leaves`).toBe(-list.outflowMinor);
          expect(tag.amountMinor, `${about} expense`).toBe(-list.outflowMinor);
          expect(tag.inflowMinor, `${about} inflow`).toBe(list.inflowMinor);
          expect(tag.netMinor, `${about} net`).toBe(list.totalMinor);
        }
        // A tag is left out exactly when its list is empty.
        for (const id of tagIds) {
          const { total } = await listTransactions(db, { ...selection, tags: [id] }, 1);
          expect(
            spread.tags.some((tag) => tag.key === id),
            `${name} ${id}`,
          ).toBe(total > 0);
        }
        // The list with any of the tags takes each transaction once.
        const any = await listSums({ ...selection, tags: tagsFilter(tagIds) });
        expect(spread.expenseMinor, `${name} each once`).toBe(-any.outflowMinor);
      }
    }
  });

  it("puts every part, missing category and difference in its place", async () => {
    const { tripA, tripB, inflowOnly } = await setUp();
    const { leaves } = await readTagSpread(db, {
      currency: "PLN",
      from: "2026-03-01",
      to: "2026-03-31",
    });

    expect(rowsOf(leaves, tripA)).toEqual([
      ["category", "Kategoria 1", "Kategoria 1", null, 300n],
      ["category", "Kategoria 1", "Kategoria 1a", null, 3400n],
      ["category", "Kategoria 1", "Kategoria 1b", null, -20n],
      ["category", "Kategoria 2", "Kategoria 2", UNLABELED_PART_LABEL, 11n],
      ["category", "Kategoria 2", "Kategoria 2", "Paliwo", 200n],
      ["category", "Kategoria 3", "Kategoria 3", null, 220n],
      ["category", "Kategoria 4", "Kategoria 4", null, 5000n],
      ["remainder", null, null, null, 30n],
      ["uncategorized", null, null, null, 45n],
    ]);
    // The refund booked as an expense is an inflow, so it lowers no leaf.
    expect(rowsOf(leaves, tripB)).toEqual([
      ["category", "Kategoria 1", "Kategoria 1a", null, 400n],
      ["category", "Kategoria 2", "Kategoria 2", "Paliwo", 200n],
      ["category", "Kategoria 3", "Kategoria 3", null, 57n],
      ["remainder", null, null, null, -7n],
    ]);
    expect(rowsOf(leaves, inflowOnly)).toEqual([]);
  });

  it("gives a tag with inflows only, and none without a transaction in the selection", async () => {
    const { tripA, tripB, inflowOnly } = await setUp();
    const { tags } = await readTagSpread(db, PLN);

    expect(new Map(tags.map((tag) => [tag.id, tag]))).toEqual(
      new Map([
        [tripA, { id: tripA, name: "wyjazd A", color: "tag_1", inflowMinor: 250n }],
        [tripB, { id: tripB, name: "wyjazd B", color: "tag_2", inflowMinor: 105n }],
        [inflowOnly, { id: inflowOnly, name: "zwroty", color: "tag_3", inflowMinor: 250n }],
      ]),
    );
  });

  it("takes a transaction with two tags once in the total of each currency", async () => {
    await setUp();
    const march = { from: "2026-03-01", to: "2026-03-31" };

    const { currencyTotals } = await readTagSpread(db, { currency: "PLN", ...march });
    expect(currencyTotals).toEqual([
      { currency: "EUR", expenseMinor: 777n },
      { currency: "PLN", expenseMinor: 9236n },
    ]);
    const spread = await spreadOf({ currency: "PLN", ...march });
    // The split of 600 has both tags.
    expect(spread.tagsExpenseMinor).toBe(9236n + 600n);
    expect(spread.expenseMinor).toBe(9236n);
    expect(spread.otherCurrencies).toEqual(["EUR"]);
    // The totals name the currencies that have expenses, whatever the chosen one.
    expect(await readTagSpread(db, { currency: "USD", ...march })).toEqual({
      leaves: [],
      tags: [],
      currencyTotals,
    });
  });

  it("leads every node to a list with its transactions", async () => {
    await setUp();
    for (const currency of ["PLN", "EUR"]) {
      const spread = await spreadOf({ currency });
      const nodes = allNodes(spread.tags);
      expect(nodes.length).toBeGreaterThan(spread.tags.length);
      for (const node of nodes) {
        const { total } = await listTransactions(db, node.filters, 1);
        expect(total, `${currency} ${node.kind} ${node.name}`).toBeGreaterThan(0);
      }
      // Transactions without parts have a filter of their own, so the sums agree.
      for (const node of nodes.filter(({ kind }) => kind === "uncategorized")) {
        expect(-(await listSums(node.filters)).outflowMinor).toBe(node.amountMinor);
      }
    }
  });

  it("groups the spellings of a label as one, the same under every tag", async () => {
    const { account, car, tripA, tripB } = await setUp();
    const date = "2025-05-05";
    // A database before the spellings were unified.
    await insertTransaction(account, -1n, [part(car, -1n, { label: "serwis ś" })], [tripA], date);
    await insertTransaction(account, -2n, [part(car, -2n, { label: " SERWIS Ś" })], [tripA], date);
    await insertTransaction(account, -4n, [part(car, -4n, { label: "Serwis Ś" })], [tripB], date);
    await insertTransaction(account, -8n, [part(car, -8n, { label: "  " })], [tripB], date);

    const { leaves } = await readTagSpread(db, { currency: "PLN", from: date, to: date });
    const service = leaves.filter((leaf) => leaf.labelKey === "serwis ś");
    expect(new Map(service.map((leaf) => [leaf.tagId, leaf.amountMinor]))).toEqual(
      new Map([
        [tripA, 3n],
        [tripB, 4n],
      ]),
    );
    expect(service).toHaveLength(2);
    expect(new Set(service.map((leaf) => leaf.label)).size).toBe(1);
    expect(leaves.filter((leaf) => leaf.labelKey !== "serwis ś")).toMatchObject([
      { tagId: tripB, labelKey: "bez etykiety", label: UNLABELED_PART_LABEL, amountMinor: 8n },
    ]);
  });

  it("keeps sums beyond the range of a single amount exact", async () => {
    const { account, food, tripA } = await setUp();
    const most = 9_223_372_036_854_775_807n;
    const date = "2025-05-05";
    await insertTransaction(account, -most, [part(food, -most)], [tripA], date);
    await insertTransaction(account, -most, [part(food, -most)], [tripA], date);
    await insertTransaction(account, -most, [part(food, most)], [tripA], date);

    const { leaves, currencyTotals } = await readTagSpread(db, {
      currency: "PLN",
      from: date,
      to: date,
    });
    expect(rowsOf(leaves, tripA)).toEqual([
      ["category", "Kategoria 1", "Kategoria 1a", null, most],
      ["remainder", null, null, null, 2n * most],
    ]);
    expect(currencyTotals).toEqual([{ currency: "PLN", expenseMinor: 3n * most }]);
  });
});
