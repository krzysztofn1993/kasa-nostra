// The shapes of the ring chart of the tags: a level of the tree of `spread.ts`
// is the inner ring, and what is below it the rings around.
//
// The size of a slice: the full circle is divided among the nodes of the first
// ring in proportion to their amounts, and the arc of a slice among its
// children the same way. A node at zero or below has no slice. So the slice of
// a tag is always in proportion to what was spent with it, and the slices of a
// ring never stick out of their parent.
//
// The parts of the circle are counted as fractions of `bigint` and become
// numbers only at the end, so no slice drifts from its parent. Coordinates are
// rounded to three decimals, so the server and the browser give the same text.
//
// Pure, and loaded by the browser.

import { type TagSpreadNode, toBps } from "./spread.ts";

/** The side of the square view box the paths are drawn in. */
export const SUNBURST_SIZE = 400;

const CENTRE = SUNBURST_SIZE / 2;

/** The outer edge of the last ring; the rest of the view box is for its outline. */
const OUTER_RADIUS = 196;

/** The hole by the number of drawn rings, as a part of the outer radius. */
const HOLES = { 1: 0.5, 2: 0.36, 3: 0.28 } as const;

/**
 * The narrowest arc, in the middle of its ring, that still has a line on both
 * sides: the two lines take about half of it on the smallest drawing.
 */
const THIN_ARC = 5;

/** How many rings a drawing has at most. */
export type SunburstRings = keyof typeof HOLES;

export type SunburstSlice = {
  node: TagSpreadNode;
  /** The keys from the first ring down to the node. */
  path: readonly string[];
  /** 0 for the inner ring. */
  ring: number;
  /** Where the slice starts and ends, as parts of the circle, clockwise from the top. */
  start: number;
  end: number;
  /** Its part of the whole circle, in basis points rounded half up. */
  circleBps: number;
  /** The outline of the shape, in the view box. */
  d: string;
  /** Too thin for a line that separates it from the slices next to it. */
  thin: boolean;
};

export type Sunburst = {
  /** Every slice, a parent before its children. */
  slices: SunburstSlice[];
  /** The number of drawn rings; 0 when there is nothing to draw. */
  rings: number;
  /** The radius of the hole, in the view box. */
  holeRadius: number;
};

/** A part of the circle as exact fractions of `whole`. */
type Arc = { from: bigint; size: bigint; whole: bigint };

const FULL_CIRCLE: Arc = { from: 0n, size: 1n, whole: 1n };

/** Enough digits that the rounding of a coordinate hides the last one. */
const FRACTION_SCALE = 10n ** 12n;

function toFraction(part: bigint, whole: bigint): number {
  return Number((part * FRACTION_SCALE) / whole) / Number(FRACTION_SCALE);
}

/** Up to three decimals, never "-0". */
function round(value: number): number {
  return Math.round(value * 1000) / 1000 || 0;
}

/** The point at `fraction` of a circle of `radius`, clockwise from the top. */
function point(radius: number, fraction: number): string {
  const angle = 2 * Math.PI * fraction;
  return `${round(CENTRE + radius * Math.sin(angle))} ${round(CENTRE - radius * Math.cos(angle))}`;
}

/**
 * An arc that goes on from the point at `from` to the one at `to`. One longer
 * than a half goes through its middle: the ends of an arc of almost the whole
 * circle can round to one point, and SVG draws nothing between equal points.
 */
function arcTo(radius: number, from: number, to: number): string {
  const sweep = to > from ? 1 : 0;
  const stops = Math.abs(to - from) > 0.5 ? [(from + to) / 2, to] : [to];
  return stops
    .map((stop) => `A${round(radius)} ${round(radius)} 0 0 ${sweep} ${point(radius, stop)}`)
    .join("");
}

/** A piece of the ring between two radii, or all of it as two circles of two halves. */
function slicePath(inner: number, outer: number, start: number, end: number, full: boolean) {
  const outside = `M${point(outer, start)}${arcTo(outer, start, end)}`;
  return full
    ? `${outside}ZM${point(inner, end)}${arcTo(inner, end, start)}Z`
    : `${outside}L${point(inner, end)}${arcTo(inner, end, start)}Z`;
}

function drawable(nodes: readonly TagSpreadNode[]): TagSpreadNode[] {
  return nodes.filter((node) => node.amountMinor > 0n);
}

/** How many levels have something to draw. */
function levelsOf(nodes: readonly TagSpreadNode[]): number {
  return drawable(nodes).reduce(
    (levels, node) => Math.max(levels, 1 + levelsOf(node.children)),
    0,
  );
}

/**
 * The chart of `nodes`, one level of the tree, with at most `maxRings` rings:
 * fewer when the tree has fewer levels. The slices go clockwise from the top
 * in the order of the tree, and a slice without children leaves the place
 * around it empty.
 */
export function sunburstSlices(
  nodes: readonly TagSpreadNode[],
  maxRings: SunburstRings,
): Sunburst {
  const rings = Math.min(maxRings, levelsOf(nodes));
  if (rings === 0) {
    return { slices: [], rings, holeRadius: 0 };
  }
  const holeRadius = OUTER_RADIUS * HOLES[rings as SunburstRings];
  const ringWidth = (OUTER_RADIUS - holeRadius) / rings;
  const slices: SunburstSlice[] = [];

  function addRing(level: readonly TagSpreadNode[], ring: number, parentPath: string[], arc: Arc) {
    const drawn = drawable(level);
    const total = drawn.reduce((sum, { amountMinor }) => sum + amountMinor, 0n);
    const whole = arc.whole * total;
    const inner = holeRadius + ring * ringWidth;
    const outer = inner + ringWidth;
    let from = arc.from * total;
    for (const node of drawn) {
      const size = arc.size * node.amountMinor;
      const start = toFraction(from, whole);
      const end = toFraction(from + size, whole);
      const path = [...parentPath, node.key];
      slices.push({
        node,
        path,
        ring,
        start,
        end,
        circleBps: toBps(size, whole),
        d: slicePath(inner, outer, start, end, size === whole),
        thin: 2 * Math.PI * ((inner + outer) / 2) * (end - start) < THIN_ARC,
      });
      if (ring + 1 < rings) {
        addRing(node.children, ring + 1, path, { from, size, whole });
      }
      from += size;
    }
  }

  addRing(nodes, 0, [], FULL_CIRCLE);
  return { slices, rings, holeRadius };
}
