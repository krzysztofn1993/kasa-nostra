import { describe, expect, it } from "vitest";

import { type CategoryId, CategoryIdSchema, type TagId, TagIdSchema } from "@/lib/ids";
import {
  buildTagSpread,
  resolveSpreadPath,
  type TagSpread,
  type TagSpreadNode,
  type TagSpreadTagNode,
} from "@/lib/tags/spread";
import type {
  TagSpreadData,
  TagSpreadLeaf,
  TagSpreadSelection,
  TagSpreadTag,
} from "@/lib/tags/spread-queries";

function uuid(n: number): string {
  return `0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`;
}

function categoryId(n: number): CategoryId {
  return CategoryIdSchema.parse(uuid(n));
}

function tagId(n: number): TagId {
  return TagIdSchema.parse(uuid(n));
}

const tripA = tagId(101);
const tripB = tagId(102);
const tripC = tagId(103);

const home = { id: categoryId(1), name: "Dom" };
const food = { id: categoryId(11), name: "Jedzenie" };
const repairs = { id: categoryId(12), name: "Naprawy" };
const car = { id: categoryId(2), name: "Samochód" };
const gifts = { id: categoryId(3), name: "Prezenty" };

type Category = { id: CategoryId; name: string };

/** What a tag spent in `category` of `root`, or under a label of it. */
function inCategory(
  tag: TagId,
  amountMinor: bigint,
  root: Category,
  category: Category = root,
  label: string | null = null,
): TagSpreadLeaf {
  return {
    kind: "category",
    tagId: tag,
    rootId: root.id,
    rootName: root.name,
    categoryId: category.id,
    categoryName: category.name,
    labelKey: label === null ? null : label.toLocaleLowerCase("pl"),
    label,
    amountMinor,
  };
}

/** What no category of a tag covers. */
function uncovered(
  tag: TagId,
  amountMinor: bigint,
  kind: "uncategorized" | "remainder",
): TagSpreadLeaf {
  return {
    kind,
    tagId: tag,
    rootId: null,
    rootName: null,
    categoryId: null,
    categoryName: null,
    labelKey: null,
    label: null,
    amountMinor,
  };
}

function tag(id: TagId, name: string, inflowMinor = 0n): TagSpreadTag {
  return { id, name, color: "tag_1", inflowMinor };
}

const selection: TagSpreadSelection = { currency: "PLN" };

function build(data: Partial<TagSpreadData>, chosen = selection): TagSpread {
  return buildTagSpread({ leaves: [], tags: [], currencyTotals: [], ...data }, chosen);
}

/** The only tag of a spread with these leaves. */
function oneTag(leaves: TagSpreadLeaf[], chosen = selection): TagSpreadTagNode {
  const { tags } = build({ leaves, tags: [tag(tripA, "wyjazd A")] }, chosen);
  expect(tags).toHaveLength(1);
  return tags[0];
}

/** Kind, name, amount and share of each node. */
function rows(nodes: readonly TagSpreadNode[]) {
  return nodes.map((node) => [node.kind, node.name, node.amountMinor, node.shareBps]);
}

describe("buildTagSpread", () => {
  it("orders the tags by amount, then by name in Polish order, then by key", () => {
    const { tags } = build({
      tags: [
        tag(tagId(5), "zima"),
        tag(tagId(4), "łódka"),
        tag(tagId(3), "lato"),
        tag(tagId(2), "lato"),
        tag(tagId(1), "bez wydatków"),
      ],
      leaves: [5, 4, 3, 2].map((n) => inCategory(tagId(n), n === 5 ? 900n : 100n, gifts)),
    });

    expect(tags.map((node) => [node.key, node.name])).toEqual([
      [uuid(5), "zima"],
      [uuid(2), "lato"],
      [uuid(3), "lato"],
      [uuid(4), "łódka"],
      [uuid(1), "bez wydatków"],
    ]);
  });

  it("gives a tag its expense, inflow, net and colour", () => {
    const { tags } = build({
      tags: [{ id: tripA, name: "wyjazd A", color: "tag_7", inflowMinor: 250n }],
      leaves: [inCategory(tripA, 700n, gifts), uncovered(tripA, 300n, "uncategorized")],
    });

    expect(tags).toMatchObject([
      {
        kind: "tag",
        key: tripA,
        name: "wyjazd A",
        color: "tag_7",
        amountMinor: 1000n,
        inflowMinor: 250n,
        netMinor: -750n,
        shareBps: 10_000,
      },
    ]);
  });

  it("keeps a tag with inflows only, without a share and children", () => {
    const { tags } = build({ tags: [tag(tripA, "wyjazd A", 250n)] });

    expect(tags).toMatchObject([{ amountMinor: 0n, netMinor: 250n, shareBps: null, children: [] }]);
  });

  it("unfolds a root into its subcategories and its own parts", () => {
    const [root] = oneTag([
      inCategory(tripA, 100n, home),
      inCategory(tripA, 300n, home, repairs),
      inCategory(tripA, 600n, home, food),
    ]).children;

    expect(rows([root])).toEqual([["root", "Dom", 1000n, 10_000]]);
    expect(root.key).toBe(home.id);
    expect(rows(root.children)).toEqual([
      ["subcategory", "Jedzenie", 600n, 6000],
      ["subcategory", "Naprawy", 300n, 3000],
      ["direct", null, 100n, 1000],
    ]);
  });

  it("unfolds a root with one subcategory and no parts of its own", () => {
    const [root] = oneTag([inCategory(tripA, 600n, home, food)]).children;

    expect(rows(root.children)).toEqual([["subcategory", "Jedzenie", 600n, 10_000]]);
  });

  it("unfolds a labeled root into its labels", () => {
    const [root] = oneTag([
      inCategory(tripA, 100n, car, car, "Serwis"),
      inCategory(tripA, 300n, car, car, "Paliwo"),
    ]).children;

    expect(rows(root.children)).toEqual([
      ["label", "Paliwo", 300n, 7500],
      ["label", "Serwis", 100n, 2500],
    ]);
  });

  it("does not unfold a root with only parts of its own", () => {
    const [root] = oneTag([inCategory(tripA, 100n, gifts)]).children;

    expect(root).toMatchObject({ kind: "root", name: "Prezenty", amountMinor: 100n, children: [] });
  });

  it("puts what no category covers next to the roots", () => {
    const node = oneTag([
      uncovered(tripA, 10n, "remainder"),
      uncovered(tripA, 20n, "uncategorized"),
      inCategory(tripA, 70n, gifts),
    ]);

    expect(rows(node.children)).toEqual([
      ["root", "Prezenty", 70n, 7000],
      ["uncategorized", null, 20n, 2000],
      ["remainder", null, 10n, 1000],
    ]);
  });

  it("rounds a share half up, beyond the safe integer range too", () => {
    const shares = (amounts: bigint[]) =>
      build({
        tags: amounts.map((_, index) => tag(tagId(index + 1), `tag ${index}`)),
        leaves: amounts.map((amount, index) => inCategory(tagId(index + 1), amount, gifts)),
      }).tags.map((node) => node.shareBps);

    // 9999.5 and 0.5 basis points, then one just under 0.5.
    expect(shares([19_999n, 1n])).toEqual([10_000, 1]);
    expect(shares([20_000n, 1n])).toEqual([10_000, 0]);
    expect(shares([1n, 1n, 1n])).toEqual([3333, 3333, 3333]);
    expect(shares([3n * 10n ** 30n, 10n ** 30n])).toEqual([7500, 2500]);
  });

  it("gives children at zero and below no share and leaves them out of the others", () => {
    const [root] = oneTag([
      inCategory(tripA, -20n, home, repairs),
      inCategory(tripA, 0n, home),
      inCategory(tripA, 100n, home, food),
    ]).children;

    expect(root.amountMinor).toBe(80n);
    expect(rows(root.children)).toEqual([
      ["subcategory", "Jedzenie", 100n, 10_000],
      ["direct", null, 0n, null],
      ["subcategory", "Naprawy", -20n, null],
    ]);
  });

  it("leads each kind of node to its transactions", () => {
    const dates = { from: "2026-03-01", to: "2026-03-31" };
    const node = oneTag(
      [
        inCategory(tripA, 900n, home, food),
        inCategory(tripA, 100n, home),
        inCategory(tripA, 500n, car, car, "Paliwo"),
        uncovered(tripA, 20n, "uncategorized"),
        uncovered(tripA, 10n, "remainder"),
      ],
      { currency: "EUR", ...dates },
    );
    const list = { tags: [tripA], currency: "EUR", ...dates };
    const expense = { ...list, direction: "expense" };

    // `toStrictEqual`, so a filter that is not set is not there at all.
    expect(node.filters).toStrictEqual(list);
    const [homeNode, carNode, uncategorized, remainder] = node.children;
    expect(homeNode.filters).toStrictEqual({ ...expense, category: home.id });
    expect(homeNode.children.map((child) => [child.kind, child.filters])).toStrictEqual([
      ["subcategory", { ...expense, category: food.id }],
      ["direct", { ...expense, category: home.id }],
    ]);
    expect(carNode.filters).toStrictEqual({ ...expense, category: car.id });
    expect(carNode.children.map((child) => [child.kind, child.filters])).toStrictEqual([
      ["label", { ...expense, category: car.id, label: "Paliwo" }],
    ]);
    expect(uncategorized.filters).toStrictEqual({ ...expense, state: "unclassified" });
    expect(remainder.filters).toStrictEqual({ ...expense, state: "needs_review" });

    // Without dates the filters have none.
    expect(oneTag([]).filters).toStrictEqual({ tags: [tripA], currency: "PLN" });
  });

  it("leaves out a leaf whose tag is missing", () => {
    const spread = build({
      tags: [tag(tripA, "wyjazd A")],
      leaves: [inCategory(tripA, 100n, gifts), inCategory(tripB, 900n, gifts)],
    });

    expect(rows(spread.tags)).toEqual([["tag", "wyjazd A", 100n, 10_000]]);
    expect(spread.tagsExpenseMinor).toBe(100n);
  });

  it("gives the sum of the tags, the total of each transaction once and the other currencies", () => {
    const data = {
      tags: [tag(tripA, "wyjazd A"), tag(tripB, "wyjazd B")],
      leaves: [inCategory(tripA, 500n, gifts), inCategory(tripB, 500n, gifts)],
      currencyTotals: [
        { currency: "EUR", expenseMinor: 7n },
        { currency: "PLN", expenseMinor: 500n },
      ],
    };

    expect(build(data)).toMatchObject({
      tagsExpenseMinor: 1000n,
      expenseMinor: 500n,
      otherCurrencies: ["EUR"],
    });
    expect(build({ currencyTotals: data.currencyTotals }, { currency: "USD" })).toEqual({
      tags: [],
      tagsExpenseMinor: 0n,
      expenseMinor: 0n,
      otherCurrencies: ["EUR", "PLN"],
    });
  });
});

describe("resolveSpreadPath", () => {
  const spread = build({
    tags: [tag(tripA, "wyjazd A"), tag(tripB, "wyjazd B")],
    leaves: [
      inCategory(tripA, 100n, home, food),
      inCategory(tripA, 50n, car, car, "Paliwo"),
      inCategory(tripB, 70n, gifts),
    ],
  });
  const names = (path: string[]) => resolveSpreadPath(spread, path).map((node) => node.name);

  it("gives the nodes from the tag down", () => {
    expect(names([])).toEqual([]);
    expect(names([tripA])).toEqual(["wyjazd A"]);
    expect(names([tripA, home.id, food.id])).toEqual(["wyjazd A", "Dom", "Jedzenie"]);
    expect(names([tripA, car.id, "label:paliwo"])).toEqual(["wyjazd A", "Samochód", "Paliwo"]);
  });

  it("stops at the first key that is not there", () => {
    expect(names([tripC, home.id])).toEqual([]);
    expect(names([tripA, gifts.id, food.id])).toEqual(["wyjazd A"]);
    expect(names([tripA, home.id, repairs.id])).toEqual(["wyjazd A", "Dom"]);
    // Nothing is below a leaf.
    expect(names([tripB, gifts.id, "direct"])).toEqual(["wyjazd B", "Prezenty"]);
  });
});
