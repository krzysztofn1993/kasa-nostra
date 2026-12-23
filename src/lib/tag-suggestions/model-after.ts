// The one place of the app that asks the local model about tags: after
// "Pobierz teraz", about the lists that hold a new transaction. The questions
// are asked after the response (`after()` of `next/server`), through the model
// queue of this process, one job for each question, so the chat and the
// questions about categories get their turn between two, and the GPU gate on
// the pool of the app, waiting at most `MODEL_NOW_GATE_WAIT_MS` for the lock
// held by another process, the whole job under a deadline of
// `MODEL_NOW_DEADLINE_MS` from its start. With the model
// off or set up wrong nothing is asked, and the lists wait for the next pass
// of the bank scheduler, as do those beyond the limit.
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
import { readModelConfig } from "@/lib/model/config";
import { createGpuGate } from "@/lib/model/gpu-lock";
import { modelQueue } from "@/lib/model/queue";
import { recentTagPeriod, runTagModelNow } from "@/lib/tag-suggestions/model-pass";

/** Asks the model, after the response, about the lists that hold one of the new transactions `ids`. */
export function startTagModel(db: AppDb, ids: readonly TransactionId[]): void {
  try {
    if (ids.length === 0) {
      return;
    }
    const config = readModelConfig();
    if (!config.ok) {
      if (!config.disabled) {
        // The variables only, never a value.
        console.error(`Tags from the model skipped: check ${config.variables.join(", ")}`);
      }
      return;
    }
    after(() =>
      runTagModelNow(db, ids, {
        config,
        client: createModelClient(config),
        queue: modelQueue,
        gate: createGpuGate(db.$client, { maxWaitMs: MODEL_NOW_GATE_WAIT_MS }),
        period: recentTagPeriod(new Date()),
        // Created when the job starts, so the deadline counts from then.
        signal: AbortSignal.timeout(MODEL_NOW_DEADLINE_MS),
      }),
    );
  } catch (error) {
    console.error(`Starting the questions about tags failed: code=${loggableErrorCode(error)}`);
  }
}
