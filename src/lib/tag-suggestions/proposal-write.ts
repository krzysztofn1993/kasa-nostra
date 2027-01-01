// The decisions about a whole group of transactions on the page of the
// proposals of tags: a new tag the model proposed, accepted for the ticked
// ones or rejected, and the pending suggestions of one existing tag, accepted
// for the ticked ones and rejected for the others. A decision covers exactly
// the transactions the page showed: when the card has changed since, it is
// refused and the page shows the new one. An unticked transaction is rejected
// for that tag only.
//
// The tag is put on as one chosen by hand (`putTagsOnInTx`), with one entry
// per changed transaction that keeps the source of its suggestion, in one
// batch when there are two or more; a tag made here has its own entry, in no
// batch. A rejection leaves no entry, and nothing here moves the version of a
// transaction. A decided proposal keeps all its transactions, those left out
// too, so the same group does not come back under another name.
//
// A refusal is a value, which commits, so everything is checked before the
// first write: a tag made before a refusal would stay.
//
// Locks, in the order of every write of tags
// (`src/lib/tags/transaction-tag-write.ts`): the transactions shown (`FOR NO
// KEY UPDATE`, by ascending ID), for a proposal the advisory lock of the
// catalogue of tags, under which no answer of the model extends it, then the
// tag, and only then the links, the suggestions and the proposal.
//
// Takes the database handle as a parameter and is loaded by the database
// tests, so it imports only packages and relative `.ts` paths.

import { and, asc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import {
  tagProposalItems,
  tagProposals,
  tagSuggestions,
  transactions,
  transactionTags,
} from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { TagId, TagProposalId, TransactionId } from "../ids.ts";
import { lockTags, type TagSummary } from "../tags/queries.ts";
import { checkTagName, type TagNameProblem } from "../tags/tag-name.ts";
import { ensureTagInTx, lockTagCatalogue } from "../tags/tag-write.ts";
import { putTagsOnInTx } from "../tags/transaction-tag-write.ts";
import { settleTagsRemoved } from "./settle-write.ts";
import type { TagSuggestionSource } from "./sources.ts";

/**
 * Why a decision about a proposal wrote nothing: it is gone, it was decided
 * already, or its transactions are not the ones shown.
 */
type ProposalRefusal = { ok: false; reason: "not-found" | "not-pending" | "items-changed" };

export type AcceptTagProposalInput = {
  proposalId: TagProposalId;
  /** The name as the user left it: that of a new tag, or of one there is. */
  name: string;
  /** Every transaction the card showed. */
  shown: readonly TransactionId[];
  /** Those of them that get the tag. */
  ticked: readonly TransactionId[];
};

export type AcceptTagProposalResult =
  | {
      ok: true;
      tag: TagSummary;
      /** The number of transactions the tag was put on; one that had it is not counted. */
      changed: number;
      /** The number of transactions it was rejected for. */
      rejected: number;
    }
  | ProposalRefusal
  | { ok: false; reason: "nothing-ticked" | TagNameProblem };

export type RejectTagProposalResult =
  | {
      ok: true;
      /** The name that was proposed. */
      name: string;
    }
  | ProposalRefusal;

export type DecideTagSuggestionsResult =
  | {
      ok: true;
      /** The number of transactions the tag was put on. */
      changed: number;
      /** The number of transactions it was rejected for. */
      rejected: number;
    }
  | { ok: false; reason: "not-found" | "items-changed" };

/** The IDs once each, in ascending order. */
function sortedIds(ids: readonly TransactionId[]): TransactionId[] {
  return [...new Set(ids)].sort();
}

/** Splits the transactions shown into the ticked ones and the others; null when a ticked one was not shown. */
function splitShown(
  shown: readonly TransactionId[],
  ticked: readonly TransactionId[],
): { ticked: TransactionId[]; unticked: TransactionId[] } | null {
  const all = new Set(shown);
  const chosen = new Set(ticked);
  return [...chosen].every((id) => all.has(id))
    ? {
        ticked: sortedIds(shown).filter((id) => chosen.has(id)),
        unticked: sortedIds(shown).filter((id) => !chosen.has(id)),
      }
    : null;
}

/** Locks those of the transactions that are there, by ascending ID. */
async function lockTransactions(tx: DbTransaction, ids: readonly TransactionId[]): Promise<void> {
  await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(uuidIn(transactions.id, ids))
    .orderBy(asc(transactions.id))
    .for("no key update");
}

/**
 * Locks the transactions shown, then the catalogue of tags, and gives the name
 * of the proposal when it waits with exactly these transactions, or why it
 * cannot be decided. The proposal and its items stay so until the end: whoever
 * changes them holds one of these locks.
 */
async function lockProposal(
  tx: DbTransaction,
  proposalId: TagProposalId,
  shown: readonly TransactionId[],
): Promise<{ ok: true; name: string } | ProposalRefusal> {
  await lockTransactions(tx, shown);
  await lockTagCatalogue(tx);
  // Read in statements of their own, which see what was committed while the
  // locks were awaited.
  const [proposal] = await tx
    .select({ name: tagProposals.name, status: tagProposals.status })
    .from(tagProposals)
    .where(eq(tagProposals.id, proposalId));
  if (proposal === undefined) {
    return { ok: false, reason: "not-found" };
  }
  if (proposal.status !== "pending") {
    return { ok: false, reason: "not-pending" };
  }
  const items = await tx
    .select({ transactionId: tagProposalItems.transactionId })
    .from(tagProposalItems)
    .where(eq(tagProposalItems.proposalId, proposalId));
  const all = new Set(shown);
  return items.length === all.size && items.every((item) => all.has(item.transactionId))
    ? { ok: true, name: proposal.name }
    : { ok: false, reason: "items-changed" };
}

/**
 * Accepts the pending proposal as the tag `name`, made when no tag has that
 * name: puts it on the ticked transactions and rejects it for the others,
 * except one that has the tag already, which keeps it.
 */
export async function acceptTagProposal(
  db: NodePgDatabase,
  { proposalId, name, shown, ticked }: AcceptTagProposalInput,
): Promise<AcceptTagProposalResult> {
  const checked = checkTagName(name);
  if (!checked.ok) {
    return checked;
  }
  if (ticked.length === 0) {
    return { ok: false, reason: "nothing-ticked" };
  }
  const chosen = splitShown(shown, ticked);
  if (chosen === null) {
    return { ok: false, reason: "items-changed" };
  }
  return db.transaction(async (tx): Promise<AcceptTagProposalResult> => {
    const proposal = await lockProposal(tx, proposalId, shown);
    if (!proposal.ok) {
      return proposal;
    }

    const tag = await ensureTagInTx(tx, checked.name);
    const changed = await putTagsOnInTx(tx, {
      transactionIds: chosen.ticked,
      tagIds: [tag.id],
      sources: new Map(chosen.ticked.map((id) => [id, "model" as const])),
    });
    // The name may be that of a tag an unticked transaction has: it is no
    // suggestion there, and leaving the box empty takes no tag off.
    const having = await tx
      .select({ transactionId: transactionTags.transactionId })
      .from(transactionTags)
      .where(
        and(
          eq(transactionTags.tagId, tag.id),
          uuidIn(transactionTags.transactionId, chosen.unticked),
        ),
      );
    const kept = new Set(having.map((row) => row.transactionId));
    const rejected = chosen.unticked.filter((id) => !kept.has(id));
    await settleTagsRemoved(
      tx,
      rejected.map((transactionId) => ({ transactionId, tagId: tag.id })),
    );
    await tx
      .update(tagProposalItems)
      .set({ leftOut: true })
      .where(
        and(
          eq(tagProposalItems.proposalId, proposalId),
          uuidIn(tagProposalItems.transactionId, chosen.unticked),
        ),
      );
    await tx
      .update(tagProposals)
      .set({ status: "accepted", tagId: tag.id, updatedAt: sql`now()`, decidedAt: sql`now()` })
      .where(eq(tagProposals.id, proposalId));
    return { ok: true, tag, changed: changed.length, rejected: rejected.length };
  });
}

/** Rejects the pending proposal for good, for all its transactions; no tag is made. */
export async function rejectTagProposal(
  db: NodePgDatabase,
  { proposalId, shown }: { proposalId: TagProposalId; shown: readonly TransactionId[] },
): Promise<RejectTagProposalResult> {
  return db.transaction(async (tx): Promise<RejectTagProposalResult> => {
    const proposal = await lockProposal(tx, proposalId, shown);
    if (!proposal.ok) {
      return proposal;
    }
    await tx
      .update(tagProposals)
      .set({ status: "rejected", updatedAt: sql`now()`, decidedAt: sql`now()` })
      .where(eq(tagProposals.id, proposalId));
    return proposal;
  });
}

/**
 * Decides the pending suggestions of the tag `tagId` for the transactions
 * shown: puts it on the ticked ones, each with the source of its suggestion in
 * its entry, and rejects it for the others; without a ticked one, for all.
 */
export async function decideTagSuggestions(
  db: NodePgDatabase,
  {
    tagId,
    shown,
    ticked,
  }: { tagId: TagId; shown: readonly TransactionId[]; ticked: readonly TransactionId[] },
): Promise<DecideTagSuggestionsResult> {
  const chosen = splitShown(shown, ticked);
  if (chosen === null || shown.length === 0) {
    return { ok: false, reason: "items-changed" };
  }
  return db.transaction(async (tx): Promise<DecideTagSuggestionsResult> => {
    await lockTransactions(tx, shown);
    if ((await lockTags(tx, [tagId])).length === 0) {
      return { ok: false, reason: "not-found" };
    }
    // Every write of a suggestion holds the lock of its transaction, so these
    // rows need none until they are changed.
    const pending = await tx
      .select({ transactionId: tagSuggestions.transactionId, source: tagSuggestions.source })
      .from(tagSuggestions)
      .where(
        and(
          eq(tagSuggestions.tagId, tagId),
          eq(tagSuggestions.status, "pending"),
          uuidIn(tagSuggestions.transactionId, shown),
        ),
      );
    if (pending.length !== new Set(shown).size) {
      return { ok: false, reason: "items-changed" };
    }
    const sources = new Map<TransactionId, TagSuggestionSource>();
    for (const { transactionId, source } of pending) {
      // A pending one always has a source (`tag_suggestions_source_check`).
      if (source !== null) {
        sources.set(transactionId, source);
      }
    }

    const changed = await putTagsOnInTx(tx, {
      transactionIds: chosen.ticked,
      tagIds: [tagId],
      sources,
    });
    await settleTagsRemoved(
      tx,
      chosen.unticked.map((transactionId) => ({ transactionId, tagId })),
    );
    return { ok: true, changed: changed.length, rejected: chosen.unticked.length };
  });
}
