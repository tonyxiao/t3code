import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";
import * as Calls from "../../testkit/story/Calls.ts";
import * as StubAdapter from "../../testkit/story/StubAdapter.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { CUSTOM_SNOOZE_LOG_FILE, decodeCustomSnoozeLogLine } from "./customSnoozeLog.ts";
import * as SnoozeTime from "./SnoozeTime.ts";

const baseLayer = ProviderInstallationGate.layer.pipe(Layer.provideMerge(NodeServices.layer));

const reference = { now: "2026-12-18T01:10:00.000Z", timeZone: "America/Los_Angeles" };
const lunaPhrase = "the first business day in March";
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const snapshot: ServerProvider = {
  instanceId,
  driver,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: null,
  checkedAt: reference.now,
  models: [{ slug: "gpt-6-luna", name: "Luna", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};

function layerRegistry(
  generateSnoozeTime?: NonNullable<ProviderTextGeneration["generateSnoozeTime"]>,
  provider = snapshot,
) {
  const instances: ProviderInstance[] = generateSnoozeTime
    ? [
        {
          instanceId,
          driverKind: driver,
          enabled: true,
          displayName: undefined,
          continuationIdentity: { driverKind: driver, continuationKey: instanceId },
          snapshot: {
            resolveMaintenance: () =>
              Effect.succeed({ provider: driver, packageName: null, update: null }),
            getSnapshot: Effect.succeed(provider),
            refresh: Effect.succeed(provider),
            streamChanges: Stream.empty,
            applyUsageLimits: () => Effect.void,
          },
          orchestrationAdapter: StubAdapter.make({
            key: instanceId,
            config: { driver },
            calls: Calls.make(Quiescence.makeController().tracker),
            turns: new Map(),
          }),
          textGeneration: {
            ...TextGenerationOperations.fromRunner("Test", () =>
              Effect.die("unexpected generation"),
            ),
            generateSnoozeTime,
          },
        },
      ]
    : [];
  return Layer.effect(
    ProviderInstanceRegistry.ProviderInstanceRegistry,
    Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) =>
      ProviderInstanceRegistry.ProviderInstanceRegistry.of({
        ...empty,
        listInstances: Effect.succeed(instances),
      }),
    ),
  ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));
}

const readLog = Effect.fn("SnoozeTimeTest.readLog")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const data = yield* fs.readFileString(path.join(config.stateDir, CUSTOM_SNOOZE_LOG_FILE));
  return data
    .trimEnd()
    .split("\n")
    .map((line) => Option.getOrThrow(decodeCustomSnoozeLogLine(line)));
});

const withFreshState = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(reference.now))).pipe(
    Effect.andThen(test),
    Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-snooze-test-" })),
  );

it.layer(baseLayer)("SnoozeTime", (it) => {
  it.effect(
    "logs the original submission without asking Luna when the parser understands it",
    () => {
      const layer = SnoozeTime.layer.pipe(
        Layer.provide(layerRegistry(() => Effect.die("unexpected fallback"))),
      );
      return Effect.gen(function* () {
        const snooze = yield* SnoozeTime.SnoozeTime;
        const input = { ...reference, text: "  tomorrow\nat 9am  " };
        const result = yield* snooze.resolve(input);
        expect(result).toEqual({
          kind: "resolved",
          source: "deterministic",
          snoozedUntil: "2026-12-18T17:00:00.000Z",
        });
        const [submission, ...outcomes] = yield* readLog();
        expect(submission).toMatchObject({ type: "submitted", ...input });
        expect(outcomes).toEqual([{ type: "outcome", id: submission?.id, result }]);

        const invalid = yield* snooze.resolve({ ...reference, text: "yesterday" });
        expect(invalid).toEqual({ kind: "invalid", source: "deterministic" });
      }).pipe(Effect.provide(layer), withFreshState);
    },
  );

  it.effect("records the submission before asking Luna and normalizes the answer", () => {
    const input = { ...reference, text: lunaPhrase };
    return Effect.gen(function* () {
      const context = yield* Effect.context<
        ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
      >();
      const layer = SnoozeTime.layer.pipe(
        Layer.provide(
          layerRegistry((request) =>
            Effect.gen(function* () {
              expect(yield* Effect.orDie(readLog())).toEqual([
                expect.objectContaining({ type: "submitted", ...input }),
              ]);
              expect(request.modelSelection.model).toBe("gpt-6-luna");
              return { snoozedUntil: "2027-03-01T09:00:00-08:00" };
            }).pipe(Effect.provide(context)),
          ),
        ),
      );
      const result = yield* SnoozeTime.SnoozeTime.use((service) => service.resolve(input)).pipe(
        Effect.provide(layer),
      );
      expect(result).toEqual({
        kind: "resolved",
        source: "luna",
        snoozedUntil: "2027-03-01T17:00:00.000Z",
      });
      expect(yield* readLog()).toContainEqual(expect.objectContaining({ type: "outcome", result }));
    }).pipe(withFreshState);
  });

  it.effect.each(["2027-03-01T09:00:00", "2026-12-01T09:00:00Z", "2027-02-29T09:00:00Z"])(
    "rejects and logs invalid model answer %s",
    (snoozedUntil) => {
      const layer = SnoozeTime.layer.pipe(
        Layer.provide(layerRegistry(() => Effect.succeed({ snoozedUntil }))),
      );
      return Effect.gen(function* () {
        const result = yield* (yield* SnoozeTime.SnoozeTime).resolve({
          ...reference,
          text: lunaPhrase,
        });
        expect(result).toEqual({ kind: "invalid", source: "luna" });
        expect(yield* readLog()).toContainEqual(
          expect.objectContaining({ type: "outcome", result }),
        );
      }).pipe(Effect.provide(layer), withFreshState);
    },
  );

  it.effect("keeps the phrase for replay when Luna is not available", () => {
    const layer = SnoozeTime.layer.pipe(
      Layer.provide(
        layerRegistry(() => Effect.die("unexpected fallback"), { ...snapshot, models: [] }),
      ),
    );
    return Effect.gen(function* () {
      const input = { ...reference, text: lunaPhrase };
      const result = yield* (yield* SnoozeTime.SnoozeTime).resolve(input);
      expect(result).toEqual({ kind: "luna-unavailable" });
      expect(yield* readLog()).toEqual([
        expect.objectContaining({ type: "submitted", ...input }),
        expect.objectContaining({ type: "outcome", result }),
      ]);
    }).pipe(Effect.provide(layer), withFreshState);
  });

  it.effect("keeps a cancelled submission in the log", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const layer = SnoozeTime.layer.pipe(
        Layer.provide(
          layerRegistry(() =>
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
          ),
        ),
      );
      const input = { ...reference, text: lunaPhrase };
      const fiber = yield* SnoozeTime.SnoozeTime.use((service) => service.resolve(input)).pipe(
        Effect.provide(layer),
        Effect.forkScoped,
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      expect(yield* readLog()).toEqual([
        expect.objectContaining({ type: "submitted", ...input }),
        expect.objectContaining({ type: "outcome", result: { kind: "interrupted" } }),
      ]);
    }).pipe(withFreshState),
  );
});
