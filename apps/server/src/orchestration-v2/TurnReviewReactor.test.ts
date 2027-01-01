import { assert, it } from "@effect/vitest";
import {
  CheckpointId,
  CommandId,
  MessageId,
  NodeId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import {
  makeDynamicToolItem,
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as Calls from "../../testkit/story/Calls.ts";
import * as StubAdapter from "../../testkit/story/StubAdapter.ts";
import { TurnReviewer } from "../textGeneration/TurnReviewer.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as TurnReviewReactor from "./TurnReviewReactor.ts";

const runtime = ProviderReplayHarness.layerWithRegistry(
  { name: "turn-review" },
  ProviderAdapterRegistry.layerFromAdapters([
    StubAdapter.make({
      key: "codex",
      config: {},
      calls: Calls.make(Quiescence.makeController().tracker),
      turns: new Map(),
    }),
  ]),
  { runEffectWorker: false },
);

const setup = Effect.fn("TurnReviewTest.setup")(function* (
  review: TurnReviewer["Service"]["review"],
  mode = "continue",
  prompt = "Fix it and run the local tests.",
) {
  const sink = yield* EventSinkV2;
  const engine = yield* OrchestratorV2;
  const reactor = yield* TurnReviewReactor.TurnReviewReactor.pipe(
    Effect.provide(
      TurnReviewReactor.layer.pipe(
        Layer.provide(Layer.succeed(HostProcess.Environment, { T3CODE_TURN_REVIEW: mode })),
        Layer.provide(Layer.succeed(TurnReviewer, { review })),
      ),
    ),
  );
  const threadId = ThreadId.make("review-thread");
  const now = yield* DateTime.now;
  const providerThreadId = ProviderThreadId.make("provider-thread");
  const run = makeRun(threadId, RunId.make("original"), now, {
    checkpointId: CheckpointId.make("snapshot"),
    rootNodeId: NodeId.make("root"),
    providerThreadId,
  });
  const user = makeMessage(threadId, run.userMessageId, now, {
    runId: run.id,
    role: "user",
    text: prompt,
  });
  const reply = makeMessage(threadId, MessageId.make("reply"), DateTime.add(now, { seconds: 1 }), {
    runId: run.id,
    text: "Fixed. Should I run the tests?",
  });
  yield* sink.write({
    events: [
      threadCreatedEvent(
        "thread",
        makeThread(threadId, now, { activeProviderThreadId: providerThreadId }),
      ),
      providerThreadUpdatedEvent("provider", makeProviderThread(threadId, providerThreadId, now)),
      runEvent("run", "run.created", run),
      messageUpdatedEvent("prompt", user),
      messageUpdatedEvent("answer", reply),
      turnItemUpdatedEvent(
        "tool",
        makeDynamicToolItem(threadId, TurnItemId.make("tool"), now, {
          runId: run.id,
          input: { omitted: "tool arguments" },
          output: { omitted: "tool results" },
        }),
      ),
    ],
  });
  return { reactor, engine, sink, threadId, run, now };
});

it.effect("only one system follow-up can win and the reviewer gets no tool content", () =>
  Effect.gen(function* () {
    const seen: Array<Parameters<TurnReviewer["Service"]["review"]>[0]> = [];
    const { reactor, engine, run, threadId } = yield* setup((evidence) => {
      seen.push(evidence);
      return Effect.succeed({ decision: "verify", reviewer: "claude-opus-5-5" } as const);
    });
    yield* reactor.handle(run);
    yield* reactor.handle(run);
    assert.deepEqual(seen, [
      {
        requests: ["Fix it and run the local tests."],
        reply: "Fixed. Should I run the tests?",
        work: ["dynamic_tool:completed x1"],
        openQuestion: false,
      },
    ]);
    const { messages, runs } = yield* engine.getThreadRecords(threadId, ["runs", "messages"]);
    assert.lengthOf(runs, 2);
    const followUp = messages.find((message) => message.notification);
    assert.equal(followUp?.role, "user");
    assert.equal(followUp?.createdBy, "agent");
    assert.equal(followUp?.creationSource, "server");
    assert.equal(followUp?.notification?.summary, "Checking unfinished work · Claude Opus 5.5");
    assert.equal(followUp?.notification?.source.kind, "system");
    assert.equal(followUp?.notification?.sourceRunId, run.id);
    assert.include(followUp?.text ?? "", "not a user reply or new permission");
  }).pipe(Effect.provide(runtime)),
);

it.effect.each([
  { action: "visit", expected: 2 },
  { action: "stop", expected: 1 },
  { action: "settle", expected: 1 },
])("respects a $action during review", ({ action, expected }) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const { reactor, engine, run, threadId } = yield* setup(() =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as({ decision: "verify", reviewer: "claude-opus-5-5" } as const),
      ),
    );
    const pending = yield* Effect.forkChild(reactor.handle(run));
    yield* Deferred.await(started);
    const commandId = CommandId.make(action);
    yield* engine.dispatch(
      action === "visit"
        ? { type: "thread.visit", commandId, threadId, visitedAt: "2026-12-01T01:02:03.000Z" }
        : { type: action === "stop" ? "thread.stop" : "thread.settle", commandId, threadId },
    );
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(pending);
    assert.lengthOf((yield* engine.getThreadRecords(threadId, ["runs"])).runs, expected);
  }).pipe(Effect.provide(runtime)),
);

it.effect.each([
  { reason: "disabled", mode: "off", prompt: "Finish the fix.", reviews: 0 },
  { reason: "observing", mode: "observe", prompt: "Finish the fix.", reviews: 1 },
  { reason: "sensitive", mode: "continue", prompt: "Fix it with password=example", reviews: 0 },
  { reason: "too long", mode: "continue", prompt: "A".repeat(16_001), reviews: 0 },
])("does not dispatch when $reason", ({ mode, prompt, reviews }) =>
  Effect.gen(function* () {
    let calls = 0;
    const { reactor, engine, threadId, run } = yield* setup(
      () => {
        calls++;
        return Effect.succeed({ decision: "finish", reviewer: "claude-opus-5-5" } as const);
      },
      mode,
      prompt,
    );
    yield* reactor.handle(run);
    assert.equal(calls, reviews);
    assert.lengthOf((yield* engine.getThreadRecords(threadId, ["runs"])).runs, 1);
  }).pipe(Effect.provide(runtime)),
);

it.effect("only reviews recent, complete runs that Stop can still protect", () =>
  Effect.gen(function* () {
    let calls = 0;
    const { reactor, run, now } = yield* setup(() => {
      calls++;
      return Effect.succeed({ decision: "stop", reviewer: "claude-opus-5-5" } as const);
    });
    yield* reactor.handle({ ...run, rootNodeId: null });
    yield* reactor.handle({ ...run, providerThreadId: null });
    yield* reactor.handle({ ...run, checkpointId: null });
    yield* reactor.handle({ ...run, completedAt: DateTime.subtract(now, { minutes: 2 }) });
    yield* reactor.handle({ ...run, status: "interrupted" });
    assert.equal(calls, 0);
  }).pipe(Effect.provide(runtime)),
);

it.effect("an approval card excludes a turn even after the request was resolved", () =>
  Effect.gen(function* () {
    let calls = 0;
    const { reactor, sink, run, threadId, now } = yield* setup(() => {
      calls++;
      return Effect.succeed({ decision: "recover", reviewer: "claude-opus-5-5" } as const);
    });
    yield* sink.write({
      events: [
        turnItemUpdatedEvent(
          "approval",
          makeTurnItem(threadId, TurnItemId.make("approval"), now, {
            runId: run.id,
            type: "approval_request",
            requestId: RuntimeRequestId.make("approval"),
            requestKind: "command",
            prompt: "privileged action",
            ordinal: 2,
          }),
        ),
      ],
    });
    yield* reactor.handle(run);
    assert.equal(calls, 0);
  }).pipe(Effect.provide(runtime)),
);
