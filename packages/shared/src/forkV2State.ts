// Keep the fork's V2 server on the same T3 home as V1 without sharing mutable identity files.
export const forkV2State = {
  port: 3774,
  settings: "settings-v2.json",
  keybindings: "keybindings-v2.json",
  environmentId: "environment-id-v2",
  runtimeRecord: "server-runtime-v2.json",
  ownerLock: "server-owner-v2.sqlite",
  secrets: "secrets-v2",
  managedRuntime: "runtime-v2",
  sshLaunch: "ssh-launch-v2",
} as const;

export const forkDesktopId = "com.tonyxiao.txcode.v2";
export const isForkDesktopVersion = (version: string) => /-txcode\.\d{8}\.\d+$/.test(version);
