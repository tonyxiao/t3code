import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  createRunningThreadKeepAliveAtom,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  ThreadSyncError,
} from "@t3tools/client-runtime/state/threads";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { resolveBackgroundThreadRequest } from "../components/backgroundThreadAnnouncement";
import { desktopLocalConnectionId } from "../connection/desktopLocal";
import { makeThreadProjectionFixture } from "../test-fixtures";

const LOCAL = EnvironmentId.make("local");
const WSL = EnvironmentId.make("local-wsl");
const REMOTE = EnvironmentId.make("remote");
const RELAY = EnvironmentId.make("relay");
const SSH = EnvironmentId.make("ssh");
const NOW = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");

type Status = "running" | "starting" | "preparing" | "queued" | "waiting" | "idle";
function fullShell(
  id: string,
  status: Status,
  pendingRuntimeRequest: OrchestrationV2PendingRuntimeRequestSummary | null = null,
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
    projectId: ProjectId.make("project-1"),
    title: `Thread ${id}`,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: RunId.make(`run-${id}`),
    activeRunId: status === "idle" ? null : RunId.make(`run-${id}`),
    status,
    pendingRuntimeRequest,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function detail(id: string, status: Status, overrides: Partial<EnvironmentThreadState> = {}) {
  const projection = makeThreadProjectionFixture();
  const threadId = ThreadId.make(id);
  const thread = {
    ...projection,
    thread: { ...projection.thread, id: threadId },
    runs:
      status === "idle"
        ? []
        : [
            {
              id: RunId.make(`run-${id}`),
              threadId,
              ordinal: 1,
              providerInstanceId: projection.thread.providerInstanceId,
              modelSelection: projection.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make(`message-${id}`),
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: projection.updatedAt,
              startedAt: null,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ],
  };
  return AsyncResult.success<EnvironmentThreadState>({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some(thread),
    ...overrides,
  });
}

function catalogState(
  entries: ReadonlyArray<readonly [EnvironmentId, ConnectionCatalogEntry]>,
): EnvironmentCatalogState {
  return {
    isReady: true,
    entries: new Map(entries),
  };
}

function primaryEntry(
  environmentId: EnvironmentId,
  overrides: Partial<ConnectionCatalogEntry> = {},
): readonly [EnvironmentId, ConnectionCatalogEntry] {
  return [
    environmentId,
    {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Local",
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773/ws",
      }),
      profile: Option.none(),
      enabled: true,
      ...overrides,
    },
  ];
}

function bearerEntry(
  environmentId: EnvironmentId,
  connectionId: string,
  httpBaseUrl: string,
  overrides: Partial<ConnectionCatalogEntry> = {},
): readonly [EnvironmentId, ConnectionCatalogEntry] {
  return [
    environmentId,
    {
      target: new BearerConnectionTarget({
        environmentId,
        label: connectionId,
        connectionId,
      }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId,
          environmentId,
          label: connectionId,
          httpBaseUrl,
          wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
        }),
      ),
      enabled: true,
      ...overrides,
    },
  ];
}

function relayEntry(
  environmentId: EnvironmentId,
): readonly [EnvironmentId, ConnectionCatalogEntry] {
  return [
    environmentId,
    {
      target: new RelayConnectionTarget({ environmentId, label: "Relay" }),
      profile: Option.none(),
      enabled: true,
    },
  ];
}

function sshEntry(environmentId: EnvironmentId): readonly [EnvironmentId, ConnectionCatalogEntry] {
  return [
    environmentId,
    {
      target: new SshConnectionTarget({
        environmentId,
        label: "SSH",
        connectionId: "ssh-1",
      }),
      profile: Option.none(),
      enabled: true,
    },
  ];
}

function makeHarness(initialCatalog = catalogState([primaryEntry(LOCAL), relayEntry(REMOTE)])) {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const catalog = Atom.make(initialCatalog).pipe(Atom.keepAlive);
  const threads = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]).pipe(Atom.keepAlive),
  );
  const keys = new Set<string>();
  const states = Atom.family((_key: string) =>
    Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
      AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE),
    ),
  );
  const stateAtom = (environmentId: EnvironmentId, threadId: string) => {
    const key = `${environmentId}:${threadId}`;
    keys.add(key);
    return states(key);
  };
  const keepAlive = createRunningThreadKeepAliveAtom({
    catalogValueAtom: catalog,
    threadsAtom: threads,
    stateAtom,
  });
  registry.mount(keepAlive);
  return {
    registry,
    catalog,
    threads,
    stateAtom,
    keepAlive,
    openStreams: () => {
      flush();
      return [...keys].filter((key) => registry.getNodes().has(states(key))).toSorted();
    },
  };
}

describe("createRunningThreadKeepAliveAtom", () => {
  it("syncs open and working threads before a visit and reuses their streams", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [
      fullShell("a", "running"),
      fullShell("b", "idle"),
      { ...fullShell("c", "idle"), settledOverride: "settled" },
      { ...fullShell("archived", "idle"), archivedAt: NOW },
      { ...fullShell("deleted", "idle"), deletedAt: NOW },
      {
        ...fullShell("snoozed", "idle"),
        snoozedUntil: DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
      },
    ]);
    h.registry.set(h.threads(REMOTE), [
      fullShell("d", "starting"),
      { ...fullShell("e", "idle"), activityRunStatus: "running" },
      fullShell("f", "waiting"),
      fullShell("g", "idle"),
    ]);
    expect(h.openStreams()).toEqual([
      "local:a",
      "local:b",
      "remote:d",
      "remote:e",
      "remote:f",
      "remote:g",
    ]);

    const live = detail("a", "running");
    h.registry.set(h.stateAtom(LOCAL, "a"), live);
    h.registry.mount(h.stateAtom(LOCAL, "a"))();

    const kept = h.registry.get(h.keepAlive);
    h.registry.set(h.threads(LOCAL), [fullShell("a", "running"), fullShell("b", "idle")]);
    expect(h.registry.get(h.keepAlive)).toBe(kept);
    expect(h.openStreams()).toEqual([
      "local:a",
      "local:b",
      "remote:d",
      "remote:e",
      "remote:f",
      "remote:g",
    ]);
    expect(h.registry.get(h.stateAtom(LOCAL, "a"))).toBe(live);
  });

  it("holds a newly settled thread until its own stream is live and shows the stop", () => {
    const h = makeHarness();
    h.registry.set(h.threads(LOCAL), [
      fullShell("a", "running"),
      fullShell("b", "running"),
      fullShell("c", "running"),
    ]);
    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "running"));
    h.registry.set(
      h.stateAtom(LOCAL, "c"),
      detail("c", "running", {
        status: "cached",
        error: Option.some(new ThreadSyncError({ detail: "Could not sync." })),
      }),
    );

    h.registry.set(h.threads(LOCAL), [
      { ...fullShell("a", "idle"), settledOverride: "settled" },
      { ...fullShell("b", "idle"), settledOverride: "settled" },
      { ...fullShell("c", "idle"), settledOverride: "settled" },
    ]);
    expect(h.openStreams()).toEqual(["local:a", "local:b"]);

    h.registry.set(h.stateAtom(LOCAL, "a"), detail("a", "idle"));
    h.registry.set(h.stateAtom(LOCAL, "b"), detail("b", "idle", { status: "synchronizing" }));
    expect(h.openStreams()).toEqual(["local:b"]);
    h.registry.set(h.stateAtom(LOCAL, "b"), detail("b", "idle"));
    expect(h.openStreams()).toEqual([]);
  });

  it("follows environments that connect and go away", () => {
    const h = makeHarness();
    h.registry.set(h.catalog, catalogState([primaryEntry(LOCAL)]));
    h.registry.set(h.threads(REMOTE), [fullShell("d", "running")]);
    expect(h.openStreams()).toEqual([]);

    h.registry.set(h.catalog, catalogState([primaryEntry(LOCAL), relayEntry(REMOTE)]));
    expect(h.openStreams()).toEqual(["remote:d"]);

    h.registry.set(h.stateAtom(REMOTE, "d"), detail("d", "running"));
    h.registry.set(h.threads(REMOTE), [fullShell("d", "idle")]);
    expect(h.openStreams()).toEqual(["remote:d"]);
    h.registry.set(h.catalog, catalogState([primaryEntry(LOCAL)]));
    expect(h.openStreams()).toEqual([]);
  });

  it("syncs open threads on enabled transports while retaining shell alerts", () => {
    const disabled = EnvironmentId.make("disabled");
    const unsupported = EnvironmentId.make("unsupported");
    const h = makeHarness(
      catalogState([
        primaryEntry(disabled, { enabled: false }),
        primaryEntry(unsupported, { unsupportedReason: "Server version mismatch" }),
        primaryEntry(LOCAL),
        bearerEntry(WSL, desktopLocalConnectionId("wsl-ubuntu"), "http://127.0.0.1:4100"),
        bearerEntry(REMOTE, "direct-remote", "https://remote.example.com"),
        relayEntry(RELAY),
        sshEntry(SSH),
      ]),
    );

    const remoteApprovalShell = fullShell("r-approval", "waiting", {
      id: RuntimeRequestId.make("req-approval"),
      kind: "command",
      createdAt: NOW,
    });
    const remoteInputShell = fullShell("r-input", "waiting", {
      id: RuntimeRequestId.make("req-input"),
      kind: "user_input",
      createdAt: NOW,
    });

    h.registry.set(h.threads(LOCAL), [fullShell("local-run", "running")]);
    h.registry.set(h.threads(WSL), [fullShell("wsl-run", "running")]);
    h.registry.set(h.threads(REMOTE), [fullShell("remote-run", "running"), remoteApprovalShell]);
    h.registry.set(h.threads(RELAY), [fullShell("relay-run", "running"), remoteInputShell]);
    h.registry.set(h.threads(SSH), [fullShell("ssh-run", "running")]);

    h.registry.set(h.threads(disabled), [fullShell("disabled-run", "running")]);
    h.registry.set(h.threads(unsupported), [fullShell("unsupported-run", "running")]);
    expect(h.openStreams()).toEqual([
      "local-wsl:wsl-run",
      "local:local-run",
      "relay:r-input",
      "relay:relay-run",
      "remote:r-approval",
      "remote:remote-run",
      "ssh:ssh-run",
    ]);

    // Background approvals and user-input requests on hidden remote threads still arrive via the shell stream.
    const approvalThread = presentThreadShell(REMOTE, remoteApprovalShell);
    expect(approvalThread.hasPendingApprovals).toBe(true);
    expect(resolveThreadListStatus(approvalThread)).toBe("approval");
    expect(resolveBackgroundThreadRequest(approvalThread)).toEqual({
      request: "approval",
      requestId: "req-approval",
    });

    const inputThread = presentThreadShell(RELAY, remoteInputShell);
    expect(inputThread.hasPendingUserInput).toBe(true);
    expect(resolveThreadListStatus(inputThread)).toBe("input");
    expect(resolveBackgroundThreadRequest(inputThread)).toEqual({
      request: "input",
      requestId: "req-input",
    });
  });
});
