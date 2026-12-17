import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type EnvironmentId,
  GitRefName,
  MessageId,
  ProjectId,
} from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./rpc/atomRegistry";

const PREFIX = "t3code:offline-messages:v1:";
const Failure = Schema.Literals(["thread-changed", "send-rejected"]);
const Entry = Schema.Struct({
  thread: ScopedThreadRef,
  id: MessageId,
  prompt: Schema.String,
  text: Schema.String,
  modelSelection: ModelSelection,
  projectId: ProjectId,
  branch: Schema.NullOr(GitRefName),
  worktreePath: Schema.NullOr(Schema.String),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  failure: Schema.optionalKey(Failure),
});
export type OfflineMessage = typeof Entry.Type;
export type OfflineMessageDelivery = "sent" | "wait" | "retry" | typeof Failure.Type;
const Entries = Schema.fromJsonString(Schema.Array(Entry));
const decode = Schema.decodeUnknownSync(Entries);
const encode = Schema.encodeSync(Entries);
const EMPTY: ReadonlyArray<OfflineMessage> = [];

const storageKey = (thread: ScopedThreadRef) => PREFIX + scopedThreadKey(thread);

export function canUseOfflineMessageOutbox(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
}

export function createOfflineMessageOutbox(options: {
  readonly storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem" | "length" | "key">;
  readonly underLock: <A>(key: string, turn: () => Promise<A> | A) => Promise<A>;
  readonly publish: (key: string, entries: ReadonlyArray<OfflineMessage>) => void;
}) {
  function read(key: string) {
    const raw = options.storage().getItem(key);
    if (raw === null) return EMPTY;
    const entries = decode(raw);
    if (entries.some((entry) => storageKey(entry.thread) !== key)) {
      throw new Error("Offline message is stored under a different thread.");
    }
    return entries;
  }

  function write(key: string, entries: ReadonlyArray<OfflineMessage>) {
    const storage = options.storage();
    if (entries.length === 0) storage.removeItem(key);
    else storage.setItem(key, encode(entries));
    options.publish(key, entries);
  }

  function sync(key: string) {
    if (!key.startsWith(PREFIX)) return;
    try {
      options.publish(key, read(key));
    } catch {
      // Keep the stored record for recovery if this client cannot decode it.
    }
  }

  function storedKeys() {
    const storage = options.storage();
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    return keys;
  }

  return {
    sync,
    syncAll: () => storedKeys().forEach(sync),
    enqueue: (entry: Omit<OfflineMessage, "failure">) => {
      const key = storageKey(entry.thread);
      return options.underLock(key, () => {
        const entries = read(key);
        if (!entries.some(({ id }) => id === entry.id)) write(key, [...entries, entry]);
      });
    },
    discard: (thread: ScopedThreadRef, id: MessageId) => {
      const key = storageKey(thread);
      return options.underLock(key, () => {
        const entries = read(key);
        if (!entries.some((entry) => entry.id === id)) return false;
        write(
          key,
          entries.filter((entry) => entry.id !== id),
        );
        return true;
      });
    },
    clearEnvironment: (environmentId: EnvironmentId) =>
      Promise.all(
        storedKeys()
          .filter(
            (key) =>
              parseScopedThreadKey(key.slice(PREFIX.length))?.environmentId === environmentId,
          )
          .map((key) => options.underLock(key, () => write(key, EMPTY))),
      ),
    // Lock across the RPC so two tabs cannot race a send with discard or each other.
    deliverHead: (
      key: string,
      deliver: (entry: OfflineMessage) => Promise<OfflineMessageDelivery>,
    ) =>
      options.underLock(key, async () => {
        const [entry, ...rest] = read(key);
        if (!entry || entry.failure) {
          // This tab may take the lock before the other tab's storage event arrives.
          sync(key);
          return "wait";
        }
        const result = await deliver(entry);
        if (result === "sent") write(key, rest);
        else if (result === "thread-changed" || result === "send-rejected") {
          write(key, [{ ...entry, failure: result }, ...rest]);
        }
        return result;
      }),
  };
}

export const offlineMessagesAtom = Atom.make<ReadonlyMap<string, ReadonlyArray<OfflineMessage>>>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("web:offline-messages"));

export const threadOfflineMessagesAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => get(offlineMessagesAtom).get(PREFIX + threadKey) ?? EMPTY),
);

export const offlineMessageOutbox = createOfflineMessageOutbox({
  storage: () => localStorage,
  underLock: (key, turn) => navigator.locks.request(key, turn),
  publish: (key, entries) =>
    appAtomRegistry.update(offlineMessagesAtom, (current) => {
      if (entries.length === 0 && !current.has(key)) return current;
      const next = new Map(current);
      if (entries.length === 0) next.delete(key);
      else next.set(key, entries);
      return next;
    }),
});

export function startOfflineMessageStorage() {
  if (!canUseOfflineMessageOutbox()) return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea !== localStorage) return;
    if (event.key === null) {
      appAtomRegistry.set(offlineMessagesAtom, new Map());
    } else {
      offlineMessageOutbox.sync(event.key);
    }
  };
  window.addEventListener("storage", onStorage);
  try {
    offlineMessageOutbox.syncAll();
  } catch {
    // A disabled storage area leaves the draft intact when the user tries to queue.
  }
  return () => window.removeEventListener("storage", onStorage);
}
