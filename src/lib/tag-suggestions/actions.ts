"use server";

// The decisions about suggested tags as Server Actions. About one, for the
// editor of the tags of a transaction
// (`src/components/tags/transaction-tag-editor.tsx`) and, accepting only, for
// its row of the list (`src/components/tags/row-tags.tsx`), over
// `suggestion-write.ts`; the answer has the tags and the suggestions of the
// transaction after the write. About a whole group, for a card of the page of
// the proposals (`src/components/tags/tag-proposals.tsx`), over
// `proposal-write.ts`. Each takes the session first, then the form parsed, the
// database, the write and a Polish message, and never navigates. The last one
// starts a search of the model in a chosen period (`model-after.ts`), for the
// form of that page (`src/components/tags/tag-search-form.tsx`).
//
// The history learns from the decisions about an existing tag, so such a write
// then runs the suggestions of that tag for every transaction (`suggestTags`),
// which never changes its outcome, and refreshes every page. A suggestion or a
// proposal that is no longer as the page shows it means the page is out of
// date, so that refusal refreshes the pages too.
//
// The ID of the transaction, the proposal or the tag is bound by the caller;
// like the fields it comes from the browser and is parsed here. Nothing from
// the form is logged.

import "server-only";

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import {
  type TagId,
  TagIdSchema,
  TagProposalIdSchema,
  TransactionIdSchema,
} from "@/lib/ids";
import { TAG_PROPOSAL_MAX_ITEMS } from "@/lib/tag-suggestions/group";
import { startTagSearch } from "@/lib/tag-suggestions/model-after";
import {
  isStaleCard,
  tagGroupDecidedState,
  type TagProposalActionProblem,
  type TagProposalActionState,
  tagProposalErrorState,
  tagProposalRejectedState,
} from "@/lib/tag-suggestions/proposal-action-state";
import {
  acceptTagProposal,
  decideTagSuggestions,
  rejectTagProposal,
} from "@/lib/tag-suggestions/proposal-write";
import { suggestTags } from "@/lib/tag-suggestions/run";
import {
  type TagSearchActionState,
  tagSearchErrorState,
  tagSearchPeriodErrorState,
  tagSearchStartedState,
} from "@/lib/tag-suggestions/search-action-state";
import { checkSearchPeriod } from "@/lib/tag-suggestions/search-period";
import { tagJobStates } from "@/lib/tag-suggestions/search-state";
import { acceptTagSuggestion, rejectTagSuggestion } from "@/lib/tag-suggestions/suggestion-write";
import { getTag } from "@/lib/tags/queries";
import {
  tagSuggestionDecidedState,
  type TransactionTagsActionState,
  transactionTagsErrorState,
} from "@/lib/tags/tag-action-state";
import { tryWrite } from "@/lib/write-attempt";

// A missing field, a file in place of the text, or a malformed ID is null.
const SuggestionFormSchema = z.object({ tagId: TagIdSchema.nullable().catch(null) });

/** The tags and their suggestions show on several pages, so all of them are refreshed. */
function refreshPages(): void {
  revalidatePath("/", "layout");
}

async function decide(
  decision: "accept" | "reject",
  transactionId: string,
  formData: FormData,
): Promise<TransactionTagsActionState> {
  await verifySession();

  const { tagId } = SuggestionFormSchema.parse({ tagId: formData.get("tagId") });
  const id = TransactionIdSchema.safeParse(transactionId);
  if (!id.success) {
    return transactionTagsErrorState("transaction-not-found");
  }
  if (tagId === null) {
    return transactionTagsErrorState("tag-not-found");
  }
  const db = getDb();
  if (!db.ok) {
    return transactionTagsErrorState("database-not-configured");
  }
  const write = decision === "accept" ? acceptTagSuggestion : rejectTagSuggestion;
  const attempt = await tryWrite(
    async () => ({
      // Its name for the toast.
      tag: await getTag(db.db, tagId),
      result: await write(db.db, { transactionId: id.data, tagId }),
    }),
    "Deciding about a suggested tag failed:",
  );
  if (attempt === null) {
    return transactionTagsErrorState("write-failed");
  }
  const { tag, result } = attempt;
  if (!result.ok) {
    if (result.reason === "not-pending") {
      refreshPages();
    }
    return transactionTagsErrorState(result.reason);
  }
  await suggestTags(db.db, { scope: "all", tagIds: [tagId] }, "tags_changed");
  refreshPages();
  return tagSuggestionDecidedState(decision, {
    name: tag?.name ?? "",
    tags: result.tags,
    suggestions: result.suggestions,
  });
}

/** Puts the suggested tag on the transaction. Field: `tagId`. */
export async function acceptTagSuggestionAction(
  transactionId: string,
  _prev: TransactionTagsActionState,
  formData: FormData,
): Promise<TransactionTagsActionState> {
  return decide("accept", transactionId, formData);
}

/** Rejects the tag suggested for the transaction for good. Field: `tagId`. */
export async function rejectTagSuggestionAction(
  transactionId: string,
  _prev: TransactionTagsActionState,
  formData: FormData,
): Promise<TransactionTagsActionState> {
  return decide("reject", transactionId, formData);
}

// A card has at most `TAG_PROPOSAL_MAX_ITEMS` transactions. A list that is
// longer or holds a malformed ID is no list of a card, so it is null.
const CardIdsSchema = z.array(TransactionIdSchema).max(TAG_PROPOSAL_MAX_ITEMS).nullable().catch(null);

const CardFormSchema = z.object({
  name: z.string().catch(""),
  shown: CardIdsSchema,
  ticked: CardIdsSchema,
});

/** The fields of a card: the name typed, every transaction it showed and the ticked ones. */
function parseCard(formData: FormData): z.output<typeof CardFormSchema> {
  return CardFormSchema.parse({
    name: formData.get("name"),
    shown: formData.getAll("shown"),
    ticked: formData.getAll("ticked"),
  });
}

/** The refusal of a decision about a card, with the pages refreshed when the card was out of date. */
function refuseCard(problem: TagProposalActionProblem): TagProposalActionState {
  if (isStaleCard(problem)) {
    refreshPages();
  }
  return tagProposalErrorState(problem);
}

/** Runs the suggestions of the tag again and refreshes the pages, after a decision about a group. */
async function afterGroup(db: NodePgDatabase, tagId: TagId): Promise<void> {
  await suggestTags(db, { scope: "all", tagIds: [tagId] }, "tags_changed");
  refreshPages();
}

/**
 * Accepts the proposal of a new tag for the ticked transactions and rejects
 * the tag for the others. Fields: `name`, `shown` and `ticked`, one for each
 * transaction.
 */
export async function acceptTagProposalAction(
  proposalId: string,
  _prev: TagProposalActionState,
  formData: FormData,
): Promise<TagProposalActionState> {
  await verifySession();

  const id = TagProposalIdSchema.safeParse(proposalId);
  const { name, shown, ticked } = parseCard(formData);
  if (!id.success) {
    return refuseCard("not-found");
  }
  if (shown === null || ticked === null) {
    return refuseCard("items-changed");
  }
  const db = getDb();
  if (!db.ok) {
    return refuseCard("database-not-configured");
  }
  const result = await tryWrite(
    () => acceptTagProposal(db.db, { proposalId: id.data, name, shown, ticked }),
    "Accepting a proposal of a tag failed:",
  );
  if (result === null) {
    return refuseCard("write-failed");
  }
  if (!result.ok) {
    return refuseCard(result.reason);
  }
  await afterGroup(db.db, result.tag.id);
  return tagGroupDecidedState(result.tag.name, { ...result, ticked: ticked.length });
}

/** Rejects the proposal of a new tag for good. Field: `shown`, one for each transaction. */
export async function rejectTagProposalAction(
  proposalId: string,
  _prev: TagProposalActionState,
  formData: FormData,
): Promise<TagProposalActionState> {
  await verifySession();

  const id = TagProposalIdSchema.safeParse(proposalId);
  const { shown } = parseCard(formData);
  if (!id.success) {
    return refuseCard("not-found");
  }
  if (shown === null) {
    return refuseCard("items-changed");
  }
  const db = getDb();
  if (!db.ok) {
    return refuseCard("database-not-configured");
  }
  const result = await tryWrite(
    () => rejectTagProposal(db.db, { proposalId: id.data, shown }),
    "Rejecting a proposal of a tag failed:",
  );
  if (result === null) {
    return refuseCard("write-failed");
  }
  if (!result.ok) {
    return refuseCard(result.reason);
  }
  refreshPages();
  return tagProposalRejectedState(result.name);
}

/**
 * Decides the suggestions of an existing tag: puts it on the ticked
 * transactions and rejects it for the others, for all without a ticked one.
 * Fields: `shown` and `ticked`, one for each transaction.
 */
export async function decideTagSuggestionsAction(
  tagId: string,
  _prev: TagProposalActionState,
  formData: FormData,
): Promise<TagProposalActionState> {
  await verifySession();

  const id = TagIdSchema.safeParse(tagId);
  const { shown, ticked } = parseCard(formData);
  if (!id.success) {
    return refuseCard("not-found");
  }
  if (shown === null || ticked === null) {
    return refuseCard("items-changed");
  }
  const db = getDb();
  if (!db.ok) {
    return refuseCard("database-not-configured");
  }
  const attempt = await tryWrite(
    async () => ({
      // Its name for the toast.
      tag: await getTag(db.db, id.data),
      result: await decideTagSuggestions(db.db, { tagId: id.data, shown, ticked }),
    }),
    "Deciding about the suggestions of a tag failed:",
  );
  if (attempt === null) {
    return refuseCard("write-failed");
  }
  const { tag, result } = attempt;
  if (!result.ok) {
    return refuseCard(result.reason);
  }
  await afterGroup(db.db, id.data);
  return tagGroupDecidedState(tag?.name ?? "", { ...result, ticked: ticked.length });
}

const SearchFormSchema = z.object({ from: z.string().catch(""), to: z.string().catch("") });

/**
 * Starts a search of the model for tags in a period, after the response; the
 * page follows it through `GET /api/tag-search`. It writes nothing itself.
 * Fields: `from` and `to`, both `YYYY-MM-DD`.
 */
export async function startTagSearchAction(
  _prev: TagSearchActionState,
  formData: FormData,
): Promise<TagSearchActionState> {
  await verifySession();

  const { from, to } = SearchFormSchema.parse({
    from: formData.get("from"),
    to: formData.get("to"),
  });
  const checked = checkSearchPeriod(from, to);
  if (!checked.ok) {
    return tagSearchPeriodErrorState(checked);
  }
  const db = getDb();
  const outcome = db.ok ? startTagSearch(db.db, checked.period) : "database-not-configured";
  const jobs = tagJobStates(Date.now());
  return outcome === "started" ? tagSearchStartedState(jobs) : tagSearchErrorState(outcome, jobs);
}
