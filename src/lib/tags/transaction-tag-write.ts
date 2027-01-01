// Puts tags on transactions and takes them off: one tag on one transaction
// (the card of its page, the panel of a row of the list), or one or more tags
// on many chosen transactions at once. Each decision runs in one database
// transaction and leaves one entry per transaction whose tags changed
// (`transaction_tags_changed`, about the transaction and the tags), listing
// only the tags really added or removed; a change of several transactions gives
// their entries one batch ID, from the database. A tag that is new is made
// first, with an entry of its own (`ensureTagInTx`). Putting on a tag that is
// there, or taking off one that is not, writes nothing, and a refusal, given
// as a value, writes nothing either.
//
// The version of a transaction stays as it was: a tag changes nothing a form,
// a proposal of the chat or a suggestion was read with (the exception named in
// `src/lib/transactions/transaction-version-write.ts`). So no write here
// calls `touchTransaction` or runs the suggestions of categories.
//
// The suggestions of tags follow every change here (`settle-write.ts` in
// `src/lib/tag-suggestions/`): a tag put on ends its suggestion or rejection
// for the transaction, and a tag taken off leaves a rejection, so it is not
// suggested straight back.
//
// Locks, in the order of `tag-write.ts`: the transactions (`FOR NO KEY
// UPDATE`, by ascending ID), the advisory lock of the catalogue of tags when a
// new name is given, then the tags (`FOR KEY SHARE`, by ascending ID), before
// any row of `transaction_tags`, also to take a tag off, so that this and the
// deletion of the tag wait for each other in one order. The rows of
// `tag_suggestions` come after those of `transaction_tags`, and the proposals
// of new tags (`tag_proposals` and their items) last.
//
// Takes the database handle as a parameter and is loaded by the database
// tests, so it imports only packages and relative `.ts` paths.

import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { transactions, transactionTags } from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { NewHistoryEntry } from "../history/entries.ts";
import { appendHistoryEntries, newHistoryBatchId } from "../history/write.ts";
import type { TagId, TransactionId } from "../ids.ts";
import { readTagSuggestions, type TagSuggestionMark } from "../tag-suggestions/queries.ts";
import { settleTagsAdded, settleTagsRemoved, type TagLink } from "../tag-suggestions/settle-write.ts";
import type { TagSuggestionSource } from "../tag-suggestions/sources.ts";
import { lockSelection } from "../transactions/lock-selection.ts";
import type { MoveSelection } from "../transactions/move-selection.ts";
import { type BulkTagChange, TAG_CHANGE_LIMIT } from "./bulk-tags.ts";
import {
  lockTags,
  lockTagsOfTransaction,
  readTransactionTags,
  tagIdsOfNames,
  type TagSummary,
} from "./queries.ts";
import { checkTagName, tagNameKey, type TagNameProblem } from "./tag-name.ts";
import { ensureTagInTx, lockTagCatalogue } from "./tag-write.ts";

export type TransactionTagResult<Refusal extends string = never> =
  | {
      ok: true;
      changed: boolean;
      /** The tags of the transaction after the write, in Polish order. */
      tags: TagSummary[];
      /** Its pending suggestions of tags after the write, in Polish order. */
      suggestions: TagSuggestionMark[];
    }
  | { ok: false; reason: "transaction-not-found" | "tag-not-found" | Refusal };

export type AddTransactionTagInput = {
  transactionId: TransactionId;
  /** A tag that is there, or a name: that of a tag, or of a new one. */
  tag: { id: TagId } | { name: string };
};

export type AddTransactionTagResult = TransactionTagResult<TagNameProblem>;
export type RemoveTransactionTagResult = TransactionTagResult;

/** Locks the transaction without its key, or gives false when it is not there. */
async function lockTransactionRow(tx: DbTransaction, id: TransactionId): Promise<boolean> {
  const rows = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.id, id))
    .for("no key update");
  return rows.length > 0;
}

/** The result of a write about one transaction, with its tags and suggestions after it. */
async function resultOfOne(
  tx: DbTransaction,
  transactionId: TransactionId,
  changed: boolean,
): Promise<Extract<TransactionTagResult, { ok: true }>> {
  const after = await readTransactionTags(tx, [transactionId]);
  const suggestions = await readTagSuggestions(tx, [transactionId]);
  return {
    ok: true,
    changed,
    tags: after.get(transactionId) ?? [],
    suggestions: suggestions.get(transactionId) ?? [],
  };
}

/**
 * Puts a tag on the transaction `transactionId`: the tag of an ID, or the one
 * of a name, made when no tag has it. Refuses a transaction or a tag that is
 * not there and a name `checkTagName` refuses.
 */
export async function addTransactionTag(
  db: NodePgDatabase,
  { transactionId, tag }: AddTransactionTagInput,
): Promise<AddTransactionTagResult> {
  const chosen = "id" in tag ? tag : checkTagName(tag.name);
  if ("ok" in chosen && !chosen.ok) {
    return chosen;
  }
  return db.transaction(async (tx): Promise<AddTransactionTagResult> => {
    if (!(await lockTransactionRow(tx, transactionId))) {
      return { ok: false, reason: "transaction-not-found" };
    }
    let tagId: TagId;
    if ("id" in chosen) {
      if ((await lockTags(tx, [chosen.id])).length === 0) {
        return { ok: false, reason: "tag-not-found" };
      }
      tagId = chosen.id;
    } else {
      tagId = (await ensureTagInTx(tx, chosen.name)).id;
    }
    const changed = await putTagsOnInTx(tx, { transactionIds: [transactionId], tagIds: [tagId] });
    return resultOfOne(tx, transactionId, changed.length > 0);
  });
}

/**
 * Takes the tag `tagId` off the transaction `transactionId`; the tag itself
 * stays, also on no transaction. Refuses a transaction or a tag that is not
 * there.
 */
export async function removeTransactionTag(
  db: NodePgDatabase,
  { transactionId, tagId }: { transactionId: TransactionId; tagId: TagId },
): Promise<RemoveTransactionTagResult> {
  return db.transaction(async (tx): Promise<RemoveTransactionTagResult> => {
    if (!(await lockTransactionRow(tx, transactionId))) {
      return { ok: false, reason: "transaction-not-found" };
    }
    if ((await lockTags(tx, [tagId])).length === 0) {
      return { ok: false, reason: "tag-not-found" };
    }
    const changed = await takeTagsOffInTx(tx, [transactionId], [tagId]);
    return resultOfOne(tx, transactionId, changed.length > 0);
  });
}

export type ChangeTagsInput = {
  selection: MoveSelection;
  change: BulkTagChange;
  tagIds: readonly TagId[];
  /** Names of tags to make, only for `add`: a removal leaves them out. */
  newNames: readonly string[];
  /** The number of transactions the confirmation showed. */
  expectedCount: number;
};

export type ChangeTagsResult =
  | {
      ok: true;
      /** The transactions whose tags changed. */
      changed: number;
      /** The other transactions of the selection. */
      unchanged: number;
    }
  | {
      ok: false;
      reason:
        | "nothing-selected"
        | "count-changed"
        | "no-tags"
        | "too-many-tags"
        | "tag-not-found"
        | TagNameProblem;
    };

/** The names normalised, one for each key, or why one of them is no name. */
function readNewNames(
  names: readonly string[],
): { ok: true; names: string[] } | { ok: false; reason: TagNameProblem } {
  const byKey = new Map<string, string>();
  for (const text of names) {
    const checked = checkTagName(text);
    if (!checked.ok) {
      return checked;
    }
    const key = tagNameKey(checked.name);
    if (!byKey.has(key)) {
      byKey.set(key, checked.name);
    }
  }
  return { ok: true, names: [...byKey.values()] };
}

/**
 * The tags to put on or take off, locked by ascending ID: those of `tagIds`
 * and those of the new names, a name some tag has by now being that tag and
 * the others made here. Null when one of `tagIds` is not there; nothing is
 * written then.
 */
async function lockChosenTags(
  tx: DbTransaction,
  tagIds: readonly TagId[],
  names: readonly string[],
): Promise<TagId[] | null> {
  let known: readonly TagId[] = tagIds;
  if (names.length > 0) {
    // The advisory lock comes before the row of any tag, and the tags the names
    // stand for are locked together with the chosen ones, in one order.
    await lockTagCatalogue(tx);
    known = [...new Set([...tagIds, ...(await tagIdsOfNames(tx, names))])];
  }
  const locked = new Set(await lockTags(tx, known));
  if (!tagIds.every((id) => locked.has(id))) {
    return null;
  }
  const chosen = new Set(tagIds);
  for (const name of names) {
    chosen.add((await ensureTagInTx(tx, name)).id);
  }
  return [...chosen].sort();
}

/** Puts every tag of `tagIds` on every transaction of `ids` and gives the links that were not there. */
async function insertLinks(
  tx: DbTransaction,
  ids: readonly TransactionId[],
  tagIds: readonly TagId[],
): Promise<TagLink[]> {
  // Two parameters however many links there are: `values` would send two for each.
  return tx
    .insert(transactionTags)
    .select(
      sql`SELECT chosen.id, tag.id, now()
        FROM unnest(${sql.param([...ids])}::uuid[]) AS chosen (id)
        CROSS JOIN unnest(${sql.param([...tagIds])}::uuid[]) AS tag (id)`,
    )
    .onConflictDoNothing()
    .returning({ transactionId: transactionTags.transactionId, tagId: transactionTags.tagId });
}

/** Takes every tag of `tagIds` off every transaction of `ids` and gives the links that were there. */
async function deleteLinks(
  tx: DbTransaction,
  ids: readonly TransactionId[],
  tagIds: readonly TagId[],
): Promise<TagLink[]> {
  return tx
    .delete(transactionTags)
    .where(and(uuidIn(transactionTags.transactionId, ids), uuidIn(transactionTags.tagId, tagIds)))
    .returning({ transactionId: transactionTags.transactionId, tagId: transactionTags.tagId });
}

/** The tags of each transaction among the links, by ascending ID. */
function tagsByTransaction(links: readonly TagLink[]): Map<TransactionId, TagId[]> {
  const byTransaction = new Map<TransactionId, TagId[]>();
  for (const { transactionId, tagId } of links) {
    const own = byTransaction.get(transactionId);
    if (own === undefined) {
      byTransaction.set(transactionId, [tagId]);
    } else {
      own.push(tagId);
    }
  }
  for (const own of byTransaction.values()) {
    own.sort();
  }
  return byTransaction;
}

export type PutTagsOnInput = {
  transactionIds: readonly TransactionId[];
  tagIds: readonly TagId[];
  /**
   * For tags accepted from suggestions: where the suggestion of each
   * transaction came from, kept in its entry.
   */
  sources?: ReadonlyMap<TransactionId, TagSuggestionSource>;
};

/**
 * Puts every tag of `tagIds` on every transaction of `transactionIds`, inside
 * a write that has locked both, and gives the transactions whose tags changed,
 * in the order given. Each of them gets one entry with only the tags it did
 * not have, in one batch when there are two or more, and the suggestions of
 * the tags put on end.
 */
export async function putTagsOnInTx(
  tx: DbTransaction,
  { transactionIds, tagIds, sources }: PutTagsOnInput,
): Promise<TransactionId[]> {
  const links = await insertLinks(tx, transactionIds, tagIds);
  const added = tagsByTransaction(links);
  const changedIds = transactionIds.filter((id) => added.has(id));
  const batchId = changedIds.length > 1 ? await newHistoryBatchId(tx) : null;
  await appendHistoryEntries(
    tx,
    changedIds.map((transactionId): NewHistoryEntry => {
      const source = sources?.get(transactionId);
      return {
        kind: "transaction_tags_changed",
        source: "manual",
        transactionId,
        batchId,
        details: {
          added: added.get(transactionId) ?? [],
          removed: [],
          ...(source === undefined ? {} : { suggestion: { source } }),
        },
      };
    }),
  );
  await settleTagsAdded(tx, links);
  return changedIds;
}

/**
 * Takes every tag of `tagIds` off every transaction of `transactionIds`, both
 * locked, with entries as `putTagsOnInTx` gives them, and keeps each tag taken
 * off as rejected for its transaction. Gives the transactions that changed.
 */
async function takeTagsOffInTx(
  tx: DbTransaction,
  transactionIds: readonly TransactionId[],
  tagIds: readonly TagId[],
): Promise<TransactionId[]> {
  const links = await deleteLinks(tx, transactionIds, tagIds);
  const removed = tagsByTransaction(links);
  const changedIds = transactionIds.filter((id) => removed.has(id));
  const batchId = changedIds.length > 1 ? await newHistoryBatchId(tx) : null;
  await appendHistoryEntries(
    tx,
    changedIds.map(
      (transactionId): NewHistoryEntry => ({
        kind: "transaction_tags_changed",
        source: "manual",
        transactionId,
        batchId,
        details: { added: [], removed: removed.get(transactionId) ?? [] },
      }),
    ),
  );
  await settleTagsRemoved(tx, links);
  return changedIds;
}

/**
 * Puts one or more tags on every transaction of the selection, chosen by ID or
 * every one of the filters, or takes them off, when there are exactly
 * `expectedCount` transactions. Refuses, writing nothing, an empty selection
 * (`nothing-selected`), a set of another size (`count-changed`), no tag, more
 * than `TAG_CHANGE_LIMIT`, a tag that is not there and a new name that is no
 * name.
 */
export async function changeTagsOfTransactions(
  db: NodePgDatabase,
  input: ChangeTagsInput,
): Promise<ChangeTagsResult> {
  const { selection, change } = input;
  if ("ids" in selection && selection.ids.length === 0) {
    return { ok: false, reason: "nothing-selected" };
  }
  const tagIds = [...new Set(input.tagIds)];
  const newNames = readNewNames(change === "add" ? input.newNames : []);
  if (!newNames.ok) {
    return newNames;
  }
  const chosenCount = tagIds.length + newNames.names.length;
  if (chosenCount === 0) {
    return { ok: false, reason: "no-tags" };
  }
  if (chosenCount > TAG_CHANGE_LIMIT) {
    return { ok: false, reason: "too-many-tags" };
  }
  return db.transaction(async (tx): Promise<ChangeTagsResult> => {
    const ids = await lockSelection(tx, selection, "no key update");
    if (ids === null || ids.length !== input.expectedCount) {
      return { ok: false, reason: "count-changed" };
    }
    if (ids.length === 0) {
      return { ok: false, reason: "nothing-selected" };
    }
    const chosen = await lockChosenTags(tx, tagIds, newNames.names);
    if (chosen === null) {
      return { ok: false, reason: "tag-not-found" };
    }

    const changedIds =
      change === "add"
        ? await putTagsOnInTx(tx, { transactionIds: ids, tagIds: chosen })
        : await takeTagsOffInTx(tx, ids, chosen);
    return { ok: true, changed: changedIds.length, unchanged: ids.length - changedIds.length };
  });
}

/**
 * Moves the tags of the transaction `fromId` to the transaction `toId`, inside
 * the write that replaces a transaction added by hand with its copy from the
 * bank (`toId` new, so it has none of its own) and has locked `fromId`. Gives
 * the tags it moved by ascending ID, for the entry of that write.
 */
export async function moveTransactionTags(
  tx: DbTransaction,
  { fromId, toId }: { fromId: TransactionId; toId: TransactionId },
): Promise<TagId[]> {
  const moving = await lockTagsOfTransaction(tx, fromId);
  if (moving.length > 0) {
    await tx
      .update(transactionTags)
      .set({ transactionId: toId })
      .where(eq(transactionTags.transactionId, fromId));
  }
  return moving;
}
