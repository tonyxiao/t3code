import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { arrayElementsEqual } from "./entities.ts";
import { presentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

const isRunning = (status: OrchestrationV2ThreadShell["status"]) =>
  status === "preparing" || status === "queued" || status === "starting" || status === "running";

type KeptThreads = ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>;

function isDetailDone<E>(result: AsyncResult.AsyncResult<EnvironmentThreadState, E>): boolean {
  if (!AsyncResult.isSuccess(result)) return true;
  const { status, data, error } = result.value;
  if (status === "deleted" || Option.isSome(error)) return true;
  return (
    status === "live" &&
    !Option.exists(data, (thread) => thread.runs.some((run) => isRunning(run.status)))
  );
}

/** Keeps stopped threads mounted until their independent detail stream is live and also reports stopped. */
export function createRunningThreadKeepAliveAtom<E>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<OrchestrationV2ThreadShell>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
}) {
  const openThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get) => {
      const open: ThreadId[] = [];
      const now = DateTime.nowUnsafe();
      let wakeAt = Infinity;
      for (const thread of get(input.threadsAtom(environmentId))) {
        if (thread.archivedAt != null || thread.deletedAt != null) continue;
        const status = thread.activityRunStatus ?? thread.status;
        const working =
          isRunning(status) ||
          (status === "waiting" && !thread.pendingRuntimeRequest) ||
          (thread.status !== "failed" &&
            thread.pendingBackgroundTasks &&
            backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks));
        if (!working && thread.settledOverride === "settled") continue;
        if (
          !working &&
          thread.snoozedUntil != null &&
          effectiveSnoozed(presentThreadShell(environmentId, thread), {
            now: DateTime.formatIso(now),
          })
        ) {
          wakeAt = Math.min(wakeAt, thread.snoozedUntil.epochMilliseconds);
          continue;
        }
        open.push(thread.id);
      }
      if (Number.isFinite(wakeAt)) {
        // oxlint-disable-next-line effecttsgo/global-timers -- Snoozed rows wake in the client atom outside an Effect runtime.
        const timer = setTimeout(
          () => get.refreshSelf(),
          Math.min(2_147_483_647, wakeAt - now.epochMilliseconds),
        );
        get.addFinalizer(() => clearTimeout(timer));
      }
      if (arrayElementsEqual(previous, open)) return previous;
      previous = open;
      return open;
    }).pipe(Atom.withLabel(`open-thread-ids:${environmentId}`));
  });

  return Atom.make((get): KeptThreads => {
    const previous = Option.getOrUndefined(get.self<KeptThreads>());
    const kept = new Map<EnvironmentId, ReadonlySet<ThreadId>>();
    for (const environmentId of enabledEnvironmentIds(get(input.catalogValueAtom))) {
      const threadIds = new Set(get(openThreadIdsAtom(environmentId)));
      for (const threadId of previous?.get(environmentId) ?? []) {
        if (threadIds.has(threadId)) continue;
        const stateAtom = input.stateAtom(environmentId, threadId);
        // A get dependency would hold stopped streams open until another change rebuilds this atom.
        if (isDetailDone(get.once(stateAtom))) continue;
        threadIds.add(threadId);
        get.subscribe(stateAtom, (state) => {
          if (isDetailDone(state)) get.refreshSelf();
        });
      }
      for (const threadId of threadIds) get.mount(input.stateAtom(environmentId, threadId));
      kept.set(environmentId, threadIds);
    }
    return kept;
  }).pipe(Atom.withLabel("open-thread-keep-alive"));
}
