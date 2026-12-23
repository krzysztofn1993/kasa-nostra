import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { and, eq, like, notInArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

import {
  accounts,
  tags,
  tagSuggestions,
  transactions,
  transactionTags,
} from "../src/lib/db/schema.ts";
import { insertTag } from "../src/lib/db/test-rows.ts";
import type { TagId, TransactionId } from "../src/lib/ids.ts";
import type { TagSuggestionSource } from "../src/lib/tag-suggestions/sources.ts";
import type { TagColor } from "../src/lib/tags/colors.ts";
import { fixtureTags } from "./fixtures/tags";
import { password, username } from "./fixtures/test-account";
import { e2eDatabaseUrl } from "./global-setup";
import { closeToasts, expectToast, toast } from "./toast";

// The suggestions of tags: the buttons of a row of the list, the panel of the
// row and the card "Tagi" of the details. The runs of the history are proved
// through the application: a tag put on, taken off, accepted or rejected in
// the browser changes what the other transactions show. Every test works on
// transactions of its own with one description, in October 2023, a month no
// other file opens, told apart by their dates. After each test they, their
// tags and with them the suggestions and rejections are deleted, so the other
// files and the screenshots see the fixtures only; the history entries stay,
// recorded today, outside the months the other files open. Only correct
// sign-ins here: the sign-in throttle is shared by the server. A page left by
// a link stays in the document, hidden, so the locators take the visible one.

/** The description of every transaction of this file. */
const OWN = "Paliwo stacja próbna e2e";
/** What the tests rename a transaction to, so it leaves the search of the list. */
const MOVED_OUT = "Poza listą: podpowiedzi tagów";
const LIST = `/transactions?${new URLSearchParams({ q: OWN })}`;

/** Runs `work` on the database of the browser tests. */
async function onDatabase<T>(work: (db: NodePgDatabase) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: e2eDatabaseUrl(), max: 1 });
  try {
    return await work(drizzle({ client: pool }));
  } finally {
    await pool.end();
  }
}

/** Writes a transaction for each day of October 2023, without a run of the suggestions. */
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
          bookingDate: `2023-10-${day}`,
          amountMinor: -1000n,
          description: OWN,
          origin: "manual" as const,
        })),
      )
      .returning({ id: transactions.id });
    return rows.map((row) => row.id);
  });
}

/** Writes a tag on the transactions `on`, without an entry or a run of the suggestions. */
async function insertOwnTag(
  name: string,
  color: TagColor,
  on: readonly TransactionId[] = [],
): Promise<TagId> {
  return onDatabase(async (db) => {
    const tagId = await insertTag(db, name, color);
    if (on.length > 0) {
      await db.insert(transactionTags).values(on.map((transactionId) => ({ transactionId, tagId })));
    }
    return tagId;
  });
}

/** Writes a pending suggestion of the tag for each of the transactions. */
async function suggest(
  tagId: TagId,
  source: TagSuggestionSource,
  ids: readonly TransactionId[],
): Promise<void> {
  await onDatabase((db) =>
    db
      .insert(tagSuggestions)
      .values(ids.map((transactionId) => ({ transactionId, tagId, source, status: "pending" as const }))),
  );
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await onDatabase(async (db) => {
    // The links, suggestions and rejections go with their transaction and tag.
    for (const description of [OWN, MOVED_OUT]) {
      await db.delete(transactions).where(like(transactions.description, `${description}%`));
    }
    await db.delete(tags).where(
      notInArray(
        tags.name,
        fixtureTags.map((tag) => tag.name),
      ),
    );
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

/**
 * Waits until React has hydrated the control: a press before that would do
 * nothing. It reads the private field React puts on each element it has
 * hydrated, as `e2e/tags.spec.ts` does.
 */
async function hydrated(control: Locator): Promise<void> {
  await expect
    .poll(() =>
      control.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);
}

/** The button "Tagi" of the transaction of a day, in its row or its card, whichever is shown. */
function rowButton(page: Page, day: number): Locator {
  return page
    .getByRole("button", { name: `Tagi: ${OWN} (${day}.10.2023)`, exact: true })
    .filter({ visible: true });
}

/** The row of the table, or the card of a phone, of the transaction of a day. */
function row(page: Page, day: number): Locator {
  return page
    .locator("tbody tr, ul[aria-label=Transakcje] > li")
    .filter({ visible: true })
    .filter({ has: page.getByRole("button", { name: `Tagi: ${OWN} (${day}.10.2023)` }) });
}

function rowChips(page: Page, day: number): Locator {
  return row(page, day).getByRole("list", { name: "Tagi transakcji" }).getByRole("listitem");
}

/** The buttons under the tags of a row: its suggested tags, then "+N". */
function rowSuggestions(page: Page, day: number): Locator {
  return row(page, day).getByRole("list", { name: "Podpowiedziane tagi" }).getByRole("button");
}

function acceptInRow(page: Page, day: number, name: string): Locator {
  return row(page, day).getByRole("button", {
    name: `Dodaj podpowiedziany tag „${name}”: ${OWN} (${day}.10.2023)`,
    exact: true,
  });
}

function panel(page: Page): Locator {
  return page.getByRole("dialog", { name: "Tagi transakcji", exact: true });
}

/** The card "Tagi" of the details. */
function card(page: Page): Locator {
  return page.getByRole("region", { name: "Tagi", exact: true }).filter({ visible: true });
}

function chipsIn(editor: Locator): Locator {
  return editor.getByRole("list", { name: "Tagi transakcji" }).getByRole("listitem");
}

/** The suggested tags in the editor, each with its source. */
function suggestionsIn(editor: Locator): Locator {
  return editor.getByRole("list", { name: "Podpowiedziane tagi" }).getByRole("listitem");
}

function fieldIn(editor: Locator): Locator {
  return editor.getByRole("combobox", { name: "Dodaj tag" });
}

async function openPanel(page: Page, day: number): Promise<void> {
  await hydrated(rowButton(page, day));
  await rowButton(page, day).click();
  await expect(fieldIn(panel(page))).toBeFocused();
}

async function closePanel(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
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

for (const [name, viewport] of [
  ["at 1280 px", { width: 1280, height: 800 }],
  ["at 390 px", { width: 390, height: 844 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("a tag put on one transaction is suggested on the others, and one press in a row accepts it", async ({
      page,
    }) => {
      await insertOwn([10, 12, 15]);
      await signIn(page);
      await page.goto(LIST);
      await expect(rowSuggestions(page, 12)).toHaveCount(0);

      await openPanel(page, 10);
      await fieldIn(panel(page)).pressSequentially("auto próbne");
      await page.keyboard.press("Enter");
      await expectToast(page, "Dodano tag „auto próbne”.", { type: "success" });
      await closePanel(page);
      await expect(rowChips(page, 10)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 10)).toHaveCount(0);
      await expect(rowSuggestions(page, 12)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 15)).toHaveText(["auto próbne"]);

      const accept = acceptInRow(page, 12, "auto próbne");
      const box = await accept.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(viewport.width < 768 ? 44 : 40);
      // The answer about the other transaction says the same, so it goes first.
      await expect(toast(page, "Dodano tag „auto próbne”.")).toHaveCount(0, { timeout: 10_000 });
      await accept.click();
      await expect(rowChips(page, 12)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 12)).toHaveCount(0);
      await expect(rowButton(page, 12)).toBeFocused();
      await expectToast(page, "Dodano tag „auto próbne”.", { type: "success" });
      await expect(page).toHaveURL(LIST);
      await expect(rowSuggestions(page, 15)).toHaveText(["auto próbne"]);

      await page.reload();
      await expect(rowChips(page, 12)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 12)).toHaveCount(0);

      // On a phone only the button lies above the link of the card: a tap next
      // to it opens the transaction, here the one that still has a suggestion.
      if (viewport.width < 768) {
        const other = acceptInRow(page, 15, "auto próbne");
        await other.evaluate((element) =>
          element.scrollIntoView({ block: "center", behavior: "instant" }),
        );
        const button = await other.boundingBox();
        if (button === null) {
          throw new Error("The button of the suggestion is not shown");
        }
        await page.mouse.click(viewport.width - 40, button.y + button.height / 2);
        await expect(page).toHaveURL(/\/transactions\/[0-9a-f-]{36}/);
        await expect(suggestionsIn(card(page))).toHaveCount(1);
        await expect(chipsIn(card(page))).toHaveCount(0);
      }
    });

    test("a suggestion rejected in the panel is gone after a reload, and the history learns from it", async ({
      page,
    }) => {
      const [tagged, ...others] = await insertOwn([10, 12, 15]);
      const tagId = await insertOwnTag("auto próbne", "tag_4", [tagged]);
      await suggest(tagId, "exact_history", others);
      await signIn(page);
      await page.goto(LIST);
      await openPanel(page, 12);
      await expect(suggestionsIn(panel(page))).toContainText([
        "auto próbneŹródło: identyczny opis w historii",
      ]);
      await panel(page)
        .getByRole("button", { name: "Odrzuć podpowiedziany tag „auto próbne”" })
        .click();
      await expectToast(page, "Odrzucono podpowiedziany tag „auto próbne”.", { type: "success" });
      await expect(suggestionsIn(panel(page))).toHaveCount(0);
      await expect(panel(page).getByText("Transakcja nie ma tagów.")).toBeVisible();
      await expect(fieldIn(panel(page))).toBeFocused();
      await closePanel(page);
      await expect(rowButton(page, 12)).toBeFocused();

      await page.reload();
      await expect(rowChips(page, 10)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 12)).toHaveCount(0);
      // As many rejections as uses, so the description is suggested the tag no more.
      await expect(rowSuggestions(page, 15)).toHaveCount(0);
    });

    test("a tag taken off is not suggested again, and is suggested where it never was", async ({
      page,
    }) => {
      const ids = await insertOwn([10, 11, 12, 15]);
      await insertOwnTag("auto próbne", "tag_4", ids.slice(0, 3));
      await signIn(page);
      await page.goto(LIST);
      await expect(rowSuggestions(page, 15)).toHaveCount(0);
      await openPanel(page, 12);
      await panel(page).getByRole("button", { name: "Zdejmij tag „auto próbne”" }).click();
      await expectToast(page, "Zdjęto tag „auto próbne”.", { type: "success" });
      await expect(chipsIn(panel(page))).toHaveCount(0);
      await expect(suggestionsIn(panel(page))).toHaveCount(0);
      await closePanel(page);
      // The run after the change did happen: the fourth transaction has it suggested now.
      await expect(rowSuggestions(page, 15)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 12)).toHaveCount(0);

      await page.reload();
      await expect(rowSuggestions(page, 15)).toHaveText(["auto próbne"]);
      await expect(rowSuggestions(page, 12)).toHaveCount(0);
      await expect(rowChips(page, 12)).toHaveCount(0);
    });

    test("a row shows two suggestions and the number of the others, which its panel shows", async ({
      page,
    }) => {
      const ids = await insertOwn([12]);
      for (const [tag, color] of [
        ["próba A", "tag_4"],
        ["próba B", "tag_5"],
        ["próba C", "tag_6"],
        ["próba D", "tag_7"],
      ] as const) {
        await suggest(await insertOwnTag(tag, color), "model", ids);
      }
      await signIn(page);
      await page.goto(LIST);
      await expect(rowSuggestions(page, 12)).toHaveText(["próba A", "próba B", "+2"]);
      for (const button of await rowSuggestions(page, 12).all()) {
        const box = await button.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(viewport.width < 768 ? 44 : 40);
        expect(box?.width).toBeGreaterThanOrEqual(viewport.width < 768 ? 44 : 40);
      }

      // The focus goes to the suggestion that takes the place of the accepted one.
      await hydrated(acceptInRow(page, 12, "próba A"));
      await acceptInRow(page, 12, "próba A").click();
      await expect(rowSuggestions(page, 12)).toHaveText(["próba B", "próba C", "+1"]);
      await expect(acceptInRow(page, 12, "próba B")).toBeFocused();
      await expect(rowChips(page, 12)).toHaveText(["próba A"]);

      await row(page, 12).getByRole("button", { name: /^\+1, / }).click();
      await expect(fieldIn(panel(page))).toBeFocused();
      await expect(suggestionsIn(panel(page))).toContainText(["próba B", "próba C", "próba D"]);
      await closeToasts(page);
      await panel(page)
        .getByRole("button", { name: "Dodaj podpowiedziany tag „próba D”" })
        .click();
      await expectToast(page, "Dodano tag „próba D”.", { type: "success" });
      await expect(chipsIn(panel(page))).toHaveText(["próba A", "próba D"]);
      await expect(suggestionsIn(panel(page))).toContainText(["próba B", "próba C"]);
      await expect(fieldIn(panel(page))).toBeFocused();
      await closePanel(page);
      await expect(rowButton(page, 12)).toBeFocused();
      await expect(rowSuggestions(page, 12)).toHaveText(["próba B", "próba C"]);

      // The last suggestion of the row has none after it, so "Tagi" takes the focus.
      await acceptInRow(page, 12, "próba C").click();
      await expect(rowSuggestions(page, 12)).toHaveText(["próba B"]);
      await expect(rowButton(page, 12)).toBeFocused();
    });

    test("a suggestion accepted on the page of the transaction is in its history with its source", async ({
      page,
    }) => {
      const [tagged, other] = await insertOwn([10, 12]);
      const tagId = await insertOwnTag("auto próbne", "tag_4", [tagged]);
      await suggest(tagId, "exact_history", [other]);
      await signIn(page);
      await page.goto(`/transactions/${other}`);
      await expect(suggestionsIn(card(page))).toHaveCount(1);
      const accept = card(page).getByRole("button", {
        name: "Dodaj podpowiedziany tag „auto próbne”",
      });
      await hydrated(accept);
      await accept.click();
      await expectToast(page, "Dodano tag „auto próbne”.", { type: "success" });
      await expect(chipsIn(card(page))).toHaveText(["auto próbne"]);
      await expect(suggestionsIn(card(page))).toHaveCount(0);

      await page.goto(`/history?transaction=${other}`);
      await expect(
        page
          .getByText("z podpowiedzi: identyczny opis w historii")
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
    });

    test("a suggestion that is gone is refused, and the row shows what there is now", async ({
      page,
    }) => {
      const ids = await insertOwn([12]);
      const tagId = await insertOwnTag("auto próbne", "tag_4");
      await suggest(tagId, "model", ids);
      await signIn(page);
      await page.goto(LIST);
      await hydrated(acceptInRow(page, 12, "auto próbne"));
      await onDatabase((db) =>
        db
          .delete(tagSuggestions)
          .where(and(eq(tagSuggestions.tagId, tagId), eq(tagSuggestions.transactionId, ids[0]))),
      );
      await acceptInRow(page, 12, "auto próbne").click();
      await expectToast(page, "Tej podpowiedzi już nie ma.", { type: "error" });
      await expect(rowSuggestions(page, 12)).toHaveCount(0);
      await expect(rowChips(page, 12)).toHaveCount(0);
      await expect(rowButton(page, 12)).toBeFocused();
    });

    test("the buttons of a row wait for the answer, and the nearest row gets the focus when the row leaves with it", async ({
      page,
    }) => {
      const ids = await insertOwn([10, 12]);
      await suggest(await insertOwnTag("próba A", "tag_4"), "model", ids);
      await suggest(await insertOwnTag("próba B", "tag_5"), "model", ids);
      await signIn(page);
      await page.goto(LIST);
      await hydrated(acceptInRow(page, 10, "próba A"));
      // The row of the 10th is the second one.
      await onDatabase((db) =>
        db.update(transactions).set({ description: MOVED_OUT }).where(eq(transactions.id, ids[0])),
      );
      const release = await holdAnswers(page);
      await acceptInRow(page, 10, "próba A").click();
      await expect(acceptInRow(page, 10, "próba A")).toBeDisabled();
      await expect(acceptInRow(page, 10, "próba B")).toBeDisabled();
      await expect(acceptInRow(page, 12, "próba A")).toBeEnabled();

      release();
      await expectToast(page, "Dodano tag „próba A”.", { type: "success" });
      await expect(rowButton(page, 10)).toHaveCount(0);
      await expect(rowButton(page, 12)).toBeFocused();
    });
  });
}
