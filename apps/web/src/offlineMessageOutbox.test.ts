import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
} from "@t3tools/contracts/providerPolicy";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createOfflineMessageOutbox,
  type OfflineMessage,
  type OfflineMessageDelivery,
} from "./offlineMessageOutbox";

const environment = EnvironmentId.make("computer");
const thread = scopeThreadRef(environment, ThreadId.make("thread"));
const entry = (id: string, target = thread): OfflineMessage => ({
  thread: target,
  id: MessageId.make(id),
  prompt: id,
  text: id,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  projectId: ProjectId.make("project"),
  branch: null,
  worktreePath: null,
  runtimeMode: DEFAULT_RUNTIME_MODE,
  interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
});

function testStorage() {
  const values = new Map<string, string>();
  const locks = new Map<string, Promise<void>>();
  return () => {
    const published = new Map<string, ReadonlyArray<OfflineMessage>>();
    const outbox = createOfflineMessageOutbox({
      storage: () => ({
        get length() {
          return values.size;
        },
        key: (index) => Array.from(values.keys())[index] ?? null,
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => void values.set(key, value),
        removeItem: (key) => void values.delete(key),
      }),
      underLock: (key, turn) => {
        const result = (locks.get(key) ?? Promise.resolve()).then(turn);
        locks.set(
          key,
          result.then(
            () => {},
            () => {},
          ),
        );
        return result;
      },
      publish: (key, entries) => void published.set(key, entries),
    });
    const firstKey = () => {
      const key = [...published.keys()][0];
      if (key === undefined) throw new Error("No messages were loaded.");
      return key;
    };
    return { outbox, published, firstKey };
  };
}

describe("offline message outbox", () => {
  it("restores saved messages after reload and retries the same head before sending the next", async () => {
    const open = testStorage();
    const writer = open();
    await Promise.all([writer.outbox.enqueue(entry("one")), writer.outbox.enqueue(entry("two"))]);
    const reader = open();
    reader.outbox.syncAll();
    const key = reader.firstKey();
    const deliver = vi
      .fn<(message: OfflineMessage) => Promise<OfflineMessageDelivery>>(async () => "sent")
      .mockResolvedValueOnce("retry");

    expect(await reader.outbox.deliverHead(key, deliver)).toBe("retry");
    expect(await reader.outbox.deliverHead(key, deliver)).toBe("sent");
    expect(await reader.outbox.deliverHead(key, deliver)).toBe("sent");
    expect(deliver.mock.calls.map(([message]) => message.id)).toEqual(["one", "one", "two"]);

    const reopened = open();
    reopened.outbox.syncAll();
    expect(reopened.published.size).toBe(0);
  });

  it("keeps a rejection visible after reload and blocks later messages until discard", async () => {
    const open = testStorage();
    const writer = open();
    await writer.outbox.enqueue(entry("one"));
    await writer.outbox.enqueue(entry("two"));
    await writer.outbox.deliverHead(writer.firstKey(), async () => "thread-changed");

    const reader = open();
    reader.outbox.syncAll();
    const key = reader.firstKey();
    expect(reader.published.get(key)).toEqual([
      { ...entry("one"), failure: "thread-changed" },
      entry("two"),
    ]);
    const deliver = vi.fn(async (_entry: OfflineMessage) => "sent" as const);
    expect(await reader.outbox.deliverHead(key, deliver)).toBe("wait");
    expect(deliver).not.toHaveBeenCalled();
    expect(await reader.outbox.discard(thread, MessageId.make("one"))).toBe(true);
    await reader.outbox.deliverHead(key, deliver);
    expect(deliver.mock.calls).toEqual([[entry("two")]]);
  });

  it("serializes two tabs and refreshes the losing tab even before its storage event", async () => {
    const open = testStorage();
    const firstTab = open();
    const secondTab = open();
    await firstTab.outbox.enqueue(entry("one"));
    const key = firstTab.firstKey();
    secondTab.outbox.syncAll();

    const started = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<"sent">();
    const deliver = vi.fn(() => {
      started.resolve();
      return receipt.promise;
    });
    const sending = firstTab.outbox.deliverHead(key, deliver);
    await started.promise;
    const duplicate = secondTab.outbox.deliverHead(key, deliver);
    const discard = secondTab.outbox.discard(thread, MessageId.make("one"));
    receipt.resolve("sent");

    expect(await sending).toBe("sent");
    expect(await duplicate).toBe("wait");
    expect(await discard).toBe(false);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(secondTab.published.get(key)).toEqual([]);
  });

  it("removes only the forgotten environment's unsent messages", async () => {
    const open = testStorage();
    const writer = open();
    const other = entry(
      "other",
      scopeThreadRef(EnvironmentId.make("another-computer"), thread.threadId),
    );
    await writer.outbox.enqueue(entry("one"));
    await writer.outbox.enqueue(other);
    await writer.outbox.clearEnvironment(environment);

    const reader = open();
    reader.outbox.syncAll();
    expect([...reader.published.values()]).toEqual([[other]]);
  });
});
