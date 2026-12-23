"use client";

// The ring chart of the spread of the tags: the slices of `sunburst.ts` in the
// colours of their tags, with the pointed slice, or else the chosen one, named
// in the middle. A click on a slice chooses it, whatever its ring, and one in
// the middle goes one level up; what a choice does is up to the view
// (`tag-spread.tsx`).
//
// It is drawn twice, with two rings for a phone and with three from `md`, and
// CSS shows one. Everything it does is in the table too, so all of it is
// hidden from a screen reader and has no tab stop.
//
// Only a mouse points at a slice: a tap often sends no leave, so the tapped
// slice would stay in the middle.

import { useMemo, useState } from "react";

import { Amount } from "@/components/amount";
import { formatBps } from "@/components/month-overview/format-bps";
import { tagSpreadTexts } from "@/i18n/pl";
import type { TagColor } from "@/lib/tags/colors";
import type { TagSpread, TagSpreadNode } from "@/lib/tags/spread";
import {
  SUNBURST_SIZE,
  type SunburstRings,
  type SunburstSlice,
  sunburstSlices,
} from "@/lib/tags/sunburst";
import { cn } from "@/lib/utils";

import { spreadNodeText } from "./spread-node-text";

/**
 * The fill of a tag and of what is below it, whole class names, so Tailwind
 * finds them. A weaker tint would not stand out from the card. The stroke of
 * the same colour is for a slice too thin for a separating line: it keeps a
 * sliver visible.
 */
const sliceColorClasses: Record<TagColor, { tag: string; below: string }> = {
  tag_1: {
    tag: "fill-tag-1 stroke-tag-1",
    below: "fill-tag-1/80 stroke-tag-1/80",
  },
  tag_2: {
    tag: "fill-tag-2 stroke-tag-2",
    below: "fill-tag-2/80 stroke-tag-2/80",
  },
  tag_3: {
    tag: "fill-tag-3 stroke-tag-3",
    below: "fill-tag-3/80 stroke-tag-3/80",
  },
  tag_4: {
    tag: "fill-tag-4 stroke-tag-4",
    below: "fill-tag-4/80 stroke-tag-4/80",
  },
  tag_5: {
    tag: "fill-tag-5 stroke-tag-5",
    below: "fill-tag-5/80 stroke-tag-5/80",
  },
  tag_6: {
    tag: "fill-tag-6 stroke-tag-6",
    below: "fill-tag-6/80 stroke-tag-6/80",
  },
  tag_7: {
    tag: "fill-tag-7 stroke-tag-7",
    below: "fill-tag-7/80 stroke-tag-7/80",
  },
  tag_8: {
    tag: "fill-tag-8 stroke-tag-8",
    below: "fill-tag-8/80 stroke-tag-8/80",
  },
  tag_9: {
    tag: "fill-tag-9 stroke-tag-9",
    below: "fill-tag-9/80 stroke-tag-9/80",
  },
  tag_10: {
    tag: "fill-tag-10 stroke-tag-10",
    below: "fill-tag-10/80 stroke-tag-10/80",
  },
  tag_11: {
    tag: "fill-tag-11 stroke-tag-11",
    below: "fill-tag-11/80 stroke-tag-11/80",
  },
  tag_12: {
    tag: "fill-tag-12 stroke-tag-12",
    below: "fill-tag-12/80 stroke-tag-12/80",
  },
  tag_13: {
    tag: "fill-tag-13 stroke-tag-13",
    below: "fill-tag-13/80 stroke-tag-13/80",
  },
  tag_14: {
    tag: "fill-tag-14 stroke-tag-14",
    below: "fill-tag-14/80 stroke-tag-14/80",
  },
  tag_15: {
    tag: "fill-tag-15 stroke-tag-15",
    below: "fill-tag-15/80 stroke-tag-15/80",
  },
  tag_16: {
    tag: "fill-tag-16 stroke-tag-16",
    below: "fill-tag-16/80 stroke-tag-16/80",
  },
};

/** The text in the middle, by the number of drawn rings: narrower than the hole. */
const middleClasses: Record<number, string> = {
  1: "w-2/5 text-sm",
  2: "w-3/10 text-xs",
  3: "w-6/25 text-xs",
};

/** A path of keys as one text, to compare and to mark a slice with. */
function pathText(path: readonly string[]): string {
  return path.join("/");
}

export type TagSunburstProps = {
  spread: TagSpread;
  /** The nodes of the inner ring, at least one of them above zero. */
  nodes: readonly TagSpreadNode[];
  /** The path of what the whole circle is; empty for all tags. */
  shownPath: readonly string[];
  /** The chosen node with its path: the whole circle or a slice of it; null for all tags. */
  chosen: { node: TagSpreadNode; path: readonly string[] } | null;
  currency: string;
  onChoose: (path: readonly string[]) => void;
  /** One level up; absent at the start. */
  onUp?: () => void;
};

/** Key it by the path of the chosen node, so no pointed slice is left after a choice. */
export function TagSunburst(props: TagSunburstProps) {
  return (
    <div aria-hidden="true" className="mx-auto w-full max-w-md">
      <Drawing {...props} maxRings={2} className="md:hidden" />
      <Drawing {...props} maxRings={3} className="hidden md:block" />
    </div>
  );
}

function Drawing({
  spread,
  nodes,
  shownPath,
  chosen,
  currency,
  onChoose,
  onUp,
  maxRings,
  className,
}: TagSunburstProps & { maxRings: SunburstRings; className: string }) {
  const { slices, rings, holeRadius } = useMemo(
    () => sunburstSlices(nodes, maxRings),
    [nodes, maxRings],
  );
  // The outer rings first: a browser can take a press on the line through the
  // centre as one on a whole ring around it, so the inner slice has to be above.
  // In a ring the thin slices come last, over the lines of the wide ones.
  const drawingOrder = useMemo(
    () => [...slices].sort((a, b) => b.ring - a.ring || Number(a.thin) - Number(b.thin)),
    [slices],
  );
  const [pointedPath, setPointedPath] = useState<string | null>(null);

  const fullPath = (slice: SunburstSlice) => [...shownPath, ...slice.path];
  const sliceAt = (path: string | null) =>
    slices.find((slice) => pathText(fullPath(slice)) === path);
  const pointed = sliceAt(pointedPath);
  const chosenSlice = sliceAt(chosen === null ? null : pathText(chosen.path));

  const colors = new Map<string, TagColor>(spread.tags.map(({ key, color }) => [key, color]));
  function colorClass(slice: SunburstSlice): string | undefined {
    const color = colors.get(fullPath(slice)[0]);
    return color && sliceColorClasses[color][slice.node.kind === "tag" ? "tag" : "below"];
  }

  const named = pointed ?? chosenSlice;
  const namedNode = named?.node ?? chosen?.node;
  return (
    <div data-slot="sunburst" className={cn("relative aspect-square", className)}>
      <svg viewBox={`0 0 ${SUNBURST_SIZE} ${SUNBURST_SIZE}`} className="size-full">
        {drawingOrder.map((slice) => {
          const path = fullPath(slice);
          return (
            <path
              key={pathText(path)}
              data-slice={pathText(path)}
              d={slice.d}
              vectorEffect="non-scaling-stroke"
              onClick={() => onChoose(path)}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setPointedPath(pathText(path));
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") setPointedPath(null);
              }}
              className={cn(
                "cursor-pointer",
                colorClass(slice),
                slice.thin ? "stroke-1" : "stroke-card stroke-2",
              )}
            />
          );
        })}
        {/* Over the slices, whose rings can take a press in the very middle of
            their hole; a little smaller than it, to keep the line around it. */}
        <circle
          cx={SUNBURST_SIZE / 2}
          cy={SUNBURST_SIZE / 2}
          r={holeRadius - 2}
          onClick={onUp}
          className={cn("fill-transparent", onUp && "cursor-pointer hover:fill-muted")}
        />
        {/* Last, so nothing covers it. */}
        {[chosenSlice, pointed].map(
          (slice, index) =>
            slice !== undefined && (
              <path
                key={index}
                data-slot="sunburst-outline"
                d={slice.d}
                vectorEffect="non-scaling-stroke"
                className="pointer-events-none fill-none stroke-foreground stroke-2"
              />
            ),
        )}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div
          data-slot="sunburst-middle"
          className={cn("flex flex-col items-center text-center", middleClasses[rings])}
        >
          <span className="kn-label line-clamp-2 font-medium">
            {namedNode === undefined ? tagSpreadTexts.allTags : spreadNodeText(namedNode)}
          </span>
          <Amount
            amountMinor={namedNode === undefined ? spread.expenseMinor : namedNode.amountMinor}
            currency={currency}
            className="font-semibold text-foreground"
          />
          {/* What is itself the whole circle has no share of it. */}
          {named !== undefined && (
            <span className="kn-number text-muted-foreground">{formatBps(named.circleBps)}</span>
          )}
        </div>
      </div>
    </div>
  );
}
