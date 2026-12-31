import type {
  HarnessBrand,
  HarnessErrorCategory,
  HarnessErrorCode,
  HarnessHumanError,
} from "@jadekaninchen/core";
import {
  defaultHarnessRegistry,
  type HarnessRegistry,
} from "@jadekaninchen/runtime-acp";

export type ErrorCategory = HarnessErrorCategory;
export type ErrorCode = HarnessErrorCode;
export type HumanizedError = HarnessHumanError;

export interface HumanizeErrorOptions {
  brand?: HarnessBrand;
  registry?: HarnessRegistry;
}

/**
 * Translates raw transport / HTTP / harness errors into actionable structured hints.
 * Delegates brand-specific errors to the corresponding HarnessBrandAdapter when a brand
 * context is supplied, while keeping MondChat platform errors distinct.
 */
export function humanizeError(
  rawMessage: string | null | undefined,
  options: HumanizeErrorOptions = {},
): HarnessHumanError | null {
  if (!rawMessage || !rawMessage.trim()) return null;
  const raw = rawMessage.trim();
  const lower = raw.toLowerCase();

  // Distinguish MondChat platform 429 backoff from LLM provider rate limits.
  const isPlatformRateLimit =
    (lower.includes("http 429") ||
      lower.includes("rate_limited") ||
      lower.includes("backing off") ||
      lower.includes("outbound rate limit")) &&
    !lower.includes("provider.");

  if (isPlatformRateLimit) {
    return {
      category: "rate_limit",
      code: "rate_limit",
      title: "Platform send rate limit reached (HTTP 429)",
      suggestion:
        "Automatic backoff is active per Retry-After; no manual resend needed. If this happens often, reduce concurrent active conversations or slow down replies.",
      raw,
    };
  }

  if (options.brand) {
    const registry = options.registry ?? defaultHarnessRegistry;
    const classified = registry.classifyError(options.brand, raw);
    if (classified) return classified;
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
    lower.includes("codex app-server") ||
    lower.includes("spawn") ||
    lower.includes("enoent") ||
    lower.includes("session/prompt") ||
    lower.includes("session/new") ||
    lower.includes("turn/start")
  ) {
    const isTimeout = lower.includes("timeout");
    const isMissing = lower.includes("enoent");
    return {
      category: "harness",
      code: isTimeout
        ? "harness_turn_timeout"
        : isMissing
          ? "harness_not_installed"
          : "harness_failed",
      ...(options.brand ? { brand: options.brand } : {}),
      title: isTimeout
        ? "AI harness timed out (process tree terminated, not retried)"
        : isMissing
          ? "AI harness executable not found"
          : "AI harness failed to start or run",
      suggestion: isTimeout
        ? "The harness produced no output before the idle timeout or exceeded the turn limit. Check credentials, network connectivity, or switch to a faster model."
        : "Open Harnesses settings to probe installation status, configure a command path override, or sign in to the selected harness.",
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
    ...(options.brand ? { brand: options.brand } : {}),
    title: "Runtime error",
    suggestion: "Inspect the recent logs below for the underlying error.",
    raw,
  };
}
