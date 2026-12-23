import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { eq, inArray, like, notInArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

import {
  accounts,
  tagProposalItems,
  tagProposals,
  tags,
  tagSuggestions,
  transactions,
  transactionTags,
} from "../src/lib/db/schema.ts";
import { insertTag } from "../src/lib/db/test-rows.ts";
import type { TagProposalId, TransactionId } from "../src/lib/ids.ts";
import { fixtureTags } from "./fixtures/tags";
import { password, username } from "./fixtures/test-account";
import { e2eDatabaseUrl } from "./global-setup";
import { closeToasts, expectToast, toast } from "./toast";

// The page "Propozycje tagów" and the ways to it: a proposal of a new tag
// accepted for some of its transactions under another name, rejected for good,
// refused after it changed; an existing tag decided for a group; the link of a
// row and of its panel to the card; the keyboard and the size of the touch
// targets. The proposals are written straight to the database, as the model
// would leave them; it is never asked. Every test works on transactions of its
// own in June 2023, a month no other file opens. After each test they, their
// proposals and their tags are deleted, so the other files and the screenshots
// see the fixtures only; the history entries stay, recorded today, outside the
// months the other files open. Only correct sign-ins here: the sign-in throttle
// is shared by the server. A page left by a link stays in the document, hidden,
// so the locators take the visible one.

/** What the description of every transaction of this file starts with. */
const OWN = "Wycieczka e2e";
const LIST = `/transactions?${new URLSearchParams({ q: OWN })}`;
const PHONE = { width: 390, height: 844 };

/** Runs `work` on the database of the browser tests. */
async function onDatabase<T>(work: (db: NodePgDatabase) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 1 });
  try {
    return await work(drizzle({ client: pool }));
  } finally {
    await pool.end();
  }
}

/** The description of the transaction of a day: each its own, so the history suggests nothing. */
const described = (day: number) => `${OWN} ${"abcdefghijklmnopqrstuvwxyz"[day - 10]}`;

/** Writes a transaction for each day of June 2023, from the 10th on. */
async function insertOwn(days: readonly number[]): Promise<TransactionId[]> {
  return onDatabase(async (db) => {
    const [account] = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.name, "bank 1"));
    const rows = await db
      .insert(transactions)
      .values(
        days.map((day) => ({
          accountId: account.id,
          bookingDate: `2023-06-${day}`,
          amountMinor: -1000n,
          description: described(day),
          origin: "manual" as const,
        })),
      )
      .returning({ id: transactions.id });
    return rows.map((row) => row.id);
  });
}

/** Writes a pending proposal of a new tag for the transactions, and gives its ID. */
async function propose(name: string, ids: readonly TransactionId[]): Promise<TagProposalId> {
  return onDatabase(async (db) => {
    const [{ id }] = await db.insert(tagProposals).values({ name }).returning({ id: tagProposals.id });
    await db
      .insert(tagProposalItems)
      .values(ids.map((transactionId) => ({ proposalId: id, transactionId })));
    return id;
  });
}

/** The descriptions of the transactions with the tag, in order. */
async function tagged(name: string): Promise<(string | null)[]> {
  return onDatabase(async (db) => {
    const rows = await db
      .select({ description: transactions.description })
      .from(transactionTags)
      .innerJoin(tags, eq(tags.id, transactionTags.tagId))
      .innerJoin(transactions, eq(transactions.id, transactionTags.transactionId))
      .where(eq(tags.name, name));
    return rows.map((row) => row.description).sort();
  });
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await onDatabase(async (db) => {
    const own = db
      .select({ id: tagProposalItems.proposalId })
      .from(tagProposalItems)
      .innerJoin(transactions, eq(transactions.id, tagProposalItems.transactionId))
      .where(like(transactions.description, `${OWN}%`));
    await db.delete(tagProposals).where(inArray(tagProposals.id, own));
    // The links and suggestions go with their transaction and tag.
    await db.delete(transactions).where(like(transactions.description, `${OWN}%`));
    await db.delete(tags).where(
      notInArray(
        tags.name,
        fixtureTags.map((tag) => tag.name),
      ),
    );
    expect(await db.select().from(tagProposals)).toEqual([]);
    expect(await db.select().from(tagSuggestions)).toEqual([]);
  });
});

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Nazwa użytkownika").fill(username);
  await page.getByLabel("Hasło").fill(password);
  await page.getByRole("button", { name: "Zaloguj się" }).click();
  await expect(page).toHaveURL("/");
}

/** Waits until React has hydrated the control: a press before that would do nothing. */
async function hydrated(control: Locator): Promise<void> {
  await expect
    .poll(() =>
      control.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);
}

/** The card of a new tag by the proposed name, or of an existing one. */
function card(page: Page, name: string): Locator {
  return page
    .getByRole("region", { name: new RegExp(`^(Nowy|Istniejący) tag: ${name}$`) })
    .filter({ visible: true });
}

const heading = (page: Page, name: string) => card(page, name).getByRole("heading", { level: 2 });
const pageHeading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Propozycje tagów" });
const accept = (region: Locator) => region.getByRole("button", { name: /^Zatwierdź/ });
const reject = (region: Locator) => region.getByRole("button", { name: /^Odrzuć/ });
/** The touch target around the box of a day. */
const boxTarget = (region: Locator, day: number) =>
  region.getByRole("listitem").filter({ hasText: described(day) }).locator("label");
const box = (region: Locator, day: number) =>
  region.getByRole("checkbox", { name: `Dodaj tag: ${described(day)} (${day}.06.2023)` });

async function openProposals(page: Page, name: string): Promise<void> {
  await page.goto("/tags/proposals");
  await hydrated(accept(card(page, name)));
}

test("a proposal accepted for some transactions under another name leaves the tag only on those", async ({
  page,
}) => {
  await propose("wyprawa 06.2023", await insertOwn([10, 11, 12, 13]));
  await signIn(page);
  await page.goto("/tags");
  await page.getByRole("link", { name: "Propozycje tagów (1)" }).click();
  await expect(pageHeading(page)).toBeVisible();

  const trip = card(page, "wyprawa 06.2023");
  await expect(trip.getByText("4 transakcje")).toBeVisible();
  for (const day of [10, 11, 12, 13]) {
    await expect(box(trip, day)).toBeChecked();
  }
  await expect(trip.getByText("„Zatwierdź” utworzy ten tag i doda go do 4 transakcji.")).toBeVisible();
  await hydrated(accept(trip));
  await box(trip, 11).click();
  await box(trip, 13).click();
  await expect(accept(trip)).toHaveText("Zatwierdź (2)");
  await expect(trip.getByText("Niezaznaczone (2): tag zostanie dla nich odrzucony")).toBeVisible();

  // A refused name stays with the empty boxes, and takes the focus.
  const name = trip.getByLabel("Nazwa nowego tagu");
  await name.fill(" ");
  await accept(trip).click();
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toBeFocused();
  await expect(box(trip, 11)).not.toBeChecked();
  await expect(accept(trip)).toHaveText("Zatwierdź (2)");
  await closeToasts(page);

  await name.fill("nad morze");
  await accept(trip).click();
  await expectToast(
    page,
    "Dodano tag „nad morze” do 2 transakcji. Odrzucono go dla 2 transakcji.",
    { type: "success" },
  );
  await expect(trip).toHaveCount(0);
  await expect(page.getByText("Brak propozycji tagów")).toBeVisible();
  await expect(pageHeading(page)).toBeFocused();
  expect(await tagged("nad morze")).toEqual([described(10), described(12)]);

  await page.goto(LIST);
  const rows = page.locator("tbody tr").filter({ visible: true });
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "nad morze" })).toHaveCount(2);
  await expect(rows.filter({ hasText: described(11) })).not.toContainText("nad morze");
  await expect(page.getByRole("link", { name: /^nowy tag\?/ })).toHaveCount(0);
});

test("a rejected card is gone after a reload, and the focus goes to the next card", async ({
  page,
}) => {
  const [first, second] = [await insertOwn([10, 11, 12]), await insertOwn([20, 21, 22])];
  await propose("remont 06.2023", first);
  await propose("wyprawa 06.2023", second);
  await signIn(page);
  await openProposals(page, "wyprawa 06.2023");
  // The newest first.
  await expect(
    page.getByRole("list", { name: "Propozycje tagów" }).getByRole("heading", { level: 2 }),
  ).toHaveText(["Nowy tag: wyprawa 06.2023", "Nowy tag: remont 06.2023"]);

  await reject(card(page, "wyprawa 06.2023")).click();
  await expectToast(page, "Odrzucono propozycję tagu „wyprawa 06.2023”. Ta grupa nie wróci.", {
    type: "success",
  });
  await expect(card(page, "wyprawa 06.2023")).toHaveCount(0);
  await expect(heading(page, "remont 06.2023")).toBeFocused();

  await page.reload();
  await expect(card(page, "remont 06.2023")).toBeVisible();
  await expect(card(page, "wyprawa 06.2023")).toHaveCount(0);
  expect(
    await onDatabase((db) =>
      db
        .select({ name: tags.name })
        .from(tags)
        .where(like(tags.name, "%06.2023")),
    ),
  ).toEqual([]);
});

test("a card that grew since the page was opened is refused and shown again", async ({ page }) => {
  const ids = await insertOwn([10, 11, 12]);
  const proposalId = await propose("wyprawa 06.2023", ids);
  await signIn(page);
  await openProposals(page, "wyprawa 06.2023");
  const trip = card(page, "wyprawa 06.2023");
  await box(trip, 11).click();

  const [later] = await insertOwn([13]);
  await onDatabase((db) =>
    db.insert(tagProposalItems).values({ proposalId, transactionId: later }),
  );
  await accept(trip).click();
  await expectToast(page, "Transakcje tej karty zmieniły się od otwarcia strony", { type: "error" });
  await expect(box(trip, 13)).toBeChecked();
  // What was left out stays so.
  await expect(box(trip, 11)).not.toBeChecked();
  await expect(heading(page, "wyprawa 06.2023")).toBeFocused();
  expect(await tagged("wyprawa 06.2023")).toEqual([]);

  await accept(trip).click();
  await expect(toast(page, "Dodano tag „wyprawa 06.2023” do 3 transakcji.")).toBeVisible();
  expect(await tagged("wyprawa 06.2023")).toEqual([described(10), described(12), described(13)]);
});

test("an existing tag is decided for its whole group", async ({ page }) => {
  const ids = await insertOwn([10, 11, 12]);
  await onDatabase(async (db) => {
    const tagId = await insertTag(db, "nad morze", "tag_4");
    await db.insert(tagSuggestions).values(
      ids.map((transactionId) => ({
        transactionId,
        tagId,
        source: "similar_history" as const,
        status: "pending" as const,
      })),
    );
  });
  await signIn(page);
  await openProposals(page, "nad morze");
  const group = card(page, "nad morze");
  await expect(group.getByRole("heading", { level: 2 })).toHaveText("Istniejący tag: nad morze");
  await expect(group.getByLabel("Nazwa nowego tagu")).toHaveCount(0);

  // With no box ticked only the rejection is left.
  for (const day of [10, 11, 12]) {
    await box(group, day).click();
  }
  await expect(accept(group)).toBeDisabled();
  await box(group, 10).click();
  await accept(group).click();
  await expectToast(
    page,
    "Dodano tag „nad morze” do 1 transakcji. Odrzucono go dla 2 transakcji.",
    { type: "success" },
  );
  await expect(group).toHaveCount(0);
  expect(await tagged("nad morze")).toEqual([described(10)]);
});

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 720 }],
  ["phone", PHONE],
] as const) {
  test(`the link of a row and of its panel leads to the card, on a ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    // The card of the row is the second one, below the first screen.
    const own = await insertOwn([10, 11, 12]);
    const target = await propose("wyprawa 06.2023", own);
    await propose("remont 06.2023", await insertOwn([15, 16, 17, 18, 19, 20, 21, 22, 23, 24]));
    await signIn(page);
    await page.goto(LIST);
    const link = page
      .locator("tbody tr, ul[aria-label=Transakcje] > li")
      .filter({ visible: true })
      .filter({ hasText: described(12) })
      .getByRole("link", { name: "nowy tag? wyprawa 06.2023", exact: true });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/tags/proposals#proposal-${target}$`));
    await expect(card(page, "wyprawa 06.2023")).toBeInViewport();
    await expect(heading(page, "wyprawa 06.2023")).toBeInViewport();

    // Back in the list the panel leads there too, and does not stay open. The
    // page of the proposals comes back as it was left, scrolled to the card again.
    await page.goBack();
    const tagsButton = page
      .getByRole("button", { name: `Tagi: ${described(12)} (12.06.2023)`, exact: true })
      .filter({ visible: true });
    await hydrated(tagsButton);
    await tagsButton.click();
    const panel = page.getByRole("dialog", { name: "Tagi transakcji", exact: true });
    await panel.getByRole("link", { name: "nowy tag? wyprawa 06.2023", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/tags/proposals#proposal-${target}$`));
    await expect(panel).toHaveCount(0);
    await expect(heading(page, "wyprawa 06.2023")).toBeInViewport();
  });
}

test("the page works by keyboard", async ({ page }) => {
  await propose("wyprawa 06.2023", await insertOwn([10, 11, 12]));
  await signIn(page);
  await openProposals(page, "wyprawa 06.2023");
  const trip = card(page, "wyprawa 06.2023");
  await trip.getByLabel("Nazwa nowego tagu").focus();
  // The box and the link of the newest one, then the box of the next.
  await page.keyboard.press("Tab");
  await expect(box(trip, 12)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(box(trip, 12)).not.toBeChecked();
  await page.keyboard.press("Tab");
  await expect(trip.getByRole("link", { name: described(12) })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(box(trip, 11)).toBeFocused();
  // Past the last one to the buttons.
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Tab");
  }
  await expect(accept(trip)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toast(page, "Dodano tag „wyprawa 06.2023” do 2 transakcji.")).toBeVisible();
  await expect(pageHeading(page)).toBeFocused();
  expect(await tagged("wyprawa 06.2023")).toEqual([described(10), described(11)]);
});

test("the page fits a phone, with touch targets of 44 px", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await propose(
    "wyprawa z nazwą na sześćdziesiąt znaków, jak długi tag 06.23",
    await insertOwn([10, 11, 12]),
  );
  await signIn(page);
  await page.goto("/tags/proposals");
  const trip = page.getByRole("region", { name: /^Nowy tag: wyprawa/ });
  await hydrated(accept(trip));
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  for (const target of [
    trip.getByLabel("Nazwa nowego tagu"),
    boxTarget(trip, 11),
    trip.getByRole("link", { name: described(11) }),
    accept(trip),
    reject(trip),
  ]) {
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  // A tap beside the box, within its target, unticks it.
  await boxTarget(trip, 11).click({ position: { x: 4, y: 4 } });
  await expect(box(trip, 11)).not.toBeChecked();
  await accept(trip).click();
  await expect(toast(page, "Odrzucono go dla 1 transakcji.")).toBeVisible();
});
