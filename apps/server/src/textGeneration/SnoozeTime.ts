import {
  type SnoozePhraseInput,
  type SnoozePhraseResult,
  isProviderAvailable,
} from "@t3tools/contracts/server";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { parseSnoozeInstant, parseSnoozePhrase } from "@t3tools/shared/customSnooze";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import {
  CUSTOM_SNOOZE_LOG_FILE,
  type CustomSnoozeLogRecord,
  encodeCustomSnoozeLogLine,
} from "./customSnoozeLog.ts";

const LUNA_MODEL = "gpt-6-luna";

export class SnoozeTime extends Context.Service<
  SnoozeTime,
  { readonly resolve: (input: SnoozePhraseInput) => Effect.Effect<SnoozePhraseResult> }
>()("t3/textGeneration/SnoozeTime") {}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const logPath = path.join(config.stateDir, CUSTOM_SNOOZE_LOG_FILE);
  const logLock = yield* Semaphore.make(1);
  const append = (record: CustomSnoozeLogRecord) =>
    logLock.withPermit(
      fs.writeFileString(logPath, encodeCustomSnoozeLogLine(record) + "\n", {
        flag: "a",
        mode: 0o600,
      }),
    );

  const interpretWithLuna = Effect.fn("SnoozeTime.interpretWithLuna")(function* (
    input: SnoozePhraseInput,
  ): Effect.fn.Return<SnoozePhraseResult> {
    const instances = yield* registry.listInstances;
    for (const instance of instances) {
      const generate = instance.textGeneration.generateSnoozeTime;
      if (instance.driverKind !== "codex" || !instance.enabled || generate === undefined) continue;
      const snapshot = yield* instance.snapshot.getSnapshot;
      if (
        !isProviderAvailable(snapshot) ||
        snapshot.auth.status === "unauthenticated" ||
        !snapshot.models.some(
          (model) => model.slug === LUNA_MODEL && model.supportsTextGeneration !== false,
        )
      )
        continue;

      const answer = yield* Effect.gen(function* () {
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-snooze-" });
        return yield* gate.execute(
          instance.instanceId,
          generate({
            ...input,
            cwd,
            modelSelection: createModelSelection(instance.instanceId, LUNA_MODEL, [
              { id: "reasoningEffort", value: "low" },
            ]),
          }),
        );
      }).pipe(
        Effect.scoped,
        Effect.timeoutOption("30 seconds"),
        Effect.orElseSucceed(() => Option.none()),
      );
      if (Option.isNone(answer)) return { kind: "luna-failed" };
      const timestamp = answer.value.snoozedUntil;
      if (timestamp === null) return { kind: "invalid", source: "luna" };
      const wake = parseSnoozeInstant(timestamp);
      if (wake === undefined || !DateTime.isGreaterThan(wake, DateTime.makeUnsafe(input.now))) {
        return { kind: "invalid", source: "luna" };
      }
      return { kind: "resolved", source: "luna", snoozedUntil: DateTime.formatIso(wake) };
    }
    return { kind: "luna-unavailable" };
  });

  const interpret = Effect.fn("SnoozeTime.interpret")(function* (
    input: SnoozePhraseInput,
  ): Effect.fn.Return<SnoozePhraseResult> {
    const result = parseSnoozePhrase(input);
    const resolution =
      result.kind === "unrecognized"
        ? yield* interpretWithLuna(input)
        : ({ ...result, source: "deterministic" } as const);
    if (
      resolution.kind === "resolved" &&
      !DateTime.isGreaterThan(DateTime.makeUnsafe(resolution.snoozedUntil), yield* DateTime.now)
    )
      return { kind: "invalid", source: resolution.source };
    return resolution;
  });

  const resolve = Effect.fn("SnoozeTime.resolve")(function* (input: SnoozePhraseInput) {
    const id = yield* randomUuidV4;
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        // Save the text before starting Luna, so cancellation or a failed model still leaves a case.
        yield* append({ type: "submitted", id, ...input });
        const exit = yield* Effect.exit(restore(interpret(input)));
        yield* append({
          type: "outcome",
          id,
          result: Exit.isSuccess(exit)
            ? exit.value
            : { kind: Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "resolution-failed" },
        });
        return yield* exit;
      }),
    ).pipe(
      Effect.catchTags({
        PlatformError: () =>
          Effect.logWarning("Could not write the custom snooze log").pipe(
            Effect.as({ kind: "log-unavailable" } as const),
          ),
      }),
    );
  });

  return SnoozeTime.of({ resolve });
});

export const layer = Layer.effect(SnoozeTime, make);
