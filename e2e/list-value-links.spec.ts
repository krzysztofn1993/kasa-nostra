import { expect, test } from "@playwright/test";
import type { Locator, Page, Request } from "@playwright/test";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

import { listValueLinkTexts } from "../src/i18n/pl";
import { accounts, categories, tags } from "../src/lib/db/schema.ts";
import { password, username } from "./fixtures/test-account";
import { fixtureTags } from "./fixtures/tags";
import { type FixtureTransaction, fixtureTransactions } from "./fixtures/transactions";
import { e2eDatabaseUrl } from "./global-setup";
import { descriptionLinks } from "./transaction-list";

// A click on a value of a row of the transaction list (the date, the account,
// the category, a subcategory or a tag) filters the list by that value at
// once, keeps the other filters, drops the page and lands on the list at its
// anchor, where the first row is in the window. The data comes from
// e2e/fixtures/catalog.ts and e2e/fixtures/transactions.ts, written by the
// global setup; the expected rows are computed from the fixtures, never
// written as numbers. Only correct sign-ins here: the sign-in throttle is
// shared by the server.

const PAGE_SIZE = 50;

// Newest booking date first; within a date, the one inserted later (later in
// the source, with the greater UUIDv7) first.
const expectedOrder = fixtureTransactions
  .map((transaction, index) => ({ transaction, index }))
  .sort(
    (a, b) =>
      b.transaction.bookingDate.localeCompare(a.transaction.bookingDate) || b.index - a.index,
  )
  .map(({ transaction }) => transaction);

/** How the UI shows an ISO date: `2026-03-05` → "05.03.2026". */
function shownDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}.${month}.${year}`;
}

function descriptions(list: readonly FixtureTransaction[]): string[] {
  return list.map((transaction) => transaction.description ?? "Bez opisu");
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Nazwa użytkownika").fill(username);
  await page.getByLabel("Hasło").fill(password);
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  await expect(page).toHaveURL("/");
}

function bodyRows(page: Page): Locator {
  return page.getByRole("table").locator("tbody tr");
}

function rowOf(page: Page, description: string): Locator {
  return bodyRows(page).filter({
    has: page.getByRole("link", { name: description, exact: true }),
  });
}

/** The value links of a row, by the name a click filters by. */
function dateLink(row: Locator, isoDate: string): Locator {
  return row.getByRole("link", {
    name: listValueLinkTexts.date(shownDate(isoDate)),
    exact: true,
  });
}

function accountLink(row: Locator, name: string): Locator {
  return row.getByRole("link", { name: listValueLinkTexts.account(name), exact: true });
}

function categoryLink(row: Locator, name: string): Locator {
  return row.getByRole("link", { name: listValueLinkTexts.category(name), exact: true });
}

function tagLink(row: Locator, name: string): Locator {
  return row.getByRole("link", { name: listValueLinkTexts.tag(name), exact: true });
}

/** The form of the filters of the list. */
function filterForm(page: Page): Locator {
  return page.getByRole("search", { name: "Filtry transakcji" });
}

/** The tags chosen in the filter, by their names. */
function filterChips(page: Page): Locator {
  return filterForm(page).getByRole("list", { name: "Wybrane tagi" }).getByRole("listitem");
}

/** The IDs of the fixture accounts, categories and tags, by name. */
async function fixtureIds(): Promise<{
  accounts: Map<string, string>;
  categories: Map<string, string>;
  subcategories: Map<string, string>;
  tags: Map<string, string>;
}> {
  const byAccount = new Map<string, string>();
  const byCategory = new Map<string, string>();
  const bySubcategory = new Map<string, string>();
  const byTag = new Map<string, string>();
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 1 });
  try {
    const db = drizzle({ client: pool });
    for (const row of await db.select({ id: accounts.id, name: accounts.name }).from(accounts)) {
      byAccount.set(row.name, row.id);
    }
    for (const row of await db
      .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
      .from(categories)) {
      if (row.parentId === null) byCategory.set(row.name, row.id);
      else bySubcategory.set(row.name, row.id);
    }
    for (const row of await db.select({ id: tags.id, name: tags.name }).from(tags)) {
      byTag.set(row.name, row.id);
    }
  } finally {
    await pool.end();
  }
  return { accounts: byAccount, categories: byCategory, subcategories: bySubcategory, tags: byTag };
}

/** The ID of a fixture account, category or tag, by its name. */
function requireId(ids: Map<string, string>, name: string): string {
  const id = ids.get(name);
  if (id === undefined) {
    throw new Error(`No fixture ${name}`);
  }
  return id;
}

/** The fixture rows that match, in the order of the list. */
function listed(match: (transaction: FixtureTransaction) => boolean): FixtureTransaction[] {
  return expectedOrder.filter(match);
}

/** The list shows exactly `expected`, counted and described. */
async function expectListed(page: Page, expected: FixtureTransaction[]): Promise<void> {
  await expect(page.getByText(`Liczba transakcji: ${expected.length}`)).toBeVisible();
  await expect(descriptionLinks(bodyRows(page))).toHaveText(
    descriptions(expected.slice(0, PAGE_SIZE)),
  );
}

test("a click on a date filters that one day", async ({ page }) => {
  await signIn(page);
  await page.goto("/transactions");
  const row = rowOf(page, "Wydatek w euro");
  await dateLink(row, "2026-03-05").click();

  await expect(page).toHaveURL("/transactions?from=2026-03-05&to=2026-03-05#lista");
  await expectListed(page, listed((transaction) => transaction.bookingDate === "2026-03-05"));
  await expect(filterForm(page).getByLabel("Od", { exact: true })).toHaveValue("2026-03-05");
  await expect(filterForm(page).getByLabel("Do", { exact: true })).toHaveValue("2026-03-05");
  // The clicked row stays in the result.
  await expect(rowOf(page, "Wydatek w euro")).toBeVisible();
});

test("a click on an account keeps the other filters and drops the page", async ({ page }) => {
  const ids = await fixtureIds();
  await signIn(page);
  // The whole list spans more than one page; page 2 holds the oldest row.
  const last = expectedOrder[expectedOrder.length - 1];
  const accountId = requireId(ids.accounts, last.account);
  await page.goto("/transactions?from=2026-01-01&to=2026-04-30&page=2");
  await accountLink(bodyRows(page).first(), last.account).click();

  await expect(page).toHaveURL(
    `/transactions?from=2026-01-01&to=2026-04-30&account=${accountId}#lista`,
  );
  await expectListed(page, listed((transaction) => transaction.account === last.account));
  await expect(filterForm(page).getByRole("combobox", { name: "Konto" })).toHaveValue(accountId);
});

test("a click on a root filters it and its subcategories", async ({ page }) => {
  const ids = await fixtureIds();
  await signIn(page);
  await page.goto("/transactions");
  await categoryLink(rowOf(page, "Wypłata z etykietą"), "Kategoria A").click();

  await expect(page).toHaveURL(
    `/transactions?category=${requireId(ids.categories, "Kategoria A")}#lista`,
  );
  await expectListed(
    page,
    listed((transaction) =>
      transaction.parts.some((part) => part.category.startsWith("Kategoria A")),
    ),
  );
  await expect(filterForm(page).getByRole("combobox", { name: "Kategoria" })).toHaveText(
    "Kategoria A",
  );
});

test("a click on a subcategory filters by it, and the left link by its root", async ({ page }) => {
  const ids = await fixtureIds();
  await signIn(page);
  await page.goto("/transactions");
  await categoryLink(rowOf(page, "Wydatek w euro"), "Podkategoria 2").click();

  await expect(page).toHaveURL(
    `/transactions?category=${requireId(ids.subcategories, "Podkategoria 2")}#lista`,
  );
  await expectListed(
    page,
    listed((transaction) =>
      transaction.parts.some((part) => part.category === "Kategoria B / Podkategoria 2"),
    ),
  );
  await expect(filterForm(page).getByRole("combobox", { name: "Kategoria" })).toHaveText(
    "Kategoria B / Podkategoria 2",
  );

  // The left link of the same row filters by the root, which covers its subcategories.
  await page.goto("/transactions");
  await categoryLink(rowOf(page, "Wydatek w euro"), "Kategoria B").click();
  await expect(page).toHaveURL(
    `/transactions?category=${requireId(ids.categories, "Kategoria B")}#lista`,
  );
  await expectListed(
    page,
    listed((transaction) =>
      transaction.parts.some((part) => part.category.startsWith("Kategoria B")),
    ),
  );
});

test("a click on a tag replaces the chosen tags", async ({ page }) => {
  const ids = await fixtureIds();
  await signIn(page);
  // Both trip tags chosen: the list holds their transactions.
  await page.goto(
    `/transactions?tag=${requireId(ids.tags, "wyjazd A")}&tag=${requireId(ids.tags, "wyjazd B 2026")}`,
  );
  await expectListed(
    page,
    listed((transaction) =>
      fixtureTags.some((tag) => tag.transactions.includes(transaction.description ?? "")),
    ),
  );
  // A click on one of its tags leaves that one alone.
  await tagLink(rowOf(page, "Zakupy 4"), "wyjazd B 2026").click();
  await expect(page).toHaveURL(
    `/transactions?tag=${requireId(ids.tags, "wyjazd B 2026")}#lista`,
  );
  await expectListed(
    page,
    listed((transaction) => transaction.description === "Zakupy 4"),
  );
  await expect(filterChips(page)).toHaveText(["wyjazd B 2026"]);
});

test("a click on a category drops the label filter, also with the same category", async ({
  page,
}) => {
  const ids = await fixtureIds();
  const categoryId = requireId(ids.categories, "Kategoria A");
  await signIn(page);
  // The label chosen with its category.
  await page.goto(`/transactions?category=${categoryId}&label=Etykieta+1`);
  await expectListed(
    page,
    listed((transaction) => transaction.description === "Wypłata z etykietą"),
  );
  await categoryLink(rowOf(page, "Wypłata z etykietą"), "Kategoria A").click();
  await expect(page).toHaveURL(`/transactions?category=${categoryId}#lista`);
  await expectListed(
    page,
    listed((transaction) =>
      transaction.parts.some((part) => part.category.startsWith("Kategoria A")),
    ),
  );

  // The label alone: a click on its category drops it too.
  await page.goto("/transactions?label=Etykieta+1");
  await categoryLink(rowOf(page, "Wypłata z etykietą"), "Kategoria A").click();
  await expect(page).toHaveURL(`/transactions?category=${categoryId}#lista`);
});

test("a second click on the chosen account keeps the filter", async ({ page }) => {
  const ids = await fixtureIds();
  const accountId = requireId(ids.accounts, "Dom");
  const domCount = fixtureTransactions.filter((transaction) => transaction.account === "Dom")
    .length;
  await signIn(page);
  await page.goto(`/transactions?account=${accountId}`);
  await expect(page.getByText(`Liczba transakcji: ${domCount}`)).toBeVisible();
  await accountLink(bodyRows(page).first(), "Dom").click();
  await expect(page).toHaveURL(`/transactions?account=${accountId}#lista`);
  await expect(page.getByText(`Liczba transakcji: ${domCount}`)).toBeVisible();
});

test('"Podzielona (2)" and the dash of a row without a category are no links', async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/transactions");
  const split = rowOf(page, "Zakupy podzielone").getByRole("cell").nth(4);
  await expect(split).toContainText("Podzielona (2)");
  await expect(split.getByRole("link")).toHaveCount(0);
  // The row without a category also holds its "Zatwierdź" button, no link.
  const none = rowOf(page, "Bez kategorii").getByRole("cell").nth(4);
  await expect(none).toContainText("—");
  await expect(none.getByRole("link")).toHaveCount(0);
});

test("a click in a low row lands with the first row in the window, twice, and back gives the earlier list", async ({
  page,
}) => {
  const ids = await fixtureIds();
  // The oldest row of the list, the last one of the page.
  const lastRow = expectedOrder[expectedOrder.length - 1];
  const accountId = requireId(ids.accounts, lastRow.account);
  const accountList = listed((transaction) => transaction.account === lastRow.account);
  const lastInList = accountList[accountList.length - 1];
  await signIn(page);
  await page.goto("/transactions");
  // The last row of the page, at the bottom of the window.
  await bodyRows(page).last().scrollIntoViewIfNeeded();
  await accountLink(bodyRows(page).last(), lastRow.account).click();
  await expect(page).toHaveURL(`/transactions?account=${accountId}#lista`);
  await expect(bodyRows(page).first()).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(`Liczba transakcji: ${accountList.length}`)).toBeVisible();

  // Another click in a low row of the new list lands the same way.
  await bodyRows(page).last().scrollIntoViewIfNeeded();
  await dateLink(bodyRows(page).last(), lastInList.bookingDate).click();
  await expect(page).toHaveURL(
    `/transactions?from=${lastInList.bookingDate}&to=${lastInList.bookingDate}&account=${accountId}#lista`,
  );
  await expect(bodyRows(page).first()).toBeInViewport({ ratio: 1 });

  // Back gives the list of the first click.
  await page.goBack();
  await expect(page).toHaveURL(`/transactions?account=${accountId}#lista`);
  await expect(page.getByText(`Liczba transakcji: ${accountList.length}`)).toBeVisible();
});

test("Enter on a link filters, and the next Tab stays in the list", async ({ page }) => {
  await signIn(page);
  await page.goto("/transactions");
  const link = dateLink(rowOf(page, "Wydatek w euro"), "2026-03-05");
  await link.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/transactions?from=2026-03-05&to=2026-03-05#lista");
  // The page scrolls to the anchor, and the next Tab takes the first control
  // of the list, so the keyboard stays at the list.
  await page.keyboard.press("Tab");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("[id='lista']") !== null))
    .toBe(true);
});

test('the description still opens the transaction and "Tagi" the panel', async ({ page }) => {
  await signIn(page);
  await page.goto("/transactions");
  await page.getByRole("link", { name: "Wydatek w euro", exact: true }).click();
  await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}$/);
  await page.goBack();
  await expect(page).toHaveURL("/transactions");
  await page
    .getByRole("button", { name: /^Tagi: Wydatek w euro \(/ })
    .filter({ visible: true })
    .click();
  await expect(page.getByRole("dialog", { name: "Tagi transakcji" })).toBeVisible();
});

const PHONE = { width: 390, height: 844 };

/** The cards of the list, in the order of the list. */
function cards(page: Page): Locator {
  return page.locator('ul[aria-label="Transakcje"] > li');
}

function cardOf(page: Page, description: string): Locator {
  return cards(page).filter({
    has: page.getByRole("link", { name: description, exact: true }),
  });
}

test.describe("phone with touch", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("a tap on each of the five values filters and lands with the first card in the window", async ({
    page,
  }) => {
    const ids = await fixtureIds();
    await signIn(page);
    const taps = [
      {
        name: listValueLinkTexts.date("05.03.2026"),
        href: "/transactions?from=2026-03-05&to=2026-03-05#lista",
        listed: listed((transaction) => transaction.bookingDate === "2026-03-05"),
      },
      {
        name: listValueLinkTexts.account("Ćwiczebne konto"),
        href: `/transactions?account=${requireId(ids.accounts, "Ćwiczebne konto")}#lista`,
        listed: listed((transaction) => transaction.account === "Ćwiczebne konto"),
      },
      {
        name: listValueLinkTexts.category("Kategoria B"),
        href: `/transactions?category=${requireId(ids.categories, "Kategoria B")}#lista`,
        listed: listed((transaction) =>
          transaction.parts.some((part) => part.category.startsWith("Kategoria B")),
        ),
      },
      {
        name: listValueLinkTexts.category("Podkategoria 2"),
        href: `/transactions?category=${requireId(ids.subcategories, "Podkategoria 2")}#lista`,
        listed: listed((transaction) =>
          transaction.parts.some((part) => part.category === "Kategoria B / Podkategoria 2"),
        ),
      },
      {
        name: listValueLinkTexts.tag("wyjazd A"),
        href: `/transactions?tag=${requireId(ids.tags, "wyjazd A")}#lista`,
        listed: listed((transaction) =>
          fixtureTags.some((tag) => tag.transactions.includes(transaction.description ?? "")),
        ),
      },
    ];
    for (const tap of taps) {
      await page.goto("/transactions");
      const card = cardOf(page, "Wydatek w euro");
      await card.scrollIntoViewIfNeeded();
      await card.getByRole("link", { name: tap.name, exact: true }).tap();
      await expect(page).toHaveURL(tap.href);
      await expect(cards(page).first()).toBeInViewport({ ratio: 1 });
      await expect(page.getByText(`Liczba transakcji: ${tap.listed.length}`)).toBeVisible();
    }
  });

  test('a tap on the description, the amount, the word "Konto", the "/" and the empty end of the line opens the transaction', async ({
    page,
  }) => {
    await signIn(page);
    await page.goto("/transactions?q=Wydatek+w+euro");
    const card = cardOf(page, "Wydatek w euro");
    await card.scrollIntoViewIfNeeded();
    const opens = async (tap: () => Promise<void>) => {
      await tap();
      // The details keep the search of the list.
      await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}(\?|$)/);
      await page.goBack();
      await card.scrollIntoViewIfNeeded();
    };
    // A tap by touch at the middle of a target, because the link that covers
    // the card stands above the plain text of the card and a tap action on the
    // text would be refused as intercepted, which is the point of the test.
    const tapCenter = async (target: Locator) => {
      const box = await target.boundingBox();
      expect(box).not.toBeNull();
      await page.touchscreen.tap(box!.x + box!.width / 2, box!.y + box!.height / 2);
    };

    await opens(() =>
      tapCenter(card.getByRole("link", { name: "Wydatek w euro", exact: true })),
    );
    await opens(() => tapCenter(card.getByText(/-42,00/)));
    await opens(() => tapCenter(card.getByText("Konto", { exact: true })));
    // The empty end of the line of the account, right of its text.
    await opens(async () => {
      const box = await card.locator("dd").first().boundingBox();
      expect(box).not.toBeNull();
      await page.touchscreen.tap(box!.x + box!.width - 4, box!.y + box!.height / 2);
    });
    // The "/" between the two links of the subcategory.
    await opens(async () => {
      const root = await card
        .getByRole("link", { name: listValueLinkTexts.category("Kategoria B"), exact: true })
        .boundingBox();
      expect(root).not.toBeNull();
      await page.touchscreen.tap(root!.x + root!.width + 3, root!.y + root!.height / 2);
    });
  });

  test("the press area of a value grows into the free room only", async ({ page }) => {
    await signIn(page);
    await page.goto("/transactions?q=Wydatek+w+euro");
    const card = cardOf(page, "Wydatek w euro");
    await card.scrollIntoViewIfNeeded();
    const areas = await card.evaluate(
      (cardElement, names) => {
        const at = (x: number, y: number): Element | null => document.elementFromPoint(x, y);
        // The height of the area whose presses reach the link, counted from the
        // middle of its text in steps of a pixel up and down, the middle pixel
        // in each direction, so the height is the whole area.
        const height = (link: Element): number => {
          const box = link.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const middle = box.top + box.height / 2;
          let hits = 0;
          for (let dy = 0; dy < 40; dy += 1) {
            if (!link.contains(at(x, middle + dy))) break;
            hits += 1;
          }
          for (let dy = 0; dy < 40; dy += 1) {
            if (!link.contains(at(x, middle - dy))) break;
            hits += 1;
          }
          return hits;
        };
        const link = (name: string): Element | null =>
          cardElement.querySelector(`a[aria-label="${name}"]`);
        return {
          date: height(link(names.date)!),
          account: height(link(names.account)!),
          category: height(link(names.category)!),
          tag: height(link(names.tag)!),
        };
      },
      {
        date: listValueLinkTexts.date("05.03.2026"),
        account: listValueLinkTexts.account("Ćwiczebne konto"),
        category: listValueLinkTexts.category("Kategoria B"),
        tag: listValueLinkTexts.tag("wyjazd A"),
      },
    );
    expect(areas.date).toBeGreaterThanOrEqual(43);
    expect(areas.account).toBeGreaterThanOrEqual(32);
    expect(areas.category).toBeGreaterThanOrEqual(24);
    expect(areas.tag).toBeGreaterThanOrEqual(29);
  });

  test("every line of a wrapped name reaches its own link", async ({ page }) => {
    await signIn(page);
    await page.goto("/kitchen-sink");
    const section = page.getByRole("region", {
      name: "Lista transakcji — długie nazwy wartości",
      exact: true,
    });
    await expect(section).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    const misses = await section.evaluate((sectionElement) => {
      const at = (x: number, y: number): Element | null => document.elementFromPoint(x, y);
      const missed: string[] = [];
      for (const link of sectionElement.querySelectorAll('a[aria-label^="Filtruj"]')) {
        // The section is taller than the window: bring each value into it
        // before its lines are read.
        link.scrollIntoView({ block: "center", behavior: "instant" });
        for (const rect of link.getClientRects()) {
          const points = [
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
            [rect.left + rect.width / 2, rect.top + 1],
            [rect.left + rect.width / 2, rect.bottom - 1],
            [rect.left + 1, rect.top + rect.height / 2],
            [rect.right - 1, rect.top + rect.height / 2],
          ];
          for (const [x, y] of points) {
            const element = at(x, y);
            if (element === null || !link.contains(element)) {
              missed.push(link.getAttribute("aria-label") ?? "?");
            }
          }
        }
      }
      return missed;
    });
    expect(misses).toEqual([]);
  });
});

test("the list of many rows sends no more prefetch requests than the list of one row", async ({
  page,
}) => {
  await signIn(page);
  const countPrefetches = async (path: string): Promise<number> => {
    let count = 0;
    const onPrefetch = (request: Request) => {
      if (
        new URL(request.url()).pathname === "/transactions" &&
        request.headers()["next-router-prefetch"] === "1"
      ) {
        count += 1;
      }
    };
    page.on("request", onPrefetch);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: "Transakcje" })).toBeVisible();
    await page.evaluate(() =>
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
    );
    // Let any prefetch the links of the page start.
    await page.waitForTimeout(2000);
    page.off("request", onPrefetch);
    return count;
  };
  const many = await countPrefetches("/transactions");
  const one = await countPrefetches("/transactions?q=Zakupy+podzielone");
  expect(many).toBeLessThanOrEqual(one);
});