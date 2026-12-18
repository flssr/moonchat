export type AccountDetailSection =
  "conversations" | "memory" | "personas" | "proactive" | "cost" | "mood";

export const queryKeys = {
  status: ["status"] as const,
  presets: ["presets"] as const,
  config: ["config"] as const,
  personas: {
    samples: ["personas", "samples"] as const,
  },
  desktop: {
    meta: ["desktop", "meta"] as const,
  },
  logs: (accountFilter: string) => ["logs", { accountFilter }] as const,
  accounts: {
    all: (id: string) => ["accounts", id] as const,
    detail: (id: string, section: AccountDetailSection) =>
      ["accounts", id, section] as const,
    memoryFiles: (id: string, convKey: string) =>
      ["accounts", id, "memoryFiles", convKey] as const,
  },
} as const;
