import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { partitionThreadList } from "./threadList.ts";

function shell(id: string, snoozedUntil: string | null): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make("project-a"),
    title: id,
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    snoozedUntil,
  };
  return thread as EnvironmentThreadShell;
}

describe("partitionThreadList", () => {
  it("sorts activity inside the intersection of the environment and project filters", () => {
    const environmentId = EnvironmentId.make("env-a");
    const now = "2026-04-10T12:00:00.000Z";
    const group = { id: "maintenance", name: "Maintenance" };
    const edited = {
      ...shell("title-edited", null),
      group,
      createdAt: "2026-04-10T08:00:00.000Z",
      updatedAt: now,
    };
    const messaged = {
      ...shell("new-message", null),
      group,
      createdAt: "2026-04-10T09:00:00.000Z",
      latestUserMessageAt: "2026-04-10T10:00:00.000Z",
    };
    const finished = {
      ...shell("turn-finished", null),
      createdAt: "2026-04-10T07:00:00.000Z",
      latestUserMessageAt: "2026-04-10T08:00:00.000Z",
      latestRun: {
        runId: RunId.make("run-finished"),
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: "2026-04-10T08:00:00.000Z",
        startedAt: "2026-04-10T08:01:00.000Z",
        completedAt: "2026-04-10T11:00:00.000Z",
      },
    };
    const otherEnvironment = {
      ...shell("same-project-on-other-machine", null),
      environmentId: EnvironmentId.make("env-b"),
      createdAt: now,
    };
    const scratch = {
      ...shell("scratch", null),
      projectId: ProjectId.make("scratch-project"),
      createdAt: now,
    };
    const input = {
      threads: [edited, otherEnvironment, messaged, scratch, finished],
      now,
      scopedEnvironmentIds: new Set([environmentId]),
      sortActiveByLastAction: true,
    };
    const scoped = partitionThreadList({
      ...input,
      scopedProjectKeys: new Set(["env-a:project-a", "env-b:project-a"]),
    });
    expect(scoped.searchableThreads).toEqual([finished, messaged, edited]);
    expect(partitionThreadList(input).activeThreads).toEqual([scratch, finished, messaged, edited]);
  });

  it("orders snoozed threads by wake time, missing or invalid wakes first, ties in input order", () => {
    const partition = partitionThreadList({
      threads: [
        shell("late", "2026-04-12T09:00:00.000Z"),
        shell("tie-a", "2026-04-11T09:00:00.000Z"),
        shell("invalid", "not a date"),
        shell("early", "2026-04-10T13:00:00.000Z"),
        shell("tie-b", "2026-04-11T09:00:00.000Z"),
        shell("missing", null),
      ],
      now: "2026-04-10T12:00:00.000Z",
      overrideThread: (thread) => ({ section: "snoozed", thread }),
    });

    expect(partition.snoozedThreads.map((thread) => thread.id)).toEqual([
      "invalid",
      "missing",
      "early",
      "tie-a",
      "tie-b",
      "late",
    ]);
  });
});
