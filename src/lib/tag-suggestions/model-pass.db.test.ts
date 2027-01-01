// The questions about tags on made-up data with a fake model client (no model
// is ever called): which transactions and tags are read, one question per
// list, the newest first and at most the limit; an answered list not asked
// about again; a question answered with an error that does not stop the next
// one, and two in a row that do; every other failure that ends the pass
// without a record; after a download only the lists with new transactions; and
// a search in a chosen period, which asks again about every list, leaves a
// rejected group alone, and whose state ends with it, whatever ends it.

import { APIConnectionError } from "@anthropic-ai/sdk";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  tagModelAttempts,
  tagProposalItems,
  tagProposals,
  transactions,
  transactionTags,
} from "@/lib/db/schema";
import { testDatabaseUrl, truncateTables } from "@/lib/db/test-database";
import { insertAccount, insertTag } from "@/lib/db/test-rows";
import { addDays } from "@/lib/fixed-plan/recurrence";
import type { AccountId, TransactionId } from "@/lib/ids";
import {
  createModelClient,
  type ModelClient,
  type ModelTurnEvent,
  type ModelTurnRequest,
} from "@/lib/model/client";
import { readModelConfig } from "@/lib/model/config";
import { type ModelGate, ModelGateTimeoutError, ModelQueue } from "@/lib/model/queue";
import {
  recentTagPeriod,
  runScheduledTagModelPass,
  runTagModelNow,
  runTagModelPass,
  runTagSearch,
  type TagModelPassOptions,
} from "@/lib/tag-suggestions/model-pass";
import { readTagQuestionRows, readTagsWithUses } from "@/lib/tag-suggestions/model-queries";
import { rejectTagProposal } from "@/lib/tag-suggestions/proposal-write";
import {
  openTagDownload,
  openTagSearch,
  type TagJob,
  tagJobStates,
} from "@/lib/tag-suggestions/search-state";

import { startFakeModelServer } from "../../../e2e/fake-model-server";

const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 4 });
const db = drizzle({ client: pool });

const CONFIG = { baseUrl: "http://127.0.0.1:11434", model: "model-1:8b" };
const PERIOD = { from: "2026-03-01", to: "2026-05-29" };

let accountId: AccountId;

beforeEach(async () => {
  // The registry of the jobs lives on globalThis: each test starts empty.
  (globalThis as { __knTagJobs?: Map<unknown, unknown> }).__knTagJobs?.clear();
  await truncateTables(pool);
  accountId = await insertAccount(db);
});

afterAll(async () => {
  await pool.end();
});

async function insertTransaction(
  fields: Partial<typeof transactions.$inferInsert> = {},
): Promise<TransactionId> {
  const [row] = await db
    .insert(transactions)
    .values({
      accountId,
      bookingDate: "2026-05-03",
      amountMinor: -1250n,
      description: "Zakupy",
      origin: "manual",
      ...fields,
    })
    .returning({ id: transactions.id });
  return row.id;
}

/** `count` transactions "Zakupy 0", "Zakupy 1", …, one a day from the start of the period. */
async function insertMany(count: number): Promise<TransactionId[]> {
  const ids: TransactionId[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(
      await insertTransaction({
        bookingDate: addDays(PERIOD.from, index),
        description: `Zakupy ${index}`,
      }),
    );
  }
  return ids;
}

/** What the fake does with a question: names every key, no key, a wrong key, or fails. */
type Answer = "all" | "none" | "invalid" | "error" | "unreachable";

/** A model that answers each question in turn and remembers what it was asked. */
class FakeClient implements ModelClient {
  /** The first and the last description of each list. */
  readonly asked: string[] = [];
  readonly contents: string[] = [];
  constructor(private readonly answers: Answer[] = []) {}

  async *streamTurn(request: ModelTurnRequest): AsyncGenerator<ModelTurnEvent> {
    const content = request.messages[0].content as string;
    const rows = content
      .split("\n")
      .filter((line) => /^t\d/.test(line))
      .map((line) => line.split(" | "));
    this.contents.push(content);
    this.asked.push(`${rows[0][2]}–${rows[rows.length - 1][2]}`);
    const answer = this.answers.shift() ?? "none";
    if (answer === "error") {
      throw new Error("Made-up answer with an error.");
    }
    if (answer === "unreachable") {
      throw new APIConnectionError({ message: "Made-up refused connection." });
    }
    const keys = answer === "invalid" ? ["t99"] : rows.map((row) => row[0]);
    yield {
      type: "message",
      content:
        answer === "none"
          ? [{ type: "text", text: "brak" }]
          : [{ type: "tool_use", id: "call-1", name: "propose_tag", input: { name: "wyprawa", keys } }],
      stopReason: "end_turn",
    };
  }
}

function options(client: ModelClient, more: Partial<TagModelPassOptions> = {}): TagModelPassOptions {
  return { config: CONFIG, client, queue: new ModelQueue(), period: PERIOD, pauseMs: 0, ...more };
}

const NOTHING = {
  questions: 0,
  suggested: 0,
  proposals: 0,
  extended: 0,
  dropped: 0,
  invalidAnswer: 0,
  failed: 0,
  stopped: null,
};

const attempts = async () =>
  (await db.select({ id: tagModelAttempts.transactionId }).from(tagModelAttempts))
    .map((row) => row.id)
    .sort();

describe("recentTagPeriod", () => {
  it("gives the last 90 days in Poland", () => {
    // Already the 30th of May in Poland.
    expect(recentTagPeriod(new Date("2026-05-29T22:30:00Z"))).toEqual({
      from: "2026-03-02",
      to: "2026-05-30",
    });
  });
});

describe("readTagQuestionRows", () => {
  it("gives the askable transactions of the period by the day of the operation", async () => {
    const last = await insertTransaction({ bookingDate: PERIOD.to });
    const early = await insertTransaction({ bookingDate: "2026-05-05", operationDate: PERIOD.from });
    const named = await insertTransaction({ description: null, counterpartyName: "Sklep 1" });
    await insertTransaction({ bookingDate: "2026-05-30" });
    await insertTransaction({ bookingDate: "2026-03-02", operationDate: "2026-02-28" });
    await insertTransaction({ amountMinor: 0n });
    await insertTransaction({ description: "  " });
    await db.insert(tagModelAttempts).values({ transactionId: named });
    expect(
      (await readTagQuestionRows(db, PERIOD)).map((row) => [row.id, row.day, row.answered]),
    ).toEqual([
      [early, PERIOD.from, false],
      [named, "2026-05-03", true],
      [last, PERIOD.to, false],
    ]);
  });
});

describe("readTagsWithUses", () => {
  it("gives every tag with its first and last use", async () => {
    const trip = await insertTag(db, "wyjazd A");
    const unused = await insertTag(db, "remont", "tag_2");
    for (const day of ["2026-05-04", "2026-05-02", "2026-05-03"]) {
      const transactionId = await insertTransaction({ operationDate: day });
      await db.insert(transactionTags).values({ transactionId, tagId: trip });
    }
    expect(await readTagsWithUses(db)).toEqual([
      { id: trip, name: "wyjazd A", uses: [{ day: "2026-05-02" }, { day: "2026-05-04" }] },
      { id: unused, name: "remont", uses: [] },
    ]);
  });
});

describe("runTagModelPass", () => {
  it("asks about each list, the newest first, and not again once it has an answer", async () => {
    const ids = await insertMany(45);
    const client = new FakeClient(["none", "invalid"]);
    const progress: unknown[] = [];
    expect(
      await runTagModelPass(db, options(client, { onProgress: (each) => progress.push(each) })),
    ).toEqual({ ...NOTHING, questions: 2, invalidAnswer: 1 });
    expect(client.asked).toEqual(["Zakupy 20–Zakupy 44", "Zakupy 0–Zakupy 29"]);
    expect(await attempts()).toEqual(ids);
    expect(progress).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);

    const again = new FakeClient();
    expect(await runTagModelPass(db, options(again))).toEqual(NOTHING);
    expect(again.asked).toEqual([]);
    expect(await runTagModelPass(db, options(again, { askAgain: true }))).toMatchObject({
      questions: 2,
    });

    // One new transaction: only its list.
    await insertTransaction({ bookingDate: PERIOD.to, description: "Nowa" });
    const next = new FakeClient();
    expect(await runTagModelPass(db, options(next))).toMatchObject({ questions: 1 });
    expect(next.asked).toEqual(["Zakupy 20–Nowa"]);
  });

  it("joins the groups of two lists by the transactions they share", async () => {
    const ids = await insertMany(45);
    expect(await runTagModelPass(db, options(new FakeClient(["all", "all"])))).toEqual({
      ...NOTHING,
      questions: 2,
      proposals: 1,
      extended: 1,
    });
    expect(await db.select().from(tagProposals)).toHaveLength(1);
    expect(
      (await db.select({ id: tagProposalItems.transactionId }).from(tagProposalItems))
        .map((row) => row.id)
        .sort(),
    ).toEqual(ids);
  });

  it("offers the tags near the list only", async () => {
    await insertTransaction();
    for (const [name, day] of [
      ["wyjazd A", "2026-05-08"],
      ["wyjazd B", "2025-05-03"],
    ]) {
      const tagId = await insertTag(db, name, name === "wyjazd A" ? "tag_1" : "tag_2");
      const transactionId = await insertTransaction({ bookingDate: day, amountMinor: 0n });
      await db.insert(transactionTags).values({ transactionId, tagId });
    }
    const client = new FakeClient();
    await runTagModelPass(db, options(client));
    expect(client.contents).toHaveLength(1);
    expect(client.contents[0]).toContain("- wyjazd A");
    expect(client.contents[0]).not.toContain("wyjazd B");
  });

  it("asks at most the limit, with a pause between two questions", async () => {
    await insertMany(70);
    const pauses: number[] = [];
    const client = new FakeClient();
    const more = {
      limit: 2,
      pauseMs: 5000,
      wait: async (ms: number) => {
        pauses.push(ms);
      },
    };
    expect(await runTagModelPass(db, options(client, more))).toMatchObject({ questions: 2 });
    expect(client.asked).toEqual(["Zakupy 40–Zakupy 69", "Zakupy 20–Zakupy 49"]);
    expect(pauses).toEqual([5000]);
  });

  it("goes on after a question answered with an error, which leaves no record", async () => {
    const ids = await insertMany(45);
    const client = new FakeClient(["error", "all"]);
    expect(await runTagModelPass(db, options(client))).toEqual({
      ...NOTHING,
      questions: 1,
      failed: 1,
      proposals: 1,
    });
    expect(client.asked).toHaveLength(2);
    expect(await attempts()).toEqual(ids.slice(0, 30));
  });

  it("ends after two errors in a row, and not after two apart", async () => {
    await insertMany(90);
    const apart = new FakeClient(["error", "none", "error", "none"]);
    expect(await runTagModelPass(db, options(apart))).toEqual({
      ...NOTHING,
      questions: 2,
      failed: 2,
    });
    expect(apart.asked).toHaveLength(4);
    const inRow = new FakeClient(["error", "error", "none", "none"]);
    expect(await runTagModelPass(db, options(inRow, { askAgain: true }))).toEqual({
      ...NOTHING,
      failed: 2,
      stopped: "model-failed",
    });
    expect(inRow.asked).toHaveLength(2);
  });

  it("ends at once without a record when the model cannot be reached", async () => {
    await insertMany(45);
    const client = new FakeClient(["unreachable"]);
    expect(await runTagModelPass(db, options(client))).toEqual({
      ...NOTHING,
      stopped: "model-unavailable",
    });
    expect(client.asked).toHaveLength(1);
    expect(await attempts()).toEqual([]);
  });

  it("asks nothing while another process holds the model past the limit, or its lock fails", async () => {
    await insertTransaction();
    const client = new FakeClient();
    const refusing = (error: Error): ModelGate => ({ acquire: () => Promise.reject(error) });
    expect(
      await runTagModelPass(db, options(client, { gate: refusing(new ModelGateTimeoutError()) })),
    ).toEqual({ ...NOTHING, stopped: "model-busy" });
    // An error of the database, never counted as one of the model.
    const broken = Object.assign(new Error("Made-up."), { code: "57P01" });
    expect(await runTagModelPass(db, options(client, { gate: refusing(broken) }))).toEqual({
      ...NOTHING,
      stopped: "failed:57P01",
    });
    expect(client.asked).toEqual([]);
    expect(await attempts()).toEqual([]);
  });

  it("asks nothing of a model outside the home network", async () => {
    await insertTransaction();
    const client = new FakeClient();
    expect(
      await runTagModelPass(
        db,
        options(client, {
          config: { baseUrl: "http://model.example:11434", model: "model-1:8b" },
          lookup: async () => ["203.0.113.7"],
        }),
      ),
    ).toEqual({ ...NOTHING, stopped: "model-not-local" });
    expect(client.asked).toEqual([]);
  });

  it("ends when its signal aborts, before a question or during a pause", async () => {
    await insertMany(45);
    const controller = new AbortController();
    const client = new FakeClient();
    const more = {
      signal: controller.signal,
      wait: async () => {
        controller.abort();
        throw new Error("Made-up abort.");
      },
    };
    expect(await runTagModelPass(db, options(client, more))).toEqual({
      ...NOTHING,
      questions: 1,
      stopped: "aborted",
    });
    expect(await runTagModelPass(db, options(client, more))).toEqual({
      ...NOTHING,
      stopped: "aborted",
    });
    expect(client.asked).toHaveLength(1);
  });

  it("gives the code of an error of the database", async () => {
    await insertTransaction();
    const closed = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
    await closed.end();
    const result = await runTagModelPass(drizzle({ client: closed }), options(new FakeClient()));
    expect(result).toEqual({ ...NOTHING, stopped: expect.stringMatching(/^failed:\w+$/) });
  });

  it("reads the answer of the fake model of the browser tests through the real client", async () => {
    const trip: TransactionId[] = [];
    for (const day of ["2026-05-03", "2026-05-04", "2026-05-05"]) {
      trip.push(
        await insertTransaction({ bookingDate: day, description: `Wyprawa próbna ${day.slice(-1)}` }),
      );
      await insertTransaction({ bookingDate: day });
    }
    const server = await startFakeModelServer({ port: 0 });
    try {
      const config = readModelConfig({ MODEL_BASE_URL: server.url, MODEL_NAME: "fake" });
      if (!config.ok) {
        throw new Error("The setting of the fake model is refused.");
      }
      const client = createModelClient(config);
      expect(await runTagModelPass(db, options(client, { config }))).toEqual({
        ...NOTHING,
        questions: 1,
        proposals: 1,
      });
      expect(await db.select({ name: tagProposals.name }).from(tagProposals)).toEqual([
        { name: "wyprawa próbna 05.2026" },
      ]);
      expect(
        (await db.select({ id: tagProposalItems.transactionId }).from(tagProposalItems))
          .map((row) => row.id)
          .sort(),
      ).toEqual(trip);
      // Without such a transaction it names no group.
      await db.delete(transactions).where(eq(transactions.description, "Wyprawa próbna 3"));
      const other = await runTagModelPass(
        db,
        options(client, { config, askAgain: true, period: { from: "2026-05-06", to: PERIOD.to } }),
      );
      expect(other).toEqual(NOTHING);
    } finally {
      await server.close();
    }
  });
});

/** The job of a download, as the app opens it. */
function downloadJob(): TagJob {
  const jobs: TagJob[] = [];
  openTagDownload(PERIOD, (job) => jobs.push(job));
  return jobs[0];
}

/** The job of a search, or an error when one runs already. */
function searchJob(): TagJob {
  const jobs: TagJob[] = [];
  if (!openTagSearch(PERIOD, Date.now(), (job) => jobs.push(job))) {
    throw new Error("A search runs already.");
  }
  return jobs[0];
}

const states = () => tagJobStates(Date.now());

describe("runTagModelNow", () => {
  it("asks only about the lists with a new transaction, at most 5 without a pause", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const more = {
      wait: async (ms: number) => {
        expect(ms).toBe(0);
      },
    };
    // Lists 0–29, 20–49, 40–69 and 60–89, none asked about before.
    const ids = await insertMany(90);
    const client = new FakeClient();
    expect(await runTagModelNow(db, downloadJob(), [ids[5], ids[65]], options(client, more))).toMatchObject({
      questions: 3,
    });
    expect(client.asked).toEqual([
      "Zakupy 60–Zakupy 89",
      "Zakupy 40–Zakupy 69",
      "Zakupy 0–Zakupy 29",
    ]);
    expect(log.mock.calls).toEqual([
      [
        "Tags from the model after a download: questions=3 suggested=0 proposals=0 extended=0 dropped=0 invalid_answer=0 failed=0",
      ],
    ]);
    expect(states().download).toMatchObject({ state: "finished", counts: { questions: 3 } });

    await db.delete(tagModelAttempts);
    // Two for each day: 180 transactions in 9 lists.
    const second = await insertMany(90);
    const limited = new FakeClient();
    expect(await runTagModelNow(db, downloadJob(), second, options(limited, more))).toMatchObject({ questions: 5 });
    log.mockRestore();
  });
});

describe("runTagSearch", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks again about answered lists, all of them without a pause, and shows its progress", async () => {
    // Lists 0–29, 20–49, …, more than a pass of the scheduler asks about.
    await insertMany(90);
    for (let round = 1; round < 5; round += 1) {
      await insertMany(90);
    }
    await db.insert(tagModelAttempts).select(
      db
        .select({ transactionId: transactions.id, askedAt: sql<Date>`now()`.as("asked_at") })
        .from(transactions),
    );
    expect(await runTagModelPass(db, options(new FakeClient()))).toEqual(NOTHING);

    const client = new FakeClient();
    const seen: unknown[] = [];
    const wait = async (ms: number) => {
      expect(ms).toBe(0);
      seen.push(states().search);
    };
    expect(await runTagSearch(db, searchJob(), options(client, { wait }))).toEqual({
      ...NOTHING,
      questions: 22,
    });
    expect(client.asked).toHaveLength(22);
    expect(seen).toHaveLength(21);
    expect(seen[0]).toEqual({ state: "running", period: PERIOD, done: 1, total: 22 });
    expect(seen[20]).toEqual({ state: "running", period: PERIOD, done: 21, total: 22 });
    expect(states().search).toEqual({
      state: "finished",
      period: PERIOD,
      counts: { questions: 22, suggested: 0, proposals: 0, extended: 0, failed: 0 },
    });
  });

  it("leaves a rejected group alone, which it asks about again", async () => {
    const ids = await insertMany(4);
    await runTagSearch(db, searchJob(), options(new FakeClient(["all"])));
    expect(states().search).toMatchObject({ state: "finished", counts: { proposals: 1 } });
    const [{ id }] = await db.select({ id: tagProposals.id }).from(tagProposals);
    expect(await rejectTagProposal(db, { proposalId: id, shown: ids })).toMatchObject({ ok: true });

    const client = new FakeClient(["all"]);
    expect(await runTagSearch(db, searchJob(), options(client))).toEqual({
      ...NOTHING,
      questions: 1,
      dropped: 1,
    });
    expect(client.asked).toHaveLength(1);
    expect(await db.select({ status: tagProposals.status }).from(tagProposals)).toEqual([
      { status: "rejected" },
    ]);
  });

  it("ends its state with a code after an error, a deadline and a failed read, and lets the next one start", async () => {
    await insertMany(45);
    const failed = (code: unknown) => ({ state: "failed", period: PERIOD, code });

    await runTagSearch(db, searchJob(), options(new FakeClient(["none", "unreachable"])));
    expect(states().search).toEqual(failed("model-unavailable"));

    // The deadline passes while a question waits for its answer.
    const hanging: ModelClient = {
      async *streamTurn({ signal }: ModelTurnRequest): AsyncGenerator<ModelTurnEvent> {
        await new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      },
    };
    await runTagSearch(db, searchJob(), options(hanging, { signal: AbortSignal.timeout(50) }));
    expect(states().search).toEqual(failed("aborted"));

    const closed = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
    await closed.end();
    await runTagSearch(drizzle({ client: closed }), searchJob(), options(new FakeClient()));
    expect(states().search).toEqual(failed(expect.stringMatching(/^failed:\w+$/)));

    await runTagSearch(db, searchJob(), options(new FakeClient()));
    expect(states().search).toMatchObject({ state: "finished" });
  });
});

describe("runScheduledTagModelPass", () => {
  it("asks nothing when the model is off or set up wrong, else runs the pass", async () => {
    await insertTransaction();
    const none = () => {
      throw new Error("No client may be made.");
    };
    const base = { queue: new ModelQueue(), period: PERIOD, pauseMs: 0 };
    expect(
      await runScheduledTagModelPass(db, readModelConfig({}), { ...base, createClient: none }),
    ).toEqual({ state: "off" });
    expect(
      await runScheduledTagModelPass(db, readModelConfig({ MODEL_BASE_URL: CONFIG.baseUrl }), {
        ...base,
        createClient: none,
      }),
    ).toEqual({ state: "misconfigured", variables: ["MODEL_NAME"] });
    expect(
      await runScheduledTagModelPass(
        db,
        readModelConfig({ MODEL_BASE_URL: CONFIG.baseUrl, MODEL_NAME: CONFIG.model }),
        { ...base, createClient: () => new FakeClient() },
      ),
    ).toEqual({ state: "ran", result: { ...NOTHING, questions: 1 } });
  });
});
