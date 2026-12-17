import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  shouldRetryThreadOutboxDelivery,
  threadOutboxRetryDelayMs,
} from "@t3tools/client-runtime/state/thread-outbox";
import * as Equal from "effect/Equal";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "./connection/runtime";
import {
  canUseOfflineMessageOutbox,
  offlineMessageOutbox,
  offlineMessagesAtom,
  startOfflineMessageStorage,
  type OfflineMessage,
  type OfflineMessageDelivery,
} from "./offlineMessageOutbox";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentPresentations } from "./state/presentation";
import { readEnvironmentScope, readEnvironmentScopeDenied } from "./state/session";
import { threadEnvironment } from "./state/threads";

const readThread = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "offline-messages:read-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadProjection,
});

const readyThreadsAtom = Atom.make((get) => {
  const ready = new Set<string>();
  for (const [key, [head]] of get(offlineMessagesAtom)) {
    if (
      head &&
      !head.failure &&
      get(environmentPresentations.connectionPhaseAtom(head.thread.environmentId)) === "connected"
    ) {
      ready.add(key);
    }
  }
  return ready;
});

async function sendOfflineMessage(entry: OfflineMessage): Promise<OfflineMessageDelivery> {
  const { environmentId, threadId } = entry.thread;
  if (
    appAtomRegistry.get(environmentPresentations.connectionPhaseAtom(environmentId)) !== "connected"
  ) {
    return "wait";
  }
  if (readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope)) {
    return "send-rejected";
  }
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    return "retry";
  }
  const options = { reportFailure: false, signal: AbortSignal.timeout(30_000) };
  const latest = await runAtomCommand(
    appAtomRegistry,
    readThread,
    {
      environmentId,
      input: { threadId, acceptPrunedOffWindowMessages: true, fields: [] },
    },
    options,
  );
  if (latest._tag === "Failure") {
    return isAtomCommandInterrupted(latest) ||
      shouldRetryThreadOutboxDelivery(squashAtomCommandFailure(latest))
      ? "retry"
      : "send-rejected";
  }
  const { thread } = latest.value;
  if (
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    (thread.handoff !== undefined && thread.handoff.state !== "failed") ||
    thread.projectId !== entry.projectId ||
    thread.branch !== entry.branch ||
    thread.worktreePath !== entry.worktreePath ||
    thread.runtimeMode !== entry.runtimeMode ||
    thread.interactionMode !== entry.interactionMode ||
    !Equal.equals(thread.modelSelection, entry.modelSelection)
  ) {
    return "thread-changed";
  }
  const sent = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.startTurn,
    {
      environmentId,
      input: {
        threadId,
        commandId: CommandId.make(entry.id),
        message: { messageId: entry.id, role: "user", text: entry.text, attachments: [] },
        modelSelection: entry.modelSelection,
        runtimeMode: entry.runtimeMode,
        interactionMode: entry.interactionMode,
        dispatchMode: "queue",
        resendAfterSocketLoss: false,
      },
    },
    { ...options, signal: AbortSignal.timeout(30_000) },
  );
  if (sent._tag === "Success") return "sent";
  return isAtomCommandInterrupted(sent) ||
    shouldRetryThreadOutboxDelivery(squashAtomCommandFailure(sent))
    ? "retry"
    : "send-rejected";
}

export function startOfflineMessageDelivery(): void {
  if (!canUseOfflineMessageOutbox()) return;
  startOfflineMessageStorage();
  const sending = new Set<string>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();

  function send(key: string, attempt: number) {
    sending.add(key);
    const deliver = offlineMessageOutbox.deliverHead(key, sendOfflineMessage);
    void deliver
      .catch(() => "retry" as const)
      .then((result) => {
        sending.delete(key);
        const ready = appAtomRegistry.get(readyThreadsAtom);
        if (result === "retry" && ready.has(key)) {
          const timer = setTimeout(() => {
            retries.delete(key);
            if (appAtomRegistry.get(readyThreadsAtom).has(key)) send(key, attempt + 1);
          }, threadOutboxRetryDelayMs(attempt));
          retries.set(key, timer);
        }
        // Reconnect or the next head may have become ready while this head was locked.
        update(ready);
      });
  }

  function update(ready: ReadonlySet<string>) {
    for (const [key, timer] of retries) {
      if (ready.has(key)) continue;
      clearTimeout(timer);
      retries.delete(key);
    }
    for (const key of ready) {
      if (!sending.has(key) && !retries.has(key)) send(key, 1);
    }
  }
  appAtomRegistry.subscribe(readyThreadsAtom, update, { immediate: true });
}
