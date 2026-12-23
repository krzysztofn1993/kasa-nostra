// The answer of the model to one question about tags, written by the pass
// (`model-pass.ts`, which itself writes nothing): suggestions of existing tags
// and proposals of new ones, as `resolveTagGroup` decides for each group on
// what is read here under the locks, and a row of `tag_model_attempts` for
// every transaction of the question, also after an answer without a group or
// an invalid one, so the same list is not asked about again. Everything in one
// database transaction. No tag is made or put on, no version moves, and a
// suggestion is no decision about data, so nothing is appended to the history.
//
// Locks, in the order of every write of tags
// (`src/lib/tags/transaction-tag-write.ts`): the transactions asked about
// (`FOR NO KEY UPDATE`, by ascending ID), the advisory lock of the catalogue of
// tags, which every write of a proposal takes, so two answers about one trip
// never make two proposals, then the tags (`FOR KEY SHARE`, by ascending ID),
// all of them, since any may be the one a group stands for; only then are
// suggestions and proposals written. A transaction deleted since the question
// is left out.
//
// Takes the database handle as a parameter and is loaded by plain `node`
// (the scheduler) and the database tests, so it imports only packages and
// relative `.ts` paths.

import { asc, count, eq, inArray, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import {
  tagModelAttempts,
  tagProposalItems,
  tagProposals,
  tagSuggestions,
  transactions,
  transactionTags,
} from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { TagId, TagProposalId, TransactionId } from "../ids.ts";
import { lockTags } from "../tags/queries.ts";
import { lockTagCatalogue } from "../tags/tag-write.ts";
import { effectiveDay } from "./effective-day.ts";
import { type GroupProposal, type GroupTag, resolveTagGroup, type TagGroupState } from "./group.ts";
import type { TagGroup } from "./model.ts";
import { readTagsWithUses } from "./model-queries.ts";

export type TagModelAnswer = {
  /** The transactions of the question. */
  asked: readonly TransactionId[];
  /** The valid groups of the answer; none for an answer without one. */
  groups: readonly TagGroup[];
};

/** What an answer left. */
export type TagModelAnswerSummary = {
  /** Suggestions of existing tags added, one per transaction and tag. */
  suggested: number;
  /** New proposals. */
  proposals: number;
  /** Times a pending proposal got more transactions. */
  extended: number;
  /** Groups the user turned down before. */
  dropped: number;
};

/** What the decision about a group of `members` goes by, read under the locks. */
async function readGroupState(
  tx: DbTransaction,
  members: readonly TransactionId[],
  days: ReadonlyMap<TransactionId, string>,
  tags: readonly GroupTag[],
): Promise<TagGroupState> {
  const links = await tx
    .select({ transactionId: transactionTags.transactionId, tagId: transactionTags.tagId })
    .from(transactionTags)
    .where(uuidIn(transactionTags.transactionId, members));
  const tagsOf = new Map<TransactionId, Set<TagId>>();
  for (const { transactionId, tagId } of links) {
    tagsOf.set(transactionId, (tagsOf.get(transactionId) ?? new Set<TagId>()).add(tagId));
  }

  const shared = await tx
    .select()
    .from(tagProposalItems)
    .where(uuidIn(tagProposalItems.transactionId, members));
  const itemsOf = new Map<TagProposalId, Map<TransactionId, { leftOut: boolean }>>();
  for (const { proposalId, transactionId, leftOut } of shared) {
    const own = itemsOf.get(proposalId) ?? new Map<TransactionId, { leftOut: boolean }>();
    itemsOf.set(proposalId, own.set(transactionId, { leftOut }));
  }
  // A pending one also without a member: it may have the same name.
  const rows = await tx
    .select({
      id: tagProposals.id,
      name: tagProposals.name,
      status: tagProposals.status,
      tagId: tagProposals.tagId,
      size: count(tagProposalItems.transactionId),
    })
    .from(tagProposals)
    .leftJoin(tagProposalItems, eq(tagProposalItems.proposalId, tagProposals.id))
    .where(or(eq(tagProposals.status, "pending"), inArray(tagProposals.id, [...itemsOf.keys()])))
    .groupBy(tagProposals.id)
    .orderBy(asc(tagProposals.createdAt), asc(tagProposals.id));
  const proposals = rows.map(
    (row): GroupProposal => ({ ...row, items: itemsOf.get(row.id) ?? new Map() }),
  );
  return { days, tags, tagsOf, proposals };
}

/** Puts the transactions on the proposal. */
async function insertItems(
  tx: DbTransaction,
  proposalId: TagProposalId,
  transactionIds: readonly TransactionId[],
): Promise<void> {
  await tx
    .insert(tagProposalItems)
    .values(transactionIds.map((transactionId) => ({ proposalId, transactionId })));
}

/** Writes what the group becomes, and counts it in `summary`. */
async function applyGroup(
  tx: DbTransaction,
  group: TagGroup,
  state: TagGroupState,
  summary: TagModelAnswerSummary,
): Promise<void> {
  const outcome = resolveTagGroup(group, state);
  switch (outcome.kind) {
    case "suggest": {
      // A rejection stays, and so does a suggestion of the history.
      const created = await tx
        .insert(tagSuggestions)
        .values(
          outcome.transactionIds.map((transactionId) => ({
            transactionId,
            tagId: outcome.tagId,
            source: "model" as const,
            status: "pending" as const,
          })),
        )
        .onConflictDoNothing()
        .returning({ transactionId: tagSuggestions.transactionId });
      summary.suggested += created.length;
      return;
    }
    case "extend":
      await insertItems(tx, outcome.proposalId, outcome.transactionIds);
      await tx
        .update(tagProposals)
        .set({ updatedAt: sql`now()` })
        .where(eq(tagProposals.id, outcome.proposalId));
      summary.extended += 1;
      return;
    case "create": {
      const [proposal] = await tx
        .insert(tagProposals)
        .values({ name: outcome.name })
        .returning({ id: tagProposals.id });
      await insertItems(tx, proposal.id, outcome.transactionIds);
      summary.proposals += 1;
      return;
    }
    case "dropped":
      summary.dropped += 1;
      return;
    case "nothing":
  }
}

/**
 * Records the answer of the model about the transactions `asked`: what each
 * group becomes, one after another, so a later one sees what an earlier one
 * left, and that these transactions were asked about.
 */
export async function recordTagModelAnswer(
  db: NodePgDatabase,
  { asked, groups }: TagModelAnswer,
): Promise<TagModelAnswerSummary> {
  return db.transaction(async (tx): Promise<TagModelAnswerSummary> => {
    const summary = { suggested: 0, proposals: 0, extended: 0, dropped: 0 };
    const rows = await tx
      .select({ id: transactions.id, day: effectiveDay })
      .from(transactions)
      .where(uuidIn(transactions.id, asked))
      .orderBy(asc(transactions.id))
      .for("no key update");
    if (rows.length === 0) {
      return summary;
    }

    if (groups.length > 0) {
      await lockTagCatalogue(tx);
      // No tag is made or renamed under the advisory lock; one deleted
      // meanwhile is not among the locked ones.
      const known = await readTagsWithUses(tx);
      const locked = new Set(await lockTags(tx, known.map((tag) => tag.id)));
      const tags = known.filter((tag) => locked.has(tag.id));
      const days = new Map(rows.map((row) => [row.id, row.day]));
      for (const group of groups) {
        const members = group.transactionIds.filter((id) => days.has(id));
        await applyGroup(tx, group, await readGroupState(tx, members, days, tags), summary);
      }
    }

    await tx
      .insert(tagModelAttempts)
      .values(rows.map((row) => ({ transactionId: row.id })))
      .onConflictDoUpdate({
        target: tagModelAttempts.transactionId,
        set: { askedAt: sql`now()` },
      });
    return summary;
  });
}
