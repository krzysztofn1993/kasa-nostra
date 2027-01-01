"use client";

// The card "Szukaj w okresie" of the page "Propozycje tagów": two days, the
// last 90 by default, and "Szukaj", which asks the local model about every
// transaction between them after the response. While a search runs, or the
// questions after "Pobierz teraz", the card polls `GET /api/tag-search`
// (`useTagJobs`), shows how far the search is, and refreshes the page once at
// the end, so the new cards come without a reload, next to a sentence about
// the result. Every answer of "Szukaj" is a toast, and a refused day has its
// message under its field too. With the model off the card says so and has no
// fields.

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  type ReactNode,
  type RefObject,
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";

import { useAnswerToast } from "@/components/answer-toast";
import { DateText } from "@/components/date-text";
import { Field, Spinner } from "@/components/form-field";
import { focusLost } from "@/components/transactions/row-focus";
import { FieldWarning } from "@/components/transactions/split-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { tagSearchTexts } from "@/i18n/pl";
import { messageAnswer } from "@/lib/answer-toast";
import { MODEL_POLL_INTERVAL_MS } from "@/lib/category-suggestions/model-poll";
import { startTagSearchAction } from "@/lib/tag-suggestions/actions";
import type { TagPeriod } from "@/lib/tag-suggestions/model-queries";
import {
  initialTagSearchActionState,
  type TagSearchActionState,
} from "@/lib/tag-suggestions/search-action-state";
import type { TagSearchField } from "@/lib/tag-suggestions/search-period";
import {
  nextTagSearchPollStep,
  readTagSearchResponse,
  type TagSearchPollOutcome,
} from "@/lib/tag-suggestions/search-poll";
import {
  NO_TAG_JOBS,
  type TagJobCounts,
  tagJobRuns,
  type TagJobState,
  type TagJobStates,
} from "@/lib/tag-suggestions/search-state";

const TAG_SEARCH_ENDPOINT = "/api/tag-search";

/** What the page knows of the jobs; `lost` once it can no longer follow a running search. */
type FollowedJobs = { jobs: TagJobStates; lost: boolean };

/** What the model found, or that it found nothing. */
function foundTexts({ suggested, proposals, extended }: TagJobCounts): string[] {
  const texts = [
    ...(proposals > 0 ? [tagSearchTexts.proposals(proposals)] : []),
    // A new proposal is extended too, when two lists hold its transactions.
    ...(extended > 0 && proposals === 0 ? [tagSearchTexts.extended] : []),
    ...(suggested > 0 ? [tagSearchTexts.suggested(suggested)] : []),
  ];
  return texts.length === 0 ? [tagSearchTexts.nothingFound] : texts;
}

/** The sentence of a search that stopped with `code`. */
function stoppedText(code: string): string {
  switch (code) {
    case "aborted":
    case "model-busy":
    case "model-unavailable":
      return tagSearchTexts.stopped[code];
    default:
      return tagSearchTexts.stopped.other;
  }
}

/** A sentence about the period: "01.07.2025–31.07.2025: …". */
function PeriodSentence({ period, children }: { period: TagPeriod; children: ReactNode }) {
  return (
    <span>
      <DateText value={period.from} />–<DateText value={period.to} />: {children}
    </span>
  );
}

/** How far the search is, or how it ended. */
function SearchStatus({ search }: { search: TagJobState }) {
  const { period } = search;
  switch (search.state) {
    case "running":
      return (
        <p className="flex items-start gap-2">
          <Spinner className="mt-0.5 size-4 shrink-0" />
          <PeriodSentence period={period}>{tagSearchTexts.running}</PeriodSentence>
        </p>
      );
    case "failed":
      return (
        <>
          <FieldWarning>
            <PeriodSentence period={period}>{stoppedText(search.code)}</PeriodSentence>
          </FieldWarning>
          <p className="text-muted-foreground">{tagSearchTexts.keptSoFar}</p>
        </>
      );
    case "finished": {
      const { counts } = search;
      const total = counts.questions + counts.failed;
      return (
        <>
          <p>
            <PeriodSentence period={period}>
              {total === 0
                ? tagSearchTexts.nothingToCheck
                : [
                    tagSearchTexts.finished,
                    // Without one answer nothing can be said about the period.
                    ...(counts.questions === 0 ? [] : foundTexts(counts)),
                  ].join(" ")}
            </PeriodSentence>
          </p>
          {counts.failed > 0 && (
            <FieldWarning>{tagSearchTexts.unanswered(counts.failed, total)}</FieldWarning>
          )}
        </>
      );
    }
  }
}

function TagSearchView({
  modelOn,
  followed: { jobs, lost },
  state,
  pending,
  defaultPeriod,
  headingRef,
  onSearch,
}: {
  modelOn: boolean;
  followed: FollowedJobs;
  state: TagSearchActionState;
  pending: boolean;
  defaultPeriod: TagPeriod;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onSearch: (formData: FormData) => void;
}) {
  const headingId = useId();
  const [period, setPeriod] = useState(defaultPeriod);
  const { search, download } = jobs;
  const running = search?.state === "running";
  const busy = pending || running;

  const dateField = (field: TagSearchField) => (
    <Field
      className="flex min-w-0 flex-col gap-2 sm:w-48"
      label={tagSearchTexts[field]}
      // A refusal from before a new search would be stale while it is sent.
      error={!pending && state.status === "error" && state.field === field ? state.message : null}
    >
      {({ id, describedBy, invalid }) => (
        <Input
          id={id}
          name={field}
          type="date"
          max="2999-12-31"
          value={period[field]}
          onChange={(event) => setPeriod({ ...period, [field]: event.target.value })}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
        />
      )}
    </Field>
  );

  return (
    <Card role="region" aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle className="font-heading text-base">
          <h2 ref={headingRef} id={headingId} tabIndex={-1} className="outline-none">
            {tagSearchTexts.title}
          </h2>
        </CardTitle>
        <CardDescription>
          {modelOn ? tagSearchTexts.description : tagSearchTexts.modelOff}
        </CardDescription>
      </CardHeader>
      {modelOn && (
        <CardContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) {
                onSearch(new FormData(event.currentTarget));
              }
            }}
            aria-labelledby={headingId}
            aria-busy={pending}
            className="flex flex-col gap-4 sm:flex-row sm:items-start"
          >
            {dateField("from")}
            {dateField("to")}
            {/* Level with the inputs, below the line of the labels, also with a refusal under one. */}
            <Button type="submit" disabled={busy} className="sm:mt-5.5">
              {busy ? <Spinner /> : <Search aria-hidden="true" data-icon="inline-start" />}
              {busy ? tagSearchTexts.searching : tagSearchTexts.submit}
            </Button>
          </form>
          {/* Always on the page, also empty, so what it says later is read out. */}
          <div role="status" className="flex flex-col gap-2 text-sm not-empty:mt-4">
            {lost ? (
              <FieldWarning>{tagSearchTexts.lost}</FieldWarning>
            ) : (
              search !== null && <SearchStatus search={search} />
            )}
            {download?.state === "running" && (
              <p className="flex items-start gap-2">
                <Spinner className="mt-0.5 size-4 shrink-0" />
                {tagSearchTexts.download}
              </p>
            )}
          </div>
          {/* Outside the live region: a count every 2 s would be read out each time. */}
          {running && (
            <p className="mt-2 text-sm text-muted-foreground">
              {search.total > 0 && (
                <span className="tabular-nums">
                  {tagSearchTexts.progress(search.done, search.total)}{" "}
                </span>
              )}
              {tagSearchTexts.mayLeave}
            </p>
          )}
        </CardContent>
      )}
    </Card>
  );
}

/**
 * The jobs the page was rendered with, followed while one runs: a poll every
 * `MODEL_POLL_INTERVAL_MS`, and one refresh of the page once none runs. The
 * polls stop after failed requests, an answer that is not the JSON of the
 * endpoint and a time limit (`nextTagSearchPollStep`), and when the card
 * unmounts. A new state from the server, or `follow` after an answer of the
 * action, replaces what the polls learned.
 */
function useTagJobs(rendered: TagJobStates): [FollowedJobs, (jobs: TagJobStates) => void] {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const key = JSON.stringify(rendered);
  const [seen, setSeen] = useState(key);
  const [followed, setFollowed] = useState<FollowedJobs>({ jobs: rendered, lost: false });
  if (seen !== key) {
    setSeen(key);
    setFollowed({ jobs: rendered, lost: false });
  }
  const polling = tagJobRuns(followed.jobs);

  useEffect(() => {
    if (!polling) {
      return;
    }
    const controller = new AbortController();
    const started = Date.now();
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      let outcome: TagSearchPollOutcome;
      try {
        const response = await fetch(TAG_SEARCH_ENDPOINT, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        outcome = await readTagSearchResponse(response);
      } catch {
        outcome = { kind: "error" };
      }
      if (controller.signal.aborted) {
        return;
      }
      const step = nextTagSearchPollStep(outcome, failures, Date.now() - started);
      if (step.kind === "stop") {
        // Only a search is asked for on this page, so only its loss is said.
        setFollowed(({ jobs }) => ({ jobs: NO_TAG_JOBS, lost: jobs.search?.state === "running" }));
        return;
      }
      if (outcome.kind === "jobs") {
        setFollowed({ jobs: outcome.jobs, lost: false });
      }
      if (step.kind === "wait") {
        failures = step.failures;
        timer = setTimeout(ask, MODEL_POLL_INTERVAL_MS);
      } else {
        startRefresh(() => {
          router.refresh();
        });
      }
    };
    timer = setTimeout(ask, MODEL_POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [polling, router, startRefresh]);

  return [followed, (jobs) => setFollowed({ jobs, lost: false })];
}

/** The card of the page; `jobs` is the state it was rendered with. */
export function TagSearchForm({
  modelOn,
  jobs,
  defaultPeriod,
}: {
  modelOn: boolean;
  jobs: TagJobStates;
  defaultPeriod: TagPeriod;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [followed, follow] = useTagJobs(jobs);
  const [state, dispatch, pending] = useActionState(
    async (previous: TagSearchActionState, formData: FormData) => {
      const next = await startTagSearchAction(previous, formData);
      if (next.status !== "idle" && next.jobs !== undefined) {
        follow(next.jobs);
      }
      return next;
    },
    initialTagSearchActionState,
  );
  useAnswerToast(messageAnswer(state), state);

  // The disabled button dropped the focus: a refused day takes it, else the
  // heading, over the progress. Once for each answer, as a page kept hidden
  // runs its effects again when shown.
  const focusedFor = useRef(state);
  useEffect(() => {
    if (pending || state === focusedFor.current) {
      return;
    }
    focusedFor.current = state;
    if (focusLost()) {
      const card = headingRef.current?.closest('[role="region"]');
      const refused = card?.querySelector<HTMLElement>('[aria-invalid="true"]');
      (refused ?? headingRef.current)?.focus();
    }
  }, [pending, state]);

  return (
    <TagSearchView
      modelOn={modelOn}
      followed={followed}
      state={state}
      pending={pending}
      defaultPeriod={defaultPeriod}
      headingRef={headingRef}
      onSearch={(formData) => startTransition(() => dispatch(formData))}
    />
  );
}

/** The card while the page is read. */
export function TagSearchSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label={tagSearchTexts.loading}>
      <Card>
        <CardHeader className="gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-10 w-full md:h-5" />
        </CardHeader>
        <CardContent className="flex flex-col gap-4 sm:flex-row">
          <Skeleton className="h-16 sm:w-48" />
          <Skeleton className="h-16 sm:w-48" />
          <Skeleton className="h-11 sm:mt-5.5 sm:w-28 md:h-10" />
        </CardContent>
      </Card>
    </div>
  );
}
