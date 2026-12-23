"use client";

// The tags of one transaction, the tags suggested for it and the field that
// adds one, saved at once with each choice: a tag picked or made in the field,
// taken off by the button of its chip, or a suggested one added or rejected.
// It shows the tags and suggestions of the last answer, and those of its props
// again whenever the page gives new ones. A transaction on a pending proposal
// of a new tag also has the link to its card, where the whole group is decided.
// While a write runs the controls are
// disabled, and after it the focus goes back to the field, unless the user has
// moved on to something else.
//
// Each answer is a toast, fired where the answer comes and not by an effect,
// so it is said also when the editor is gone by then. The toasts of one
// transaction share a base ID, so each answer closes the one before it. A
// refusal of what was typed also stays under the field.
// `TransactionTagEditor` holds the action state, `TransactionTagEditorPreview`
// shows a made-up one in the kitchen sink and never saves, and both render the
// same view.

import { Plus } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { showAnswerToast } from "@/components/answer-toast";
import { useFieldIds } from "@/components/form-field";
import { FieldError } from "@/components/transactions/split-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Term } from "@/components/ui/term";
import { tagSuggestionSourceNames, tagSuggestionTexts, tagTexts } from "@/i18n/pl";
import { messageAnswer } from "@/lib/answer-toast";
import type { TagId, TransactionId } from "@/lib/ids";
import {
  acceptTagSuggestionAction,
  rejectTagSuggestionAction,
} from "@/lib/tag-suggestions/actions";
import type { TagProposalMark, TagSuggestionMark } from "@/lib/tag-suggestions/queries";
import { addTransactionTagAction, removeTransactionTagAction } from "@/lib/tags/actions";
import type { TagSummary } from "@/lib/tags/queries";
import {
  initialTransactionTagsActionState,
  type TransactionTagsActionState,
} from "@/lib/tags/tag-action-state";
import { transactionsHref } from "@/lib/transactions/filters";

import { TagChip } from "./tag-chip";
import { TagInput } from "./tag-input";
import { TagProposalLink } from "./tag-proposal-link";

/** One change of the tags: the field of its form and which action takes it. */
type TagChange =
  | { change: "add"; field: "tagId" | "name"; value: string }
  | { change: "remove" | "accept" | "reject"; field: "tagId"; value: TagId };

const changeActions = {
  add: addTransactionTagAction,
  remove: removeTransactionTagAction,
  accept: acceptTagSuggestionAction,
  reject: rejectTagSuggestionAction,
} as const satisfies Record<TagChange["change"], unknown>;

/** The card "Tagi" of the details, around the editor. */
export function TransactionTagsCard({ children }: { children: ReactNode }) {
  const headingId = useId();
  return (
    <Card role="region" aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle>
          <h2 id={headingId}>
            <Term term="tag">{tagTexts.cardTitle}</Term>
          </h2>
        </CardTitle>
        <CardDescription>{tagTexts.cardDescription}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** The suggested tags, each with its source and the two decisions about it. */
function SuggestedTags({
  suggestions,
  pending,
  onChange,
}: {
  suggestions: readonly TagSuggestionMark[];
  pending: boolean;
  onChange: (change: TagChange) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">
        <Term term="tagSuggestion">{tagSuggestionTexts.title}</Term>
      </p>
      <ul aria-label={tagSuggestionTexts.title} className="flex flex-col gap-4">
        {suggestions.map(({ tag, source }) => (
          <li key={tag.id} className="flex flex-col items-start gap-2">
            <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1">
              <TagChip tag={tag} />
              <span className="text-sm text-muted-foreground">
                {tagSuggestionTexts.source(tagSuggestionSourceNames[source])}
              </span>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                aria-label={tagSuggestionTexts.acceptName(tag.name)}
                onClick={() => onChange({ change: "accept", field: "tagId", value: tag.id })}
              >
                <Plus aria-hidden="true" data-icon="inline-start" />
                {tagSuggestionTexts.accept}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                aria-label={tagSuggestionTexts.rejectName(tag.name)}
                onClick={() => onChange({ change: "reject", field: "tagId", value: tag.id })}
              >
                {tagSuggestionTexts.reject}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TagEditorView({
  tags,
  suggestions,
  proposal,
  allTags,
  state,
  pending,
  linked,
  onChange,
  onOpenChange,
  onLeave,
  rootRef,
  fieldRef,
}: {
  tags: readonly TagSummary[];
  suggestions: readonly TagSuggestionMark[];
  proposal: TagProposalMark | null;
  allTags: readonly TagSummary[];
  state: TransactionTagsActionState;
  pending: boolean;
  /** Whether each chip leads to the list filtered by its tag. */
  linked: boolean;
  onChange: (change: TagChange) => void;
  onOpenChange?: (open: boolean) => void;
  onLeave?: () => void;
  rootRef?: RefObject<HTMLDivElement | null>;
  fieldRef?: RefObject<HTMLInputElement | null>;
}) {
  // A refusal from before a new change would be stale while it runs.
  const error =
    !pending && state.status === "error" && state.field === "tag" ? state.message : null;
  const { id, errorId, describedBy } = useFieldIds(error, false);
  return (
    <div ref={rootRef} aria-busy={pending} className="flex flex-col gap-5">
      {tags.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tagTexts.empty}</p>
      ) : (
        <ul aria-label={tagTexts.listName} className="flex flex-wrap gap-3">
          {tags.map((tag) => (
            <li key={tag.id} className="flex max-w-full min-w-0">
              <TagChip
                tag={tag}
                href={linked ? transactionsHref({ tags: [tag.id] }) : undefined}
                disabled={pending}
                onRemove={() => onChange({ change: "remove", field: "tagId", value: tag.id })}
              />
            </li>
          ))}
        </ul>
      )}
      {suggestions.length > 0 && (
        <SuggestedTags suggestions={suggestions} pending={pending} onChange={onChange} />
      )}
      {proposal !== null && (
        <div className="flex">
          <TagProposalLink proposal={proposal} className="-ml-3" onClick={onLeave} />
        </div>
      )}
      <div className="flex w-full max-w-sm flex-col gap-2">
        <Label htmlFor={id}>{tagTexts.addLabel}</Label>
        <TagInput
          ref={fieldRef}
          id={id}
          tags={allTags}
          chosenIds={tags.map((tag) => tag.id)}
          disabled={pending}
          placeholder={tagTexts.addPlaceholder}
          aria-invalid={error !== null || undefined}
          aria-describedby={describedBy}
          allowCreate
          onPick={(tag) => onChange({ change: "add", field: "tagId", value: tag.id })}
          onCreate={(name) => onChange({ change: "add", field: "name", value: name })}
          onOpenChange={onOpenChange}
        />
        {error !== null && <FieldError id={errorId}>{error}</FieldError>}
      </div>
    </div>
  );
}

/**
 * Puts the focus in the field once a write has ended, when the write took the
 * focus away: it is nowhere, on a box around the editor (a panel takes the
 * focus of a control that is gone) or still in the editor. A control elsewhere
 * that the user went to meanwhile keeps it.
 */
function useFocusAfterWrite(
  pending: boolean,
  root: RefObject<HTMLDivElement | null>,
  field: RefObject<HTMLInputElement | null>,
): void {
  const wasPending = useRef(false);
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      return;
    }
    if (!wasPending.current) {
      return;
    }
    wasPending.current = false;
    const focused = document.activeElement;
    if (
      root.current !== null &&
      (focused === null || focused.contains(root.current) || root.current.contains(focused))
    ) {
      field.current?.focus();
    }
  }, [pending, root, field]);
}

/**
 * The editor of the tags of a transaction. `tags` are its tags,
 * `suggestions` the ones suggested for it and `proposal` the pending proposal
 * of a new tag it is on, as the page read them, and `allTags` every tag there
 * is. A panel around it gives `fieldRef`, to put the focus in the field,
 * `onOpenChange`, called when the suggestions of the field open or close (it
 * must stay the same function), and `onLeave`, called when a link of the
 * editor leads to another page.
 * With `linked`, on the page of the transaction, each chip leads to the list
 * filtered by its tag.
 */
export function TransactionTagEditor({
  transactionId,
  tags,
  suggestions,
  proposal,
  allTags,
  linked = false,
  fieldRef: givenFieldRef,
  onOpenChange,
  onLeave,
}: {
  transactionId: TransactionId;
  tags: readonly TagSummary[];
  suggestions: readonly TagSuggestionMark[];
  proposal: TagProposalMark | null;
  allTags: readonly TagSummary[];
  linked?: boolean;
  fieldRef?: RefObject<HTMLInputElement | null>;
  onOpenChange?: (open: boolean) => void;
  onLeave?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ownFieldRef = useRef<HTMLInputElement>(null);
  const fieldRef = givenFieldRef ?? ownFieldRef;
  const [state, dispatch, pending] = useActionState(
    async (previous: TransactionTagsActionState, { change, field, value }: TagChange) => {
      const formData = new FormData();
      formData.set(field, value);
      const result = await changeActions[change](transactionId, previous, formData);
      const answer = messageAnswer(result);
      if (answer !== null) {
        showAnswerToast(answer, `tags-${transactionId}`);
      }
      return result;
    },
    initialTransactionTagsActionState,
  );
  useFocusAfterWrite(pending, rootRef, fieldRef);

  // What is shown follows whichever came last: the tags and suggestions of an
  // answer, or new props, which win when both come together, as the page was
  // read after the write.
  const [shown, setShown] = useState({ now: { tags, suggestions }, tags, suggestions, state });
  const newProps = shown.tags !== tags || shown.suggestions !== suggestions;
  if (newProps || shown.state !== state) {
    setShown({
      now: newProps ? { tags, suggestions } : state.status === "saved" ? state : shown.now,
      tags,
      suggestions,
      state,
    });
  }

  return (
    <TagEditorView
      tags={shown.now.tags}
      suggestions={shown.now.suggestions}
      proposal={proposal}
      allTags={allTags}
      state={state}
      pending={pending}
      linked={linked}
      onChange={(change) => startTransition(() => dispatch(change))}
      onOpenChange={onOpenChange}
      onLeave={onLeave}
      rootRef={rootRef}
      fieldRef={fieldRef}
    />
  );
}

/** The editor with a made-up state, whose refusal it shows; it never saves. */
export function TransactionTagEditorPreview({
  tags,
  suggestions = [],
  proposal = null,
  allTags,
  linked = false,
  state = initialTransactionTagsActionState,
}: {
  tags: readonly TagSummary[];
  suggestions?: readonly TagSuggestionMark[];
  proposal?: TagProposalMark | null;
  allTags: readonly TagSummary[];
  linked?: boolean;
  state?: TransactionTagsActionState;
}) {
  return (
    <TagEditorView
      tags={tags}
      suggestions={suggestions}
      proposal={proposal}
      allTags={allTags}
      state={state}
      pending={false}
      linked={linked}
      onChange={() => undefined}
    />
  );
}
