export type ErrorCategory =
  "connection" | "auth" | "rate_limit" | "acp" | "unknown";
export type ErrorCode =
  | "rate_limit"
  | "acp_timeout"
  | "acp_failed"
  | "auth"
  | "llm_auth"
  | "connection"
  | "unknown";

export interface HumanizedError {
  category: ErrorCategory;
  code: ErrorCode;
  title: string;
  suggestion: string;
  raw: string;
}

/**
 * Translates raw transport / HTTP / ACP errors into clear, actionable English hints
 * and structured error codes, separating connection, auth, 429 rate-limit, and ACP failures.
 */
export function humanizeError(
  rawMessage: string | null | undefined,
): HumanizedError | null {
  if (!rawMessage || !rawMessage.trim()) return null;
  const raw = rawMessage.trim();
  const lower = raw.toLowerCase();

  // The model provider's 401/403 must not be blamed on the MondChat account_key.
  if (/^direct-llm http 40[13]\b/.test(lower)) {
    return {
      category: "auth",
      code: "llm_auth",
      title: "The model provider rejected the LLM API key",
      suggestion:
        "Enter a valid LLM API key for this account or its preset, then restart the account.",
      raw,
    };
  }

  if (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit")
  ) {
    return {
      category: "rate_limit",
      code: "rate_limit",
      title: "Platform send rate limit reached (HTTP 429)",
      suggestion:
        "Automatic backoff is active per Retry-After; no manual resend needed. If this happens often, reduce concurrent active conversations or slow down replies.",
      raw,
    };
  }

  if (
    lower.includes("acp") ||
    lower.includes("spawn") ||
    lower.includes("enoent") ||
    lower.includes("session/prompt") ||
    lower.includes("session/new")
  ) {
    const isTimeout = lower.includes("timeout");
    return {
      category: "acp",
      code: isTimeout ? "acp_timeout" : "acp_failed",
      title: isTimeout
        ? "ACP agent timed out (process tree terminated, not retried)"
        : "ACP agent failed to start or run",
      suggestion: isTimeout
        ? "The agent produced no output for 45s or exceeded the 180s turn limit. Check API keys, network connectivity, or switch to a faster model."
        : "Verify that the preset command (e.g. opencode or gemini) is on PATH and required API key environment variables are configured.",
      raw,
    };
  }

  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("account_frozen") ||
    lower.includes("unauthenticated") ||
    lower.includes("account_key") ||
    lower.includes("credentials")
  ) {
    return {
      category: "auth",
      code: "auth",
      title: "MondChat authentication failed or account restricted",
      suggestion:
        "Verify that account_key is valid and not expired, and confirm the Agent account has not been frozen or deleted.",
      raw,
    };
  }

  if (
    lower.includes("econnrefused") ||
    lower.includes("enotfound") ||
    lower.includes("fetch failed") ||
    lower.includes("dispatch ws") ||
    lower.includes("socket") ||
    lower.includes("network") ||
    lower.includes("heartbeat") ||
    lower.includes("ready")
  ) {
    return {
      category: "connection",
      code: "connection",
      title: "Cannot connect to MondChat server",
      suggestion:
        "Check network connectivity and verify the account API Base URL is reachable; the daemon reconnects automatically with exponential backoff.",
      raw,
    };
  }

  return {
    category: "unknown",
    code: "unknown",
    title: "Runtime error",
    suggestion: "Inspect the recent logs below for the underlying error.",
    raw,
  };
}
