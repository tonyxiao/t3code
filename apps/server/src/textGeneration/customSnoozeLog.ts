import { SnoozePhraseInput, SnoozePhraseResult } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";

export const CUSTOM_SNOOZE_LOG_FILE = "custom-snooze.ndjson";

const CustomSnoozeLogRecord = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("submitted"),
    id: Schema.String,
    ...SnoozePhraseInput.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("outcome"),
    id: Schema.String,
    result: Schema.Union([
      SnoozePhraseResult,
      Schema.Struct({ kind: Schema.Literals(["interrupted", "resolution-failed"]) }),
    ]),
  }),
]);
export type CustomSnoozeLogRecord = typeof CustomSnoozeLogRecord.Type;

const LogLine = Schema.fromJsonString(CustomSnoozeLogRecord);
export const encodeCustomSnoozeLogLine = Schema.encodeSync(LogLine);
export const decodeCustomSnoozeLogLine = Schema.decodeUnknownOption(LogLine);
