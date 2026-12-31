// The link of a value of a row of the transaction list: a date, an account or
// a category, which filters the list by it at once and lands on the list at
// its anchor, keeping the other filters (`listValueHref`). The tags of a row
// are links of their own (`TagChip` with an address built the same way). A
// server component without handlers, so a click works without JavaScript and
// "open in a new tab" works too. At rest a link looks like the text around
// it: the underline comes with hover and keyboard focus, like the description.
// In the table a link takes `kn-term-neighbour`, above the press areas of the
// terms next to it; on the cards of a phone the list raises the links above
// the link that covers the card and grows their press areas into the free
// room around their text, the area drawn below the text of the group so a
// wrapped name keeps its presses (`transaction-list.tsx`).

import type { ReactNode } from "react";
import Link from "next/link";

import { listValueLinkTexts, splitCategoryText } from "@/i18n/pl";
import { cn } from "@/lib/utils";
import {
  listValueHref,
  type ListValue,
  type TransactionFilters,
} from "@/lib/transactions/filters";
import type { ListPartCategory } from "@/lib/transactions/queries";

/** The accessible name of the link of a value: what a click filters by, holding the visible text. */
function valueLinkName(value: ListValue, name: string): string {
  switch (value.kind) {
    case "date":
      return listValueLinkTexts.date(name);
    case "account":
      return listValueLinkTexts.account(name);
    case "category":
      return listValueLinkTexts.category(name);
    case "tag":
      return listValueLinkTexts.tag(name);
  }
}

/**
 * A value of a row as a link that filters the list by it. `name` is the
 * visible text of the value; the accessible name contains it.
 */
export function ValueLink({
  filters,
  value,
  name,
  children,
  className,
}: {
  filters: TransactionFilters;
  value: ListValue;
  /** The visible text of the value; the accessible name contains it. */
  name: string;
  children: ReactNode;
  /** Extra classes, e.g. the press area of a card. */
  className?: string;
}) {
  return (
    <Link
      href={listValueHref(filters, value)}
      aria-label={valueLinkName(value, name)}
      className={cn(
        "underline-offset-4 hover:text-primary hover:underline focus-visible:underline",
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** One part: "root / subcategory" or the root name; several: "split (N)"; none: a dash. */
function categoryLabel(parts: readonly ListPartCategory[]): string {
  if (parts.length === 0) {
    return "—";
  }
  if (parts.length > 1) {
    return splitCategoryText(parts.length);
  }
  const [{ categoryName, parentCategoryName }] = parts;
  return parentCategoryName === null ? categoryName : `${parentCategoryName} / ${categoryName}`;
}

/**
 * The category of a row: one link for a root, two links around " / " for a
 * subcategory, the left one filtering by the root; and the plain text of
 * `categoryLabel` for a split ("Podzielona (N)") and for no category, which
 * are no single value to filter by.
 */
export function CategoryLinks({
  filters,
  parts,
  className,
}: {
  filters: TransactionFilters;
  parts: readonly ListPartCategory[];
  /** Extra classes of every link, e.g. the press area of a card. */
  className?: string;
}) {
  if (parts.length === 0 || parts.length > 1) {
    return <>{categoryLabel(parts)}</>;
  }
  const [{ categoryName, parentCategoryName, categoryId, parentCategoryId }] = parts;
  // One element, so that a flex column of a cell keeps the text on its lines:
  // the links alone would each become an item of their own and stack.
  if (parentCategoryId === null || parentCategoryName === null) {
    return (
      <span>
        <ValueLink
          filters={filters}
          value={{ kind: "category", id: categoryId }}
          name={categoryName}
          className={className}
        >
          {categoryName}
        </ValueLink>
      </span>
    );
  }
  return (
    <span>
      <ValueLink
        filters={filters}
        value={{ kind: "category", id: parentCategoryId }}
        name={parentCategoryName}
        className={className}
      >
        {parentCategoryName}
      </ValueLink>
      {" / "}
      <ValueLink
        filters={filters}
        value={{ kind: "category", id: categoryId }}
        name={categoryName}
        className={className}
      >
        {categoryName}
      </ValueLink>
    </span>
  );
}
