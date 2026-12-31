// The spread of the tags as a tree: the tags, the root categories of what each
// spent, and the subcategories or labels below them. The table and the chart
// of the page draw the same tree, so they cannot disagree. The rules of the
// amounts are in `spread-queries.ts`, the shapes of the chart in `sunburst.ts`.
//
// The rules of the tree:
// - The nodes of one level go from the largest amount, equal ones by name in
//   Polish order, then by key.
// - A root unfolds into its subcategories, or into the labels of a labeled
//   category. The parts booked on a root that also has subcategories under the
//   tag are a `direct` node next to them; a root with nothing else does not
//   unfold.
// - The children of a node add up to its amount. A child may be zero or below.
//
// Pure, and loaded by the browser: it takes only types from the queries and
// the filters of the list, whose modules load the database schema.

import type { TagId } from "../ids.ts";
import type { TransactionFilters } from "../transactions/filters.ts";
import type { TagColor } from "./colors.ts";
import type { TagSpreadData, TagSpreadLeaf, TagSpreadSelection } from "./spread-queries.ts";

type TagSpreadNodeBase = {
  /** The same in every reading of the data, and unique among the siblings. */
  key: string;
  /** What was spent, in minor units: positive for money spent; may be zero or below. */
  amountMinor: bigint;
  /**
   * The part of the positive amounts of its siblings and itself, in basis
   * points rounded half up; null for an amount of zero or below.
   */
  shareBps: number | null;
  /** The transaction list the node leads to. */
  filters: TransactionFilters;
  /** Empty when the node does not unfold. */
  children: TagSpreadNode[];
};

export type TagSpreadTagNode = TagSpreadNodeBase & {
  kind: "tag";
  name: string;
  color: TagColor;
  /** What came in, zero or above. */
  inflowMinor: bigint;
  /** What came in less what was spent. */
  netMinor: bigint;
};

/** A node below a tag. */
export type TagSpreadPlaceNode = TagSpreadNodeBase &
  (
    | { kind: "root" | "subcategory" | "label"; name: string }
    /**
     * Their texts are fixed and not data. `direct`: the parts booked on the
     * root itself; `uncategorized`: transactions without parts; `remainder`:
     * the difference between transactions and the sums of their parts.
     */
    | { kind: "direct" | "uncategorized" | "remainder"; name: null }
  );

export type TagSpreadNode = TagSpreadTagNode | TagSpreadPlaceNode;

export type TagSpread = {
  tags: TagSpreadTagNode[];
  /** The sum over the tags: a transaction with several tags counts in each. */
  tagsExpenseMinor: bigint;
  /** What was spent with any tag, each transaction once. */
  expenseMinor: bigint;
  /** The other currencies with tagged expenses in the same dates, by code. */
  otherCurrencies: string[];
};

type CategoryLeaf = Extract<TagSpreadLeaf, { kind: "category" }>;

const polishOrder = new Intl.Collator("pl");

function sumOf(items: readonly { amountMinor: bigint }[]): bigint {
  return items.reduce((sum, { amountMinor }) => sum + amountMinor, 0n);
}

/** `part` of `total` in basis points, rounded half up; both above zero. */
export function toBps(part: bigint, total: bigint): number {
  return Number((part * 20_000n + total) / (2n * total));
}

function compareNodes(a: TagSpreadNode, b: TagSpreadNode): number {
  if (a.amountMinor !== b.amountMinor) {
    return a.amountMinor > b.amountMinor ? -1 : 1;
  }
  return (
    polishOrder.compare(a.name ?? "", b.name ?? "") || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
}

/** The nodes of one level in their order, each with its share of the level. */
function asLevel<T extends TagSpreadNode>(nodes: readonly T[]): T[] {
  const total = sumOf(nodes.filter((node) => node.amountMinor > 0n));
  return nodes
    .map((node) => ({
      ...node,
      shareBps: node.amountMinor > 0n ? toBps(node.amountMinor, total) : null,
    }))
    .sort(compareNodes);
}

/** The items by the key `keyOf` gives, in the order they come. */
function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [item]);
    } else {
      group.push(item);
    }
  }
  return groups;
}

/** One place of a root under a tag: a subcategory, a label, or the root itself. */
function placeNode(leaf: CategoryLeaf, filters: TransactionFilters): TagSpreadPlaceNode {
  // `asLevel` gives the share, which needs the siblings.
  const common = { amountMinor: leaf.amountMinor, shareBps: null, children: [] };
  const inCategory: TransactionFilters = { ...filters, category: leaf.categoryId };
  if (leaf.categoryId !== leaf.rootId) {
    return {
      ...common,
      kind: "subcategory",
      key: leaf.categoryId,
      name: leaf.categoryName,
      filters: inCategory,
    };
  }
  if (leaf.labelKey !== null) {
    const label = leaf.label ?? leaf.labelKey;
    return {
      ...common,
      kind: "label",
      key: `label:${leaf.labelKey}`,
      name: label,
      filters: { ...inCategory, label },
    };
  }
  // The list has no filter for the root alone: it also shows the subcategories.
  return { ...common, kind: "direct", key: "direct", name: null, filters: inCategory };
}

/** A root category under a tag; `leaves` are its own, at least one. */
function rootNode(
  leaves: readonly CategoryLeaf[],
  expenseFilters: TransactionFilters,
): TagSpreadPlaceNode {
  const [{ rootId, rootName }] = leaves;
  const places = leaves.map((leaf) => placeNode(leaf, expenseFilters));
  return {
    kind: "root",
    key: rootId,
    name: rootName,
    amountMinor: sumOf(leaves),
    shareBps: null,
    filters: { ...expenseFilters, category: rootId },
    children: places.some((place) => place.kind !== "direct") ? asLevel(places) : [],
  };
}

/** What a tag unfolds into: the roots, and what no category covers. */
function tagChildren(
  leaves: readonly TagSpreadLeaf[],
  tagFilters: TransactionFilters,
): TagSpreadNode[] {
  const expenseFilters: TransactionFilters = { ...tagFilters, direction: "expense" };
  const inCategories: CategoryLeaf[] = [];
  const nodes: TagSpreadNode[] = [];
  for (const leaf of leaves) {
    if (leaf.kind === "category") {
      inCategories.push(leaf);
      continue;
    }
    nodes.push({
      kind: leaf.kind,
      key: leaf.kind,
      name: null,
      amountMinor: leaf.amountMinor,
      shareBps: null,
      filters: {
        ...expenseFilters,
        // `needs_review` also holds transactions whose parts add up and only
        // wait for approval; the list has no closer filter.
        state: leaf.kind === "uncategorized" ? "unclassified" : "needs_review",
      },
      children: [],
    });
  }
  for (const own of groupBy(inCategories, (leaf) => leaf.rootId).values()) {
    nodes.push(rootNode(own, expenseFilters));
  }
  return asLevel(nodes);
}

/** The filters of the list of one tag in the selection, only those that are set. */
function filtersOfTag(id: TagId, { currency, from, to }: TagSpreadSelection): TransactionFilters {
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    tags: [id],
    currency,
  };
}

/**
 * The tree of the tags from what `readTagSpread` gives for the same selection.
 * A leaf of a tag that is not among the tags (one added or deleted between the
 * reads) is left out.
 */
export function buildTagSpread(data: TagSpreadData, selection: TagSpreadSelection): TagSpread {
  const leavesByTag = groupBy(data.leaves, (leaf) => leaf.tagId);
  const tags = asLevel(
    data.tags.map(({ id, name, color, inflowMinor }): TagSpreadTagNode => {
      const leaves = leavesByTag.get(id) ?? [];
      const amountMinor = sumOf(leaves);
      const filters = filtersOfTag(id, selection);
      return {
        kind: "tag",
        key: id,
        name,
        color,
        amountMinor,
        inflowMinor,
        netMinor: inflowMinor - amountMinor,
        shareBps: null,
        filters,
        children: tagChildren(leaves, filters),
      };
    }),
  );
  const chosen = data.currencyTotals.find(({ currency }) => currency === selection.currency);
  return {
    tags,
    tagsExpenseMinor: sumOf(tags),
    expenseMinor: chosen?.expenseMinor ?? 0n,
    otherCurrencies: data.currencyTotals
      .map(({ currency }) => currency)
      .filter((currency) => currency !== selection.currency),
  };
}

/**
 * The nodes along a path of keys, from the tag down: up to the first key that
 * is not there, so a path kept while the data changed gives its deepest part
 * that still exists. Empty for the whole tree.
 */
export function resolveSpreadPath(spread: TagSpread, path: readonly string[]): TagSpreadNode[] {
  const nodes: TagSpreadNode[] = [];
  let level: readonly TagSpreadNode[] = spread.tags;
  for (const key of path) {
    const node = level.find((candidate) => candidate.key === key);
    if (node === undefined) {
      break;
    }
    nodes.push(node);
    level = node.children;
  }
  return nodes;
}
