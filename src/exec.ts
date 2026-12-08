import { execFile } from 'node:child_process';

/**
 * Bound for one host control-plane subprocess (docker create/start/rm/inspect/volume,
 * losetup, truncate): a hung dockerd or sudo call must not stall the window tick, the
 * home chain, or boot reconcile. Aligned with READY_TIMEOUT_MS in src/host/runner.ts.
 */
export const CONTROL_PLANE_TIMEOUT_MS = 30_000;

/** Exit code a timed-out child resolves with: non-zero, and distinct from spawn failure (127). */
export const TIMEOUT_EXIT_CODE = 124;

export interface ExecOpts {
  /** Kill the child with SIGKILL after this many ms and resolve with TIMEOUT_EXIT_CODE. */
  timeoutMs?: number;
}

export type Exec = (
  args: string[],
  env: Record<string, string>,
  opts?: ExecOpts,
) => Promise<{ code: number; stdout: string; stderr: string }>;

/**
 * Run `bin` with the given argv. Never throws on a non-zero exit; the code is
 * returned. A spawn failure (binary missing) comes back as code 127. With
 * `opts.timeoutMs` the child is killed with SIGKILL when the bound expires and
 * the call resolves with TIMEOUT_EXIT_CODE and a timeout note on stderr, so
 * existing callers that already recover from a non-zero code recover from a
 * wedged child too. Without a bound the child runs until it exits.
 */
export function execFileExec(bin: string): Exec {
  return (args, env, opts) =>
    new Promise((resolve) => {
      const timeoutMs = opts?.timeoutMs;
      const bounded = typeof timeoutMs === 'number' && timeoutMs > 0;
      execFile(
        bin,
        args,
        {
          env: { ...process.env, ...env },
          maxBuffer: 64 * 1024 * 1024,
          ...(bounded ? { timeout: timeoutMs, killSignal: 'SIGKILL' as const } : {}),
        },
        (err, stdout, stderr) => {
          if (!err) return resolve({ code: 0, stdout, stderr });
          if ((err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
            return resolve({
              code: TIMEOUT_EXIT_CODE,
              stdout,
              stderr: `timed out after ${timeoutMs}ms${stderr ? `: ${stderr}` : ''}`,
            });
          }
          const code = typeof err.code === 'number' ? err.code : 127;
          resolve({ code, stdout, stderr: stderr || err.message });
        },
      );
    });
}
