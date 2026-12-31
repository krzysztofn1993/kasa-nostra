import type { Locator } from "@playwright/test";

// The description link of a row of the transaction list, found the same way in
// every test. A row holds more than one link once a value is a link, so a test
// that checks which transactions are listed asks for the description links, not
// for every link in a row. The description link carries
// `data-slot="transaction-description"` (`src/components/transactions/transaction-list.tsx`).

/** The description links of the given rows of the list, in list order. */
export function descriptionLinks(rows: Locator): Locator {
  return rows.locator('[data-slot="transaction-description"]');
}
