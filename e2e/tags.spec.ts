import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { eq, like, notInArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

import {
  accounts,
  categories,
  tags,
  transactionParts,
  transactions,
  transactionTags,
} from "../src/lib/db/schema.ts";
import { insertTag } from "../src/lib/db/test-rows.ts";
import { type TagId, TagIdSchema } from "../src/lib/ids.ts";
import type { TagColor } from "../src/lib/tags/colors.ts";
import { expectEscapeTakesBack } from "./delete-question";
import { fixtureTags } from "./fixtures/tags";
import { password, username } from "./fixtures/test-account";
import { e2eDatabaseUrl } from "./global-setup";
import { closeToasts, expectRedirectToast, expectToast } from "./toast";
import { descriptionLinks } from "./transaction-list";

// The tags of a transaction: the card "Tagi" of its details, on the fixture
// "Zakupy 7", which has none, with the tags of e2e/fixtures/tags.ts, and the
// panel "Tagi" of its row on the list. What the panel and the focus do when
// the row leaves the list, by a search or by the tag the list is filtered by,
// is tested on transactions the test writes in a month no other file opens and
// deletes after. The confirmation of a change of the tags of many transactions
// is tested on "Ten sam dzień" with a new tag, and on the test's own
// transactions. The filter by tags and the sums of the list are tested on the
// fixtures. The page "Tagi" shows the fixtures too, but renames, recolours and
// deletes only a tag the test wrote. Its tab "Rozkład" (the expenses of the
// tags by category, as a table and a ring chart with one zoom) is tested on
// the fixtures, and every kind of its rows and slices on transactions the test
// writes in another month no other file opens. Each test takes away the tags
// it puts on or makes, in a `finally` and straight in the database, so the
// other files and the screenshots see the fixtures only; the history entries
// stay, recorded today, outside the months the other files open. Only correct
// sign-ins here: the sign-in throttle is shared by the server. A page left by
// a link stays in the document, hidden, so the locators take the visible one.

const DESCRIPTION = "Zakupy 7";

// Polish amounts separate the currency with a no-break space.
const NBSP = "\u00a0";

/** The transactions a test writes itself, in September 2023, and for the spread in November. */
const OWN = "Tagi z wiersza e2e";
const OWN_LIST = `/transactions?${new URLSearchParams({ q: OWN })}`;

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Nazwa użytkownika").fill(username);
  await page.getByLabel("Hasło").fill(password);
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  await expect(page).toHaveURL("/");
}

/** The card "Tagi" of the details. */
function card(page: Page): Locator {
  return page.getByRole("region", { name: "Tagi", exact: true }).filter({ visible: true });
}

function field(page: Page): Locator {
  return card(page).getByRole("combobox", { name: "Dodaj tag" });
}

function suggestions(page: Page): Locator {
  return card(page).getByRole("listbox", { name: "Podpowiedzi tagów" });
}

/** The chips of the transaction, by their names. */
function chips(page: Page): Locator {
  return card(page).getByRole("list", { name: "Tagi transakcji" }).getByRole("listitem");
}

/**
 * Waits until React has hydrated the field, or another control: a press or a text before that
 * would not open its list. It reads the private field React puts on each
 * element it has hydrated, as `e2e/term.spec.ts` does.
 */
async function hydrated(page: Page, control: Locator = field(page)): Promise<void> {
  await expect
    .poll(() =>
      control.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);
}

/** Opens the details of "Zakupy 7", which starts without tags. */
async function openDetails(page: Page): Promise<void> {
  await signIn(page);
  await page.goto("/transactions?q=Zakupy+7");
  await page.getByRole("link", { name: DESCRIPTION, exact: true }).click();
  await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}/);
  await expect(card(page).getByText("Transakcja nie ma tagów.")).toBeVisible();
  await hydrated(page);
}

/** Takes every tag off "Zakupy 7", and deletes the test's own transactions and the tags that are not of the fixtures. */
async function restoreTags(): Promise<void> {
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 1 });
  const db = drizzle({ client: pool });
  try {
    const [transaction] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.description, DESCRIPTION));
    await db.delete(transactionTags).where(eq(transactionTags.transactionId, transaction.id));
    await db.delete(transactions).where(like(transactions.description, `${OWN}%`));
    await db.delete(tags).where(
      notInArray(
        tags.name,
        fixtureTags.map((tag) => tag.name),
      ),
    );
  } finally {
    await pool.end();
  }
}

/** The button "Tagi" of the row or the card of `description`, whichever is shown. */
function rowButton(page: Page, description: string): Locator {
  return page
    .getByRole("button", { name: `Tagi: ${description} (`, exact: false })
    .filter({ visible: true });
}

/** The tags the row of `description` shows: the row of the table, or the card of a phone. */
function rowChips(page: Page, description: string): Locator {
  return page
    .locator("tbody tr, ul[aria-label=Transakcje] > li")
    .filter({ visible: true, has: page.getByRole("link", { name: description, exact: true }) })
    .getByRole("list", { name: "Tagi transakcji" })
    .getByRole("listitem");
}

function panel(page: Page): Locator {
  return page.getByRole("dialog", { name: "Tagi transakcji", exact: true });
}

function panelField(page: Page): Locator {
  return panel(page).getByRole("combobox", { name: "Dodaj tag" });
}

function panelChips(page: Page): Locator {
  return panel(page).getByRole("list", { name: "Tagi transakcji" }).getByRole("listitem");
}

function panelSuggestions(page: Page): Locator {
  return panel(page).getByRole("listbox", { name: "Podpowiedzi tagów" });
}

/** The box around the list, which takes the focus when no row is left. */
function listBox(page: Page): Locator {
  return page.getByRole("group", { name: "Transakcje", exact: true });
}

/** Opens the panel of the row of `description`, its field with the focus and no list open. */
async function openPanel(page: Page, description: string): Promise<void> {
  await hydrated(page, rowButton(page, description));
  await rowButton(page, description).click();
  await expect(panel(page)).toBeVisible();
  await expect(panelField(page)).toBeFocused();
  await expect(panelField(page)).toHaveAttribute("aria-expanded", "false");
}

/** The form of the filters of the list. */
function filterForm(page: Page): Locator {
  return page.getByRole("search", { name: "Filtry transakcji" }).filter({ visible: true });
}

function filterField(page: Page): Locator {
  return filterForm(page).getByRole("combobox", { name: "Tagi", exact: true });
}

/** The tags chosen in the filter, by their names. */
function filterChips(page: Page): Locator {
  return filterForm(page).getByRole("list", { name: "Wybrane tagi" }).getByRole("listitem");
}

/** The lines of "Suma listy", one per currency. */
function sums(page: Page): Locator {
  return page
    .getByRole("list", { name: "Suma listy" })
    .filter({ visible: true })
    .getByRole("listitem");
}

/** The descriptions the list shows, in its order: the rows of the table, or the cards of a phone. */
function shownDescriptions(page: Page): Locator {
  return descriptionLinks(
    page
      .locator("tbody tr, ul[aria-label=Transakcje] > li")
      .filter({ visible: true }),
  );
}

/** The values of `tag` in the address of the page. */
function tagParams(page: Page): string[] {
  return new URL(page.url()).searchParams.getAll("tag");
}

/** The IDs of the tags of the fixtures, by name. */
async function fixtureTagIds(): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  await onDatabase(async (db) => {
    for (const row of await db.select({ id: tags.id, name: tags.name }).from(tags)) {
      ids.set(row.name, row.id);
    }
  });
  return ids;
}

/** The address of the list filtered by "remont", which no transaction of the fixtures has. */
async function repairList(): Promise<string> {
  return `/transactions?tag=${(await fixtureTagIds()).get("remont")}`;
}

/** Puts "remont" on every transaction the test wrote. */
async function tagOwn(): Promise<void> {
  const tagId = (await fixtureTagIds()).get("remont");
  if (tagId === undefined) {
    throw new Error('No fixture tag "remont"');
  }
  await onDatabase(async (db) => {
    const own = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(like(transactions.description, `${OWN}%`));
    await db
      .insert(transactionTags)
      .values(own.map(({ id }) => ({ transactionId: id, tagId: TagIdSchema.parse(tagId) })));
  });
}

/** Runs `write` on the database of the browser tests. */
async function onDatabase(write: (db: NodePgDatabase) => Promise<unknown>) {
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 1 });
  try {
    await write(drizzle({ client: pool }));
  } finally {
    await pool.end();
  }
}

/** Writes `count` transactions "<OWN> 1", "<OWN> 2"…, which the list shows in this order. */
async function insertOwn(count: number): Promise<void> {
  await onDatabase(async (db) => {
    const [account] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.name, "bank 1"));
    for (let n = 1; n <= count; n += 1) {
      await db.insert(transactions).values({
        accountId: account.id,
        bookingDate: `2023-09-${20 - n}`,
        amountMinor: -1000n,
        description: `${OWN} ${n}`,
        origin: "manual",
      });
    }
  });
}

/**
 * Renames the transaction "<OWN> n", so it leaves the search of the list with
 * the next answer that refreshes the page, as a row leaves a filter.
 */
async function takeOutOfList(n: number): Promise<void> {
  await onDatabase((db) =>
    db
      .update(transactions)
      .set({ description: `Poza listą: tagi ${n}` })
      .where(eq(transactions.description, `${OWN} ${n}`)),
  );
}

/** Deletes the transactions `takeOutOfList` renamed, and restores the rest. */
async function restoreOwn(): Promise<void> {
  await onDatabase((db) =>
    db.delete(transactions).where(like(transactions.description, "Poza listą: tagi %")),
  );
  await restoreTags();
}

/** Holds the answers of the server to writes until the returned function is called. */
async function holdAnswers(page: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/transactions?*", async (route) => {
    if (route.request().method() === "POST") {
      await released;
    }
    await route.continue();
  });
  return release;
}

/**
 * Writes the tag `name` straight to the database, on the first `count`
 * transactions the test wrote, without an entry in the history.
 */
async function insertOwnTag(name: string, color: TagColor, count: number): Promise<TagId> {
  let id: TagId | undefined;
  await onDatabase(async (db) => {
    id = await insertTag(db, name, color);
  });
  if (id === undefined) {
    throw new Error("The tag of the test was not written");
  }
  for (let n = 1; n <= count; n += 1) {
    await putOnOwn(id, n);
  }
  return id;
}

/** Puts the tag `tagId` on the transaction "<OWN> n". */
async function putOnOwn(tagId: TagId, n: number): Promise<void> {
  await onDatabase(async (db) => {
    const [row] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.description, `${OWN} ${n}`));
    await db.insert(transactionTags).values({ transactionId: row.id, tagId });
  });
}

/** The checkbox of the row or the card of `description`, whichever is shown. */
function rowCheckbox(page: Page, description: string): Locator {
  return page
    .getByRole("checkbox", { name: new RegExp(`^Zaznacz: ${description} \\(`) })
    .filter({ visible: true });
}

/** The bar above the list. */
function bar(page: Page): Locator {
  return page.getByRole("group", { name: "Zaznaczone transakcje" }).filter({ visible: true });
}

/** The confirmation of a change of the tags of the chosen transactions. */
function bulkForm(page: Page): Locator {
  return page.getByRole("form", { name: "Tagi wybranych transakcji" }).filter({ visible: true });
}

function bulkField(page: Page): Locator {
  return bulkForm(page).getByRole("combobox", { name: /^Tagi do (dodania|zdjęcia)$/ });
}

function bulkOptions(page: Page): Locator {
  return bulkForm(page).getByRole("listbox", { name: "Podpowiedzi tagów" }).getByRole("option");
}

/** The tags chosen in the confirmation, each with the number of transactions that have it. */
function bulkChosen(page: Page): Locator {
  return bulkForm(page).getByRole("list", { name: "Wybrane tagi" }).getByRole("listitem");
}

/** Chooses "Dodaj" or "Zdejmij", whose radio button lies under its label. */
async function chooseChange(page: Page, change: "Dodaj" | "Zdejmij"): Promise<void> {
  await bulkForm(page).getByRole("radio", { name: change, exact: true }).check({ force: true });
}

/** Opens the confirmation for every transaction of the list at `listUrl`. */
async function openBulkOfFilter(page: Page, listUrl: string): Promise<void> {
  await page.goto(listUrl);
  const all = bar(page).getByRole("button", { name: /^Wszystkie z filtra \(\d+\)$/ });
  await hydrated(page, all);
  await all.click();
  await bar(page).getByRole("link", { name: "Tagi…", exact: true }).click();
  await expect(page).toHaveURL(/\/transactions\/tags\?.*all=1$/);
  await hydrated(page, bulkField(page));
}

/** Ticks the transactions "<OWN> n" on the list shown and opens the confirmation for them. */
async function openBulkOfRows(page: Page, numbers: readonly number[]): Promise<void> {
  await hydrated(page, rowCheckbox(page, `${OWN} ${numbers[0]}`));
  for (const n of numbers) {
    await rowCheckbox(page, `${OWN} ${n}`).check();
  }
  await bar(page).getByRole("link", { name: "Tagi…", exact: true }).click();
  await expect(page).toHaveURL(/\/transactions\/tags\?.*&id=[0-9a-f-]{36}$/);
  await hydrated(page, bulkField(page));
}

/** The rows of the page "Tagi": of its table, or its cards on a phone. */
function tagRows(page: Page): Locator {
  return page.locator("tbody tr, ul[aria-label=Tagi] > li").filter({ visible: true });
}

/** The row of the tag `name` alone. */
function tagRow(page: Page, name: string): Locator {
  return tagRows(page).filter({
    has: page.getByRole("link", { name: `Edytuj: ${name}`, exact: true }),
  });
}

/** Opens the page of the tag `name` from the list, ready for the keyboard. */
async function openTag(page: Page, name: string): Promise<void> {
  await tagRow(page, name).getByRole("link", { name: `Edytuj: ${name}`, exact: true }).click();
  await expect(page).toHaveURL(/\/tags\/[0-9a-f-]{36}\/edit$/);
  await expect(nameField(page)).toHaveValue(name);
  await hydrated(page, nameField(page));
}

/** One of the forms of the page of a tag, by its title. */
function tagForm(page: Page, title: "Nazwa tagu" | "Kolor tagu" | "Usuń tag"): Locator {
  return page.getByRole("form", { name: title, exact: true }).filter({ visible: true });
}

function nameField(page: Page): Locator {
  return tagForm(page, "Nazwa tagu").getByLabel("Nazwa", { exact: true });
}

function colorRadio(page: Page, name: string): Locator {
  return tagForm(page, "Kolor tagu").getByRole("radio", { name, exact: true });
}

/** The links to the two tabs of the page "Tagi". */
function views(page: Page): Locator {
  return page.getByRole("navigation", { name: "Widok tagów" });
}

/** The tab "Rozkład": the chosen slice and what is below it. */
function spread(page: Page): Locator {
  return page.getByRole("region", { name: "Rozkład wydatków po tagach" });
}

/** The heading of the chosen slice. */
function slice(page: Page, name: string): Locator {
  return spread(page).getByRole("heading", { level: 3, name, exact: true });
}

/** The rows below the chosen slice: of the table, or the cards of a phone. */
function spreadRows(page: Page): Locator {
  return spread(page).locator("tbody tr, li").filter({ visible: true });
}

function zoomButton(page: Page, name: string): Locator {
  return spread(page).getByRole("button", { name: `Powiększ: ${name}`, exact: true });
}

/** The amount of the chosen slice called `name`: "Wydatki", "Wpływy" or "Razem". */
function sliceAmount(page: Page, name: string): Locator {
  return spread(page)
    .locator("[data-slot=card]")
    .filter({ has: page.getByRole("heading", { level: 3 }) })
    .locator("dl > div")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator("dd");
}

/** The slices of the shown drawing of the chart: the other one, for another width, is hidden. */
function chartSlices(page: Page): Locator {
  return spread(page).locator("[data-slice]").filter({ visible: true });
}

/** The slice at the end of a path of names, from the tag down. */
async function chartSlice(page: Page, ...names: string[]): Promise<Locator> {
  const keys = new Map([
    ["Bezpośrednio w kategorii", "direct"],
    ["Bez kategorii", "uncategorized"],
  ]);
  await onDatabase(async (db) => {
    const named = [
      ...(await db.select({ id: categories.id, name: categories.name }).from(categories)),
      ...(await db.select({ id: tags.id, name: tags.name }).from(tags)),
    ];
    named.forEach(({ id, name }) => keys.set(name, id));
  });
  const path = names.map((name) => keys.get(name) ?? `label:${name.toLowerCase()}`).join("/");
  return spread(page).locator(`[data-slice="${path}"]`).filter({ visible: true });
}

/**
 * A point of the window inside a slice, which is scrolled into view. A slice is
 * bent, so the middle of its box can lie outside it.
 */
async function pointIn(target: Locator): Promise<{ x: number; y: number }> {
  await hydrated(target.page(), target);
  return target.evaluate((element) => {
    const path = element as SVGPathElement;
    path.ownerSVGElement!.scrollIntoView({ block: "center" });
    const toWindow = path.getScreenCTM()!;
    const box = path.getBBox();
    const steps = 60;
    const inside: { x: number; y: number }[] = [];
    for (let column = 1; column < steps; column++) {
      for (let row = 1; row < steps; row++) {
        const point = new DOMPoint(
          box.x + (box.width * column) / steps,
          box.y + (box.height * row) / steps,
        );
        if (path.isPointInFill(point)) {
          const { x, y } = point.matrixTransform(toWindow);
          if (document.elementFromPoint(x, y) === path) {
            inside.push({ x, y });
          }
        }
      }
    }
    if (inside.length === 0) {
      throw new Error("No point of the slice can be pressed");
    }
    return inside[Math.floor(inside.length / 2)];
  });
}

async function pointAt(page: Page, target: Locator): Promise<void> {
  const { x, y } = await pointIn(target);
  await page.mouse.move(x, y);
}

/** Clicks inside a slice, and then points at nothing. */
async function clickSlice(page: Page, target: Locator): Promise<void> {
  const { x, y } = await pointIn(target);
  await page.mouse.click(x, y);
  await page.mouse.move(0, 0);
}

/** The text in the middle of the chart. */
function chartMiddle(page: Page): Locator {
  return spread(page).locator("[data-slot=sunburst-middle]").filter({ visible: true });
}

/** Clicks in the middle of the chart, on its text, and then points at nothing. */
async function clickMiddle(page: Page): Promise<void> {
  await chartMiddle(page).scrollIntoViewIfNeeded();
  const box = (await chartMiddle(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(0, 0);
}

/** The month of the transactions of `insertOwnSpread`, which no other file opens. */
const SPREAD_MONTH = { from: "2023-11-01", to: "2023-11-30" };

type OwnSpreadRow = { amountMinor: bigint; parts: [string, bigint, string?][] };

/** Five expenses over every kind of row, and an inflow. */
const EVERY_KIND_OF_ROW: OwnSpreadRow[] = [
  // A split with a positive part: "Podkategoria 1" ends below zero.
  { amountMinor: -9000n, parts: [["Podkategoria 2", -12000n], ["Podkategoria 1", 3000n]] },
  // Booked on the root that has subcategories.
  { amountMinor: -2000n, parts: [["Kategoria B", -2000n]] },
  { amountMinor: -5000n, parts: [["Kategoria A", -4000n, "Etykieta 1"], ["Kategoria A", -1000n, "Bez etykiety"]] },
  { amountMinor: -700n, parts: [] },
  // The parts miss 1,50.
  { amountMinor: -1150n, parts: [["Podkategoria 2", -1000n]] },
  { amountMinor: 8000n, parts: [] },
];

/** One expense whose positive part takes the whole of "Kategoria B" below zero. */
const CATEGORY_BELOW_ZERO: OwnSpreadRow[] = [
  { amountMinor: -5000n, parts: [["Kategoria A", -8000n, "Etykieta 1"], ["Podkategoria 1", 3000n]] },
];

/**
 * Writes the transactions of `rows` in November 2023: the expenses with the
 * tag `spent`, and the inflows with the tag `received` alone.
 */
async function insertOwnSpread(
  spent: string,
  received: string,
  rows: readonly OwnSpreadRow[] = EVERY_KIND_OF_ROW,
): Promise<void> {
  await onDatabase(async (db) => {
    const [account] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.name, "bank 1"));
    const categoryIds = new Map(
      (await db.select({ id: categories.id, name: categories.name }).from(categories)).map(
        ({ id, name }) => [name, id],
      ),
    );
    const spentId = await insertTag(db, spent, "tag_5");
    const receivedId = await insertTag(db, received, "tag_6");
    for (const [index, { amountMinor, parts }] of rows.entries()) {
      const [transaction] = await db
        .insert(transactions)
        .values({
          accountId: account.id,
          bookingDate: `2023-11-${10 + index}`,
          amountMinor,
          description: `${OWN} rozkład ${index + 1}`,
          origin: "manual",
        })
        .returning({ id: transactions.id });
      await db.insert(transactionTags).values({
        transactionId: transaction.id,
        tagId: amountMinor < 0n ? spentId : receivedId,
      });
      for (const [category, partAmountMinor, label] of parts) {
        const categoryId = categoryIds.get(category);
        if (categoryId === undefined) {
          throw new Error(`No fixture category "${category}"`);
        }
        await db.insert(transactionParts).values({
          transactionId: transaction.id,
          categoryId,
          amountMinor: partAmountMinor,
          label,
          approved: false,
        });
      }
    }
  });
}

for (const [name, viewport] of [
  ["at 1280 px", { width: 1280, height: 800 }],
  ["at 390 px", { width: 390, height: 844 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("a tag found by a fragment is put on with Enter, and a removed one stays gone", async ({
      page,
    }) => {
      try {
        await openDetails(page);
        await field(page).pressSequentially("jazd");
        await expect(suggestions(page).getByRole("option")).toHaveText([
          "wyjazd A",
          "wyjazd B 2026",
          "Utwórz tag „jazd”",
        ]);
        await expect(card(page).getByRole("status")).toHaveText("Podpowiedzi: 3");
        await page.keyboard.press("Enter");
        await expectToast(page, "Dodano tag „wyjazd A”.", { type: "success" });
        await expect(chips(page)).toHaveText(["wyjazd A"]);

        // Ready for the next tag: empty, with the focus and without a list.
        await expect(field(page)).toBeFocused();
        await expect(field(page)).toHaveValue("");
        await expect(suggestions(page)).toHaveCount(0);

        await page.reload();
        await expect(chips(page)).toHaveText(["wyjazd A"]);
        await hydrated(page);
        await card(page).getByRole("button", { name: "Zdejmij tag „wyjazd A”" }).click();
        await expectToast(page, "Zdjęto tag „wyjazd A”.", { type: "success" });
        await expect(chips(page)).toHaveCount(0);
        await expect(field(page)).toBeFocused();

        await page.reload();
        await expect(card(page).getByText("Transakcja nie ma tagów.")).toBeVisible();
      } finally {
        await restoreTags();
      }
    });

    test("a new name makes a tag, which is suggested from then on", async ({ page }) => {
      try {
        await openDetails(page);
        await field(page).pressSequentially("  Wyjazd   Ł ");
        const create = suggestions(page).getByRole("option", { name: "Utwórz tag „Wyjazd Ł”" });
        await create.click();
        await expectToast(page, "Dodano tag „Wyjazd Ł”.", { type: "success" });
        await expect(chips(page)).toHaveText(["Wyjazd Ł"]);

        // The same name without its case and diacritics is that tag, chosen already.
        await field(page).pressSequentially("wyjazd l");
        await expect(suggestions(page)).toHaveCount(0);
        await expect(card(page).getByText("Ten tag jest już wybrany.")).toBeVisible();

        // Another transaction can take it.
        await page.goto("/transactions?q=Zakupy+8");
        await page.getByRole("link", { name: "Zakupy 8", exact: true }).click();
        await expect(card(page).getByText("Transakcja nie ma tagów.")).toBeVisible();
        await hydrated(page);
        await field(page).pressSequentially("wyjazd l");
        await expect(suggestions(page).getByRole("option")).toHaveText(["Wyjazd Ł"]);
      } finally {
        await restoreTags();
      }
    });

    test("a tag is put on and taken off in the panel of a row", async ({ page }) => {
      try {
        await signIn(page);
        await page.goto("/transactions?q=Zakupy+7");
        await expect(rowChips(page, DESCRIPTION)).toHaveCount(0);
        await openPanel(page, DESCRIPTION);
        await expect(page).toHaveURL("/transactions?q=Zakupy+7");
        await expect(panel(page).getByRole("region", { name: "Transakcja" })).toContainText(
          DESCRIPTION,
        );

        await panelField(page).pressSequentially("mont");
        await page.keyboard.press("Enter");
        await expectToast(page, "Dodano tag „remont”.", { type: "success" });
        await expect(panelChips(page)).toHaveText(["remont"]);
        await expect(panelField(page)).toBeFocused();

        // The first Escape closes the suggestions, the second the panel.
        await panelField(page).pressSequentially("wyj");
        await expect(panelSuggestions(page)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(panelSuggestions(page)).toHaveCount(0);
        await expect(panel(page)).toBeVisible();
        await expect(panelField(page)).toHaveValue("wyj");
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect(rowButton(page, DESCRIPTION)).toBeFocused();
        await expect(rowChips(page, DESCRIPTION)).toHaveText(["remont"]);

        // The panel opens again with the tag of the row, and takes it off.
        await openPanel(page, DESCRIPTION);
        await panel(page).getByRole("button", { name: "Zdejmij tag „remont”" }).click();
        await expectToast(page, "Zdjęto tag „remont”.", { type: "success" });
        await expect(panel(page).getByText("Transakcja nie ma tagów.")).toBeVisible();
        await panel(page).getByRole("button", { name: "Zamknij" }).click();
        await expect(panel(page)).toHaveCount(0);
        await expect(rowButton(page, DESCRIPTION)).toBeFocused();
        await expect(rowChips(page, DESCRIPTION)).toHaveCount(0);
      } finally {
        await restoreTags();
      }
    });

    test("the panel outlives its row, and the focus goes to the nearest row, then to the list", async ({
      page,
    }) => {
      try {
        await insertOwn(2);
        await signIn(page);
        await page.goto(OWN_LIST);
        await openPanel(page, `${OWN} 2`);
        await takeOutOfList(2);
        await panelField(page).pressSequentially("mont");
        await page.keyboard.press("Enter");
        await expectToast(page, "Dodano tag „remont”.", { type: "success" });
        await expect(page.getByText("Liczba transakcji: 1")).toBeAttached();

        // Still about its transaction, and it still saves.
        await expect(panel(page).getByText(`${OWN} 2`, { exact: true })).toBeVisible();
        await expect(panelChips(page)).toHaveText(["remont"]);
        await expect(panelField(page)).toBeFocused();
        await panelField(page).pressSequentially("jazd a");
        await page.keyboard.press("Enter");
        await expect(panelChips(page)).toHaveText(["remont", "wyjazd A"]);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect(rowButton(page, `${OWN} 1`)).toBeFocused();

        // The last row leaves: the empty state, with the panel still over it.
        await openPanel(page, `${OWN} 1`);
        await takeOutOfList(1);
        await panelField(page).pressSequentially("mont");
        await page.keyboard.press("Enter");
        await expect(page.getByText("Brak transakcji dla tych filtrów")).toBeAttached();
        await expect(panelChips(page)).toHaveText(["remont"]);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect(listBox(page)).toBeFocused();
      } finally {
        await restoreOwn();
      }
    });

    test("a panel closed before its answer gives the focus on when the row then leaves", async ({
      page,
    }) => {
      try {
        await insertOwn(3);
        await signIn(page);
        await page.goto(OWN_LIST);
        await openPanel(page, `${OWN} 3`);
        await takeOutOfList(3);
        const release = await holdAnswers(page);
        await panelField(page).pressSequentially("mont");
        await page.keyboard.press("Enter");
        await expect(panelField(page)).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        // The row is still there, so its button has the focus until it goes.
        await expect(rowButton(page, `${OWN} 3`)).toBeFocused();

        release();
        await expectToast(page, "Dodano tag „remont”.", { type: "success" });
        await expect(rowButton(page, `${OWN} 3`)).toHaveCount(0);
        await expect(rowButton(page, `${OWN} 2`)).toBeFocused();
      } finally {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await restoreOwn();
      }
    });

    test("two tags chosen by typing filter the list, which shows its sums, and the page of a transaction leads to it", async ({
      page,
    }) => {
      const ids = await fixtureTagIds();
      await signIn(page);
      await page.goto("/transactions");
      await hydrated(page, filterField(page));

      // Finds tags by a fragment and never offers to make one.
      await filterField(page).pressSequentially("jazd");
      const options = filterForm(page).getByRole("listbox", { name: "Podpowiedzi tagów" });
      await expect(options.getByRole("option")).toHaveText(["wyjazd A", "wyjazd B 2026"]);
      // Enter takes the tag and does not send the form.
      await page.keyboard.press("Enter");
      await expect(filterChips(page)).toHaveText(["wyjazd A"]);
      await expect(filterField(page)).toBeFocused();
      await expect(filterField(page)).toHaveValue("");
      await expect(page).toHaveURL("/transactions");

      await filterForm(page).getByRole("button", { name: "Pokaż" }).click();
      await expect(page).toHaveURL(`/transactions?tag=${ids.get("wyjazd A")}`);
      await expect(page.getByText("Liczba transakcji: 3")).toBeVisible();
      await expect(shownDescriptions(page)).toHaveText(["Wydatek w euro", "Zakupy 4", "Zakupy 3"]);
      // Per currency, never added across currencies.
      await expect(sums(page)).toHaveText([
        `Wpływy0,00${NBSP}€Wydatki-42,00${NBSP}€Razem-42,00${NBSP}€`,
        `Wpływy0,00${NBSP}złWydatki-20,70${NBSP}złRazem-20,70${NBSP}zł`,
      ]);

      // A second tag: two parameters, and the transaction with both listed once.
      await expect(filterChips(page)).toHaveText(["wyjazd A"]);
      await filterField(page).pressSequentially("2026");
      await page.keyboard.press("Enter");
      await expect(filterChips(page)).toHaveText(["wyjazd A", "wyjazd B 2026"]);
      await filterForm(page).getByRole("button", { name: "Pokaż" }).click();
      const both = [ids.get("wyjazd A"), ids.get("wyjazd B 2026")].sort();
      await expect(page).toHaveURL(`/transactions?tag=${both[0]}&tag=${both[1]}`);
      expect(tagParams(page)).toEqual(both);
      await expect(page.getByText("Liczba transakcji: 3")).toBeVisible();

      // A state keeps the tags, and the page of a transaction leads back to the same list.
      await page
        .getByRole("navigation", { name: "Stan klasyfikacji" })
        .filter({ visible: true })
        .getByRole("link", { name: "Zatwierdzone" })
        .click();
      await expect(page).toHaveURL(
        `/transactions?tag=${both[0]}&tag=${both[1]}&state=approved`,
      );
      await page.getByRole("link", { name: "Zakupy 4", exact: true }).click();
      await expect(chips(page)).toHaveText(["wyjazd A", "wyjazd B 2026"]);
      await page.getByRole("link", { name: "← Transakcje" }).filter({ visible: true }).click();
      await expect(page).toHaveURL(
        `/transactions?tag=${both[0]}&tag=${both[1]}&state=approved`,
      );

      // A chip taken out of the filter gives the focus to the field.
      await expect(filterChips(page)).toHaveText(["wyjazd A", "wyjazd B 2026"]);
      await filterForm(page)
        .getByRole("button", { name: "Usuń z filtra tag „wyjazd A”" })
        .click();
      await expect(filterChips(page)).toHaveText(["wyjazd B 2026"]);
      await expect(filterField(page)).toBeFocused();
      await filterForm(page).getByRole("button", { name: "Pokaż" }).click();
      await expect(page).toHaveURL(
        `/transactions?tag=${ids.get("wyjazd B 2026")}&state=approved`,
      );
      await expect(shownDescriptions(page)).toHaveText(["Zakupy 4"]);

      await filterForm(page).getByRole("link", { name: "Wyczyść filtry" }).click();
      await expect(page).toHaveURL("/transactions");
      await expect(filterChips(page)).toHaveCount(0);

      // A chip on the page of a transaction leads to the list of its tag.
      await page.goto("/transactions?q=Zakupy+4");
      await page.getByRole("link", { name: "Zakupy 4", exact: true }).click();
      await chips(page).getByRole("link", { name: "wyjazd B 2026" }).click();
      await expect(page).toHaveURL(`/transactions?tag=${ids.get("wyjazd B 2026")}`);
      await expect(filterChips(page)).toHaveText(["wyjazd B 2026"]);
      await expect(shownDescriptions(page)).toHaveText(["Zakupy 4"]);
    });

    test("the filtered tag taken off in the open panel takes its row away, and the panel stays usable", async ({
      page,
    }) => {
      try {
        await insertOwn(2);
        await tagOwn();
        await signIn(page);
        await page.goto(await repairList());
        await expect(shownDescriptions(page)).toHaveText([`${OWN} 1`, `${OWN} 2`]);
        await openPanel(page, `${OWN} 2`);
        await panel(page).getByRole("button", { name: "Zdejmij tag „remont”" }).click();
        await expectToast(page, "Zdjęto tag „remont”.", { type: "success" });
        await expect(page.getByText("Liczba transakcji: 1")).toBeAttached();
        await expect(rowChips(page, `${OWN} 2`)).toHaveCount(0);

        // Still about its transaction, and it still saves.
        await expect(panel(page).getByText(`${OWN} 2`, { exact: true })).toBeVisible();
        await expect(panel(page).getByText("Transakcja nie ma tagów.")).toBeVisible();
        await expect(panelField(page)).toBeFocused();
        await panelField(page).pressSequentially("jazd a");
        await page.keyboard.press("Enter");
        await expect(panelChips(page)).toHaveText(["wyjazd A"]);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect(shownDescriptions(page)).toHaveText([`${OWN} 1`]);
        // The nearest earlier row.
        await expect(rowButton(page, `${OWN} 1`)).toBeFocused();
      } finally {
        await restoreOwn();
      }
    });

    test("the filtered tag taken off in a panel closed before the answer gives the focus to the nearest earlier row, then to the list", async ({
      page,
    }) => {
      try {
        await insertOwn(2);
        await tagOwn();
        await signIn(page);
        await page.goto(await repairList());

        for (const [n, next] of [
          [2, rowButton(page, `${OWN} 1`)],
          [1, listBox(page)],
        ] as const) {
          await openPanel(page, `${OWN} ${n}`);
          const release = await holdAnswers(page);
          await panel(page).getByRole("button", { name: "Zdejmij tag „remont”" }).click();
          await expect(panelField(page)).toBeDisabled();
          await page.keyboard.press("Escape");
          await expect(panel(page)).toHaveCount(0);
          // The row is still there, so its button has the focus until it goes.
          await expect(rowButton(page, `${OWN} ${n}`)).toBeFocused();

          release();
          await expect(rowButton(page, `${OWN} ${n}`)).toHaveCount(0);
          await expect(next).toBeFocused();
          await page.unrouteAll({ behavior: "wait" });
        }
        await expect(page.getByText("Brak transakcji dla tych filtrów")).toBeVisible();
      } finally {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await restoreOwn();
      }
    });

    test("a panel opened again before the answer shows the tag once it is saved", async ({
      page,
    }) => {
      try {
        await insertOwn(1);
        await signIn(page);
        await page.goto(OWN_LIST);
        await openPanel(page, `${OWN} 1`);
        const release = await holdAnswers(page);
        await panelField(page).pressSequentially("mont");
        await page.keyboard.press("Enter");
        await expect(panelField(page)).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await openPanel(page, `${OWN} 1`);
        await expect(panelChips(page)).toHaveCount(0);

        release();
        await expect(panelChips(page)).toHaveText(["remont"]);
      } finally {
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await restoreOwn();
      }
    });

    test("two chosen transactions get a new tag in one batch, and the list comes back with its search", async ({
      page,
    }) => {
      const list = `/transactions?${new URLSearchParams({ q: "Ten sam dzień" })}`;
      const earlier = "Ten sam dzień, wcześniej w źródle";
      const later = "Ten sam dzień, później w źródle";
      const choose = async () => {
        await hydrated(page, rowCheckbox(page, earlier));
        await rowCheckbox(page, earlier).check();
        await rowCheckbox(page, later).check();
        await bar(page).getByRole("link", { name: "Tagi…", exact: true }).click();
        await expect(page).toHaveURL(
          /\/transactions\/tags\?q=.*&id=[0-9a-f-]{36}&id=[0-9a-f-]{36}$/,
        );
        await expect(bulkForm(page)).toBeVisible();
        await hydrated(page, bulkField(page));
      };
      try {
        await signIn(page);
        await page.goto(list);
        await expect(bar(page).getByRole("button", { name: "Tagi…", exact: true })).toBeDisabled();
        await choose();
        await expect(page.getByText("Wybrano 2 transakcje").filter({ visible: true })).toBeVisible();
        await expect(bulkForm(page).getByRole("radio", { name: "Dodaj" })).toBeChecked();
        const submit = bulkForm(page).getByRole("button", { name: "Dodaj tagi" });
        await expect(submit).toBeDisabled();

        await bulkField(page).pressSequentially("wyjazd C");
        await bulkOptions(page).filter({ hasText: "Utwórz tag „wyjazd C”" }).click();
        await expect(bulkChosen(page)).toHaveText(["wyjazd CnowyZ tym tagiem: 0 z 2"]);
        await expect(bulkField(page)).toBeFocused();
        // Chosen already, whatever its case, and Enter sends nothing.
        await bulkField(page).pressSequentially("Wyjazd c");
        await expect(bulkForm(page).getByText("Ten tag jest już wybrany.")).toBeVisible();
        await page.keyboard.press("Enter");
        await expect(bulkChosen(page)).toHaveCount(1);
        await bulkField(page).fill("");
        await page.keyboard.press("Escape");

        await submit.click();
        await expect(page).toHaveURL(list);
        await expectRedirectToast(page, "Dodano tagi do 2 transakcji.", { type: "success" });
        await expect(rowChips(page, earlier)).toHaveText(["wyjazd C"]);
        await expect(rowChips(page, later)).toHaveText(["wyjazd C"]);

        // The same two again: the tag is there now, and the form starts empty.
        await choose();
        await expect(bulkChosen(page)).toHaveCount(0);
        await bulkField(page).pressSequentially("wyjazd c");
        await expect(bulkOptions(page)).toHaveText(["wyjazd C"]);
        await page.keyboard.press("Enter");
        await expect(bulkChosen(page)).toHaveText(["wyjazd CZ tym tagiem: 2 z 2"]);
        await bulkForm(page).getByRole("button", { name: "Dodaj tagi" }).click();
        await expect(page).toHaveURL(list);
        await expectToast(page, "Nic się nie zmieniło: wybrane transakcje mają już te tagi.", {
          type: "success",
        });
        // Not kept from the last time without a load of the page in between.
        await choose();
        await expect(bulkChosen(page)).toHaveCount(0);

        // One entry for each transaction, both leading to one batch.
        await page.goto("/history?kind=transaction_tags_changed");
        const entries = page
          .locator("tbody tr, ul[aria-label='Wpisy historii'] > li")
          .filter({ visible: true });
        const links = [0, 1].map((n) =>
          entries.nth(n).getByRole("link", { name: "Cała partia (2)" }),
        );
        const batch = await links[0].getAttribute("href");
        expect(batch).toMatch(/batch=[0-9a-f-]{36}$/);
        await expect(links[1]).toHaveAttribute("href", batch ?? "");
        await links[0].click();
        await expect(page.getByText("Partia: 2 wpisy", { exact: true })).toBeVisible();
        await expect(entries).toHaveCount(2);
        await expect(entries.filter({ hasText: "Dodano: wyjazd C" })).toHaveCount(2);
        const tagged = await entries
          .locator('a[href^="/transactions/"]')
          .evaluateAll((all) => all.map((link) => link.getAttribute("href")));
        expect(new Set(tagged).size).toBe(2);
      } finally {
        await restoreTags();
      }
    });

    test("every transaction of the filter gets two tags, and only a tag they have is taken off", async ({
      page,
    }) => {
      try {
        await insertOwn(3);
        const id = await insertOwnTag("tag e2e", "tag_5", 1);
        await signIn(page);
        await openBulkOfFilter(page, OWN_LIST);
        await expect(page.getByText("Wybrano 3 transakcje").filter({ visible: true })).toBeVisible();

        for (const text of ["tag e2e", "mont", "tag e2e nowy"]) {
          await bulkField(page).pressSequentially(text);
          await page.keyboard.press("Enter");
        }
        const toAdd = [
          "remontZ tym tagiem: 0 z 3",
          "tag e2eZ tym tagiem: 1 z 3",
          "tag e2e nowynowyZ tym tagiem: 0 z 3",
        ];
        await expect(bulkChosen(page)).toHaveText(toAdd);

        // Taking off offers and keeps only what the transactions have; what was
        // chosen to put on is back with "Dodaj".
        await chooseChange(page, "Zdejmij");
        await expect(bulkChosen(page)).toHaveText(["tag e2eZ tym tagiem: 1 z 3"]);
        await bulkField(page).pressSequentially("mont");
        await expect(bulkOptions(page)).toHaveCount(0);
        await expect(bulkForm(page).getByText("Brak pasujących tagów do wyboru.")).toBeVisible();
        await bulkField(page).fill("");
        await chooseChange(page, "Dodaj");
        await expect(bulkChosen(page)).toHaveText(toAdd);
        await bulkForm(page).getByRole("button", { name: "Usuń z wyboru tag „tag e2e nowy”" }).click();
        await expect(bulkChosen(page)).toHaveText(toAdd.slice(0, 2));
        await expect(bulkField(page)).toBeFocused();

        await bulkForm(page).getByRole("button", { name: "Dodaj tagi" }).click();
        await expect(page).toHaveURL(OWN_LIST);
        await expectToast(page, "Dodano tagi do 3 transakcji.", { type: "success" });
        for (const n of [1, 2, 3]) {
          await expect(rowChips(page, `${OWN} ${n}`)).toHaveText(["remont", "tag e2e"]);
        }

        // From the list filtered by the tag, whose rows then leave it.
        await openBulkOfFilter(page, `/transactions?tag=${id}`);
        await chooseChange(page, "Zdejmij");
        await bulkField(page).click();
        await expect(bulkOptions(page)).toHaveText(["remont", "tag e2e"]);
        await bulkOptions(page).filter({ hasText: "tag e2e" }).click();
        await bulkForm(page).getByRole("button", { name: "Zdejmij tagi" }).click();
        await expect(page).toHaveURL(`/transactions?tag=${id}`);
        await expectToast(page, "Zdjęto tagi z 3 transakcji.", { type: "success" });
        await expect(page.getByText("Brak transakcji dla tych filtrów")).toBeVisible();
        await page.goto(OWN_LIST);
        await expect(rowChips(page, `${OWN} 1`)).toHaveText(["remont"]);
      } finally {
        await restoreOwn();
      }
    });

    test("a refused change of many keeps the chosen tags and shows the page as it is now", async ({
      page,
    }) => {
      try {
        await insertOwn(2);
        await insertOwnTag("tag e2e", "tag_5", 0);
        await signIn(page);
        await openBulkOfFilter(page, OWN_LIST);
        for (const text of ["mont", "tag e2e", "wyjazd C"]) {
          await bulkField(page).pressSequentially(text);
          await page.keyboard.press("Enter");
        }
        await expect(bulkChosen(page)).toHaveCount(3);

        // A transaction leaves the filter meanwhile.
        await takeOutOfList(2);
        await bulkForm(page).getByRole("button", { name: "Dodaj tagi" }).click();
        await expectToast(page, /^Liczba transakcji zmieniła się od otwarcia tej strony/, {
          type: "error",
        });
        await expect(page.getByText("Wybrano 1 transakcję").filter({ visible: true })).toBeVisible();
        await expect(bulkChosen(page)).toHaveText([
          "remontZ tym tagiem: 0 z 1",
          "tag e2eZ tym tagiem: 0 z 1",
          "wyjazd CnowyZ tym tagiem: 0 z 1",
        ]);
        await closeToasts(page);

        // A chosen tag is deleted meanwhile, and a new one was made elsewhere.
        await onDatabase((db) => db.delete(tags).where(eq(tags.name, "tag e2e")));
        await insertOwnTag("Wyjazd c", "tag_6", 1);
        await bulkForm(page).getByRole("button", { name: "Dodaj tagi" }).click();
        await expectToast(page, /^Któregoś z wybranych tagów już nie ma/, { type: "error" });
        await expect(bulkField(page)).toHaveAccessibleDescription(
          /^Któregoś z wybranych tagów już nie ma/,
        );
        await expect(bulkChosen(page)).toHaveText([
          "remontZ tym tagiem: 0 z 1",
          "Wyjazd cZ tym tagiem: 1 z 1",
        ]);

        await bulkForm(page).getByRole("button", { name: "Dodaj tagi" }).click();
        await expect(page).toHaveURL(OWN_LIST);
        await expectToast(page, "Dodano tagi do 1 transakcji.", { type: "success" });
        await expect(rowChips(page, `${OWN} 1`)).toHaveText(["remont", "Wyjazd c"]);
      } finally {
        await restoreOwn();
      }
    });

    test("a refused removal from chosen rows stays a removal, and the next press takes the tag off", async ({
      page,
    }) => {
      try {
        await insertOwn(3);
        await insertOwnTag("tag e2e", "tag_5", 1);
        await signIn(page);
        await page.goto(OWN_LIST);
        await openBulkOfRows(page, [1, 2, 3]);
        await chooseChange(page, "Zdejmij");
        await bulkField(page).pressSequentially("tag e2e");
        await page.keyboard.press("Enter");
        await expect(bulkChosen(page)).toHaveText(["tag e2eZ tym tagiem: 1 z 3"]);

        // One of the chosen transactions is deleted meanwhile.
        await onDatabase((db) =>
          db.delete(transactions).where(eq(transactions.description, `${OWN} 3`)),
        );
        await bulkForm(page).getByRole("button", { name: "Zdejmij tagi" }).click();
        await expectToast(page, /^Liczba transakcji zmieniła się od otwarcia tej strony/, {
          type: "error",
        });
        await expect(page.getByText("Wybrano 2 transakcje").filter({ visible: true })).toBeVisible();
        await expect(bulkForm(page).getByRole("radio", { name: "Zdejmij" })).toBeChecked();
        await expect(bulkChosen(page)).toHaveText(["tag e2eZ tym tagiem: 1 z 2"]);

        await bulkForm(page).getByRole("button", { name: "Zdejmij tagi" }).click();
        await expect(page).toHaveURL(OWN_LIST);
        await expectToast(page, "Zdjęto tagi z 1 transakcji.", { type: "success" });
        for (const n of [1, 2]) {
          await expect(rowButton(page, `${OWN} ${n}`)).toBeVisible();
          await expect(rowChips(page, `${OWN} ${n}`)).toHaveCount(0);
        }
      } finally {
        await restoreOwn();
      }
    });

    test("a change cancelled for some transactions does not wait for others", async ({ page }) => {
      try {
        await insertOwn(4);
        await insertOwnTag("tag e2e", "tag_5", 4);
        await signIn(page);
        await page.goto(OWN_LIST);
        await openBulkOfRows(page, [1, 2]);
        await chooseChange(page, "Zdejmij");
        await bulkField(page).pressSequentially("tag e2e");
        await page.keyboard.press("Enter");
        await expect(bulkChosen(page)).toHaveCount(1);
        await bulkForm(page).getByRole("link", { name: "Anuluj" }).click();
        await expect(page).toHaveURL(OWN_LIST);

        // The list kept its choice, which is the way back after "Anuluj".
        for (const n of [1, 2]) {
          await rowCheckbox(page, `${OWN} ${n}`).uncheck();
        }
        await openBulkOfRows(page, [3, 4]);
        await expect(page.getByText("Wybrano 2 transakcje").filter({ visible: true })).toBeVisible();
        await expect(bulkForm(page).getByRole("radio", { name: "Dodaj" })).toBeChecked();
        await expect(bulkChosen(page)).toHaveCount(0);
      } finally {
        await restoreOwn();
      }
    });

    test("the page of tags lists them with their transactions and leads to those", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto("/tags");
      await expect(page.getByRole("heading", { level: 1, name: "Tagi" })).toBeVisible();
      await expect(tagRows(page)).toHaveText([
        /^remont\s*Bez transakcji\s*Edytuj$/,
        /^wyjazd A\s*3 transakcje\s*Edytuj$/,
        /^wyjazd B 2026\s*1 transakcja\s*Edytuj$/,
      ]);
      // No transaction, no link to them.
      await expect(tagRow(page, "remont").getByRole("link")).toHaveCount(1);

      await page.getByRole("link", { name: "3 transakcje z tagiem „wyjazd A”" }).click();
      await expect(page).toHaveURL(
        `/transactions?tag=${(await fixtureTagIds()).get("wyjazd A")}`,
      );
      await expect(shownDescriptions(page)).toHaveText(["Wydatek w euro", "Zakupy 4", "Zakupy 3"]);
    });

    test("the two tabs of the page switch by links, and the spread shows what each tag spent", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto("/tags");
      const list = views(page).getByRole("link", { name: "Lista", exact: true });
      const chart = views(page).getByRole("link", { name: "Rozkład", exact: true });
      await expect(list).toHaveAttribute("aria-current", "page");
      await expect(chart).not.toHaveAttribute("aria-current");
      await expect(spread(page)).toHaveCount(0);

      await chart.click();
      await expect(page).toHaveURL("/tags?view=spread");
      await expect(chart).toHaveAttribute("aria-current", "page");
      await expect(list).not.toHaveAttribute("aria-current");
      await expect(slice(page, "Wszystkie tagi")).toBeVisible();
      // "Zakupy 4" has both tags, so it is once in the total and twice in the tags.
      await expect(sliceAmount(page, "Wydatki")).toHaveText("20,70 zł");
      await expect(
        spread(page).getByText(
          "Tagi razem dają 31,10 zł, a wydano 20,70 zł, bo transakcja z kilkoma tagami liczy się w każdym z nich.",
        ),
      ).toBeVisible();
      // "remont" has no transaction, so it has no row.
      await expect(spreadRows(page)).toHaveText([
        /^wyjazd A.*20,70\szł.*66,56%.*0,00\szł.*-20,70\szł.*Pokaż transakcje$/,
        /^wyjazd B 2026.*10,40\szł.*33,44%.*0,00\szł.*-10,40\szł.*Pokaż transakcje$/,
      ]);
      // Nothing is wider than the page.
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);

      await list.click();
      await expect(page).toHaveURL("/tags");
      await expect(tagRows(page)).toHaveCount(fixtureTags.length);
    });

    test("the keyboard zooms into a tag and a category and back, with the focus on the heading", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto("/tags?view=spread");
      await hydrated(page, zoomButton(page, "wyjazd A"));
      const back = spread(page).getByRole("button", { name: "Wróć do wszystkich tagów" });
      const up = spread(page).getByRole("button", { name: /^Poziom wyżej: / });
      await expect(back).toHaveCount(0);

      await zoomButton(page, "wyjazd A").focus();
      await page.keyboard.press("Enter");
      await expect(slice(page, "wyjazd A")).toBeFocused();
      await expect(slice(page, "wyjazd A")).toHaveCSS("outline-style", "solid");
      await expect(sliceAmount(page, "Wydatki")).toHaveText("20,70 zł");
      await expect(sliceAmount(page, "Wpływy")).toHaveText("0,00 zł");
      await expect(sliceAmount(page, "Razem")).toHaveText("-20,70 zł");
      await expect(spreadRows(page)).toHaveText([/^Kategoria B.*20,70\szł.*100,00%/]);
      await expect(back).toBeVisible();
      await expect(up).toHaveCount(0);

      await zoomButton(page, "Kategoria B").focus();
      await page.keyboard.press("Enter");
      await expect(slice(page, "Kategoria B")).toBeFocused();
      await expect(sliceAmount(page, "Wpływy")).toHaveCount(0);
      await expect(
        spread(page).getByText(/^Lista liczy całe transakcje, więc przy podzielonych/),
      ).toBeVisible();
      await expect(spreadRows(page)).toHaveText([/^Podkategoria 2.*20,70\szł.*100,00%/]);
      await expect(zoomButton(page, "Podkategoria 2")).toHaveCount(0);

      await expect(up).toHaveAccessibleName("Poziom wyżej: wyjazd A");
      await up.focus();
      await page.keyboard.press("Enter");
      await expect(slice(page, "wyjazd A")).toBeFocused();

      await back.focus();
      await page.keyboard.press("Enter");
      await expect(slice(page, "Wszystkie tagi")).toBeFocused();
      await expect(spreadRows(page)).toHaveCount(2);
    });

    test("a tag leads to its list with the same expense, and the zoom is there on the way back", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto("/tags?view=spread");
      await expect(
        spread(page).getByRole("link", { name: "Pokaż transakcje: wyjazd B 2026", exact: true }),
      ).toBeVisible();
      await hydrated(page, zoomButton(page, "wyjazd A"));
      await zoomButton(page, "wyjazd A").click();
      await expect(sliceAmount(page, "Wydatki")).toHaveText("20,70 zł");

      await spread(page).getByRole("link", { name: "Pokaż transakcje", exact: true }).click();
      await expect(page).toHaveURL(
        `/transactions?tag=${(await fixtureTagIds()).get("wyjazd A")}&currency=PLN`,
      );
      await expect(shownDescriptions(page)).toHaveText(["Zakupy 4", "Zakupy 3"]);
      await expect(sums(page)).toHaveText([/Wpływy\s*0,00\szł\s*Wydatki\s*-20,70\szł\s*Razem\s*-20,70\szł/]);

      await page.goBack();
      await expect(page).toHaveURL("/tags?view=spread");
      await expect(slice(page, "wyjazd A")).toBeVisible();
      await expect(spreadRows(page)).toHaveText([/^Kategoria B/]);
    });

    test("the form narrows the spread to dates and a currency, and the zoom starts again", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto("/tags?view=spread");
      await hydrated(page, zoomButton(page, "wyjazd A"));
      await zoomButton(page, "wyjazd A").click();
      await expect(slice(page, "wyjazd A")).toBeVisible();

      const from = page.getByLabel("Od", { exact: true }).filter({ visible: true });
      const to = page.getByLabel("Do", { exact: true }).filter({ visible: true });
      const currency = page.getByRole("combobox", { name: "Waluta", exact: true });
      const show = page.getByRole("button", { name: "Pokaż", exact: true });
      await expect(from).toHaveValue("");
      await expect(currency).toHaveValue("PLN");

      // The day of "Wydatek w euro": the first and the last day count.
      await from.fill("2026-03-05");
      await to.fill("2026-03-05");
      await currency.selectOption("EUR");
      await show.click();
      await expect(page).toHaveURL("/tags?view=spread&from=2026-03-05&to=2026-03-05&currency=EUR");
      await expect(slice(page, "Wszystkie tagi")).toBeVisible();
      await expect(sliceAmount(page, "Wydatki")).toHaveText("42,00 €");
      await expect(spreadRows(page)).toHaveText([/^wyjazd A.*42,00\s€.*100,00%/]);
      await expect(from).toHaveValue("2026-03-05");

      // No tagged expense in PLN that day, and a link back to the currency that has one.
      await currency.selectOption("PLN");
      await show.click();
      await expect(page).toHaveURL("/tags?view=spread&from=2026-03-05&to=2026-03-05&currency=PLN");
      await expect(spread(page).getByText("Brak transakcji z tagami")).toBeVisible();
      await spread(page).getByRole("link", { name: "Pokaż EUR", exact: true }).click();
      await expect(page).toHaveURL("/tags?view=spread&from=2026-03-05&to=2026-03-05&currency=EUR");
      await expect(spreadRows(page)).toHaveText([/^wyjazd A.*42,00\s€/]);
      await expect(currency).toHaveValue("EUR");
    });

    test("every kind of row of the spread adds up to its tag, and the wider lists are explained", async ({
      page,
    }) => {
      try {
        await insertOwnSpread("tag e2e rozkład", "tag e2e wpływ");
        await signIn(page);
        await page.goto(`/tags?${new URLSearchParams({ view: "spread", ...SPREAD_MONTH })}`);
        const noSlice = spread(page).getByText("Kwota zero lub poniżej zera nie ma wycinka");
        const directList = spread(page).getByText(/^Link przy „Bezpośrednio w kategorii”/);
        const remainderList = spread(page).getByText(/^Link przy „Niezgodna różnica”/);
        await expect(spreadRows(page)).toHaveText([
          /^tag e2e rozkład.*178,50\szł.*100,00%.*0,00\szł.*-178,50\szł/,
          /^tag e2e wpływ.*0,00\szł.*—.*80,00\szł.*80,00\szł/,
        ]);
        await expect(noSlice).toBeVisible();
        // No transaction has two tags here, so nothing has to be explained.
        await expect(spread(page).getByText(/^Tagi razem dają/)).toHaveCount(0);
        // A tag with inflows only does not unfold.
        await expect(zoomButton(page, "tag e2e wpływ")).toHaveCount(0);

        await hydrated(page, zoomButton(page, "tag e2e rozkład"));
        await zoomButton(page, "tag e2e rozkład").click();
        await expect(spreadRows(page)).toHaveText([
          /^Kategoria B.*120,00\szł.*67,23%/,
          /^Kategoria A.*50,00\szł.*28,01%/,
          /^Bez kategorii.*7,00\szł.*3,92%/,
          /^Niezgodna różnica.*1,50\szł.*0,84%/,
        ]);
        await expect(remainderList).toBeVisible();
        await expect(noSlice).toHaveCount(0);

        await zoomButton(page, "Kategoria A").click();
        await expect(spreadRows(page)).toHaveText([
          /^Etykieta 1.*40,00\szł.*80,00%/,
          /^Bez etykiety.*10,00\szł.*20,00%/,
        ]);
        await spread(page).getByRole("button", { name: "Poziom wyżej: tag e2e rozkład" }).click();

        await zoomButton(page, "Kategoria B").click();
        await expect(spreadRows(page)).toHaveText([
          /^Podkategoria 2.*130,00\szł.*86,67%/,
          /^Bezpośrednio w kategorii.*20,00\szł.*13,33%/,
          /^Podkategoria 1.*-30,00\szł.*—/,
        ]);
        await expect(directList).toBeVisible();
        await expect(remainderList).toHaveCount(0);
        await expect(noSlice).toBeVisible();
      } finally {
        await restoreTags();
      }
    });

    test("a click in the chart and a zoom in the table move both together, and the middle leads up", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto("/tags?view=spread");
      const categoryB = await chartSlice(page, "wyjazd A", "Kategoria B");
      const subcategory = await chartSlice(page, "wyjazd A", "Kategoria B", "Podkategoria 2");
      // Two tags with a category and a subcategory each: three rings, or two on a phone.
      const threeRings = viewport.width >= 768;
      await expect(chartSlices(page)).toHaveCount(threeRings ? 6 : 4);
      await expect(subcategory).toHaveCount(threeRings ? 1 : 0);
      // What was spent, not the sum of the slices, and no share.
      await expect(chartMiddle(page)).toHaveText(/^Wszystkie tagi20,70\szł$/);

      await clickSlice(page, await chartSlice(page, "wyjazd A"));
      await expect(slice(page, "wyjazd A")).toBeVisible();
      await expect(slice(page, "wyjazd A")).not.toBeFocused();
      await expect(spreadRows(page)).toHaveText([/^Kategoria B.*20,70\szł/]);
      await expect(chartSlices(page)).toHaveCount(2);
      await expect(subcategory).toHaveCount(1);
      await expect(chartMiddle(page)).toHaveText(/^wyjazd A20,70\szł$/);

      await zoomButton(page, "Kategoria B").click();
      await expect(slice(page, "Kategoria B")).toBeFocused();
      await expect(chartSlices(page)).toHaveCount(1);
      await expect(categoryB).toHaveCount(0);
      await expect(subcategory).toHaveCount(1);
      await expect(chartMiddle(page)).toHaveText(/^Kategoria B20,70\szł$/);

      // One level at a time, as "Poziom wyżej".
      await clickMiddle(page);
      await expect(slice(page, "wyjazd A")).toBeVisible();
      await expect(spreadRows(page)).toHaveText([/^Kategoria B/]);
      await expect(chartSlices(page)).toHaveCount(2);
      await clickMiddle(page);
      await expect(slice(page, "Wszystkie tagi")).toBeVisible();
      await expect(spreadRows(page)).toHaveCount(2);
      // There is nothing above.
      await clickMiddle(page);
      await expect(slice(page, "Wszystkie tagi")).toBeVisible();

      // A slice of an outer ring is opened at once.
      await clickSlice(page, categoryB);
      await expect(slice(page, "Kategoria B")).toBeVisible();
      await expect(spreadRows(page)).toHaveText([/^Podkategoria 2/]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
    });

    test("a slice that does not unfold is chosen with its row, and one step up only clears the choice", async ({
      page,
    }) => {
      try {
        await insertOwnSpread("tag e2e rozkład", "tag e2e wpływ");
        await signIn(page);
        await page.goto(`/tags?${new URLSearchParams({ view: "spread", ...SPREAD_MONTH })}`);
        const tag = "tag e2e rozkład";
        const chosenRow = spread(page).locator("[aria-current=true]").filter({ visible: true });
        const up = spread(page).getByRole("button", { name: /^Poziom wyżej: / });
        const wholeCategory = [
          /^Podkategoria 2.*130,00\szł/,
          /^Bezpośrednio w kategorii.*20,00\szł/,
          /^Podkategoria 1.*-30,00\szł/,
        ];
        // The tag with inflows only has no slice.
        await expect(await chartSlice(page, "tag e2e wpływ")).toHaveCount(0);
        await clickSlice(page, await chartSlice(page, tag));
        await expect(slice(page, tag)).toBeVisible();

        // A slice of the outer ring: 130 of the 150 above zero in 120 of 178,50.
        const subcategory = await chartSlice(page, tag, "Kategoria B", "Podkategoria 2");
        await pointAt(page, subcategory);
        await expect(chartMiddle(page)).toHaveText(/^Podkategoria 2130,00\szł58,26%$/);
        // Below zero, so only the table has it.
        await expect(await chartSlice(page, tag, "Kategoria B", "Podkategoria 1")).toHaveCount(0);
        await page.mouse.move(0, 0);
        await expect(chartMiddle(page)).toHaveText(/^tag e2e rozkład178,50\szł$/);

        await clickSlice(page, subcategory);
        await expect(slice(page, "Podkategoria 2")).toBeVisible();
        await expect(sliceAmount(page, "Wydatki")).toHaveText(/^130,00\szł$/);
        await expect(
          spread(page).getByRole("link", { name: "Pokaż transakcje", exact: true }),
        ).toHaveAttribute("href", /&category=[0-9a-f-]{36}/);
        await expect(spreadRows(page)).toHaveText(wholeCategory);
        await expect(chosenRow).toHaveText([/^Podkategoria 2/]);
        await expect(chartSlices(page)).toHaveCount(2);
        await expect(chartMiddle(page)).toHaveText(/^Podkategoria 2130,00\szł86,67%$/);

        await expect(up).toHaveAccessibleName("Poziom wyżej: Kategoria B");
        await up.click();
        await expect(slice(page, "Kategoria B")).toBeFocused();
        await expect(chosenRow).toHaveCount(0);
        await expect(spreadRows(page)).toHaveText(wholeCategory);
        await expect(chartSlices(page)).toHaveCount(2);

        // Its list is wider, which is said once, with the amounts of the slice.
        await clickSlice(
          page,
          await chartSlice(page, tag, "Kategoria B", "Bezpośrednio w kategorii"),
        );
        await expect(slice(page, "Bezpośrednio w kategorii")).toBeVisible();
        await expect(chosenRow).toHaveText([/^Bezpośrednio w kategorii/]);
        await expect(spread(page).getByText(/^Link przy „Bezpośrednio w kategorii”/)).toHaveCount(1);
        await expect(spread(page).getByText(/^Lista liczy całe transakcje/)).toHaveCount(0);

        // The middle takes the same two steps.
        await clickMiddle(page);
        await expect(slice(page, "Kategoria B")).toBeVisible();
        await expect(chosenRow).toHaveCount(0);
        await expect(spreadRows(page)).toHaveText(wholeCategory);
        await clickMiddle(page);
        await expect(slice(page, tag)).toBeVisible();

        await clickSlice(page, await chartSlice(page, tag, "Bez kategorii"));
        await expect(slice(page, "Bez kategorii")).toBeVisible();
        await expect(up).toHaveAccessibleName(`Poziom wyżej: ${tag}`);
        await spread(page).getByRole("button", { name: "Wróć do wszystkich tagów" }).click();
        await expect(slice(page, "Wszystkie tagi")).toBeFocused();
      } finally {
        await restoreTags();
      }
    });

    test("a category below zero opened from the table has a line in place of the chart", async ({
      page,
    }) => {
      try {
        await insertOwnSpread("tag e2e rozkład", "tag e2e wpływ", CATEGORY_BELOW_ZERO);
        await signIn(page);
        await page.goto(`/tags?${new URLSearchParams({ view: "spread", ...SPREAD_MONTH })}`);
        const nothing = spread(page).getByText("więc nie ma czego narysować");
        await hydrated(page, zoomButton(page, "tag e2e rozkład"));
        await zoomButton(page, "tag e2e rozkład").click();
        await expect(spreadRows(page)).toHaveText([
          /^Kategoria A.*80,00\szł.*100,00%/,
          /^Kategoria B.*-30,00\szł.*—/,
        ]);
        await expect(chartMiddle(page)).toHaveCount(1);
        await expect(nothing).toHaveCount(0);

        await zoomButton(page, "Kategoria B").click();
        await expect(slice(page, "Kategoria B")).toBeFocused();
        await expect(nothing).toBeVisible();
        await expect(chartMiddle(page)).toHaveCount(0);
        await expect(spreadRows(page)).toHaveText([/^Podkategoria 1.*-30,00\szł.*—/]);

        await spread(page).getByRole("button", { name: "Poziom wyżej: tag e2e rozkład" }).click();
        await expect(chartMiddle(page)).toHaveCount(1);
      } finally {
        await restoreTags();
      }
    });

    test("a tag is renamed, and the name of another tag is refused under the field", async ({
      page,
    }) => {
      try {
        await insertOwn(1);
        await insertOwnTag("tag e2e", "tag_5", 1);
        await signIn(page);
        await page.goto("/tags");
        await openTag(page, "tag e2e");

        await nameField(page).fill("WYJAZD a");
        await page.getByRole("button", { name: "Zapisz nazwę" }).click();
        const taken =
          "Jest już tag o tej nazwie. Wielkość liter i polskie znaki nie mają znaczenia.";
        await expectToast(page, taken, { type: "error" });
        await expect(nameField(page)).toHaveValue("WYJAZD a");
        await expect(nameField(page)).toHaveAccessibleDescription(taken);
        await expect(nameField(page)).toHaveAttribute("aria-invalid", "true");

        await nameField(page).fill("  Tag   e2e po zmianie ");
        await page.getByRole("button", { name: "Zapisz nazwę" }).click();
        await expect(page).toHaveURL("/tags");
        await expectRedirectToast(page, "Zapisano tag „Tag e2e po zmianie”.", { type: "success" });
        await expect(tagRow(page, "Tag e2e po zmianie")).toHaveCount(1);
        await expect(tagRow(page, "tag e2e")).toHaveCount(0);

        // The same name writes nothing.
        await openTag(page, "Tag e2e po zmianie");
        await page.getByRole("button", { name: "Zapisz nazwę" }).click();
        await expect(page).toHaveURL("/tags");
        await expectToast(page, "Nic się nie zmieniło.", { type: "success" });

        await page.goto(OWN_LIST);
        await expect(rowChips(page, `${OWN} 1`)).toHaveText(["Tag e2e po zmianie"]);
      } finally {
        await restoreOwn();
      }
    });

    test("a tag takes a free colour by the keyboard, and a taken one names its tag", async ({
      page,
    }) => {
      try {
        await insertOwnTag("tag e2e", "tag_5", 0);
        await signIn(page);
        await page.goto("/tags");
        await openTag(page, "tag e2e");

        await expect(tagForm(page, "Kolor tagu").getByRole("radio")).toHaveCount(16);
        await expect(colorRadio(page, "Fioletowy")).toBeChecked();
        for (const [color, tag] of [
          ["Żółty", "wyjazd A"],
          ["Niebieski", "wyjazd B 2026"],
          ["Różowy", "remont"],
        ]) {
          await expect(colorRadio(page, color)).toBeDisabled();
          await expect(colorRadio(page, color)).toHaveAccessibleDescription(`Ma go tag „${tag}”`);
        }

        // The arrows go round the free colours only: from the last to the fourth.
        await colorRadio(page, "Fioletowy").focus();
        await page.keyboard.press("ArrowRight");
        await expect(colorRadio(page, "Rudy")).toBeChecked();
        await colorRadio(page, "Szary").check({ force: true });
        await page.keyboard.press("ArrowRight");
        await expect(colorRadio(page, "Zielony")).toBeFocused();
        await expect(colorRadio(page, "Zielony")).toBeChecked();

        // Another tag takes that colour before the save: refused, and named now.
        await insertOwnTag("tag e2e obok", "tag_4", 0);
        await page.getByRole("button", { name: "Zapisz kolor" }).click();
        const refused = "Ten kolor ma już inny tag. Wybierz wolny.";
        await expectToast(page, refused, { type: "error" });
        await expect(
          tagForm(page, "Kolor tagu").getByRole("radiogroup", { name: "Kolor tagu" }),
        ).toHaveAccessibleDescription(refused);
        await expect(colorRadio(page, "Zielony")).toBeDisabled();
        await expect(colorRadio(page, "Zielony")).toHaveAccessibleDescription(
          "Ma go tag „tag e2e obok”",
        );
        await expect(colorRadio(page, "Fioletowy")).toBeChecked();

        // A press on the swatch of a free one, 44 px high.
        const gray = tagForm(page, "Kolor tagu").locator("label", { hasText: "Szary" });
        expect((await gray.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        await gray.click();
        await page.getByRole("button", { name: "Zapisz kolor" }).click();
        await expect(page).toHaveURL("/tags");
        await expectToast(page, "Zapisano tag „tag e2e”.", { type: "success" });
        await expect(tagRow(page, "tag e2e").locator("[data-slot=tag-chip]")).toHaveClass(
          /(^| )bg-tag-16( |$)/,
        );
      } finally {
        await restoreTags();
      }
    });

    test("a tag is deleted after a question with its number of transactions, which stay", async ({
      page,
    }) => {
      const tagName = `tag e2e do usunięcia ${viewport.width}`;
      try {
        await insertOwn(2);
        const id = await insertOwnTag(tagName, "tag_5", 1);
        await signIn(page);
        await page.goto("/tags");
        await openTag(page, tagName);

        const form = tagForm(page, "Usuń tag");
        const ask = form.getByRole("button", { name: "Usuń", exact: true });
        const question = (count: number) =>
          form.getByRole("group", { name: `Tag zniknie z ${count} transakcji. Usunąć go?` });
        await expectEscapeTakesBack({
          page,
          ask,
          takeBack: form.getByRole("button", { name: "Nie usuwaj" }),
          question: question(1),
        });

        // Put on one more transaction meanwhile: refused, and counted again.
        await ask.click();
        await expect(question(1)).toBeVisible();
        await putOnOwn(id, 2);
        await form.getByRole("button", { name: "Tak, usuń tag" }).click();
        await expectToast(page, /^Liczba transakcji z tym tagiem zmieniła się/, { type: "error" });
        await expect(question(2)).toBeVisible();
        await expect(form.getByRole("button", { name: "Nie usuwaj" })).toBeFocused();
        await closeToasts(page);

        await form.getByRole("button", { name: "Tak, usuń tag" }).click();
        await expect(page).toHaveURL("/tags");
        await expectRedirectToast(page, `Usunięto tag „${tagName}” z 2 transakcji.`, {
          type: "success",
        });
        await expect(tagRows(page)).toHaveCount(fixtureTags.length);

        await page.goto(OWN_LIST);
        await expect(shownDescriptions(page)).toHaveText([`${OWN} 1`, `${OWN} 2`]);
        await expect(rowChips(page, `${OWN} 1`)).toHaveCount(0);

        // One entry, with the name the tag had and the number.
        await page.goto("/history?kind=tag_deleted");
        const entry = page
          .locator("tbody tr, ul[aria-label='Wpisy historii'] > li")
          .filter({ visible: true, hasText: tagName });
        await expect(entry).toHaveCount(1);
        await expect(entry).toContainText("Usunięto tag");
        await expect(entry).toContainText("Transakcje, z których zdjęto tag: 2");
      } finally {
        await restoreOwn();
      }
    });
  });
}

test("a change of many without a selection leads back to the list, and nothing to take off is said", async ({
  page,
}) => {
  await signIn(page);
  for (const query of ["q=Zakupy", "q=Zakupy&id=not-an-id", "q=nic+takiego&all=1"]) {
    await page.goto(`/transactions/tags?${query}`);
    await expect(page.getByText("Nie ma transakcji do zmiany tagów")).toBeVisible();
    await expect(bulkForm(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Wróć do listy" })).toHaveAttribute(
      "href",
      `/transactions?${query.split("&")[0]}`,
    );
  }

  await page.goto("/transactions/tags?q=Zakupy+7&all=1");
  await hydrated(page, bulkField(page));
  await chooseChange(page, "Zdejmij");
  await expect(bulkField(page)).toBeDisabled();
  await expect(bulkField(page)).toHaveAccessibleDescription(
    "Żadna z wybranych transakcji nie ma tagu, więc nie ma czego zdjąć.",
  );
  await expect(bulkForm(page).getByRole("button", { name: "Zdejmij tagi" })).toBeDisabled();
});

test("malformed parameters of the page of tags fall back to the list, to no dates and to PLN", async ({
  page,
}) => {
  await signIn(page);
  for (const query of ["view=chart", "view=", "view=spread&view=spread"]) {
    await page.goto(`/tags?${query}`);
    await expect(tagRows(page)).toHaveCount(fixtureTags.length);
    await expect(views(page).getByRole("link", { name: "Lista" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }

  await page.goto("/tags?view=spread&from=2026-02-30&to=&currency=XYZ");
  await expect(sliceAmount(page, "Wydatki")).toHaveText("20,70 zł");
  await expect(page.getByLabel("Od", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Do", { exact: true })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Waluta", exact: true })).toHaveValue("PLN");
});

test("an unknown tag ends in its own 404 that leads back to the tags", async ({ page }) => {
  await signIn(page);
  for (const id of ["01900000-0000-7000-8000-000000000000", "not-an-id"]) {
    await page.goto(`/tags/${id}/edit`);
    await expect(page.getByRole("heading", { level: 1, name: "Nie znaleziono tagu" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Wróć do listy tagów" })).toHaveAttribute(
      "href",
      "/tags",
    );
  }
});

test("the menu leads to the tags", async ({ page }) => {
  await signIn(page);
  const menu = page.getByRole("navigation", { name: "Sekcje" });
  await menu.getByRole("link", { name: "Tagi", exact: true }).click();
  await expect(page).toHaveURL("/tags");
  await expect(menu.getByRole("link", { name: "Tagi", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a tag that does not exist is no filter", async ({ page }) => {
  const unknown = "01900000-0000-7000-8000-000000000000";
  const trip = (await fixtureTagIds()).get("wyjazd B 2026");
  await signIn(page);
  await page.goto(`/transactions?tag=${unknown}&tag=wyjazd&tag=${trip}`);
  await expect(filterChips(page)).toHaveText(["wyjazd B 2026"]);
  await expect(shownDescriptions(page)).toHaveText(["Zakupy 4"]);

  await page.goto(`/transactions?tag=${unknown}`);
  await expect(page.getByText("Strona 1 z 2")).toBeVisible();
  await expect(filterChips(page)).toHaveCount(0);
});

test("a comment typed but not saved survives the saving of a tag", async ({ page }) => {
  try {
    await openDetails(page);
    const comment = page
      .getByRole("form", { name: "Ustawienia transakcji" })
      .filter({ visible: true })
      .getByLabel("Komentarz", { exact: true });
    await comment.fill("Notatka w trakcie pisania");

    await field(page).pressSequentially("mont");
    await page.keyboard.press("Enter");
    await expectToast(page, "Dodano tag „remont”.", { type: "success" });
    await expect(chips(page)).toHaveText(["remont"]);
    await expect(comment).toHaveValue("Notatka w trakcie pisania");

    // The tag did not move the version of the transaction, so the form still saves.
    await comment.fill("");
    await page.getByRole("button", { name: "Zapisz ustawienia" }).click();
    await expectToast(page, "Bez zmian: ustawienia transakcji są takie same.");
  } finally {
    await restoreTags();
  }
});

test("the list opens on typing, a click or the down arrow, and Escape closes it", async ({
  page,
}) => {
  try {
    await openDetails(page);
    // Not on the focus alone.
    await field(page).focus();
    await expect(field(page)).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("ArrowDown");
    await expect(suggestions(page).getByRole("option")).toHaveText([
      "remont",
      "wyjazd A",
      "wyjazd B 2026",
    ]);
    await page.keyboard.press("Escape");
    await expect(suggestions(page)).toHaveCount(0);
    await field(page).click();
    await expect(suggestions(page)).toBeVisible();

    // The arrows move past the tag that Enter would take first.
    await field(page).pressSequentially("wyj");
    await expect(suggestions(page).getByRole("option", { selected: true })).toHaveText("wyjazd A");
    await page.keyboard.press("ArrowDown");
    await expect(suggestions(page).getByRole("option", { selected: true })).toHaveText(
      "wyjazd B 2026",
    );
    // Escape keeps the text, and Enter then opens the list again and sends nothing.
    await page.keyboard.press("Escape");
    await expect(suggestions(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("wyj");
    await page.keyboard.press("Enter");
    await expect(suggestions(page)).toBeVisible();
    await expect(chips(page)).toHaveCount(0);
  } finally {
    await restoreTags();
  }
});

test.describe("on a phone with touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a tapped slice zooms the chart, and is not left in its middle after the way back", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto("/tags?view=spread");
    const { x, y } = await pointIn(await chartSlice(page, "wyjazd A"));
    await page.touchscreen.tap(x, y);
    await expect(slice(page, "wyjazd A")).toBeVisible();
    await expect(spreadRows(page)).toHaveText([/^Kategoria B/]);
    await expect(chartMiddle(page)).toHaveText(/^wyjazd A20,70\szł$/);

    await spread(page).getByRole("button", { name: "Wróć do wszystkich tagów" }).tap();
    await expect(slice(page, "Wszystkie tagi")).toBeVisible();
    await expect(chartMiddle(page)).toHaveText(/^Wszystkie tagi20,70\szł$/);
    await expect(spread(page).locator("[data-slot=sunburst-outline]")).toHaveCount(0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the menu leads to the tags, and its end can be reached", async ({ page }) => {
    await signIn(page);
    await page.getByRole("button", { name: "Menu" }).click();
    const menu = page.getByRole("dialog");
    const signOut = menu.getByRole("button", { name: "Wyloguj" });
    // The menu is taller than the screen: it scrolls to its last button.
    await signOut.scrollIntoViewIfNeeded();
    await expect(signOut).toBeInViewport({ ratio: 1 });
    await menu.getByRole("link", { name: "Tagi", exact: true }).click();
    await expect(page).toHaveURL("/tags");
    await expect(menu).toHaveCount(0);
  });

  test("a press on a chip of a card filters by its tag, one beside it opens the transaction, one on its button the panel", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto("/transactions?q=Zakupy+4");
    await expect(rowChips(page, "Zakupy 4")).toHaveText(["wyjazd A", "wyjazd B 2026"]);
    await hydrated(page, rowButton(page, "Zakupy 4"));
    const trip = fixtureTags.find((tag) => tag.name === "wyjazd A");
    expect(trip).toBeDefined();

    // The button takes the presses of a 44 px box, the chip takes the presses
    // on its own text and on the room grown around it, and a press beside the
    // chip still reaches the link of the card, not a value.
    const presses = await rowChips(page, "Zakupy 4")
      .first()
      .evaluate((chip) => {
        // The card, not the listitem of the chip, which holds a link too now.
        const card = chip.closest('ul[aria-label="Transakcje"] > li') as HTMLElement;
        const cardLink = card.querySelector('a[href^="/transactions/"]');
        const chipLink = chip.querySelector("a");
        const tags = card.querySelector("[data-row-tags-index]") as HTMLElement;
        tags.scrollIntoView({ block: "center", behavior: "instant" });
        const at = (x: number, y: number) => document.elementFromPoint(x, y);
        const box = tags.getBoundingClientRect();
        const chipBox = chip.getBoundingClientRect();
        const middle = box.top + box.height / 2;
        return {
          height: box.height,
          width: box.width,
          button: [box.top + 1, middle, box.bottom - 1].map((y) =>
            tags.contains(at(box.left + box.width / 2, y)),
          ),
          chip: chipLink !== null && chipLink.contains(at(chipBox.left + chipBox.width / 2, chipBox.top + chipBox.height / 2)),
          beside: at(card.getBoundingClientRect().right - 8, middle) === cardLink,
        };
      });
    expect(presses.height).toBeGreaterThanOrEqual(44);
    expect(presses.width).toBeGreaterThanOrEqual(44);
    expect(presses.button).toEqual([true, true, true]);
    expect(presses.chip).toBe(true);
    expect(presses.beside).toBe(true);

    // A press on the chip filters by its tag and lands at the list, keeping the
    // search of the list, so the rows are the tagged ones whose description
    // holds the search.
    await rowChips(page, "Zakupy 4").first().click();
    await expect(page).toHaveURL(/tag=[0-9a-f-]{36}#lista$/);
    const kept = trip!.transactions.filter((description) => description.includes("Zakupy 4"));
    await expect(page.getByText(`Liczba transakcji: ${kept.length}`)).toBeVisible();

    // Back to the one-row list: a press beside the chip opens the transaction.
    await page.goBack();
    await hydrated(page, rowButton(page, "Zakupy 4"));
    const beside = await rowChips(page, "Zakupy 4")
      .first()
      .evaluate((chip) => {
        const card = chip.closest('ul[aria-label="Transakcje"] > li') as HTMLElement;
        const tags = card.querySelector("[data-row-tags-index]") as HTMLElement;
        tags.scrollIntoView({ block: "center", behavior: "instant" });
        const cardBox = card.getBoundingClientRect();
        const tagBox = tags.getBoundingClientRect();
        return [cardBox.right - 8, tagBox.top + tagBox.height / 2];
      });
    await page.mouse.click(beside[0], beside[1]);
    // The details keep the search of the list.
    await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}(\?|$)/);

    // Back again: the button opens the panel.
    await page.goBack();
    await rowButton(page, "Zakupy 4").click();
    await expect(panel(page)).toBeVisible();
  });

  test("the link of a tag and the button that takes it off are 44 px in both directions, apart from the next ones", async ({
    page,
  }) => {
    await signIn(page);
    await page.goto("/transactions?q=Zakupy+4");
    await page.getByRole("link", { name: "Zakupy 4", exact: true }).click();
    await expect(chips(page)).toHaveText(["wyjazd A", "wyjazd B 2026"]);

    for (const control of ["wyjazd A", "wyjazd B 2026"].flatMap((tag) => [
      card(page).getByRole("link", { name: tag, exact: true }),
      card(page).getByRole("button", { name: `Zdejmij tag „${tag}”` }),
    ])) {
      await control.scrollIntoViewIfNeeded();
      // The size of the area whose presses reach the control, counted from its
      // middle in steps of a pixel, so up to one pixel less than it is.
      const size = await control.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hits = (dx: number, dy: number) => {
          const hit = document.elementFromPoint(x + dx, y + dy);
          return hit !== null && element.contains(hit);
        };
        const reach = (dx: number, dy: number) => {
          let steps = 0;
          while (steps < 60 && hits(dx * (steps + 1), dy * (steps + 1))) {
            steps += 1;
          }
          return steps;
        };
        return { width: reach(-1, 0) + reach(1, 0) + 1, height: reach(0, -1) + reach(0, 1) + 1 };
      });
      expect(size.width).toBeGreaterThanOrEqual(43);
      expect(size.height).toBeGreaterThanOrEqual(43);
    }
  });
});
