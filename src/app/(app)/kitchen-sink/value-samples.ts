// The made-up rows of the section "Lista transakcji — długie nazwy wartości":
// values whose names wrap at 390 px, a root alone, a split and a row without
// a category, and the tag of the longest name, so the value links of the list
// show how they look when their names wrap.

import { TransactionIdSchema } from "@/lib/ids";
import type { TransactionListItem } from "@/lib/transactions/queries";

import { LIST_ACCOUNT_IDS, LIST_CATEGORY_IDS, LONG_VALUE_NAMES } from "./list-samples";
import { sampleLongTag } from "./tag-samples";

const id = (n: number) => TransactionIdSchema.parse(`01900000-0000-7000-8000-000000000e0${n}`);

/** A row of one currency and state, with the fields the section changes. */
function row(
  n: number,
  description: string,
  fields: Partial<TransactionListItem> = {},
): TransactionListItem {
  return {
    id: id(n),
    bookingDate: `2026-03-${String(14 - n).padStart(2, "0")}`,
    description,
    amountMinor: -1000n * BigInt(n) - 123n,
    accountName: "bank 1",
    accountId: LIST_ACCOUNT_IDS["bank 1"],
    currency: "PLN",
    state: "approved",
    version: `17735000000003${String(n).padStart(2, "0")}`,
    quickApproval: null,
    parts: [],
    hasPossibleDuplicate: false,
    categorySuggestion: null,
    reportingScopeOverride: null,
    hasComment: false,
    tags: [],
    tagSuggestions: [],
    tagProposal: null,
    ...fields,
  };
}

/** The rows of the section: the long names wrap at 390 px, the rest shows the plain text. */
export const sampleLongValueItems: TransactionListItem[] = [
  row(1, "Zakup z długimi wartościami", {
    accountName: LONG_VALUE_NAMES.account,
    accountId: LIST_ACCOUNT_IDS[LONG_VALUE_NAMES.account],
    parts: [
      {
        categoryName: LONG_VALUE_NAMES.subcategory,
        parentCategoryName: LONG_VALUE_NAMES.root,
        categoryId: LIST_CATEGORY_IDS[LONG_VALUE_NAMES.subcategory],
        parentCategoryId: LIST_CATEGORY_IDS[LONG_VALUE_NAMES.root],
      },
    ],
  }),
  row(2, "Tylko kategoria główna", {
    parts: [
      {
        categoryName: LONG_VALUE_NAMES.root,
        parentCategoryName: null,
        categoryId: LIST_CATEGORY_IDS[LONG_VALUE_NAMES.root],
        parentCategoryId: null,
      },
    ],
  }),
  row(3, "Podzielona na dwie kategorie", {
    parts: [
      {
        categoryName: "Kategoria A",
        parentCategoryName: null,
        categoryId: LIST_CATEGORY_IDS["Kategoria A"],
        parentCategoryId: null,
      },
      {
        categoryName: "Podkategoria 1",
        parentCategoryName: "Kategoria B",
        categoryId: LIST_CATEGORY_IDS["Podkategoria 1"],
        parentCategoryId: LIST_CATEGORY_IDS["Kategoria B"],
      },
    ],
  }),
  row(4, "Bez kategorii"),
  row(5, "Tag o najdłuższej nazwie", { tags: [sampleLongTag] }),
];
