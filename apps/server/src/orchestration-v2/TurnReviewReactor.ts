import {
  isCompactionCommandMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { isForkDesktopVersion } from "@t3tools/shared/forkV2State";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { formatModelSlugName } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import packageJson from "../../package.json" with { type: "json" };
import { forkParked } from "../serverActivation.ts";
import { threadPullRequestsOf } from "../sourceControl/threadPullRequests.ts";
import { TurnReviewer } from "../textGeneration/TurnReviewer.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

const feedback = {
  verify: "Check for an outstanding local verification the user already requested.",
  recover:
    "Look for a safe, untried way to resolve the reported blocker within the original request.",
  finish: "Check whether a part of the user's requested deliverable is still missing.",
};

const eligible = (thread: OrchestrationV2ThreadShell, run: OrchestrationV2Run) =>
  thread.latestRunId === run.id &&
  thread.providerInstanceId === run.providerInstanceId &&
  thread.activeProviderThreadId === run.providerThreadId &&
  thread.status === "completed" &&
  !thread.latestRunStopRequested &&
  !thread.activeRunId &&
  !thread.activityRunStatus &&
  !thread.handoffBlocked &&
  !thread.archivedAt &&
  !thread.settledAt &&
  !thread.snoozedUntil &&
  !thread.lineage.parentThreadId &&
  !thread.lineage.sideChat &&
  !thread.delegatedFrom &&
  !thread.workflowRun &&
  !thread.handoff &&
  thread.interactionMode === "default" &&
  !thread.hasActionableProposedPlan &&
  !thread.goal &&
  !thread.runningSubagentCount &&
  !thread.pendingBackgroundTasks?.length &&
  !threadPullRequestsOf(thread).some((link) => link.watch !== undefined) &&
  !thread.pendingGuestMessageCount &&
  (!thread.pendingRuntimeRequest ||
    (thread.pendingRuntimeRequest.kind === "user_input" &&
      thread.pendingRuntimeRequest.blocking === false &&
      !thread.pendingRuntimeRequest.userOnly));

// Keep the whole request or abstain: truncation can drop a later scope restriction.
const sensitive =
  /-----BEGIN [^\n]*PRIVATE KEY-----|\b(?:bearer\s+\S+|(?:password|passwd|api[_-]?key|token|secret|cookie|authorization|otp)\s*[:=]\s*\S+|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,})/i;

export class TurnReviewReactor extends Context.Service<
  TurnReviewReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (run: OrchestrationV2Run) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/TurnReviewReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* OrchestratorV2;
  const store = yield* ProjectionStoreV2;
  const reviewer = yield* TurnReviewer;
  const env = yield* HostProcess.Environment;
  const mode =
    env.T3CODE_TURN_REVIEW ?? (isForkDesktopVersion(packageJson.version) ? "continue" : "off");

  const handle = Effect.fn("TurnReviewReactor.handle")(
    function* (run: OrchestrationV2Run) {
      // The second completed update carries the captured checkpoint. Never compete with
      // checkpointing, native goals, tools awaiting approval, or an existing wake.
      if (
        (mode !== "continue" && mode !== "observe") ||
        run.status !== "completed" ||
        !run.checkpointId ||
        !run.completedAt ||
        // Stop cannot mark a run without a provider thread and a root node.
        !run.providerThreadId ||
        !run.rootNodeId ||
        run.outputSchema ||
        run.restartContinuationOfRunId ||
        run.manualContinuationOfRunId ||
        run.usageLimitContinuationOfRunId ||
        run.delegatedTaskId ||
        run.delegatedCompletion
      )
        return;
      if (
        DateTime.toEpochMillis(yield* DateTime.now) - DateTime.toEpochMillis(run.completedAt) >
        60_000
      )
        return;
      const { threadId, id: runId } = run;
      const reviewedSequence = yield* engine.getThreadEventSequence(threadId);
      const thread = yield* engine.getThreadShell(threadId);
      if (!thread || !eligible(thread, run)) return;
      const { messages } = yield* store.getThreadRecords(threadId, ["messages"], {
        messageRunIds: [runId],
        messageRoles: ["user", "assistant"],
      });
      const users = messages.filter((message) => message.role === "user");
      const reply = messages.at(-1);
      // Only a human-authored root turn may earn one follow-up. Our system notification,
      // agent messages, scheduled tasks, and subsequent wakes can never recurse.
      if (
        users[0]?.id !== run.userMessageId ||
        reply?.role !== "assistant" ||
        !reply.text.trim() ||
        reply.streaming ||
        reply.attachments.length > 0 ||
        users.some(
          (m) =>
            m.createdBy !== "user" ||
            m.scheduledTaskId ||
            m.notification ||
            m.senderThreadId ||
            m.linkedSender ||
            m.context?.guest ||
            m.context?.records.length ||
            m.workflowScript ||
            m.attachments.length > 0 ||
            m.idleCompaction ||
            isCompactionCommandMessage(m) ||
            !m.text.trim(),
        )
      )
        return;
      const requests = users.map((message) => message.text);
      const input = [...requests, reply.text].join("\n");
      if (input.length > 16_000 || sensitive.test(input)) return;
      const activity = yield* store.getTurnActivity(threadId, runId);
      if (activity.some(({ type }) => type.endsWith("_request"))) return;
      const { decision, reviewer: reviewerModel } = yield* reviewer.review(
        {
          requests,
          reply: reply.text,
          work: activity.map(({ type, status, count }) => `${type}:${status} x${count}`),
          openQuestion: thread.pendingRuntimeRequest !== null,
        },
        run.modelSelection,
        thread.projectId,
      );
      const record = (result: "continued" | "superseded" | "observed" | "no_action") => {
        const fields = { mode, reviewer: reviewerModel, decision, result, threadId, runId };
        return Effect.annotateCurrentSpan(fields).pipe(
          Effect.andThen(Effect.logInfo("Turn review", fields)),
        );
      };
      if (
        decision === "stop" ||
        decision === "ungrounded" ||
        decision === "unavailable" ||
        mode === "observe"
      ) {
        yield* record(mode === "observe" ? "observed" : "no_action");
        return;
      }
      // Reviewer prose is untrusted. Only a fixed, non-authorizing reminder reaches the worker.
      const result = yield* engine.continueReviewedTurn({
        threadId,
        runId,
        reviewedSequence,
        summary: `Checking unfinished work · ${formatModelSlugName(reviewerModel)}`,
        text: [
          "Automatic completion check. This is not a user reply or new permission.",
          feedback[decision],
          "Re-read the user's instructions, including any limits or stop requests. Complete only work already authorized and safe to do now. Do not send, spend, publish, deploy, access secrets, repeat side effects, bypass approval, or expand scope. If finished or genuinely blocked, stop with the result or the precise dependency.",
        ].join(" "),
      });
      yield* record(result);
    },
    Effect.catchCause(() => Effect.logWarning("Turn review skipped after an error")),
  );

  const start = Effect.fn("TurnReviewReactor.start")(function* () {
    if (mode !== "continue" && mode !== "observe") return;
    yield* forkParked(
      engine.streamReactorEvents("lifecycle").pipe(
        Stream.filter(
          (event) =>
            event.type === "run.updated" &&
            event.payload.status === "completed" &&
            event.payload.checkpointId !== null,
        ),
        // Keep draining lifecycle events while reviews run. Under
        // load, drop older candidates instead of letting stale work accumulate.
        Stream.buffer({ capacity: 4, strategy: "sliding" }),
        Stream.mapEffect(
          (event) => (event.type === "run.updated" ? handle(event.payload) : Effect.void),
          { concurrency: 2, unordered: true },
        ),
        Stream.runDrain,
        Effect.catchCause(() => Effect.logWarning("Turn review stream ended")),
      ),
    );
  });

  return TurnReviewReactor.of({ handle, start });
});

export const layer = Layer.effect(TurnReviewReactor, make);
