"use server";

// The decisions about one suggested tag as Server Actions, for the editor of
// the tags of a transaction (`src/components/tags/transaction-tag-editor.tsx`)
// and, accepting only, for its row of the list
// (`src/components/tags/row-tags.tsx`), over `suggestion-write.ts`. Each takes
// the session first, then the form parsed, the database, the write and a
// Polish message, answers with the tags and the suggestions of the transaction
// after the write, and never navigates.
//
// The history learns from both decisions, so a write then runs the suggestions
// of that tag for every transaction (`suggestTags`), which never changes its
// outcome, and refreshes every page. A suggestion that is no longer pending
// means the page is out of date, so that refusal refreshes the pages too.
//
// The ID of the transaction is bound by the caller; like the field it comes
// from the browser and is parsed here. Nothing from the form is logged.

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { TagIdSchema, TransactionIdSchema } from "@/lib/ids";
import { suggestTags } from "@/lib/tag-suggestions/run";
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
