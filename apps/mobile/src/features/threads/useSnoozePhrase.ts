import { useAtomValue } from "@effect/atom-react";
import { snoozePhraseFailureMessage } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";

export function useSnoozePhrase(props: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly onClose: () => void;
  readonly onSnooze: (snoozedUntil: string) => void;
}) {
  const m = useMessages();
  const connectedEnvironmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Abort the phrase request on sheet unmount.
  useEffect(() => () => request.current?.abort(), []);

  const close = () => {
    request.current?.abort();
    props.onClose();
  };
  const submit = async () => {
    if (request.current || !text.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError(null);
    const result = await serverEnvironment
      .submitSnoozePhrase(appAtomRegistry, {
        environmentIds: props.environmentIds,
        connectedEnvironmentIds,
        text,
        signal: controller.signal,
      })
      .finally(() => {
        request.current = null;
        if (!controller.signal.aborted) setPending(false);
      });
    if (controller.signal.aborted) return;
    if (result.kind === "resolved") {
      props.onSnooze(result.snoozedUntil);
      props.onClose();
    } else {
      setError(snoozePhraseFailureMessage(result.kind, m));
    }
  };
  return {
    text,
    setText: (value: string) => {
      setText(value);
      setError(null);
    },
    error,
    setError,
    pending,
    connected: props.environmentIds.some((id) => connectedEnvironmentIds.includes(id)),
    close,
    submit,
  };
}
