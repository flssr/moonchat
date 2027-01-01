/** The CLI keeps retrying these for minutes; early attempts may still refresh a token. */
const PERMANENT_API_ERRORS = new Set([
  "authentication_failed",
  "billing_error",
]);

/** Collects API errors from the message stream and tells when a turn has failed. */
export class ClaudeErrorTracker {
  last = "";

  track(message: Record<string, unknown>): Error | null {
    if (message.type === "system" && message.subtype === "api_retry") {
      const error = String(message.error ?? "");
      this.last = `${error} ${message.error_status ?? ""}`.trim();
      return PERMANENT_API_ERRORS.has(error) && Number(message.attempt) >= 3
        ? new Error(`Claude turn failed: ${this.last}`)
        : null;
    }
    // Failed API calls arrive as a synthetic assistant message plus an error result.
    if (message.type === "assistant" && message.error) {
      this.last = String(message.error);
      return null;
    }
    if (message.type === "result" && message.is_error) {
      const detail = String(message.result || message.subtype);
      return new Error(
        `Claude turn failed: ${detail}${this.last ? ` (${this.last})` : ""}`,
      );
    }
    return null;
  }
}
