"use client";

// The cards of the page "Propozycje tagów": one for each new tag the model
// proposed for a group of transactions, then one for each existing tag with
// pending suggestions. A card has the transactions with ticked boxes, and
// "Zatwierdź" puts the tag on the ticked ones and rejects it for the others,
// which the sentence over the buttons says with their numbers; "Odrzuć"
// rejects the whole card and asks no question first. The name of a new tag can
// be changed before. Every transaction shown goes with a decision, so one about
// a card that changed since is refused, and the refreshed card keeps the boxes
// left empty.
//
// Each answer is a toast, fired where the answer comes, since a decision takes
// its card off the page. The pressed button goes with it, so the focus goes to
// the heading of the next card, or to that of the page (`returnFocusTo`) when
// there is none; after a refusal it goes back to the card.
//
// `TagProposalList` holds the decisions, `TagProposalCardPreview` shows a
// made-up card in the kitchen sink and never decides, and both render the same
// view.

import { Check, Hash, X } from "lucide-react";
import Link from "next/link";
import {
  type RefObject,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { Amount } from "@/components/amount";
import { showAnswerToast } from "@/components/answer-toast";
import { DateText } from "@/components/date-text";
import { Field, Spinner } from "@/components/form-field";
import { focusLost } from "@/components/transactions/row-focus";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { quickApprovalTexts, tagProposalTexts, tagTexts } from "@/i18n/pl";
import { messageAnswer } from "@/lib/answer-toast";
import { formatDate } from "@/lib/dates/format";
import type { TransactionId } from "@/lib/ids";
import {
  acceptTagProposalAction,
  decideTagSuggestionsAction,
  rejectTagProposalAction,
} from "@/lib/tag-suggestions/actions";
import {
  initialTagProposalActionState,
  type TagProposalActionState,
} from "@/lib/tag-suggestions/proposal-action-state";
import type {
  TagGroupTransaction,
  TagProposalGroup,
  TagSuggestionGroup,
} from "@/lib/tag-suggestions/queries";
import { TAG_NAME_INPUT_MAX_LENGTH } from "@/lib/tags/tag-action-state";

import { TagChip } from "./tag-chip";
import { TAG_PROPOSAL_ANCHOR_PREFIX } from "./tag-proposal-link";

/** A card: a new tag the model proposed, or an existing one suggested for transactions. */
export type TagCard =
  | { kind: "new"; proposal: TagProposalGroup }
  | { kind: "existing"; group: TagSuggestionGroup };

type Decision = "accept" | "reject";

/** What the user left in a card. */
type CardDecision = { decision: Decision; name: string; ticked: readonly TransactionId[] };

/** The ID of what a card is about, which tells it from the other cards. */
function cardId(card: TagCard): string {
  return card.kind === "new" ? card.proposal.id : card.group.tag.id;
}

/** The name of the tag of a card, as proposed for a new one. */
function cardName(card: TagCard): string {
  return card.kind === "new" ? card.proposal.name : card.group.tag.name;
}

function cardTransactions(card: TagCard): readonly TagGroupTransaction[] {
  return card.kind === "new" ? card.proposal.transactions : card.group.transactions;
}

/** Sends a decision about a card with every transaction it shows. */
function sendDecision(
  card: TagCard,
  previous: TagProposalActionState,
  { decision, name, ticked }: CardDecision,
): Promise<TagProposalActionState> {
  const formData = new FormData();
  for (const { id } of cardTransactions(card)) {
    formData.append("shown", id);
  }
  if (decision === "accept") {
    formData.set("name", name);
    for (const id of ticked) {
      formData.append("ticked", id);
    }
  }
  if (card.kind === "existing") {
    // Without a ticked one it is a rejection of all.
    return decideTagSuggestionsAction(card.group.tag.id, previous, formData);
  }
  return decision === "accept"
    ? acceptTagProposalAction(card.proposal.id, previous, formData)
    : rejectTagProposalAction(card.proposal.id, previous, formData);
}

/** The first and the last day of the transactions, one when they are the same. */
function Days({ transactions }: { transactions: readonly TagGroupTransaction[] }) {
  const days = transactions.map((transaction) => transaction.day).sort();
  const first = days[0];
  const last = days[days.length - 1];
  return first === last ? (
    <DateText value={first} />
  ) : (
    <span>
      <DateText value={first} />–<DateText value={last} />
    </span>
  );
}

/** A transaction of a card with its box; its description leads to its page. */
function CardTransaction({
  transaction,
  ticked,
  disabled,
  onTick,
}: {
  transaction: TagGroupTransaction;
  ticked: boolean;
  disabled: boolean;
  onTick: (ticked: boolean) => void;
}) {
  const { id, day, description, accountName, amountMinor, currency, tags } = transaction;
  return (
    <li className="flex items-start gap-1 py-1">
      <label className="-ml-3.5 flex size-11 shrink-0 items-center justify-center md:-ml-3 md:size-10">
        <Checkbox
          checked={ticked}
          disabled={disabled}
          onCheckedChange={(checked) => onTick(checked === true)}
          aria-label={tagProposalTexts.tick(
            quickApprovalTexts.rowName(description, formatDate(day)),
          )}
        />
      </label>
      <div className="flex min-w-0 flex-1 flex-col pb-2 sm:flex-row sm:items-start sm:gap-4">
        <div className="flex min-w-0 flex-1 flex-col items-start">
          <Link
            href={`/transactions/${id}`}
            className="kn-label inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:text-primary hover:underline md:min-h-10"
          >
            {description ?? quickApprovalTexts.noDescription}
          </Link>
          <span className="kn-label text-sm text-muted-foreground">
            <DateText value={day} /> · {accountName}
          </span>
          {tags.length > 0 && (
            <ul aria-label={tagTexts.listName} className="flex max-w-full flex-wrap gap-1.5 pt-1.5">
              {tags.map((tag) => (
                <li key={tag.id} className="flex max-w-full min-w-0">
                  <TagChip tag={tag} />
                </li>
              ))}
            </ul>
          )}
        </div>
        <span className="pt-1 text-sm sm:pt-2.5">
          <Amount amountMinor={amountMinor} currency={currency} />
        </span>
      </div>
    </li>
  );
}

function TagCardView({
  card,
  state,
  pending,
  initialUnticked = [],
  headingRef,
  nameRef,
  onDecide,
}: {
  card: TagCard;
  state: TagProposalActionState;
  /** The decision being sent, or null. */
  pending: Decision | null;
  initialUnticked?: readonly TransactionId[];
  headingRef?: RefObject<HTMLHeadingElement | null>;
  nameRef?: RefObject<HTMLInputElement | null>;
  onDecide: (decision: CardDecision) => void;
}) {
  const headingId = useId();
  const effectId = useId();
  const [name, setName] = useState(cardName(card));
  // The empty boxes, not the ticked ones: a transaction that joins the card
  // with a refresh comes ticked, as every one does.
  const [unticked, setUnticked] = useState<ReadonlySet<TransactionId>>(
    () => new Set(initialUnticked),
  );
  const transactions = cardTransactions(card);
  const ticked = transactions.map(({ id }) => id).filter((id) => !unticked.has(id));
  const busy = pending !== null;
  // A refusal from before a new decision would be stale while it runs.
  const error = !busy && state.status === "error" && state.field === "name" ? state.message : null;
  const total = card.kind === "existing" ? card.group.total : transactions.length;

  return (
    <Card
      id={`${TAG_PROPOSAL_ANCHOR_PREFIX}${cardId(card)}`}
      role="region"
      aria-labelledby={headingId}
      className="scroll-mt-4"
    >
      <CardHeader>
        <CardTitle className="font-heading text-base">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 outline-none"
          >
            {/* No chip for a new tag: it has no colour yet, and the chip of a
                name without one says "nowy" once more. */}
            {card.kind === "new" ? (
              <span className="kn-label">
                {tagProposalTexts.newTag} {cardName(card)}
              </span>
            ) : (
              <>
                {tagProposalTexts.existingTag} <TagChip tag={card.group.tag} />
              </>
            )}
          </h2>
        </CardTitle>
        <CardDescription>
          {tagProposalTexts.transactions(transactions.length)} · <Days transactions={transactions} />
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            // Not the `action` of the form, after which React would reset it and
            // tick every box again, also after a refusal.
            event.preventDefault();
            if (ticked.length > 0 && !busy) {
              onDecide({ decision: "accept", name, ticked });
            }
          }}
          aria-labelledby={headingId}
          aria-busy={busy}
          className="flex flex-col gap-4"
        >
          {card.kind === "new" && (
            <div className="md:max-w-md">
              <Field
                label={tagProposalTexts.nameLabel}
                error={error}
                note={tagProposalTexts.nameNote}
              >
                {({ id, describedBy, invalid }) => (
                  <Input
                    ref={nameRef}
                    id={id}
                    type="text"
                    autoComplete="off"
                    maxLength={TAG_NAME_INPUT_MAX_LENGTH}
                    disabled={busy}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    aria-invalid={invalid || undefined}
                    aria-describedby={describedBy}
                  />
                )}
              </Field>
            </div>
          )}
          {total > transactions.length && (
            <p className="text-sm text-muted-foreground">
              {tagProposalTexts.cut(transactions.length, total)}
            </p>
          )}
          <ul aria-label={tagProposalTexts.itemsName(cardName(card))} className="divide-y border-y">
            {transactions.map((transaction) => (
              <CardTransaction
                key={transaction.id}
                transaction={transaction}
                ticked={!unticked.has(transaction.id)}
                disabled={busy}
                onTick={(checked) => {
                  const next = new Set(unticked);
                  if (checked) {
                    next.delete(transaction.id);
                  } else {
                    next.add(transaction.id);
                  }
                  setUnticked(next);
                }}
              />
            ))}
          </ul>
          <div id={effectId} className="flex flex-col gap-1 text-sm">
            <p aria-live="polite">
              {tagProposalTexts.effect(
                card.kind,
                ticked.length,
                transactions.length - ticked.length,
              )}
            </p>
            <p className="text-muted-foreground">{tagProposalTexts.rejectEffect[card.kind]}</p>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              type="submit"
              disabled={busy || ticked.length === 0}
              aria-label={tagProposalTexts.acceptName(ticked.length, cardName(card))}
              aria-describedby={effectId}
              className="tabular-nums"
            >
              {pending === "accept" ? (
                <Spinner />
              ) : (
                <Check aria-hidden="true" data-icon="inline-start" />
              )}
              {pending === "accept"
                ? tagProposalTexts.accepting
                : tagProposalTexts.accept(ticked.length)}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              aria-label={tagProposalTexts.rejectName(cardName(card))}
              aria-describedby={effectId}
              onClick={() => onDecide({ decision: "reject", name, ticked: [] })}
            >
              {pending === "reject" ? (
                <Spinner />
              ) : (
                <X aria-hidden="true" data-icon="inline-start" />
              )}
              {pending === "reject" ? tagProposalTexts.rejecting : tagProposalTexts.reject}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** A card with its decisions; `onAnswer` is called with each answer. */
function TagCardForm({ card, onAnswer }: { card: TagCard; onAnswer: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [decision, setDecision] = useState<Decision>("accept");
  const [state, dispatch, pending] = useActionState(
    async (previous: TagProposalActionState, chosen: CardDecision) => {
      const next = await sendDecision(card, previous, chosen);
      const answer = messageAnswer(next);
      if (answer !== null) {
        showAnswerToast(answer, `${TAG_PROPOSAL_ANCHOR_PREFIX}${cardId(card)}`);
      }
      onAnswer();
      return next;
    },
    initialTagProposalActionState,
  );

  // The disabled button dropped the focus. A card that is still here takes it
  // back, to its name when that was refused: after a refusal, and after a
  // decision about the newest ones only, which leaves it with the next. An
  // answer whose focus was moved is not taken again when a page kept hidden is
  // shown.
  const focusedFor = useRef(state);
  useEffect(() => {
    if (pending || state === focusedFor.current) {
      return;
    }
    focusedFor.current = state;
    if (focusLost()) {
      const refusedName = state.status === "error" && state.field === "name";
      (refusedName ? nameRef : headingRef).current?.focus();
    }
  }, [pending, state]);

  return (
    <TagCardView
      card={card}
      state={state}
      pending={pending ? decision : null}
      headingRef={headingRef}
      nameRef={nameRef}
      onDecide={(chosen) => {
        setDecision(chosen.decision);
        startTransition(() => dispatch(chosen));
      }}
    />
  );
}

/** A card with a made-up state and some boxes left empty; it never decides. */
export function TagProposalCardPreview({
  card,
  unticked,
  state = initialTagProposalActionState,
}: {
  card: TagCard;
  unticked?: readonly TransactionId[];
  state?: TagProposalActionState;
}) {
  return (
    <TagCardView
      card={card}
      state={state}
      pending={null}
      initialUnticked={unticked}
      onDecide={() => undefined}
    />
  );
}

/** Nothing to decide: what brings a proposal here, and the way back. */
export function NoTagProposals() {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Hash aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>{tagProposalTexts.emptyTitle}</EmptyTitle>
        <EmptyDescription>{tagProposalTexts.emptyDescription}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" asChild>
          <Link href="/tags">{tagProposalTexts.emptyAction}</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/**
 * The cards of the page, the new tags first. `returnFocusTo` is the ID of the
 * heading of the page, which takes the focus when no card follows the decided
 * one.
 */
export function TagProposalList({
  proposals,
  groups,
  returnFocusTo,
}: {
  proposals: readonly TagProposalGroup[];
  groups: readonly TagSuggestionGroup[];
  returnFocusTo: string;
}) {
  const cards: TagCard[] = [
    ...proposals.map((proposal): TagCard => ({ kind: "new", proposal })),
    ...groups.map((group): TagCard => ({ kind: "existing", group })),
  ];
  const ids = cards.map(cardId).join(" ");
  // The last answer, a new object for each one: its card, and those after it.
  const [answered, setAnswered] = useState<{ id: string; following: string[] } | null>(null);
  // The answer whose focus was moved: the page is kept hidden after a
  // navigation away and runs its effects again when shown, with the same
  // answer, which must not take the focus a second time.
  const focused = useRef(answered);
  // After the render that takes the decided card, and its pressed button, off
  // the page: the answer comes before the refreshed cards.
  useEffect(() => {
    const shown = ids.split(" ");
    if (answered === null || answered === focused.current || shown.includes(answered.id)) {
      return;
    }
    focused.current = answered;
    // Only a focus the page lost: one the user moved meanwhile stays.
    if (!focusLost()) {
      return;
    }
    const next = answered.following.find((id) => shown.includes(id));
    const heading =
      next === undefined
        ? document.getElementById(returnFocusTo)
        : document.getElementById(`${TAG_PROPOSAL_ANCHOR_PREFIX}${next}`)?.querySelector("h2");
    heading?.focus();
  }, [answered, ids, returnFocusTo]);

  if (cards.length === 0) {
    return <NoTagProposals />;
  }
  return (
    <ul aria-label={tagProposalTexts.listName} className="flex flex-col gap-6">
      {cards.map((card, index) => (
        <li key={cardId(card)}>
          <TagCardForm
            card={card}
            onAnswer={() =>
              setAnswered({ id: cardId(card), following: cards.slice(index + 1).map(cardId) })
            }
          />
        </li>
      ))}
    </ul>
  );
}

/** A card while the proposals are read: its heading, a few transactions and the buttons. */
export function TagProposalsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label={tagProposalTexts.loading}>
      <Card>
        <CardHeader className="gap-2">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-5 w-64" />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="flex items-center gap-4">
              <Skeleton className="size-4 shrink-0" />
              <Skeleton className="h-12 flex-1" />
            </div>
          ))}
          <div className="flex flex-col gap-3 sm:flex-row">
            <Skeleton className="h-11 sm:w-36 md:h-10" />
            <Skeleton className="h-11 sm:w-28 md:h-10" />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
