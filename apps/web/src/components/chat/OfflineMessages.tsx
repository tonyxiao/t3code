import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  type OfflineMessage,
  offlineMessageOutbox,
  threadOfflineMessagesAtom,
} from "../../offlineMessageOutbox";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

function OfflineMessageRow({
  entry,
  waiting,
}: {
  readonly entry: OfflineMessage;
  readonly waiting: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () =>
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Could not copy the queued message` }),
      ),
  });
  const status =
    entry.failure === "thread-changed"
      ? gt`The thread changed. Copy the message to send it yourself.`
      : entry.failure === "send-rejected"
        ? gt`The server did not accept this message. You can copy it and send it again.`
        : waiting;
  const discard = async () => {
    try {
      const removed = await offlineMessageOutbox.discard(entry.thread, entry.id);
      if (!removed)
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: gt`This message is no longer in the offline queue`,
          }),
        );
    } catch {
      toastManager.add(
        stackedThreadToast({ type: "error", title: gt`Could not discard the queued message` }),
      );
    }
  };
  return (
    <li className="flex items-center gap-2 rounded-lg border bg-background p-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">{entry.prompt}</p>
        <p className={entry.failure ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {status}
        </p>
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={() => copyToClipboard(entry.prompt)}>
        {isCopied ? gt`Copied` : gt`Copy`}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => void discard()}>
        {gt`Discard`}
      </Button>
    </li>
  );
}

export function OfflineMessages({
  thread,
  disconnected,
}: {
  readonly thread: ScopedThreadRef;
  readonly disconnected: boolean;
}) {
  const gt = useGT();
  const entries = useAtomValue(threadOfflineMessagesAtom(scopedThreadKey(thread)));
  if (entries.length === 0) return null;

  const waiting = entries[0]?.failure
    ? gt`Waiting for the previous message to be removed`
    : disconnected
      ? gt`Waiting for the connection`
      : gt`Waiting to send`;
  return (
    <ul aria-label={gt`Offline messages`} className="mb-2 max-h-40 space-y-1 overflow-y-auto">
      {entries.map((entry) => (
        <OfflineMessageRow key={entry.id} entry={entry} waiting={waiting} />
      ))}
    </ul>
  );
}
