import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { parseSnoozePhrase } from "@t3tools/shared/customSnooze";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  type CustomSnoozeLogRecord,
  decodeCustomSnoozeLogLine,
} from "../src/textGeneration/customSnoozeLog.ts";

const encodeReview = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Run locally on a log from the environment under review. Check intended wake times before
// adding examples to customSnooze.test.ts; the recorded answer may be wrong.
const replay = Effect.gen(function* () {
  const [logPath, ...rest] = process.argv.slice(2);
  if (!logPath || rest.length > 0) {
    yield* Console.error(
      "Usage: node apps/server/scripts/replay-custom-snooze.ts <custom-snooze.ndjson>",
    );
    process.exitCode = 1;
    return;
  }

  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(logPath);
  const submissions: Array<Extract<CustomSnoozeLogRecord, { type: "submitted" }>> = [];
  const outcomes = new Map<string, Extract<CustomSnoozeLogRecord, { type: "outcome" }>["result"]>();
  let skipped = 0;
  for (const line of contents.split("\n")) {
    if (!line.trim()) continue;
    const record = decodeCustomSnoozeLogLine(line);
    if (Option.isNone(record)) {
      skipped++;
    } else if (record.value.type === "submitted") {
      submissions.push(record.value);
    } else {
      outcomes.set(record.value.id, record.value.result);
    }
  }

  let review = 0;
  for (const { id, text, now, timeZone } of submissions) {
    const input = { text, now, timeZone };
    const deterministic = parseSnoozePhrase(input);
    const recorded = outcomes.get(id) ?? null;
    if (
      (recorded?.kind === "invalid" &&
        recorded.source === "deterministic" &&
        deterministic.kind === "invalid") ||
      (recorded?.kind === "resolved" &&
        recorded.source === "deterministic" &&
        deterministic.kind === "resolved" &&
        recorded.snoozedUntil === deterministic.snoozedUntil)
    )
      continue;
    review++;
    yield* Console.log(yield* encodeReview({ id, ...input, recorded, deterministic }));
  }
  yield* Console.error(`Replayed ${submissions.length} submissions; ${review} to review.`);
  if (skipped > 0) yield* Console.error(`Skipped ${skipped} unreadable log lines.`);
});

replay.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
