// Made-up tags for the kitchen sink: one of each colour of the palette, named
// as its colour; a name of the longest length; the tags of the field and of the
// card "Tagi" of a transaction, with a refused name; rows of the list with
// none, one and many tags; suggested tags, one of each source, and rows with
// one, two and four of them; a row on a proposal of a new tag, and the cards of
// the page "Propozycje tagów"; the filter by two tags; rows of a trip in two
// currencies; the tags of the page "Tagi" with the states of its forms; the
// confirmation of a change of the tags of many transactions; and the spread of
// the expenses of the tags.

import type { TagCard } from "@/components/tags/tag-proposals";
import { tagColorNames } from "@/i18n/pl";
import { labelKey } from "@/lib/catalog/labels";
import {
  type CategoryId,
  CategoryIdSchema,
  TagIdSchema,
  TagProposalIdSchema,
  TransactionIdSchema,
} from "@/lib/ids";
import {
  type TagProposalActionState,
  tagProposalErrorState,
} from "@/lib/tag-suggestions/proposal-action-state";
import type {
  TagGroupTransaction,
  TagProposalMark,
  TagSuggestionMark,
} from "@/lib/tag-suggestions/queries";
import type { BulkTagChoice, SelectionTag } from "@/lib/tags/bulk-tags";
import { TAG_COLORS, type TagColor } from "@/lib/tags/colors";
import type { TagSummary, TagWithCount } from "@/lib/tags/queries";
import { buildTagSpread, type TagSpread } from "@/lib/tags/spread";
import type { TagSpreadLeaf, TagSpreadSelection } from "@/lib/tags/spread-queries";
import {
  type BulkTagsActionState,
  bulkTagsErrorState,
  type TagFormActionState,
  tagFormErrorState,
  type TransactionTagsActionState,
  transactionTagsErrorState,
} from "@/lib/tags/tag-action-state";
import { tagsFilter, type TransactionFilters } from "@/lib/transactions/filters";
import type { TransactionListItem } from "@/lib/transactions/queries";
import { LIST_ACCOUNT_IDS, LIST_CATEGORY_IDS } from "./list-samples";

const tag = (n: number, name: string, color: TagColor): TagSummary => ({
  id: TagIdSchema.parse(`01900000-0000-7000-8000-0000000f10${String(n).padStart(2, "0")}`),
  name,
  color,
});

/** The whole palette, in its order. */
export const samplePaletteTags: TagSummary[] = TAG_COLORS.map((color, index) =>
  tag(index + 1, tagColorNames[color], color),
);

/** A name of 60 characters, the most a tag may have. */
export const sampleLongTag = tag(
  20,
  "wyjazd z nazwą na sześćdziesiąt znaków, która się zawija ABC",
  "tag_5",
);

const tripA = tag(21, "wyjazd A", "tag_1");
const tripB = tag(22, "wyjazd B 2026", "tag_2");
const repair = tag(23, "remont", "tag_3");

/** Every tag the field knows. */
export const sampleAllTags: TagSummary[] = [
  repair,
  tripA,
  tripB,
  sampleLongTag,
  tag(24, "wakacje", "tag_4"),
];

/** The tags of a transaction with several, one of them with the long name. */
export const sampleTransactionTags: TagSummary[] = [repair, tripA, tripB, sampleLongTag];

/** The tags of a transaction whose name of another tag was refused. */
export const sampleRefusedTags: TagSummary[] = [tripA];
export const sampleRefusedTagState: TransactionTagsActionState =
  transactionTagsErrorState("name-too-long");

const row = (
  n: number,
  description: string,
  tags: TagSummary[],
  fields: Partial<TransactionListItem> = {},
): TransactionListItem => ({
  id: TransactionIdSchema.parse(
    `01900000-0000-7000-8000-0000000f11${String(n).padStart(2, "0")}`,
  ),
  bookingDate: `2026-03-${String(20 - n).padStart(2, "0")}`,
  description,
  amountMinor: -10n * BigInt(n) - 1000n,
  accountName: "bank 1",
  accountId: LIST_ACCOUNT_IDS["bank 1"],
  currency: "PLN",
  state: "approved",
  version: `17735000000001${String(n).padStart(2, "0")}`,
  quickApproval: null,
  parts: [
    {
      categoryName: "Podkategoria 1",
      parentCategoryName: "Kategoria B",
      categoryId: LIST_CATEGORY_IDS["Podkategoria 1"],
      parentCategoryId: LIST_CATEGORY_IDS["Kategoria B"],
    },
  ],
  hasPossibleDuplicate: false,
  categorySuggestion: null,
  reportingScopeOverride: null,
  hasComment: false,
  tags,
  tagSuggestions: [],
  tagProposal: null,
  ...fields,
});

/** Rows of the list without tags, with one, and with many next to the marks of a row. */
export const sampleTaggedItems: TransactionListItem[] = [
  row(1, "Zakupy bez tagów", []),
  row(2, "Bilety na pociąg", [tripA]),
  row(3, "Nocleg", sampleTransactionTags, {
    hasComment: true,
    hasPossibleDuplicate: true,
    reportingScopeOverride: "business",
  }),
];

/** Suggested tags, one of each source, the last one with the long name. */
export const sampleTagSuggestions: TagSuggestionMark[] = [
  { tag: tripA, source: "exact_history" },
  { tag: tripB, source: "similar_history" },
  { tag: sampleLongTag, source: "model" },
];

/** The tag of the transaction those are suggested for. */
export const sampleSuggestedForTags: TagSummary[] = [repair];

/** Rows of the list with one, two (one with the long name) and four suggested tags. */
export const sampleTagSuggestedItems: TransactionListItem[] = [
  row(7, "Bilety na prom", [], { tagSuggestions: sampleTagSuggestions.slice(0, 1) }),
  row(8, "Obiad w drodze", [repair], {
    tagSuggestions: [
      { tag: tripA, source: "exact_history" },
      { tag: sampleLongTag, source: "similar_history" },
    ],
    reportingScopeOverride: "business",
  }),
  row(9, "Nocleg", [], {
    tagSuggestions: [
      { tag: tag(24, "wakacje", "tag_4"), source: "similar_history" },
      { tag: tripA, source: "exact_history" },
      { tag: tripB, source: "similar_history" },
      { tag: sampleLongTag, source: "model" },
    ],
  }),
];

const proposalId = (n: number) =>
  TagProposalIdSchema.parse(`01900000-0000-7000-8000-0000000f12${String(n).padStart(2, "0")}`);

/** The proposal of a new tag a transaction is on, and one with a name of the longest length. */
export const sampleTagProposal: TagProposalMark = {
  id: proposalId(1),
  name: "wyprawa w góry 02.2026",
};
const sampleLongTagProposal: TagProposalMark = {
  id: proposalId(2),
  name: "wyprawa z nazwą na sześćdziesiąt znaków, jak długi tag 02.26",
};

/** Rows of the list on a proposal of a new tag, one with tags and a suggested tag too. */
export const sampleTagProposedItems: TransactionListItem[] = [
  row(10, "Schronisko", [], { tagProposal: sampleTagProposal }),
  row(11, "Bilety na kolejkę", [repair], {
    tagSuggestions: sampleTagSuggestions.slice(0, 1),
    tagProposal: sampleLongTagProposal,
  }),
];

/** Transactions of a card, the newest first, back from the last day of February 2026. */
const cardTransactions = (
  series: number,
  descriptions: readonly (string | null)[],
): TagGroupTransaction[] =>
  descriptions.map((description, index) => ({
    id: TransactionIdSchema.parse(
      `01900000-0000-7000-8000-0000000f${series}${String(index).padStart(2, "0")}`,
    ),
    day: new Date(Date.UTC(2026, 1, 28 - index)).toISOString().slice(0, 10),
    description,
    accountName: "bank 1",
    amountMinor: -1000n * BigInt(index + 1),
    currency: "PLN",
    tags: [],
  }));

const tripTransactions = cardTransactions(13, [
  "Schronisko",
  "Bilety na kolejkę",
  null,
  "Przelew z długim opisem, który nie mieści się w jednym wierszu na telefonie i się zawija",
  "Zakupy spożywcze",
]).map((transaction, index) =>
  index === 1 ? { ...transaction, tags: [repair, sampleLongTag] } : transaction,
);

/** A new tag proposed for 5 transactions, one without a description and one with tags. */
export const sampleNewTagCard: TagCard = {
  kind: "new",
  proposal: { ...sampleTagProposal, transactions: tripTransactions },
};
/** The first three under the longest name. */
export const sampleLongNewTagCard: TagCard = {
  kind: "new",
  proposal: { ...sampleLongTagProposal, transactions: tripTransactions.slice(0, 3) },
};
/** All of them, left empty. */
export const sampleLongNewTagCardIds = tripTransactions
  .slice(0, 3)
  .map((transaction) => transaction.id);
/** The last two, which do not fit the tag. */
export const sampleUntickedIds = tripTransactions.slice(3).map((transaction) => transaction.id);
export const sampleRefusedProposalName: TagProposalActionState =
  tagProposalErrorState("name-required");

/** An existing tag suggested for 3 transactions. */
export const sampleExistingTagCard: TagCard = {
  kind: "existing",
  group: {
    tag: tripA,
    total: 3,
    transactions: cardTransactions(14, ["Bilety na prom", "Obiad w drodze", "Nocleg"]),
  },
};
/** An existing tag suggested for more transactions than a card shows. */
export const sampleCutTagCard: TagCard = {
  kind: "existing",
  group: {
    tag: sampleLongTag,
    total: 64,
    transactions: cardTransactions(
      15,
      Array.from({ length: 50 }, (_, index) => `Paliwo ${index + 1}`),
    ),
  },
};

/** The list filtered by two tags. */
export const sampleTagFilters: TransactionFilters = { tags: tagsFilter([tripA.id, tripB.id]) };

/** Rows of a trip in two currencies, with a refund in one and expenses only in the other. */
export const sampleTwoCurrencyItems: TransactionListItem[] = [
  row(4, "Zwrot za nocleg", [tripA], { amountMinor: 45000n }),
  row(5, "Nocleg", [tripA], { amountMinor: -123456n }),
  row(6, "Obiad", [tripA], {
    amountMinor: -4200n,
    accountName: "Ćwiczebne konto",
    accountId: LIST_ACCOUNT_IDS["Ćwiczebne konto"],
    currency: "EUR",
  }),
];

/** The page "Tagi": a tag of no transaction, of one, of a few and of many. */
export const samplePageTags: TagWithCount[] = [
  { ...repair, transactionCount: 0 },
  { ...tripB, transactionCount: 1 },
  { ...tripA, transactionCount: 3 },
  { ...sampleLongTag, transactionCount: 30 },
];

/** The tag whose page is shown, its colour free colours stand next to. */
export const sampleEditedTag: TagSummary = tripA;

/** Every colour taken, one of them by two tags and another by three more. */
export const sampleTagsOfEveryColor: TagSummary[] = [
  ...samplePaletteTags,
  tag(25, "remont łazienki", "tag_2"),
  tag(26, "rower", "tag_3"),
  tag(27, "ogród", "tag_3"),
  tag(28, "prezenty", "tag_3"),
];

export const sampleNameTakenState: TagFormActionState = tagFormErrorState("name-taken", {
  name: "Wyjazd b 2026",
});
export const sampleColorTakenState: TagFormActionState = tagFormErrorState("color-taken");

/** Every tag with the number of 3 chosen transactions that have it. */
export const sampleSelectionTags: SelectionTag[] = [
  { ...repair, selectedCount: 0 },
  { ...tripA, selectedCount: 1 },
  { ...tripB, selectedCount: 3 },
  { ...sampleLongTag, selectedCount: 0 },
];

/** Two tags there are and a new one, to put on. */
export const sampleAddedTags: BulkTagChoice = {
  tagIds: [tripA.id, sampleLongTag.id],
  newNames: ["wyjazd C"],
};

/** Two tags to take off. */
export const sampleRemovedTags: BulkTagChoice = { tagIds: [tripA.id, tripB.id], newNames: [] };

export const sampleTagGoneState: BulkTagsActionState = bulkTagsErrorState("tag-not-found");

const categoryId = (n: number): CategoryId =>
  CategoryIdSchema.parse(`01900000-0000-7000-8000-0000000f12${String(n).padStart(2, "0")}`);

const labeledRoot = { id: categoryId(1), name: "Kategoria A" };
const rootWithChildren = { id: categoryId(2), name: "Kategoria B" };
const plainRoot = { id: categoryId(3), name: "Kategoria C" };
const subcategory = (n: number) => ({ id: categoryId(10 + n), name: `Podkategoria ${n}` });

type SampleCategory = { id: CategoryId; name: string };

/** What `tag` spent in `category` of `root`, or under a label of it. */
const spentIn = (
  tag: TagSummary,
  amountMinor: bigint,
  root: SampleCategory,
  category: SampleCategory = root,
  label: string | null = null,
): TagSpreadLeaf => ({
  kind: "category",
  tagId: tag.id,
  rootId: root.id,
  rootName: root.name,
  categoryId: category.id,
  categoryName: category.name,
  labelKey: label === null ? null : labelKey(label),
  label,
  amountMinor,
});

/** What no category covers. */
const uncoveredBy = (
  tag: TagSummary,
  amountMinor: bigint,
  kind: "uncategorized" | "remainder",
): TagSpreadLeaf => ({
  kind,
  tagId: tag.id,
  rootId: null,
  rootName: null,
  categoryId: null,
  categoryName: null,
  labelKey: null,
  label: null,
  amountMinor,
});

/** The whole time, and one month. */
export const sampleSpreadSelection: TagSpreadSelection = { currency: "PLN" };
export const sampleSpreadMonthSelection: TagSpreadSelection = {
  currency: "PLN",
  from: "2026-03-01",
  to: "2026-03-31",
};
export const sampleSpreadCurrencies = ["EUR", "PLN", "USD"];

/**
 * Four tags, one of them with the longest name and one with inflows only. One
 * expense of 520,00 has the tags of both trips, so the tags together give that
 * much more than was spent. The first trip has every kind of row: a category
 * with subcategories, parts of its own and a subcategory below zero, one with
 * labels, one that does not unfold, and what no category covers.
 */
export const sampleTagSpread: TagSpread = buildTagSpread(
  {
    tags: [
      { ...tripA, inflowMinor: 45000n },
      { ...tripB, inflowMinor: 0n },
      { ...sampleLongTag, inflowMinor: 250000n },
      { ...repair, inflowMinor: 12000n },
    ],
    leaves: [
      spentIn(tripA, 123456n, rootWithChildren, subcategory(1)),
      spentIn(tripA, 52000n, rootWithChildren, subcategory(2)),
      spentIn(tripA, -2500n, rootWithChildren, subcategory(3)),
      spentIn(tripA, 7500n, rootWithChildren),
      spentIn(tripA, 30000n, labeledRoot, labeledRoot, "Etykieta 1"),
      spentIn(tripA, 8000n, labeledRoot, labeledRoot, "Bez etykiety"),
      spentIn(tripA, 9000n, plainRoot),
      uncoveredBy(tripA, 6000n, "uncategorized"),
      uncoveredBy(tripA, 250n, "remainder"),
      spentIn(tripB, 52000n, rootWithChildren, subcategory(2)),
      spentIn(sampleLongTag, 1234567n, plainRoot),
    ],
    currencyTotals: [
      { currency: "EUR", expenseMinor: 4200n },
      { currency: "PLN", expenseMinor: 1468273n },
    ],
  },
  sampleSpreadSelection,
);

/** The zooms into the first trip and into its category with subcategories. */
export const sampleSpreadTagPath = [tripA.id];
export const sampleSpreadCategoryPath = [tripA.id, rootWithChildren.id];

/** The parts of that category itself, chosen in the chart: a slice that does not unfold. */
export const sampleSpreadLeafPath = [...sampleSpreadCategoryPath, "direct"];

/** One tag, so its slice is a full ring. */
export const sampleOneTagSpread: TagSpread = buildTagSpread(
  {
    tags: [{ ...repair, inflowMinor: 0n }],
    leaves: [
      spentIn(repair, 180000n, rootWithChildren, subcategory(1)),
      spentIn(repair, 70000n, rootWithChildren, subcategory(2)),
      spentIn(repair, 50000n, plainRoot),
    ],
    currencyTotals: [{ currency: "PLN", expenseMinor: 300000n }],
  },
  sampleSpreadSelection,
);

/** What each of 18 tags spent: the first eight much more than the other ten. */
const manyTagAmounts = [
  900000n, 640000n, 480000n, 350000n, 260000n, 190000n, 140000n, 100000n, 27000n, 24000n, 21000n,
  18000n, 15000n, 12000n, 10000n, 8000n, 6000n, 4000n,
];

/**
 * More tags than the palette has colours, so two colours repeat, ten of them
 * under 1% of the whole each. Every tag spent in two places of one category
 * and in another category.
 */
export const sampleManyTagsSpread: TagSpread = buildTagSpread(
  {
    tags: manyTagAmounts.map((_, index) => ({ ...sampleTagsOfEveryColor[index], inflowMinor: 0n })),
    leaves: manyTagAmounts.flatMap((amountMinor, index) => {
      const tag = sampleTagsOfEveryColor[index];
      return [
        spentIn(tag, amountMinor / 2n, rootWithChildren, subcategory(1)),
        spentIn(tag, amountMinor / 5n, rootWithChildren, subcategory(2)),
        spentIn(tag, (amountMinor * 3n) / 10n, plainRoot),
      ];
    }),
    currencyTotals: [
      {
        currency: "PLN",
        expenseMinor: manyTagAmounts.reduce((sum, amountMinor) => sum + amountMinor, 0n),
      },
    ],
  },
  sampleSpreadSelection,
);

/** Tags with refunds and no expense. */
export const sampleInflowSpread: TagSpread = buildTagSpread(
  {
    tags: [
      { ...tripA, inflowMinor: 45000n },
      { ...repair, inflowMinor: 12000n },
    ],
    leaves: [],
    currencyTotals: [],
  },
  sampleSpreadSelection,
);

/** No tagged transaction in the currency, with tagged expenses in two others. */
export const sampleEmptySpread: TagSpread = buildTagSpread(
  {
    tags: [],
    leaves: [],
    currencyTotals: [
      { currency: "EUR", expenseMinor: 4200n },
      { currency: "USD", expenseMinor: 9900n },
    ],
  },
  sampleSpreadMonthSelection,
);
