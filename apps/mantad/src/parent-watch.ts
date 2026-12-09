/**
 * When the desktop app starts the daemon it sets MANTA_PARENT_PID. If the app dies without saying goodbye (a crash, a
 * kill, a signal it does not handle), the daemon must not stay behind holding the port and the editors: it stops when
 * that process is gone.
 */

/** Whether a process with this id exists (signal 0 only checks; EPERM means it exists but is not ours). */
export function processAlive(pid: number, kill: (pid: number, signal: 0) => unknown = process.kill): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Calls `onGone` once, when `pid` no longer exists; returns a function that stops watching. */
export function watchParent(pid: number, onGone: () => void, everyMs = 2000, alive: (pid: number) => boolean = processAlive): () => void {
  const timer = setInterval(() => {
    if (alive(pid)) return;
    clearInterval(timer);
    onGone();
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** The pid in MANTA_PARENT_PID, if it is a sensible one (a positive integer that is not this process). */
export function parentPidFrom(value: string | undefined): number | undefined {
  if (!value || !/^\d{1,10}$/.test(value)) return undefined;
  const pid = Number(value);
  return pid > 1 && pid !== process.pid ? pid : undefined;
}
