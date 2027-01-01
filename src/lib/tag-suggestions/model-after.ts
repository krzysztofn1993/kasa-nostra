// The one place of the app that asks the local model about tags: after
// "Pobierz teraz", about the lists that hold a new transaction, and about a
// period the user chose on the page of the proposals. The questions are asked
// after the response (`after()` of `next/server`), through the model queue of
// this process, one job for each question, so the chat and the questions about
// categories get their turn between two, and the GPU gate on the pool of the
// app. After a download the gate waits at most `MODEL_NOW_GATE_WAIT_MS` for the
// lock held by another process and the whole job has a deadline of
// `MODEL_NOW_DEADLINE_MS` from its start; a search has the default wait of the
// gate and `TAG_SEARCH_DEADLINE_MS`. Both keep their state for the page
// (`search-state.ts`). With the model off or set up wrong nothing is asked;
// after a download the lists then wait for the next pass of the bank scheduler,
// as do those beyond the limit.
//
// It never throws, so it can never break the download or its response, and
// logs variable names, counts and codes only.

import "server-only";

import { after } from "next/server";

import {
  MODEL_NOW_DEADLINE_MS,
  MODEL_NOW_GATE_WAIT_MS,
} from "@/lib/category-suggestions/model-now";
import type { AppDb } from "@/lib/db/client";
import { loggableErrorCode } from "@/lib/error-code";
import type { TransactionId } from "@/lib/ids";
import { createModelClient } from "@/lib/model/client";
import { type ModelConfig, readModelConfig } from "@/lib/model/config";
import { createGpuGate } from "@/lib/model/gpu-lock";
import { modelQueue } from "@/lib/model/queue";
import {
  recentTagPeriod,
  runTagModelNow,
  runTagSearch,
  TAG_SEARCH_DEADLINE_MS,
} from "@/lib/tag-suggestions/model-pass";
import type { TagPeriod } from "@/lib/tag-suggestions/model-queries";
import { openTagDownload, openTagSearch } from "@/lib/tag-suggestions/search-state";

/** The model setting, or null with the model off or set up wrong, which is logged. */
function modelConfig(): ModelConfig | null {
  const config = readModelConfig();
  if (config.ok) {
    return config;
  }
  if (!config.disabled) {
    // The variables only, never a value.
    console.error(`Tags from the model skipped: check ${config.variables.join(", ")}`);
  }
  return null;
}

/** Asks the model, after the response, about the lists that hold one of the new transactions `ids`. */
export function startTagModel(db: AppDb, ids: readonly TransactionId[]): void {
  try {
    if (ids.length === 0) {
      return;
    }
    const config = modelConfig();
    if (config === null) {
      return;
    }
    const client = createModelClient(config);
    const period = recentTagPeriod(new Date());
    openTagDownload(period, (job) =>
      after(() =>
        runTagModelNow(db, job, ids, {
          config,
          client,
          queue: modelQueue,
          gate: createGpuGate(db.$client, { maxWaitMs: MODEL_NOW_GATE_WAIT_MS }),
          period,
          // Created when the job starts, so the deadline counts from then.
          signal: AbortSignal.timeout(MODEL_NOW_DEADLINE_MS),
        }),
      ),
    );
  } catch (error) {
    console.error(`Starting the questions about tags failed: code=${loggableErrorCode(error)}`);
  }
}

/** Whether a search started, or why not. */
export type TagSearchStart = "started" | "already-running" | "model-off" | "start-failed";

/** Asks the model, after the response, about every list of `period`, unless a search runs. */
export function startTagSearch(db: AppDb, period: TagPeriod): TagSearchStart {
  try {
    const config = modelConfig();
    if (config === null) {
      return "model-off";
    }
    const client = createModelClient(config);
    const started = openTagSearch(period, Date.now(), (job) =>
      after(() =>
        runTagSearch(db, job, {
          config,
          client,
          queue: modelQueue,
          gate: createGpuGate(db.$client),
          period,
          signal: AbortSignal.timeout(TAG_SEARCH_DEADLINE_MS),
        }),
      ),
    );
    return started ? "started" : "already-running";
  } catch (error) {
    console.error(`Starting a search for tags failed: code=${loggableErrorCode(error)}`);
    return "start-failed";
  }
}
