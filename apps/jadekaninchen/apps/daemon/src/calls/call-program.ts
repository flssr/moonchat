import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { scheduleUnrefTimeout } from "@jadekaninchen/core";

/** What the local call program knows about calls to one agent. */
export interface CallSetup {
  ready: boolean;
  portrait: string;
}

export interface RingRequest {
  name: string;
  portrait: string;
  reason: string;
  /** Marked as a test; answering it connects to nothing. */
  test: boolean;
}

export type RingResult =
  | "answered"
  | "declined"
  | "missed"
  | "none-today"
  /** Not shown at all: the computer is locked, in full screen, asked for quiet or in a call. */
  | "locked"
  | "full-screen"
  | "do-not-disturb"
  | "in-call"
  | "failed";

const RESULTS: ReadonlySet<string> = new Set<RingResult>([
  "answered",
  "declined",
  "missed",
  "none-today",
  "locked",
  "full-screen",
  "do-not-disturb",
  "in-call",
]);

const KEYS_FOR: Record<string, string[]> = {
  openai: ["openai"],
  volcano: ["openai", "speech"],
  doubao: ["doubao"],
};
const QUERY_MS = 20_000;
/** Longer than it rings, so that only a program that hangs is stopped. */
const RING_MS = 60_000;

export interface Ring {
  /** Resolves true once the window rings, and false when it never does. */
  ringing: Promise<boolean>;
  result: Promise<RingResult>;
}

/** Starts the separate call program. It alone knows the keys. */
export class CallProgram {
  private readonly folder: string;

  constructor(
    readonly script: string,
    private readonly extra: readonly string[] = [],
  ) {
    this.folder = path.dirname(path.dirname(script));
  }

  get exists(): boolean {
    return fs.existsSync(this.script);
  }

  // Never detached: Windows PowerShell ends at once, without an error, when it is started that way.
  private start(agent: string, options: string[]): ChildProcess {
    return spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-STA",
        "-File",
        this.script,
        "-Agent",
        agent,
        ...options,
        ...this.extra,
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
    );
  }

  /** Changes whenever settings, keys or characters were saved. */
  stamp(): string {
    let names: string[];
    try {
      names = fs.readdirSync(this.folder);
    } catch {
      return "";
    }
    return names
      .filter((n) => n === "imported" || /^(settings|keys).*\.json$/.test(n))
      .map((n) => {
        const stat = fs.statSync(path.join(this.folder, n), {
          throwIfNoEntry: false,
        });
        return `${n} ${stat?.mtimeMs}`;
      })
      .join("\n");
  }

  async query(agent: string): Promise<CallSetup> {
    const child = this.start(agent, ["-Query"]);
    const parts: Buffer[] = [];
    child.stdout?.on("data", (data: Buffer) => parts.push(data));
    child.stdin?.on("error", () => {});
    child.stdin?.end();
    const code = await ended(child, QUERY_MS);
    if (code !== 0) throw new Error(`The call program ended with ${code}`);
    const found = JSON.parse(Buffer.concat(parts).toString("utf8")) as {
      settings: { speaker: string; character: string };
      characters: { id: string; portrait: string }[];
      keys: Record<string, { chosen: string }>;
    };
    const uses = KEYS_FOR[found.settings.speaker] ?? ["openai"];
    return {
      ready: uses.every((use) => Boolean(found.keys[use]?.chosen)),
      portrait:
        found.characters.find((c) => c.id === found.settings.character)
          ?.portrait ?? "",
    };
  }

  ring(agent: string, user: string, request: RingRequest): Ring {
    const child = this.start(agent, ["-User", user, "-Ring"]);
    let result: RingResult = "failed";
    let sayRinging: (yes: boolean) => void = () => {};
    const ringing = new Promise<boolean>((resolve) => {
      sayRinging = resolve;
    });
    if (child.stdout) {
      readline.createInterface({ input: child.stdout }).on("line", (line) => {
        const word = line.trim();
        if (word === "ringing") sayRinging(true);
        else if (RESULTS.has(word)) result = word as RingResult;
      });
    }
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(request), "utf8");
    return {
      ringing,
      result: ended(child, RING_MS)
        .catch(() => -1)
        .then(() => {
          sayRinging(false);
          return result;
        }),
    };
  }
}

function ended(child: ChildProcess, ms: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const cancelKill = scheduleUnrefTimeout(ms, () => child.kill());
    child.once("error", (error) => {
      cancelKill();
      reject(error);
    });
    // Unlike "exit", "close" comes after the last output.
    child.once("close", (code) => {
      cancelKill();
      resolve(code ?? -1);
    });
  });
}
