/**
 * Sequential batch start/stop runner for the account rail. No DOM, no React:
 * each account is awaited in order, a single failure never aborts the batch,
 * and every completed step reports progress so the bar can show `2/5`.
 */

export type BatchAction = "start" | "stop";

export interface BatchTarget {
  id: string;
  label: string;
}

export interface BatchFailure extends BatchTarget {
  error: string;
}

export interface BatchProgress {
  action: BatchAction;
  done: number;
  total: number;
  failures: BatchFailure[];
}

export function batchErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs `run` once per target, in input order. A thrown target is recorded as a
 * failure and the next target still runs. Progress fires after each target with
 * an immutable failures snapshot, ending with the final summary.
 */
export async function runBatch(
  action: BatchAction,
  targets: readonly BatchTarget[],
  run: (target: BatchTarget, action: BatchAction) => Promise<void>,
  onProgress?: (progress: BatchProgress) => void,
): Promise<BatchProgress> {
  const failures: BatchFailure[] = [];
  const total = targets.length;
  let done = 0;

  for (const target of targets) {
    try {
      await run(target, action);
    } catch (error) {
      failures.push({ ...target, error: batchErrorMessage(error) });
    }
    done += 1;
    onProgress?.({ action, done, total, failures: [...failures] });
  }

  return { action, done, total, failures };
}
