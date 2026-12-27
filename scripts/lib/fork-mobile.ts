export const forkVariants = {
  development: {
    appName: "TX Code V2 Dev",
    scheme: "txcode-v2-dev",
    id: "com.tonyxiao.txcode.v2.dev",
  },
  preview: {
    appName: "TX Code V2 Preview",
    scheme: "txcode-v2-preview",
    id: "com.tonyxiao.txcode.v2.preview",
  },
  production: { appName: "TX Code V2", scheme: "txlforge-t3", id: "com.tonyxiao.txcode.v2" },
} as const;
