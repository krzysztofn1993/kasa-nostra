// What a group of transactions the model named becomes: a suggestion of an
// existing tag, more transactions of a proposal that waits, a new proposal,
// or nothing. One pure function decides (`resolveTagGroup`), on what the
// write read under its locks (`model-answer-write.ts`); the model only says
// which transactions belong together and what they could be called.
//
// Imports only relative `.ts` paths, for plain `node` and the tests.

import { daysBetween } from "../fixed-plan/recurrence.ts";
import type { TagId, TagProposalId, TransactionId } from "../ids.ts";
import { TAG_NAME_MAX_LENGTH, tagNameKey } from "../tags/tag-name.ts";
import { tagsNear } from "./history.ts";
import type { TagGroup } from "./model.ts";

/** The least number of transactions of a proposal of a new tag. */
export const TAG_PROPOSAL_MIN_ITEMS = 3;

/** The most transactions of one proposal. */
export const TAG_PROPOSAL_MAX_ITEMS = 200;

/**
 * The most days between the first and the last use of a tag that says what a
 * group already is: one used longer is a lasting tag, which may be on half of
 * any list.
 */
export const EVENT_TAG_MAX_SPAN_DAYS = 90;

/** A tag, with its first and last use; none for a tag on no transaction. */
export type GroupTag = { id: TagId; name: string; uses: readonly { day: string }[] };

/** A proposal of a new tag that holds a member of the group, or that waits. */
export type GroupProposal = {
  id: TagProposalId;
  name: string;
  status: "pending" | "accepted" | "rejected";
  /** The tag it was accepted as; null until then, and once that tag is deleted. */
  tagId: TagId | null;
  /** The number of all its transactions. */
  size: number;
  /** Those of its transactions that are members of the group. */
  items: ReadonlyMap<TransactionId, { leftOut: boolean }>;
};

/** What the decision about a group goes by. */
export type TagGroupState = {
  /** The day of each member; a member without one is gone, and left out. */
  days: ReadonlyMap<TransactionId, string>;
  /** Every tag. */
  tags: readonly GroupTag[];
  /** The tags on each member. */
  tagsOf: ReadonlyMap<TransactionId, ReadonlySet<TagId>>;
  /** The oldest first. */
  proposals: readonly GroupProposal[];
};

export type TagGroupOutcome =
  /** The existing tag for these transactions, which do not have it. */
  | { kind: "suggest"; tagId: TagId; transactionIds: TransactionId[] }
  /** These transactions join the pending proposal. */
  | { kind: "extend"; proposalId: TagProposalId; transactionIds: TransactionId[] }
  /** A new proposal of a tag. */
  | { kind: "create"; name: string; transactionIds: TransactionId[] }
  /** Already turned down: the user rejected the group, or deleted its tag. */
  | { kind: "dropped" }
  | { kind: "nothing" };

const NOTHING: TagGroupOutcome = { kind: "nothing" };

/** A year of this or the last century, not a part of a longer number. */
const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/u;

/** The months of the days: "05.2026", "04–05.2026" or "12.2026–01.2027". */
function monthsText(days: readonly string[]): string {
  const sorted = [...days].sort();
  const [firstYear, firstMonth] = sorted[0].split("-");
  const [lastYear, lastMonth] = sorted[sorted.length - 1].split("-");
  if (firstYear !== lastYear) {
    return `${firstMonth}.${firstYear}–${lastMonth}.${lastYear}`;
  }
  return firstMonth === lastMonth
    ? `${firstMonth}.${firstYear}`
    : `${firstMonth}–${lastMonth}.${firstYear}`;
}

/** At most `max` characters of `text`: whole words, or a part of the first when it is longer. */
function cutAtWord(text: string, max: number): string {
  const characters = [...text];
  if (characters.length <= max) {
    return text;
  }
  const head = characters.slice(0, max).join("");
  const end = characters[max] === " " ? head.length : head.lastIndexOf(" ");
  return end > 0 ? head.slice(0, end).trimEnd() : head;
}

/**
 * The name `name` (as `checkTagName` gives it) with the months of `days` (at
 * least one) after it, unless it holds a year already. The name is cut so that
 * the whole has at most `TAG_NAME_MAX_LENGTH` characters.
 */
export function datedTagName(name: string, days: readonly string[]): string {
  const suffix = YEAR.test(name) ? "" : ` ${monthsText(days)}`;
  return `${cutAtWord(name, TAG_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
}

/** Whether `count` is at least half of `whole`. */
function atLeastHalf(count: number, whole: number): boolean {
  return count * 2 >= whole;
}

/** The first of `items` with the highest `count`, when that is at least 1. */
function mostShared<T>(items: readonly T[], count: (item: T) => number): T | undefined {
  let best: T | undefined;
  let most = 0;
  for (const item of items) {
    const shared = count(item);
    if (shared > most) {
      best = item;
      most = shared;
    }
  }
  return best;
}

/** The existing tag the name of the group stands for: near its days, by the name as given first. */
function namedTag(name: string, days: readonly string[], state: TagGroupState): GroupTag | undefined {
  const near = tagsNear(state.tags, days);
  for (const key of [tagNameKey(name), tagNameKey(datedTagName(name, days))]) {
    const tag = near.find((each) => tagNameKey(each.name) === key);
    if (tag !== undefined) {
      return tag;
    }
  }
  return undefined;
}

/** The tag of an event that at least half of the members carry. */
function carriedTag(
  members: readonly TransactionId[],
  state: TagGroupState,
): GroupTag | undefined {
  const lastUse = (tag: GroupTag) => tag.uses.map((use) => use.day).sort().at(-1) ?? "";
  const carriers = (tag: GroupTag) =>
    members.filter((id) => state.tagsOf.get(id)?.has(tag.id) === true).length;
  const ofEvents = state.tags
    .filter((tag) => {
      const days = tag.uses.map((use) => use.day).sort();
      return (
        days.length > 0 &&
        daysBetween(days[0], days[days.length - 1]) <= EVENT_TAG_MAX_SPAN_DAYS
      );
    })
    // Among those on as many members the one used last wins.
    .sort((a, b) => (lastUse(a) < lastUse(b) ? 1 : lastUse(a) > lastUse(b) ? -1 : 0));
  const tag = mostShared(ofEvents, carriers);
  return tag !== undefined && atLeastHalf(carriers(tag), members.length) ? tag : undefined;
}

/** Whether a member was ticked when the accepted proposal was decided. */
function hasTicked(proposal: GroupProposal): boolean {
  return [...proposal.items.values()].some((item) => !item.leftOut);
}

/**
 * What the group becomes, by the first rule that fits:
 *
 * 1. Its name, as given or with its months, is an existing tag near its days:
 *    that tag is suggested for the members without it.
 * 2. At least half of the members carry one tag of an event (used on at most
 *    `EVENT_TAG_MAX_SPAN_DAYS` days): it is suggested for the others.
 * 3. At least half are on the card of one accepted proposal whose tag is
 *    there, ticked or left out, and one of them was ticked: its tag is
 *    suggested for the members that were not on that card.
 * 4. At least half are of rejected proposals, or of accepted ones whose tag
 *    was deleted (with a ticked one, as in 3): the group is dropped.
 * 5. Those of rejected proposals are left out. The pending proposal with the
 *    most of the others, the older one on a tie, takes the rest; when none has
 *    any, the one with the same dated name does. Members on another pending
 *    proposal stay there.
 * 6. At least `TAG_PROPOSAL_MIN_ITEMS` members make a new proposal.
 */
export function resolveTagGroup(group: TagGroup, state: TagGroupState): TagGroupOutcome {
  const dayOf = (id: TransactionId) => state.days.get(id) ?? "";
  const members = [...new Set(group.transactionIds)]
    .filter((id) => state.days.has(id))
    .sort((a, b) => (dayOf(a) < dayOf(b) ? -1 : dayOf(a) > dayOf(b) ? 1 : a < b ? -1 : 1));
  if (members.length === 0) {
    return NOTHING;
  }
  const suggest = (tagId: TagId, ids: readonly TransactionId[]): TagGroupOutcome => {
    const transactionIds = ids.filter((id) => state.tagsOf.get(id)?.has(tagId) !== true);
    return transactionIds.length === 0 ? NOTHING : { kind: "suggest", tagId, transactionIds };
  };

  // Rules 1 and 2.
  const known = namedTag(group.name, members.map(dayOf), state) ?? carriedTag(members, state);
  if (known !== undefined) {
    return suggest(known.id, members);
  }

  // Rule 3.
  const accepted = state.proposals.filter(
    (proposal) => proposal.status === "accepted" && hasTicked(proposal),
  );
  const card = mostShared(
    accepted.filter((proposal) => proposal.tagId !== null),
    (proposal) => proposal.items.size,
  );
  if (card !== undefined && card.tagId !== null && atLeastHalf(card.items.size, members.length)) {
    return suggest(
      card.tagId,
      members.filter((id) => !card.items.has(id)),
    );
  }

  // Rule 4.
  const rejected = state.proposals.filter((proposal) => proposal.status === "rejected");
  const turnedDown = [...rejected, ...accepted.filter((proposal) => proposal.tagId === null)];
  if (
    atLeastHalf(
      members.filter((id) => turnedDown.some((proposal) => proposal.items.has(id))).length,
      members.length,
    )
  ) {
    return { kind: "dropped" };
  }

  // Rule 5.
  const rest = members.filter((id) => !rejected.some((proposal) => proposal.items.has(id)));
  const name = datedTagName(group.name, rest.map(dayOf));
  const pending = state.proposals.filter((proposal) => proposal.status === "pending");
  const waiting =
    mostShared(pending, (proposal) => rest.filter((id) => proposal.items.has(id)).length) ??
    pending.find((proposal) => tagNameKey(proposal.name) === tagNameKey(name));
  if (waiting !== undefined) {
    const transactionIds = rest
      .filter((id) => !pending.some((proposal) => proposal.items.has(id)))
      .slice(0, Math.max(0, TAG_PROPOSAL_MAX_ITEMS - waiting.size));
    return transactionIds.length === 0
      ? NOTHING
      : { kind: "extend", proposalId: waiting.id, transactionIds };
  }

  // Rule 6: no member is on a pending proposal here.
  return rest.length < TAG_PROPOSAL_MIN_ITEMS
    ? NOTHING
    : { kind: "create", name, transactionIds: rest.slice(0, TAG_PROPOSAL_MAX_ITEMS) };
}
