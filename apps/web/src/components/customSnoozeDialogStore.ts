import { create } from "zustand";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export type SnoozeChoice = { readonly snoozedUntil: string };
type Request = {
  readonly id: number;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly resolve: (choice: SnoozeChoice | null) => void;
};

export const useCustomSnoozeRequest = create<{ request: Request | null }>(() => ({
  request: null,
}));

let nextRequestId = 0;

export function requestCustomSnooze(
  environmentIds: ReadonlyArray<EnvironmentId>,
): Promise<SnoozeChoice | null> {
  useCustomSnoozeRequest.getState().request?.resolve(null);
  return new Promise((resolve) =>
    useCustomSnoozeRequest.setState({ request: { id: ++nextRequestId, environmentIds, resolve } }),
  );
}

export function finishCustomSnooze(choice: SnoozeChoice | null, requestId?: number) {
  const request = useCustomSnoozeRequest.getState().request;
  if (!request || (requestId !== undefined && request.id !== requestId)) return;
  useCustomSnoozeRequest.setState({ request: null });
  request.resolve(choice);
}
