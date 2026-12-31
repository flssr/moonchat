import type {
  BuiltinHarnessBrand,
  HarnessBrand,
  HarnessBrandMeta,
  HarnessProfileConfig,
} from "../types.js";

export const BUILTIN_HARNESS_BRANDS: readonly BuiltinHarnessBrand[] = [
  "opencode",
  "dsh",
  "codex",
  "claude",
  "antigravity",
] as const;

export const ALL_HARNESS_BRANDS: readonly HarnessBrand[] = [
  ...BUILTIN_HARNESS_BRANDS,
  "custom",
] as const;

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;

export function isBuiltinHarnessBrand(
  value: unknown,
): value is BuiltinHarnessBrand {
  return (
    typeof value === "string" &&
    (BUILTIN_HARNESS_BRANDS as readonly string[]).includes(value)
  );
}

export function isHarnessBrand(value: unknown): value is HarnessBrand {
  return (
    typeof value === "string" &&
    (ALL_HARNESS_BRANDS as readonly string[]).includes(value)
  );
}

export const HARNESS_BRAND_META: Readonly<
  Record<HarnessBrand, HarnessBrandMeta>
> = {
  opencode: {
    brand: "opencode",
    displayName: "OpenCode",
    description:
      "Open-source multi-provider harness supporting DeepSeek, OpenAI, Anthropic, Gemini, and Ollama.",
    transport: "acp",
    defaultCommand: "opencode",
    defaultArgs: ["acp"],
    defaultPassEnv: [
      "OPENCODE_API_KEY",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GEMINI_API_KEY",
      "DEEPSEEK_API_KEY",
      "OPENROUTER_API_KEY",
      "OLLAMA_HOST",
    ],
    modelPlaceholder: "openai/gpt-5",
    minVersion: "1.18.31",
    installCommand: "npm install -g opencode-ai",
    loginCommand: "opencode auth login",
    docsUrl: "https://opencode.ai/docs",
    capabilities: {
      modelDiscovery: "hybrid",
      supportsEffort: true,
      effortLevels: ["default", "low", "medium", "high"],
      supportsProfile: false,
      supportsCustomCwd: true,
      authModes: ["api_key", "cli_login"],
    },
  },
  dsh: {
    brand: "dsh",
    displayName: "DeepSeek Harness",
    description:
      "Official DeepSeek Agent Harness with built-in ACP profile and model routing.",
    transport: "acp",
    defaultCommand: "dsh",
    defaultArgs: ["--profile", "acp"],
    defaultPassEnv: ["DEEPSEEK_API_KEY", "DSH_HOME"],
    modelPlaceholder: "deepseek-official/deepseek-chat",
    minVersion: "0.2.0",
    loginCommand: "dsh web",
    docsUrl: "https://platform.deepseek.com",
    capabilities: {
      modelDiscovery: "session",
      supportsEffort: true,
      effortLevels: ["default", "low", "medium", "high"],
      supportsProfile: true,
      supportsCustomCwd: true,
      authModes: ["cli_login", "api_key", "local_config"],
    },
  },
  codex: {
    brand: "codex",
    displayName: "Codex",
    description:
      "OpenAI Codex via native `codex app-server` JSON-RPC (no third-party adapter required).",
    transport: "codex-app-server",
    defaultCommand: "codex",
    defaultArgs: ["app-server"],
    defaultPassEnv: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"],
    modelPlaceholder: "gpt-5.3-codex",
    installCommand: "npm install -g @openai/codex",
    loginCommand: "codex login",
    docsUrl: "https://developers.openai.com/codex/cli",
    capabilities: {
      modelDiscovery: "session",
      supportsEffort: true,
      effortLevels: ["low", "medium", "high", "xhigh"],
      supportsProfile: false,
      supportsCustomCwd: true,
      authModes: ["cli_login", "api_key"],
    },
  },
  claude: {
    brand: "claude",
    displayName: "Claude Agent",
    description:
      "Runs the locally installed Claude Code CLI in stream-json mode (no third-party adapter required).",
    transport: "claude-stream-json",
    defaultCommand: "claude",
    defaultArgs: ["-p"],
    defaultPassEnv: [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
    ],
    modelPlaceholder: "sonnet",
    minVersion: "2.1.200",
    installCommand: "npm install -g @anthropic-ai/claude-code",
    loginCommand: "claude auth login --console",
    docsUrl: "https://code.claude.com/docs/en/authentication",
    capabilities: {
      modelDiscovery: "session",
      supportsEffort: true,
      effortLevels: ["low", "medium", "high", "xhigh", "max"],
      supportsProfile: false,
      supportsCustomCwd: true,
      authModes: ["api_key", "cli_login"],
    },
  },
  antigravity: {
    brand: "antigravity",
    displayName: "Antigravity",
    description:
      "Google Antigravity agent via `agy acp` (sign in with `agy login`).",
    transport: "acp",
    defaultCommand: "agy",
    defaultArgs: ["acp"],
    defaultPassEnv: [],
    modelPlaceholder: "gemini-2.5-pro",
    minVersion: "1.5.15",
    loginCommand: "agy login",
    docsUrl: "https://antigravity.google",
    capabilities: {
      modelDiscovery: "session",
      supportsEffort: true,
      effortLevels: [
        "none",
        "minimal",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ],
      supportsProfile: false,
      supportsCustomCwd: true,
      authModes: ["cli_login"],
    },
  },
  custom: {
    brand: "custom",
    displayName: "Custom ACP",
    description:
      "Generic ACP-compatible CLI agent configured with an explicit command and arguments.",
    transport: "acp",
    defaultCommand: "",
    defaultArgs: [],
    defaultPassEnv: [],
    modelPlaceholder: "provider/model-id",
    capabilities: {
      modelDiscovery: "session",
      supportsEffort: false,
      supportsProfile: false,
      supportsCustomCwd: true,
      authModes: ["api_key", "local_config"],
    },
  },
};

export const HARNESS_BRAND_META_LIST: readonly HarnessBrandMeta[] =
  ALL_HARNESS_BRANDS.map((brand) => HARNESS_BRAND_META[brand]);

export function getHarnessBrandMeta(brand: HarnessBrand): HarnessBrandMeta {
  return HARNESS_BRAND_META[brand];
}

export function buildDefaultHarnessProfile(
  brand: BuiltinHarnessBrand,
): HarnessProfileConfig {
  const meta = HARNESS_BRAND_META[brand];
  return {
    id: brand,
    brand,
    builtin: true,
    name: meta.displayName,
    description: meta.description,
    command: meta.defaultCommand,
    args: [...meta.defaultArgs],
    ...(brand === "dsh" ? { brandOptions: { profile: "acp" } } : {}),
    env: {},
    passEnv: [...meta.defaultPassEnv],
    idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    totalTimeoutMs: DEFAULT_TOTAL_TIMEOUT_MS,
    allowInBandFallback: false,
  };
}

export const DEFAULT_HARNESS_PROFILES: readonly HarnessProfileConfig[] =
  BUILTIN_HARNESS_BRANDS.map((brand) => buildDefaultHarnessProfile(brand));

export function resolveEffectiveCommand(profile: HarnessProfileConfig): string {
  const override = profile.commandOverride?.trim();
  if (override) return override;
  const explicit = profile.command?.trim();
  if (explicit) return explicit;
  return HARNESS_BRAND_META[profile.brand].defaultCommand;
}

export function resolveEffectiveArgs(profile: HarnessProfileConfig): string[] {
  if (Array.isArray(profile.argsOverride)) {
    return profile.argsOverride.map(String);
  }
  if (profile.brand === "dsh") {
    const dshProfile =
      typeof profile.brandOptions?.profile === "string" &&
      profile.brandOptions.profile.trim()
        ? profile.brandOptions.profile.trim()
        : "acp";
    if (Array.isArray(profile.args) && profile.args.length > 0) {
      return [...profile.args];
    }
    return ["--profile", dshProfile];
  }
  if (Array.isArray(profile.args)) {
    return [...profile.args];
  }
  return [...HARNESS_BRAND_META[profile.brand].defaultArgs];
}
