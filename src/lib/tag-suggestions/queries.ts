// The reads of the suggestions of tags the views and the writes share: the
// pending ones of given transactions. A rejected one is never read here.
//
// Takes the database handle as a parameter and knows nothing about Next, so
// the database tests can load it. Imports only packages and relative `.ts`
// paths.

import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { tags, tagSuggestions } from "../db/schema.ts";
import type { DbTransaction } from "../db/transaction.ts";
import { uuidIn } from "../db/uuid-any.ts";
import type { TransactionId } from "../ids.ts";
import type { TagSummary } from "../tags/queries.ts";
import { compareTags } from "../tags/tag-name.ts";
import type { TagSuggestionSource } from "./sources.ts";

/** A tag suggested for a transaction, as the views show it. */
export type TagSuggestionMark = { tag: TagSummary; source: TagSuggestionSource };

/**
 * The pending suggestions of each of the transactions `ids`, in Polish order
 * of the names of the tags; a transaction without one is not in the map.
 */
export async function readTagSuggestions(
  db: NodePgDatabase | DbTransaction,
  ids: readonly TransactionId[],
): Promise<Map<TransactionId, TagSuggestionMark[]>> {
  const byTransaction = new Map<TransactionId, TagSuggestionMark[]>();
  if (ids.length === 0) {
    return byTransaction;
  }
  const rows = await db
    .select({
      transactionId: tagSuggestions.transactionId,
      source: tagSuggestions.source,
      id: tags.id,
      name: tags.name,
      color: tags.color,
    })
    .from(tagSuggestions)
    .innerJoin(tags, eq(tags.id, tagSuggestions.tagId))
    .where(and(eq(tagSuggestions.status, "pending"), uuidIn(tagSuggestions.transactionId, ids)));
  for (const { transactionId, source, ...tag } of rows.sort(compareTags)) {
    if (source === null) {
      // A pending suggestion always has a source (`tag_suggestions_source_check`).
      throw new Error("A pending suggestion of a tag has no source.");
    }
    const own = byTransaction.get(transactionId);
    if (own === undefined) {
      byTransaction.set(transactionId, [{ tag, source }]);
    } else {
      own.push({ tag, source });
    }
  }
  return byTransaction;
}
