// The check of the question about tags on the configured model: asks it the
// made-up lists of `tags-check-questions.ts`, each `RUNS` times, with the
// instructions, the tool and the check of the answer of the app
// (`askTagModel`), so a change of the model or the prompt can be judged before
// it is used. It calls the model, so it never runs in CI and no test runs it.
//
// - Needs only the model setting (`MODEL_BASE_URL`, `MODEL_NAME`, the optional
//   `MODEL_API_KEY`, `MODEL_TIMEOUT_MS` and `MODEL_TEMPERATURE`) and checks
//   that the model runs in the home network. It touches no database, so it
//   asks without the lock of the GPU: never run it while the scheduler runs a
//   pass of the model.
// - A list with a trip passes when the one group of the answer holds exactly
//   its transactions, the ordinary expenses when there is no group, and the
//   late expenses when they are under the name of the existing tag.
// - Prints each answer with its time and the names given, then the number
//   passed and the longest time. Exits with 1 when an answer failed, and with 1 and a
//   message on stderr that names the variable, never its value, when the
//   setting is not usable, or a code when the model does not answer.
//
// Run by plain `node` (type stripping): erasable syntax and relative imports
// with the `.ts` extension only.

import { createModelClient } from "../src/lib/model/client.ts";
import { readModelConfig } from "../src/lib/model/config.ts";
import { classifyModelError } from "../src/lib/model/errors.ts";
import { assertLocalModel, ModelLocationError } from "../src/lib/model/private-network.ts";
import { askTagModel, buildTagRequest, type CheckedTagAnswer } from "../src/lib/tag-suggestions/model.ts";
import { tagCheckLists, tagCheckProblems } from "./tags-check-questions.ts";

/** How many times each list is asked about. */
const RUNS = 5;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function seconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)} s`;
}

async function main(): Promise<void> {
  const config = readModelConfig();
  if (!config.ok) {
    fail(`Cannot check the question about tags: ${config.problem}`);
  }
  try {
    await assertLocalModel(config);
  } catch (error) {
    fail(
      error instanceof ModelLocationError
        ? `Cannot check the question about tags: ${error.message}`
        : "Cannot check the question about tags: the host of MODEL_BASE_URL does not resolve.",
    );
  }

  const client = createModelClient(config);
  const total = tagCheckLists.length * RUNS;
  process.stdout.write(
    `Asking ${total} questions of the model ${config.model} at temperature ${config.temperature}.\n`,
  );
  let passed = 0;
  let longest = 0;
  for (const list of tagCheckLists) {
    const built = buildTagRequest(list.rows, list.tagNames);
    for (let run = 1; run <= RUNS; run += 1) {
      const askedAt = performance.now();
      let answer: CheckedTagAnswer | undefined;
      let problems: string[];
      try {
        answer = await askTagModel(client, built);
        problems = tagCheckProblems(list, answer);
      } catch (error) {
        const code = classifyModelError(error);
        if (code !== "model-failed") {
          fail(`The model does not answer: ${code}. Passed ${passed} of ${total}.`);
        }
        problems = [`the model answered with an error (${code})`];
      }
      const took = performance.now() - askedAt;
      longest = Math.max(longest, took);
      const groups = (answer?.groups ?? [])
        .map((group) => `"${group.name}" for ${group.transactionIds.length} transactions`)
        .join(", ");
      process.stdout.write(
        `${problems.length === 0 ? "PASS" : "FAIL"} ${seconds(took).padStart(8)}  ${list.topic} ${run}/${RUNS}: ${groups || "no group"}\n`,
      );
      for (const problem of problems) {
        process.stdout.write(`       - ${problem}\n`);
      }
      passed += problems.length === 0 ? 1 : 0;
    }
  }
  process.stdout.write(`Passed ${passed} of ${total} answers, the longest in ${seconds(longest)}.\n`);
  if (passed < total) {
    process.exitCode = 1;
  }
}

await main();
