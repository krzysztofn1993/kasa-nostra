"use client";

// How the money spent with each tag is spread over the categories: a ring
// chart, the chosen slice with its amounts and the link to its transactions,
// and a table (cards on a phone) of what the inner ring draws. At the start
// every tag; a slice or a row that unfolds zooms into it, and the middle of the
// chart or buttons lead back. The table does everything the chart does, for the
// keyboard and a screen reader, which the chart is hidden from.
//
// One path of keys of the tree (`spread.ts`) holds the zoom of all of them, and
// lives only in the page. It leads to the chosen node, which may be a leaf,
// chosen by a click in the chart; the shown node, whose children are the rings
// and the rows, is then its parent. A client component only for that path; it
// takes the data as props and reads nothing, so the kitchen sink can show it
// with made-up numbers.

import { ArrowLeft, ArrowLeftRight, ChevronRight, ChevronUp, Hash } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Amount } from "@/components/amount";
import { formatBps } from "@/components/month-overview/format-bps";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Term } from "@/components/ui/term";
import { tagSpreadTexts, UNLABELED_PART_LABEL } from "@/i18n/pl";
import { labelKey } from "@/lib/catalog/labels";
import { resolveSpreadPath, type TagSpread, type TagSpreadNode } from "@/lib/tags/spread";
import { tagSpreadHref } from "@/lib/tags/spread-params";
import type { TagSpreadSelection } from "@/lib/tags/spread-queries";
import { transactionsHref } from "@/lib/transactions/filters";
import { cn } from "@/lib/utils";

import { spreadNodeText } from "./spread-node-text";
import { TagChip } from "./tag-chip";
import { TagSunburst } from "./tag-sunburst";

/** The keys from a tag down to a node; empty for all tags. */
type SpreadPath = readonly string[];

/**
 * The name of a node as it is shown: the chip of a tag, or a text, which is a
 * term with its explanation where the app coined it. A node with such a name
 * never unfolds, so the term is never inside the button of a zoom.
 */
function NodeName({ node }: { node: TagSpreadNode }): ReactNode {
  switch (node.kind) {
    case "tag":
      return <TagChip tag={node} />;
    case "label":
      return labelKey(node.name) === labelKey(UNLABELED_PART_LABEL) ? (
        <Term term="noLabel">{node.name}</Term>
      ) : (
        node.name
      );
    case "direct":
      return <Term term="directInCategory">{spreadNodeText(node)}</Term>;
    case "uncategorized":
      return <Term term="tagSpreadUncategorized">{spreadNodeText(node)}</Term>;
    case "remainder":
      return <Term term="tagSpreadRemainder">{spreadNodeText(node)}</Term>;
    default:
      return node.name;
  }
}

/** A name with its amount or share in the details or on a card. */
function Figure({ name, children }: { name: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm font-normal text-muted-foreground">{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** What was spent, in the text colour whatever its sign, as in the reports. */
function Expense({ amountMinor, currency }: { amountMinor: bigint; currency: string }) {
  return <Amount amountMinor={amountMinor} currency={currency} className="text-foreground" />;
}

function Share({ node }: { node: TagSpreadNode }) {
  return node.shareBps === null ? (
    <span className="text-muted-foreground">{tagSpreadTexts.noShare}</span>
  ) : (
    <span className="kn-number">{formatBps(node.shareBps)}</span>
  );
}

const expenseName = <Term term="tagSpreadExpense">{tagSpreadTexts.expense}</Term>;
const shareName = <Term term="tagSpreadShare">{tagSpreadTexts.share}</Term>;

/** How the list of a node below a tag differs from its amount. */
function listNote(node: TagSpreadNode): string {
  switch (node.kind) {
    case "direct":
      return tagSpreadTexts.directList;
    case "remainder":
      return tagSpreadTexts.remainderList;
    default:
      return tagSpreadTexts.wholeTransactions;
  }
}

/** The amounts of the chosen node, or of all tags with `node` null, and the link to its list. */
function Details({
  spread,
  node,
  currency,
}: {
  spread: TagSpread;
  node: TagSpreadNode | null;
  currency: string;
}) {
  const overlapping = node === null && spread.tagsExpenseMinor !== spread.expenseMinor;
  return (
    <>
      <dl className="flex flex-wrap gap-x-8 gap-y-3 text-base font-semibold">
        <Figure name={expenseName}>
          <Expense amountMinor={node?.amountMinor ?? spread.expenseMinor} currency={currency} />
        </Figure>
        {node?.kind === "tag" && (
          <>
            <Figure name={tagSpreadTexts.inflow}>
              <Amount amountMinor={node.inflowMinor} currency={currency} />
            </Figure>
            <Figure name={tagSpreadTexts.net}>
              <Amount amountMinor={node.netMinor} currency={currency} />
            </Figure>
          </>
        )}
      </dl>
      {overlapping && (
        <p className="text-muted-foreground">
          {tagSpreadTexts.overlap.beforeTags}
          <Expense amountMinor={spread.tagsExpenseMinor} currency={currency} />
          {tagSpreadTexts.overlap.beforeSpent}
          <Expense amountMinor={spread.expenseMinor} currency={currency} />
          {tagSpreadTexts.overlap.after}
        </p>
      )}
      {node !== null && (
        <div className="flex flex-col items-start gap-3">
          {node.kind !== "tag" && <p className="text-muted-foreground">{listNote(node)}</p>}
          <Button asChild variant="outline" className="w-full sm:w-auto">
            <Link href={transactionsHref(node.filters)}>
              <ArrowLeftRight aria-hidden="true" data-icon="inline-start" />
              {tagSpreadTexts.showTransactions}
            </Link>
          </Button>
        </div>
      )}
    </>
  );
}

/** The name of a row, the button of its zoom when it unfolds. */
function RowName({ node, onZoom }: { node: TagSpreadNode; onZoom: () => void }) {
  if (node.children.length === 0) {
    return (
      <span className="kn-label kn-label-words flex min-h-11 items-center md:min-h-10">
        <span className="min-w-0">
          <NodeName node={node} />
        </span>
      </span>
    );
  }
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={tagSpreadTexts.zoomIn(spreadNodeText(node))}
      onClick={onZoom}
      // Past its padding and border, so its text stands where a name without a zoom does.
      className="-ml-2.25 h-auto min-h-11 max-w-full shrink justify-start px-2 py-1 text-left whitespace-normal md:h-auto md:min-h-10"
    >
      <span className="kn-label kn-label-words">
        <NodeName node={node} />
      </span>
      <ChevronRight aria-hidden="true" data-icon="inline-end" />
    </Button>
  );
}

/** The list of the transactions of a row, named after it for a screen reader. */
function RowLink({ node }: { node: TagSpreadNode }) {
  return (
    <Link
      href={transactionsHref(node.filters)}
      aria-label={tagSpreadTexts.showTransactionsOf(spreadNodeText(node))}
      className="inline-flex min-h-11 w-fit items-center whitespace-nowrap underline underline-offset-4 hover:text-primary md:min-h-10"
    >
      {tagSpreadTexts.showTransactions}
    </Link>
  );
}

/** Whether the chart has anything to draw of these nodes. */
function hasSlices(nodes: readonly TagSpreadNode[]): boolean {
  return nodes.some((node) => node.amountMinor > 0n);
}

/** The row of the chosen slice, outlined as the slice is: the fill alone is hard to see. */
const chosenRowClassName = "bg-muted outline -outline-offset-1 outline-foreground";

type RowsProps = {
  /** The nodes of one level of one node, at least one. */
  rows: readonly TagSpreadNode[];
  /** The path of what the rows are parts of. */
  parentPath: SpreadPath;
  /** The key of the row the chart has chosen, a leaf; null without one. */
  chosenKey: string | null;
  currency: string;
  /** The ID of the text that names what the rows are parts of. */
  headingId: string;
  onZoom: (path: SpreadPath) => void;
};

/** What the first column of a level holds: tags, categories, or the labels of a category. */
function nameColumn(rows: readonly TagSpreadNode[]): string {
  if (rows.some((node) => node.kind === "tag")) {
    return tagSpreadTexts.tagColumn;
  }
  return rows.some((node) => node.kind === "label")
    ? tagSpreadTexts.labelColumn
    : tagSpreadTexts.categoryColumn;
}

function SpreadTable({
  rows,
  parentPath,
  chosenKey,
  currency,
  headingId,
  onZoom,
}: RowsProps) {
  const ofTags = parentPath.length === 0;
  return (
    <Table aria-labelledby={headingId} className="hidden md:table">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead scope="col">{nameColumn(rows)}</TableHead>
          <TableHead scope="col" className="text-right">
            {expenseName}
          </TableHead>
          <TableHead scope="col" className="text-right">
            {shareName}
          </TableHead>
          {ofTags && (
            <>
              <TableHead scope="col" className="text-right">
                {tagSpreadTexts.inflow}
              </TableHead>
              <TableHead scope="col" className="text-right">
                {tagSpreadTexts.net}
              </TableHead>
            </>
          )}
          <TableHead scope="col">
            <span className="sr-only">{tagSpreadTexts.linkColumn}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((node) => {
          const path = [...parentPath, node.key];
          const chosen = node.key === chosenKey;
          return (
            <TableRow
              key={path.join("/")}
              aria-current={chosen ? "true" : undefined}
              className={chosen ? chosenRowClassName : undefined}
            >
              <TableHead scope="row" className="min-w-44 py-1 whitespace-normal text-foreground">
                <RowName node={node} onZoom={() => onZoom(path)} />
              </TableHead>
              <TableCell className="py-1 text-right">
                <Expense amountMinor={node.amountMinor} currency={currency} />
              </TableCell>
              <TableCell className="py-1 text-right">
                <Share node={node} />
              </TableCell>
              {node.kind === "tag" && (
                <>
                  <TableCell className="py-1 text-right">
                    <Amount amountMinor={node.inflowMinor} currency={currency} />
                  </TableCell>
                  <TableCell className="py-1 text-right">
                    <Amount amountMinor={node.netMinor} currency={currency} />
                  </TableCell>
                </>
              )}
              <TableCell className="py-1 text-right">
                <RowLink node={node} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function SpreadCards({
  rows,
  parentPath,
  chosenKey,
  currency,
  headingId,
  onZoom,
}: RowsProps) {
  return (
    <ul aria-labelledby={headingId} className="divide-y md:hidden">
      {rows.map((node) => {
        const path = [...parentPath, node.key];
        const chosen = node.key === chosenKey;
        return (
          <li
            key={path.join("/")}
            aria-current={chosen ? "true" : undefined}
            className={cn("flex flex-col gap-1 px-4 py-3", chosen && chosenRowClassName)}
          >
            <div className="flex font-medium">
              <RowName node={node} onZoom={() => onZoom(path)} />
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <Figure name={expenseName}>
                <Expense amountMinor={node.amountMinor} currency={currency} />
              </Figure>
              <Figure name={shareName}>
                <Share node={node} />
              </Figure>
              {node.kind === "tag" && (
                <>
                  <Figure name={tagSpreadTexts.inflow}>
                    <Amount amountMinor={node.inflowMinor} currency={currency} />
                  </Figure>
                  <Figure name={tagSpreadTexts.net}>
                    <Amount amountMinor={node.netMinor} currency={currency} />
                  </Figure>
                </>
              )}
            </dl>
            <RowLink node={node} />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * What the rows leave to explain: amounts without a slice next to ones that
 * have it, and links to a wider list, unless the details of the chosen node say it.
 */
function RowNotes({
  rows,
  chosen,
}: {
  rows: readonly TagSpreadNode[];
  chosen: TagSpreadNode | null;
}) {
  const widerListOf = (kind: "direct" | "remainder") => {
    const row = rows.find((node) => node.kind === kind);
    return row !== undefined && chosen?.kind !== kind ? listNote(row) : null;
  };
  const notes = [
    hasSlices(rows) && rows.some((node) => node.amountMinor <= 0n) ? tagSpreadTexts.noSlice : null,
    widerListOf("direct"),
    widerListOf("remainder"),
  ].filter((note) => note !== null);
  return notes.map((note) => (
    <p key={note} className="text-sm text-muted-foreground">
      {note}
    </p>
  ));
}

/** No tagged transaction in the selection, with links to the currencies that have tagged expenses. */
function EmptySpread({ spread, selection }: { spread: TagSpread; selection: TagSpreadSelection }) {
  const { currency, from, to } = selection;
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Hash aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{tagSpreadTexts.emptyTitle}</EmptyTitle>
        <EmptyDescription>
          {tagSpreadTexts.emptyDescription(currency, from !== undefined || to !== undefined)}
        </EmptyDescription>
      </EmptyHeader>
      {spread.otherCurrencies.length > 0 && (
        <EmptyContent>
          <p className="text-muted-foreground">{tagSpreadTexts.otherCurrencies}</p>
          <div className="flex flex-wrap justify-center gap-3">
            {spread.otherCurrencies.map((other) => (
              <Button key={other} asChild variant="outline">
                <Link href={tagSpreadHref({ from, to, currency: other })}>
                  {tagSpreadTexts.showCurrency(other)}
                </Link>
              </Button>
            ))}
          </div>
        </EmptyContent>
      )}
    </Empty>
  );
}

export type TagSpreadViewProps = {
  spread: TagSpread;
  selection: TagSpreadSelection;
  /** The choice to start with; for the kitchen sink. */
  defaultPath?: SpreadPath;
};

/** Key it by the selection, so another selection starts without a zoom. */
export function TagSpreadView({ spread, selection, defaultPath = [] }: TagSpreadViewProps) {
  const { currency } = selection;
  // Unique in the document by its prefix too, as Next keeps a page left by
  // client navigation hidden in it, where `useId` may repeat.
  const id = `tag-spread${useId()}`;
  const titleId = `${id}-title`;
  const headingId = `${id}-heading`;
  const rowsNameId = `${id}-rows`;
  const heading = useRef<HTMLHeadingElement>(null);
  const [path, setPath] = useState<SpreadPath>(defaultPath);

  // After a write the page may come back with the same path and other data: the
  // path falls back to its deepest part that is still there.
  const found = resolveSpreadPath(spread, path);
  const foundPath = found.map((node) => node.key);
  const chosen = found.at(-1) ?? null;
  const parent = found.at(-2) ?? null;
  // A leaf has nothing below it to show, so what is shown stays at its parent.
  const leafChosen = chosen !== null && chosen.children.length === 0;
  const shown = leafChosen ? parent : chosen;
  const shownPath = leafChosen ? foundPath.slice(0, -1) : foundPath;
  const rows = shown === null ? spread.tags : shown.children;
  // From a leaf this only clears the choice.
  const upPath = foundPath.slice(0, -1);

  // The button that was pressed goes away with the zoom, so the focus moves to
  // the heading of the chosen node. A click in the chart moves no focus.
  function zoomTo(next: SpreadPath) {
    flushSync(() => setPath(next));
    heading.current?.focus();
  }

  const rowsProps: RowsProps = {
    rows,
    parentPath: shownPath,
    chosenKey: leafChosen ? chosen.key : null,
    currency,
    headingId: leafChosen ? rowsNameId : headingId,
    onZoom: zoomTo,
  };

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="font-heading text-lg font-medium">
        <Term term="tagSpread">{tagSpreadTexts.title}</Term>
      </h2>
      {rows.length === 0 ? (
        <EmptySpread spread={spread} selection={selection} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-7">
            <Card className="justify-center lg:col-span-4">
              <CardContent className="flex flex-col gap-4">
                {hasSlices(rows) ? (
                  <>
                    <TagSunburst
                      // Another choice starts without a pointed slice.
                      key={foundPath.join("/")}
                      spread={spread}
                      nodes={rows}
                      shownPath={shownPath}
                      chosen={chosen === null ? null : { node: chosen, path: foundPath }}
                      currency={currency}
                      onChoose={setPath}
                      onUp={chosen === null ? undefined : () => setPath(upPath)}
                    />
                    <p className="text-center text-muted-foreground">{tagSpreadTexts.thinSlices}</p>
                  </>
                ) : (
                  <p className="text-center text-muted-foreground">{tagSpreadTexts.nothingToDraw}</p>
                )}
              </CardContent>
            </Card>
            <Card className="lg:col-span-3">
              <CardContent className="flex flex-col gap-4">
                {chosen !== null && (
                  <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                    <Button type="button" variant="outline" onClick={() => zoomTo([])}>
                      <ArrowLeft aria-hidden="true" data-icon="inline-start" />
                      {tagSpreadTexts.backToAll}
                    </Button>
                    {parent !== null && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => zoomTo(upPath)}
                        className="h-auto min-h-11 max-w-full shrink py-1 whitespace-normal md:h-auto md:min-h-10"
                      >
                        <ChevronUp aria-hidden="true" data-icon="inline-start" />
                        <span className="kn-label">
                          {tagSpreadTexts.levelUp(spreadNodeText(parent))}
                        </span>
                      </Button>
                    )}
                  </div>
                )}
                <h3
                  id={headingId}
                  ref={heading}
                  tabIndex={-1}
                  className={cn(
                    "kn-label w-fit max-w-full rounded-sm text-lg font-medium",
                    // The chip of a tag keeps the type it has everywhere else.
                    chosen?.kind !== "tag" && "font-heading",
                  )}
                >
                  {chosen === null ? tagSpreadTexts.allTags : <NodeName node={chosen} />}
                </h3>
                <Details spread={spread} node={chosen} currency={currency} />
              </CardContent>
            </Card>
          </div>
          <Card className="gap-0 py-0">
            {/* The heading names the chosen leaf, and the rows are parts of its parent. */}
            {leafChosen && (
              <span id={rowsNameId} hidden>
                {parent === null ? tagSpreadTexts.allTags : spreadNodeText(parent)}
              </span>
            )}
            <SpreadTable {...rowsProps} />
            <SpreadCards {...rowsProps} />
          </Card>
          <RowNotes rows={rows} chosen={chosen} />
        </>
      )}
    </section>
  );
}

/** The shape of the tab while it loads: the form, the ring, the chosen slice, then rows or cards. */
export function TagSpreadSkeleton() {
  return (
    <div aria-busy="true" aria-label={tagSpreadTexts.loading} className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
        <Skeleton className="h-18 sm:w-40 md:h-17" />
        <Skeleton className="h-18 sm:w-40 md:h-17" />
        <Skeleton className="col-span-2 h-18 sm:w-28 md:h-17" />
        <Skeleton className="col-span-2 h-11 sm:w-20 md:h-10" />
      </div>
      <div className="flex flex-col gap-4">
        <Skeleton className="h-7 w-64" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-7">
          <Card className="lg:col-span-4">
            <CardContent className="flex flex-col items-center gap-4">
              <div className="relative aspect-square w-full max-w-md">
                <Skeleton className="size-full rounded-full" />
                <div className="absolute inset-0 m-auto size-9/25 rounded-full bg-card md:size-7/25" />
              </div>
              <Skeleton className="h-5 w-64" />
            </CardContent>
          </Card>
          <Card className="lg:col-span-3">
            <CardContent className="flex flex-col gap-4">
              <Skeleton className="h-7 w-40" />
              <Skeleton className="h-11 w-32" />
            </CardContent>
          </Card>
        </div>
        <Card className="gap-0 py-0">
          <div className="hidden flex-col divide-y md:flex">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="flex items-center gap-4 px-3 py-3">
                <Skeleton className="h-6 w-32" />
                <Skeleton className="h-5 flex-1" />
                <Skeleton className="h-5 w-28" />
              </div>
            ))}
          </div>
          <div className="flex flex-col divide-y md:hidden">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="flex flex-col gap-3 px-4 py-4">
                <Skeleton className="h-6 w-28" />
                <Skeleton className="h-11 w-full" />
                <Skeleton className="h-5 w-32" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
