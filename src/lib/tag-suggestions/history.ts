// The history layer of the suggestions of tags: which tags to suggest for
// each transaction, from the transactions that have them and from the
// rejections. A use of a tag is a transaction that has it. A tag is suggested
// for a transaction when
//
// - a use of the currency and direction of the transaction has the same
//   description (`exact_history`), or a similar one (`similar_history`: the
//   Jaccard index of the sets of words at `SIMILAR_THRESHOLD_BPS` or more,
//   with at least two words on each side, since one shared word is no
//   evidence);
// - the day of the transaction is near the uses of the tag (`tagReach`), so
//   the tag of a trip does not come back a year later;
// - the tag is not on the transaction and was not rejected for it;
// - the description, in that currency and direction, does not have at least as
//   many rejections of the tag as uses (and at least one).
//
// Several tags can be right, so unlike the categories no tag rules out
// another. A transaction without a tag never counts against it, since most
// transactions were never considered for tags.
//
// The descriptions are compared as those of the suggestions of categories
// (`historyText`, `historyTokens`). Pure functions, which import only relative
// `.ts` paths, so plain `node` scripts and the database tests can load them.

import {
  historyText,
  historyTokens,
  jaccardBps,
  SIMILAR_THRESHOLD_BPS,
} from "../category-suggestions/history.ts";
import { addDays, daysBetween } from "../fixed-plan/recurrence.ts";
import type { TagId, TransactionId } from "../ids.ts";
import type { TagSuggestionSource } from "./sources.ts";

/** The least number of days before the first and after the last use a tag is suggested on. */
export const TAG_REACH_MIN_DAYS = 7;
/** The most days before the first and after the last use a tag is suggested on. */
export const TAG_REACH_MAX_DAYS = 90;
/** The least number of words of each of two descriptions that are only similar. */
export const SIMILAR_MIN_WORDS = 2;

/** What the history compares of a transaction. */
export type TagHistoryTransaction = {
  transactionId: TransactionId;
  /** `YYYY-MM-DD`: the day of the operation, or of the booking without one. */
  day: string;
  description: string | null;
  /** The currency of its account. */
  currency: string;
  amountMinor: bigint;
};

/** A transaction with the tag `tagId` on it, or with that tag rejected for it. */
export type TaggedTransaction = TagHistoryTransaction & { tagId: TagId };

/** A tag to suggest for a transaction. */
export type TagCandidate = {
  transactionId: TransactionId;
  tagId: TagId;
  source: Exclude<TagSuggestionSource, "model">;
};

/** The first and the last day a tag may be suggested on, both included. */
export type TagReach = { first: string; last: string };

/**
 * The days a tag with the uses `uses` may be suggested on: from its first to
 * its last use, widened on both sides by as many days as lie between the two,
 * at least `TAG_REACH_MIN_DAYS` and at most `TAG_REACH_MAX_DAYS`. Null for a
 * tag with no use.
 */
export function tagReach(uses: readonly { day: string }[]): TagReach | null {
  if (uses.length === 0) {
    return null;
  }
  // ISO days sort as text.
  let first = uses[0].day;
  let last = uses[0].day;
  for (const { day } of uses) {
    if (day < first) {
      first = day;
    }
    if (day > last) {
      last = day;
    }
  }
  const margin = Math.min(
    Math.max(daysBetween(first, last), TAG_REACH_MIN_DAYS),
    TAG_REACH_MAX_DAYS,
  );
  return { first: addDays(first, -margin), last: addDays(last, margin) };
}

/**
 * The tags near the days `days`: those that may be suggested on one of them
 * (`tagReach`), and those with no use yet, in the order given. The first and
 * the last use of a tag are enough. The question to the model offers only
 * these tags, and its answer can mean only these, so the tag of a trip a year
 * ago is not taken for that of this one.
 */
export function tagsNear<T extends { uses: readonly { day: string }[] }>(
  tags: readonly T[],
  days: readonly string[],
): T[] {
  return tags.filter((tag) => {
    const reach = tagReach(tag.uses);
    return reach === null || days.some((day) => day >= reach.first && day <= reach.last);
  });
}

/** The transactions a description is compared among: of one currency and direction; null for a zero amount. */
function comparisonGroup(transaction: TagHistoryTransaction): string | null {
  if (transaction.amountMinor === 0n) {
    return null;
  }
  return `${transaction.currency}:${transaction.amountMinor > 0n ? "income" : "expense"}`;
}

/** The key of a description within its currency and direction, or null for one that is never compared. */
function comparedText(transaction: TagHistoryTransaction): { group: string; text: string } | null {
  const group = comparisonGroup(transaction);
  const text = historyText(transaction.description);
  return group === null || text === null ? null : { group, text };
}

/** The rows of each tag by description, in one currency and direction. */
type TextCounts = Map<string, { tokens: ReadonlySet<string>; tags: Map<TagId, number> }>;

/** Counts the rows by currency and direction, then description, then tag. */
function countByText(rows: readonly TaggedTransaction[]): Map<string, TextCounts> {
  const groups = new Map<string, TextCounts>();
  for (const row of rows) {
    const compared = comparedText(row);
    if (compared === null) {
      continue;
    }
    const texts: TextCounts = groups.get(compared.group) ?? new Map();
    groups.set(compared.group, texts);
    const counted = texts.get(compared.text) ?? {
      tokens: historyTokens(compared.text),
      tags: new Map<TagId, number>(),
    };
    texts.set(compared.text, counted);
    counted.tags.set(row.tagId, (counted.tags.get(row.tagId) ?? 0) + 1);
  }
  return groups;
}

/** Whether two sets of words are similar enough, each of at least `SIMILAR_MIN_WORDS`. */
function areSimilar(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const smaller = Math.min(a.size, b.size);
  const larger = Math.max(a.size, b.size);
  return (
    smaller >= SIMILAR_MIN_WORDS &&
    // The index is at most the ratio of the sizes: most pairs end here.
    smaller * 10000 >= SIMILAR_THRESHOLD_BPS * larger &&
    jaccardBps(a, b) >= SIMILAR_THRESHOLD_BPS
  );
}

/**
 * The tags the uses give for the description `text`, each with its source, the
 * same description before a similar one, without those its rejections silence.
 */
function tagsForText(
  text: string,
  uses: TextCounts,
  rejections: TextCounts | undefined,
): Map<TagId, TagCandidate["source"]> {
  const found = new Map<TagId, TagCandidate["source"]>();
  const same = uses.get(text);
  for (const tagId of same?.tags.keys() ?? []) {
    found.set(tagId, "exact_history");
  }
  const tokens = historyTokens(text);
  if (tokens.size >= SIMILAR_MIN_WORDS) {
    for (const use of uses.values()) {
      if (use !== same && areSimilar(tokens, use.tokens)) {
        for (const tagId of use.tags.keys()) {
          if (!found.has(tagId)) {
            found.set(tagId, "similar_history");
          }
        }
      }
    }
  }
  for (const [tagId, rejected] of rejections?.get(text)?.tags ?? []) {
    if (rejected >= Math.max(1, same?.tags.get(tagId) ?? 0)) {
      found.delete(tagId);
    }
  }
  return found;
}

/**
 * The tags to suggest for each of `transactions`, by the rules above. `uses`
 * holds every transaction of each tag in question, and `rejections` every
 * rejection of those tags, whichever transactions are asked about. Equal
 * descriptions are compared once, so the work grows with the number of
 * different descriptions and not of transactions.
 */
export function historyTagCandidates(
  transactions: readonly TagHistoryTransaction[],
  uses: readonly TaggedTransaction[],
  rejections: readonly TaggedTransaction[],
): TagCandidate[] {
  const usesOfTag = new Map<TagId, TaggedTransaction[]>();
  /** The tags a transaction has or had rejected. */
  const settled = new Map<TransactionId, Set<TagId>>();
  for (const row of uses) {
    const own = usesOfTag.get(row.tagId);
    if (own === undefined) {
      usesOfTag.set(row.tagId, [row]);
    } else {
      own.push(row);
    }
  }
  for (const { transactionId, tagId } of [...uses, ...rejections]) {
    const own = settled.get(transactionId);
    if (own === undefined) {
      settled.set(transactionId, new Set([tagId]));
    } else {
      own.add(tagId);
    }
  }
  const reaches = new Map([...usesOfTag].map(([tagId, own]) => [tagId, tagReach(own)]));
  const usesByGroup = countByText(uses);
  const rejectionsByGroup = countByText(rejections);

  const tagsByText = new Map<string, Map<string, Map<TagId, TagCandidate["source"]>>>();
  const candidates: TagCandidate[] = [];
  for (const transaction of transactions) {
    const compared = comparedText(transaction);
    const groupUses = compared === null ? undefined : usesByGroup.get(compared.group);
    if (compared === null || groupUses === undefined) {
      continue;
    }
    const { group, text } = compared;
    const known = tagsByText.get(group) ?? new Map<string, Map<TagId, TagCandidate["source"]>>();
    tagsByText.set(group, known);
    const found = known.get(text) ?? tagsForText(text, groupUses, rejectionsByGroup.get(group));
    known.set(text, found);
    for (const [tagId, source] of found) {
      const reach = reaches.get(tagId) ?? null;
      if (
        reach !== null &&
        transaction.day >= reach.first &&
        transaction.day <= reach.last &&
        settled.get(transaction.transactionId)?.has(tagId) !== true
      ) {
        candidates.push({ transactionId: transaction.transactionId, tagId, source });
      }
    }
  }
  return candidates;
}
