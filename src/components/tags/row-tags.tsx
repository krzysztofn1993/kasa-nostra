"use client";

// The tags of a transaction edited from its row of the list: the button "Tagi"
// of every row and the one side panel it opens, and the buttons of the tags
// suggested for the row, each of which puts its tag on. The panel lives in a
// provider around the rows, also over the empty state of a list, and not in the row:
// taking off the tag the list is filtered by takes the row away, and the panel
// stays open with the tags of the last answer.
//
// On closing, the focus goes to the button of the same transaction, else to
// the button at its position or the nearest earlier one, else to the box of
// the list (`useListBox` of `quick-approval.tsx`). The panel has no trigger of
// its own for that, so it moves the focus itself once its closing animation
// has ended. A panel closed before the answer of its last change gives the
// focus to a row that the answer may then take away, so the focus moves once
// more when that row leaves the list and nothing else has taken it.
//
// A suggested tag put on from the row takes its button away, so the focus goes
// to the suggestion now in its place, else to the button "Tagi" of the row
// (`RowTagSuggestions`); when the row leaves the list with the answer, the
// provider moves it as after a closed panel.

import { Hash, Plus } from "lucide-react";
import {
  createContext,
  type ReactNode,
  startTransition,
  useActionState,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { showAnswerToast } from "@/components/answer-toast";
import { Spinner } from "@/components/form-field";
import { useListBox } from "@/components/transactions/quick-approval";
import { controlAt, focusLost, nearestControl } from "@/components/transactions/row-focus";
import { TransactionSummary } from "@/components/transactions/transaction-summary";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Term } from "@/components/ui/term";
import { quickApprovalTexts, tagSuggestionTexts, tagTexts } from "@/i18n/pl";
import { messageAnswer } from "@/lib/answer-toast";
import { formatDate } from "@/lib/dates/format";
import type { TagId, TransactionId } from "@/lib/ids";
import { acceptTagSuggestionAction } from "@/lib/tag-suggestions/actions";
import type { TagSummary } from "@/lib/tags/queries";
import {
  initialTransactionTagsActionState,
  type TransactionTagsActionState,
} from "@/lib/tags/tag-action-state";
import type { TransactionListItem } from "@/lib/transactions/queries";
import { cn } from "@/lib/utils";

import { TransactionTagEditor } from "./transaction-tag-editor";

const POSITION = "data-row-tags-index";

/** The most suggested tags a row shows; the panel shows the others too. */
const ROW_SUGGESTIONS_LIMIT = 2;

/** What the panel needs of the transaction of a row. */
export type RowTagsTransaction = Pick<
  TransactionListItem,
  | "id"
  | "description"
  | "bookingDate"
  | "accountName"
  | "amountMinor"
  | "currency"
  | "tags"
  | "tagSuggestions"
  | "tagProposal"
>;

/** The transaction the panel was opened on, and the position of its row then. */
type Opened = {
  /**
   * With the tags, the suggestions and the proposal its row has now, or had
   * last once the row has left the list.
   */
  transaction: RowTagsTransaction;
  index: number;
  /** Tells two openings apart, so each starts a new editor. */
  sequence: number;
};

/** A row by its transaction and its position when the panel was opened on it. */
type RowPlace = { id: TransactionId; index: number };

type RowTagsContext = {
  open: (transaction: RowTagsTransaction, index: number) => void;
  /** Remembers the row as one that may take the focus along when it leaves the list. */
  watch: (row: RowPlace) => void;
  /** The transaction whose panel is open, or null. */
  openId: TransactionId | null;
};

const Context = createContext<RowTagsContext | null>(null);

function useRowTags(): RowTagsContext {
  const context = useContext(Context);
  if (context === null) {
    throw new Error("A tags button of the list is outside its RowTagsProvider.");
  }
  return context;
}

/**
 * Moves the focus to the button of the row, wherever it now is among `rows`,
 * else to the one at its position or the nearest earlier one, else to the box
 * of the list.
 */
function focusRow(
  box: HTMLElement | null,
  rows: readonly TransactionId[],
  { id, index }: RowPlace,
): void {
  if (box === null) {
    return;
  }
  const position = rows.indexOf(id);
  const own = position === -1 ? null : controlAt(box, POSITION, position);
  (own ?? nearestControl(box, POSITION, index) ?? box).focus();
}

/**
 * Wraps the rows of one page of the list, or its empty state, inside
 * `QuickApprovalProvider`. `rows` are the transactions of the rows shown with
 * their tags, suggested tags and proposals of a new one, in order, and
 * `allTags` every tag there is, once for the page.
 */
export function RowTagsProvider({
  rows,
  allTags,
  children,
}: {
  rows: readonly Pick<RowTagsTransaction, "id" | "tags" | "tagSuggestions" | "tagProposal">[];
  allTags: readonly TagSummary[];
  children: ReactNode;
}) {
  const listBox = useListBox();
  const [isOpen, setIsOpen] = useState(false);
  // Kept after closing, so the panel does not empty while it slides out.
  const [opened, setOpened] = useState<Opened | null>(null);
  const suggestionsOpen = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const rowIds = useMemo(() => rows.map(({ id }) => id), [rows]);
  const shownRows = useRef(rowIds);
  /**
   * The row whose closed panel gave the focus back, or whose suggestion was
   * accepted, until the row leaves.
   */
  const left = useRef<RowPlace | null>(null);

  // A panel opened again before the answer of its last change was opened on the
  // tags from before it, so the panel follows its row. A row that has left the
  // list gives nothing new, and the editor keeps the tags of the last answer.
  const rowNow = rows.find(({ id }) => id === opened?.transaction.id);
  if (
    opened !== null &&
    rowNow !== undefined &&
    (rowNow.tags !== opened.transaction.tags ||
      rowNow.tagSuggestions !== opened.transaction.tagSuggestions ||
      rowNow.tagProposal !== opened.transaction.tagProposal)
  ) {
    const { tags, tagSuggestions, tagProposal } = rowNow;
    setOpened({
      ...opened,
      transaction: { ...opened.transaction, tags, tagSuggestions, tagProposal },
    });
  }

  useEffect(() => {
    shownRows.current = rowIds;
    const row = left.current;
    if (row === null || rowIds.includes(row.id)) {
      return;
    }
    left.current = null;
    if (focusLost()) {
      focusRow(listBox.current, rowIds, row);
    }
  }, [rowIds, listBox]);

  // A page left by a link is kept hidden: what it remembers of a closed panel
  // must not move the focus when it is shown again.
  useEffect(
    () => () => {
      left.current = null;
    },
    [],
  );

  const open = useCallback((transaction: RowTagsTransaction, index: number) => {
    left.current = null;
    setOpened((last) => ({ transaction, index, sequence: (last?.sequence ?? 0) + 1 }));
    setIsOpen(true);
  }, []);
  const watch = useCallback((row: RowPlace) => {
    left.current = row;
  }, []);
  const suggestionsChanged = useCallback((next: boolean) => {
    suggestionsOpen.current = next;
  }, []);
  const openId = isOpen && opened !== null ? opened.transaction.id : null;
  const context = useMemo(() => ({ open, watch, openId }), [open, watch, openId]);

  return (
    <Context.Provider value={context}>
      {children}
      {opened !== null && (
        <Sheet open={isOpen} onOpenChange={setIsOpen}>
          <SheetContent
            side="right"
            className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-md"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              fieldRef.current?.focus();
            }}
            onEscapeKeyDown={(event) => {
              // The field closes its suggestions on this Escape; the panel
              // closes on the next one.
              if (suggestionsOpen.current) {
                event.preventDefault();
              }
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              left.current = { id: opened.transaction.id, index: opened.index };
              focusRow(listBox.current, shownRows.current, left.current);
            }}
          >
            <SheetHeader className="pr-12">
              <SheetTitle>
                <Term term="tag">{tagTexts.panelTitle}</Term>
              </SheetTitle>
              <SheetDescription>{tagTexts.cardDescription}</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">
              <RowTagsPanel transaction={opened.transaction}>
                <TransactionTagEditor
                  key={opened.sequence}
                  transactionId={opened.transaction.id}
                  tags={opened.transaction.tags}
                  suggestions={opened.transaction.tagSuggestions}
                  proposal={opened.transaction.tagProposal}
                  allTags={allTags}
                  fieldRef={fieldRef}
                  onOpenChange={suggestionsChanged}
                  // The page is kept when the user leaves it, with its panel.
                  onLeave={() => setIsOpen(false)}
                />
              </RowTagsPanel>
            </div>
          </SheetContent>
        </Sheet>
      )}
    </Context.Provider>
  );
}

/**
 * The content of the panel: which transaction it is, then the editor of its
 * tags as `children`. Apart from the sheet, so the kitchen sink can show it in
 * place.
 */
export function RowTagsPanel({
  transaction,
  children,
}: {
  transaction: RowTagsTransaction;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5">
      <TransactionSummary transaction={transaction} />
      <div className="border-t pt-5">{children}</div>
    </div>
  );
}

/** How the buttons of a row name its transaction. */
function rowNameOf({ description, bookingDate }: RowTagsTransaction): string {
  return quickApprovalTexts.rowName(description, formatDate(bookingDate));
}

/**
 * "Tagi" of a row, which opens the panel on `transaction`. `index` is the
 * position of the row on the page, by which the focus finds the button.
 */
export function RowTagsButton({
  transaction,
  index,
  className,
}: {
  transaction: RowTagsTransaction;
  index: number;
  className?: string;
}) {
  const { open, openId } = useRowTags();
  return (
    <Button
      type="button"
      variant="ghost"
      aria-haspopup="dialog"
      aria-expanded={openId === transaction.id}
      aria-label={tagTexts.rowButtonName(rowNameOf(transaction))}
      data-row-tags-index={index}
      className={className}
      onClick={() => open(transaction, index)}
    >
      <Hash aria-hidden="true" data-icon="inline-start" />
      {tagTexts.cardTitle}
    </Button>
  );
}

/**
 * The tags suggested for the transaction of a row: a button for each of the
 * first two, which puts the tag on, and "+N" for the others, which opens the
 * panel; nothing without a suggestion. Rendered also then, so that the focus
 * finds its way after the last one is accepted. While the write runs the
 * buttons are disabled. `buttonClassName` raises the buttons alone, so a press
 * between them stays with what lies under the row.
 */
export function RowTagSuggestions({
  transaction,
  index,
  buttonClassName,
}: {
  transaction: RowTagsTransaction;
  index: number;
  buttonClassName?: string;
}) {
  const { open, watch, openId } = useRowTags();
  const listBox = useListBox();
  const listRef = useRef<HTMLUListElement>(null);
  /** The place of the button just pressed, until the focus has moved on. */
  const accepted = useRef<{ position: number } | null>(null);
  const [acceptingId, setAcceptingId] = useState<TagId | null>(null);
  const { id, tagSuggestions } = transaction;
  const [, accept, pending] = useActionState(
    async (previous: TransactionTagsActionState, tagId: TagId) => {
      const formData = new FormData();
      formData.set("tagId", tagId);
      const result = await acceptTagSuggestionAction(id, previous, formData);
      const answer = messageAnswer(result);
      if (answer !== null) {
        // The base ID of the editor, so each answer about the tags of the
        // transaction closes the one before it.
        showAnswerToast(answer, `tags-${id}`);
      }
      return result;
    },
    initialTransactionTagsActionState,
  );

  // The answer and the refreshed row are rendered together. The button gone or
  // disabled has dropped the focus; one that went elsewhere meanwhile stays.
  useEffect(() => {
    if (pending || accepted.current === null) {
      return;
    }
    const { position } = accepted.current;
    accepted.current = null;
    if (!focusLost()) {
      return;
    }
    const next = listRef.current?.querySelectorAll<HTMLElement>("[data-tag-suggestion]")[position];
    const tagsButton =
      listBox.current === null ? null : controlAt(listBox.current, POSITION, index);
    (next ?? tagsButton)?.focus();
  }, [pending, index, listBox]);

  if (tagSuggestions.length === 0) {
    return null;
  }
  const shown = tagSuggestions.slice(0, ROW_SUGGESTIONS_LIMIT);
  const hidden = tagSuggestions.length - shown.length;
  const rowName = rowNameOf(transaction);
  return (
    <ul
      ref={listRef}
      aria-label={tagSuggestionTexts.title}
      aria-busy={pending}
      className="flex max-w-full flex-wrap gap-2"
    >
      {shown.map(({ tag }, position) => (
        <li key={tag.id} className="flex max-w-full min-w-0">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            data-tag-suggestion=""
            aria-label={tagSuggestionTexts.rowAcceptName(tag.name, rowName)}
            className={cn(
              "h-auto min-h-11 max-w-full shrink border-dashed py-1 text-left md:h-auto md:min-h-10",
              buttonClassName,
            )}
            onClick={() => {
              accepted.current = { position };
              watch({ id, index });
              setAcceptingId(tag.id);
              startTransition(() => accept(tag.id));
            }}
          >
            {pending && acceptingId === tag.id ? (
              <Spinner />
            ) : (
              <Plus aria-hidden="true" data-icon="inline-start" />
            )}
            <span className="kn-label">{tag.name}</span>
          </Button>
        </li>
      ))}
      {hidden > 0 && (
        <li className="flex">
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            aria-haspopup="dialog"
            aria-expanded={openId === id}
            aria-label={tagSuggestionTexts.rowMoreName(hidden, rowName)}
            className={cn("text-muted-foreground", buttonClassName)}
            onClick={() => open(transaction, index)}
          >
            {tagSuggestionTexts.rowMore(hidden)}
          </Button>
        </li>
      )}
    </ul>
  );
}
