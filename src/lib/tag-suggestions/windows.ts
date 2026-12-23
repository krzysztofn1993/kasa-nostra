// The lists of transactions the model is asked about tags with: a period cut
// into windows it reads well, and the choice of those worth a question. Pure
// functions, which import only types, for plain `node` and the tests.

import type { TransactionId } from "../ids.ts";

/** The most transactions of one list. */
export const TAG_WINDOW_SIZE = 30;

/**
 * The transactions a list shares with the next one, so an event on the border
 * is seen by both, and what they answer is joined by those transactions.
 */
export const TAG_WINDOW_OVERLAP = 10;

/**
 * `rows`, in the order of days, as lists of `TAG_WINDOW_SIZE`, each sharing
 * `TAG_WINDOW_OVERLAP` with the next; the last one may be shorter, and none is
 * a part of its neighbour.
 */
export function tagWindows<T>(rows: readonly T[]): T[][] {
  const windows: T[][] = [];
  const step = TAG_WINDOW_SIZE - TAG_WINDOW_OVERLAP;
  for (let start = 0; start < rows.length; start += step) {
    windows.push(rows.slice(start, start + TAG_WINDOW_SIZE));
    if (start + TAG_WINDOW_SIZE >= rows.length) {
      break;
    }
  }
  return windows;
}

/** What the choice of the windows goes by. */
export type TagWindowRow = {
  id: TransactionId;
  /** Whether the model answered a question that held the transaction. */
  answered: boolean;
};

export type TagWindowChoice = {
  /** Only windows that hold one of these transactions. */
  onlyWith?: readonly TransactionId[];
  /** Also windows whose every transaction has an answer. */
  askAgain?: boolean;
};

/** The windows of `rows` to ask about, the newest first. */
export function tagWindowsToAsk<T extends TagWindowRow>(
  rows: readonly T[],
  { onlyWith, askAgain = false }: TagWindowChoice = {},
): T[][] {
  const wanted = onlyWith === undefined ? null : new Set(onlyWith);
  return tagWindows(rows)
    .filter(
      (window) =>
        (askAgain || window.some((row) => !row.answered)) &&
        (wanted === null || window.some((row) => wanted.has(row.id))),
    )
    .reverse();
}
