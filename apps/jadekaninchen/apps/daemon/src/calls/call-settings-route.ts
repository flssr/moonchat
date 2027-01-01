import type { ConfigStore } from "@jadekaninchen/core";
import { type CallConfig, MAX_CALLS_A_DAY } from "./call-policy.js";
import type { CallService } from "./call-service.js";

const QUIET_HOURS_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

function readPatch(body: Record<string, unknown>): Partial<CallConfig> {
  const patch: Partial<CallConfig> = {};
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (body.quietHours !== undefined) {
    const hours = String(body.quietHours).trim();
    if (!QUIET_HOURS_RE.test(hours)) throw new Error("Invalid quietHours");
    patch.quietHours = hours;
  }
  if (body.maxPerDay !== undefined) {
    const max = body.maxPerDay;
    if (!Number.isInteger(max) || (max as number) < 1) {
      throw new Error("Invalid maxPerDay");
    }
    patch.maxPerDay = Math.min(MAX_CALLS_A_DAY, max as number);
  }
  return patch;
}

/** Whether and when an agent may ring its owner, for the desktop's page about calls. */
export async function handleCallSettingsRoute(deps: {
  method: string;
  pathname: string;
  calls: CallService;
  store: ConfigStore;
  readBody: () => Promise<Record<string, unknown>>;
  json: (status: number, data: unknown) => void;
}): Promise<boolean> {
  const { method, pathname, calls, store, json } = deps;
  const match = /^\/api\/accounts\/([^/]+)\/calls(\/test)?$/.exec(pathname);
  if (!match) return false;
  const id = decodeURIComponent(match[1]);
  if (!store.getAccount(id)) {
    json(404, { error: "Account not found" });
    return true;
  }
  if (match[2]) {
    if (method !== "POST") return false;
    json(200, { result: await calls.test(id) });
    return true;
  }
  if (method === "GET") {
    json(200, calls.describe(id));
    return true;
  }
  if (method !== "PUT") return false;
  json(200, calls.configure(id, readPatch(await deps.readBody())));
  return true;
}
