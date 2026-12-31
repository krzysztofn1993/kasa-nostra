// The made-up IDs of the accounts and categories the transaction list rows
// name, so one name has one ID in every list row and a value link can be built
// from a row without a database. Kept apart from the helpers of `page.tsx`,
// which are declared below the rows that would need them, so the samples below
// the top of the file can import these instead.

import {
  type AccountId,
  AccountIdSchema,
  type CategoryId,
  CategoryIdSchema,
} from "@/lib/ids";

/** One ID per account name, so every row of an account links to the same one. */
export const LIST_ACCOUNT_IDS: Record<string, AccountId> = {
  "bank 1": AccountIdSchema.parse("01900000-0000-7000-8000-000000000101"),
  "Oszczędności i inwestycje osoby A": AccountIdSchema.parse(
    "01900000-0000-7000-8000-000000000102",
  ),
  "Ćwiczebne konto": AccountIdSchema.parse("01900000-0000-7000-8000-000000000103"),
  "Konto oszczędnościowe osoby A z bardzo długą nazwą, która się zawija": AccountIdSchema.parse(
    "01900000-0000-7000-8000-000000000104",
  ),
};

/** One ID per category name, so every row of a category links to the same one. */
export const LIST_CATEGORY_IDS: Record<string, CategoryId> = {
  "Kategoria A": CategoryIdSchema.parse("01900000-0000-7000-8000-000000000101"),
  "Kategoria B": CategoryIdSchema.parse("01900000-0000-7000-8000-000000000102"),
  "Podkategoria 1": CategoryIdSchema.parse("01900000-0000-7000-8000-000000000103"),
  "Kategoria C": CategoryIdSchema.parse("01900000-0000-7000-8000-000000000104"),
  "Podkategoria 2": CategoryIdSchema.parse("01900000-0000-7000-8000-000000000105"),
  "Podkategoria 3": CategoryIdSchema.parse("01900000-0000-7000-8000-000000000106"),
  "Bardzo długa nazwa kategorii, która się zawija w wierszu": CategoryIdSchema.parse(
    "01900000-0000-7000-8000-000000000107",
  ),
  "Bardzo długa podkategoria, która się zawija w wierszu listy": CategoryIdSchema.parse(
    "01900000-0000-7000-8000-000000000108",
  ),
};

/** The long names of the section of the kitchen sink whose values wrap at 390 px. */
export const LONG_VALUE_NAMES = {
  account: "Konto oszczędnościowe osoby A z bardzo długą nazwą, która się zawija",
  root: "Bardzo długa nazwa kategorii, która się zawija w wierszu",
  subcategory: "Bardzo długa podkategoria, która się zawija w wierszu listy",
} as const;
