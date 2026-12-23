import { describe, expect, it } from "vitest";

import type { TagSpreadNode } from "@/lib/tags/spread";
import { sunburstSlices, type SunburstSlice } from "@/lib/tags/sunburst";

/** A node with what the drawing reads; the kind and the rest do not matter here. */
function node(key: string, amountMinor: bigint, children: TagSpreadNode[] = []): TagSpreadNode {
  return { key, kind: "root", name: key, amountMinor, shareBps: null, filters: {}, children };
}

function sliceOf(slices: readonly SunburstSlice[], ...path: string[]): SunburstSlice {
  const found = slices.find((slice) => slice.path.join("/") === path.join("/"));
  if (found === undefined) {
    throw new Error(`No slice ${path.join("/")}`);
  }
  return found;
}

const paths = (slices: readonly SunburstSlice[]) => slices.map(({ path }) => path.join("/"));

/** 1000 in two tags; the first is 800, with 400 in a category that has two places. */
const tree = [
  node("a", 80_000n, [
    node("a1", 40_000n, [node("x", 30_000n), node("y", 10_000n)]),
    node("a2", 25_000n),
    node("a3", 15_000n),
  ]),
  node("b", 20_000n, [node("b1", 20_000n)]),
];

describe("sunburstSlices", () => {
  it("draws each ring in the order of the tree, a parent before its children", () => {
    const { slices, rings } = sunburstSlices(tree, 3);

    expect(rings).toBe(3);
    expect(paths(slices)).toEqual(["a", "a/a1", "a/a1/x", "a/a1/y", "a/a2", "a/a3", "b", "b/b1"]);
    expect(slices.map(({ ring }) => ring)).toEqual([0, 1, 2, 2, 1, 1, 0, 1]);
    expect(sliceOf(slices, "a")).toMatchObject({ start: 0, end: 0.8 });
    expect(sliceOf(slices, "b")).toMatchObject({ start: 0.8, end: 1 });
  });

  it("makes the slices of a ring add up to their parent, end to end", () => {
    // Thirds and sevenths, which no number holds exactly.
    const uneven = [
      node("a", 700n, [1n, 2n, 4n].map((n) => node(`a${n}`, n * 100n))),
      node("b", 700n, [1n, 1n, 1n].map((n, index) => node(`b${index}`, n * 233n))),
      node("c", 700n),
    ];
    const { slices } = sunburstSlices(uneven, 3);

    const first = slices.filter(({ ring }) => ring === 0);
    expect(first[0].start).toBe(0);
    expect(first[1].start).toBe(first[0].end);
    expect(first[2].start).toBe(first[1].end);
    expect(first[2].end).toBe(1);
    for (const parent of first.slice(0, 2)) {
      const children = slices.filter(({ path, ring }) => ring === 1 && path[0] === parent.path[0]);
      expect(children).toHaveLength(3);
      expect(children[0].start).toBe(parent.start);
      expect(children[1].start).toBe(children[0].end);
      expect(children[2].start).toBe(children[1].end);
      expect(children[2].end).toBe(parent.end);
    }
  });

  it("gives an outer slice its part of the whole circle, not of its parent", () => {
    const { slices } = sunburstSlices(tree, 3);

    expect(sliceOf(slices, "a").circleBps).toBe(8000);
    // 400 of a tag of 800, out of 1000.
    expect(sliceOf(slices, "a", "a1").circleBps).toBe(4000);
    expect(sliceOf(slices, "a", "a1", "x").circleBps).toBe(3000);
    expect(sliceOf(slices, "b", "b1").circleBps).toBe(2000);
  });

  it("rounds the part of the circle once, half up, beyond the safe integer range too", () => {
    const thirds = [1n, 1n, 1n].map((n, index) => node(`t${index}`, n, [node("all", n)]));
    expect(sunburstSlices(thirds, 3).slices.map(({ circleBps }) => circleBps)).toEqual(
      Array.from({ length: 6 }, () => 3333),
    );
    // Half of a sixth is 8.33%; half of a sixth already rounded to 16.67% would be 8.34%.
    const nested = [
      node("b", 5n * 10n ** 30n),
      node("a", 10n ** 30n, [node("a1", 1n), node("a2", 1n)]),
    ];
    expect(sliceOf(sunburstSlices(nested, 3).slices, "a", "a1").circleBps).toBe(833);
    // 0.5 basis points, then one just under it.
    const small = (rest: bigint) =>
      sliceOf(sunburstSlices([node("a", rest), node("b", 1n)], 1).slices, "b").circleBps;
    expect(small(19_999n)).toBe(1);
    expect(small(20_000n)).toBe(0);
  });

  it("draws a lone slice as a full ring of two circles, each of two halves", () => {
    const { slices, holeRadius } = sunburstSlices([node("a", 5n)], 3);

    expect(holeRadius).toBe(98);
    expect(slices).toHaveLength(1);
    expect(slices[0]).toMatchObject({ start: 0, end: 1, circleBps: 10_000, thin: false });
    expect(slices[0].d).toBe(
      "M200 4A196 196 0 0 1 200 396A196 196 0 0 1 200 4Z" +
        "M200 102A98 98 0 0 0 200 298A98 98 0 0 0 200 102Z",
    );
  });

  it("draws a slice next to one too small to see, whose ends round to one point", () => {
    const { slices } = sunburstSlices([node("a", 10n ** 12n), node("b", 1n)], 1);

    // Through the middle of the arc: an arc between equal points would not be drawn.
    expect(sliceOf(slices, "a").d).toBe(
      "M200 4A196 196 0 0 1 200 396A196 196 0 0 1 200 4L200 102" +
        "A98 98 0 0 0 200 298A98 98 0 0 0 200 102Z",
    );
    expect(sliceOf(slices, "b").thin).toBe(true);
  });

  it("draws a quarter from the top, clockwise", () => {
    const { slices } = sunburstSlices([node("a", 1n), node("b", 3n)], 1);

    expect(sliceOf(slices, "a").d).toBe("M200 4A196 196 0 0 1 396 200L298 200A98 98 0 0 0 200 102Z");
  });

  it("leaves out a child at zero or below, and gives its place to the others", () => {
    const { slices } = sunburstSlices(
      [
        node("a", 80n, [node("a1", 100n), node("a2", 0n), node("a3", -20n)]),
        node("b", 0n, [node("b1", 30n), node("b2", -30n)]),
      ],
      3,
    );

    expect(paths(slices)).toEqual(["a", "a/a1"]);
    // Larger than its parent, but no wider.
    expect(sliceOf(slices, "a", "a1")).toMatchObject({ start: 0, end: 1, circleBps: 10_000 });
  });

  it("draws nothing without an amount above zero", () => {
    expect(sunburstSlices([], 3)).toMatchObject({ slices: [], rings: 0 });
    expect(sunburstSlices([node("a", 0n), node("b", -5n)], 2)).toMatchObject({
      slices: [],
      rings: 0,
    });
  });

  it("leaves the place around a slice without children empty", () => {
    const { slices } = sunburstSlices(tree, 3);

    const outer = slices.filter(({ ring }) => ring === 2);
    expect(paths(outer)).toEqual(["a/a1/x", "a/a1/y"]);
    expect(outer.at(-1)?.end).toBe(sliceOf(slices, "a", "a1").end);
  });

  it("draws at most the asked number of rings and no more than there are levels", () => {
    const shape = (nodes: TagSpreadNode[], rings: 1 | 2 | 3) => {
      const { slices, rings: drawn, holeRadius } = sunburstSlices(nodes, rings);
      return [drawn, slices.length, Math.round((holeRadius / 196) * 100)];
    };

    expect(shape(tree, 3)).toEqual([3, 8, 28]);
    expect(shape(tree, 2)).toEqual([2, 6, 36]);
    expect(shape(tree, 1)).toEqual([1, 2, 50]);
    expect(shape(tree[1].children, 3)).toEqual([1, 1, 50]);
    expect(shape([tree[1]], 3)).toEqual([2, 2, 36]);
  });

  it("marks only the slices too thin for a line", () => {
    const { slices } = sunburstSlices([node("a", 990n), node("b", 9n), node("c", 1n)], 1);

    // The middle of the only ring is 147 from the centre: 5 of its 924 are 0.54%.
    expect(slices.map(({ path, thin }) => [path[0], thin])).toEqual([
      ["a", false],
      ["b", false],
      ["c", true],
    ]);
  });

  it("writes no NaN, no negative zero and at most three decimals", () => {
    const many = Array.from({ length: 97 }, (_, index) =>
      node(`n${index}`, BigInt(index * index + 1), [node("u", 7n, [node("v", 1n), node("w", 2n)])]),
    );
    for (const nodes of [tree, many, [node("a", 1n)], [node("a", 1n), node("b", 1n)]]) {
      for (const rings of [1, 2, 3] as const) {
        for (const { d } of sunburstSlices(nodes, rings).slices) {
          for (const number of d.split(/[MALZ ]+/).filter((text) => text !== "")) {
            expect(number).toMatch(/^\d+(\.\d{1,3})?$/);
          }
        }
      }
    }
  });
});
