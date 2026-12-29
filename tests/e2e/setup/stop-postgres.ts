import { spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type EmbeddedPostgres from "embedded-postgres";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const PG_CTL = path.join(ROOT, "node_modules", "@embedded-postgres", "windows-x64", "native", "bin", "pg_ctl.exe");

/**
 * embedded-postgres stops a database on Windows with `taskkill /f /t`. A database process that starts at that moment is
 * missed, lives on and keeps the port, so the next run cannot start. This takes the process away from the library, also
 * for its own clean-up on Ctrl+C. From then on only stopWindowsPostgres() stops it.
 */
export function detachFromLibrary(postgres: EmbeddedPostgres): void {
  (postgres as unknown as { process?: ChildProcess }).process = undefined;
}

/**
 * Stops the database in `dataDir` and waits until it and all its processes are gone. It stops without saving
 * ("immediate"): the folder is deleted right afterwards, and saving all data first can take longer than the time limit
 * on a busy machine. It is synchronous, so it also works while the process of the test run is ending. Does nothing when
 * no database runs there.
 */
export function stopWindowsPostgres(dataDir: string): void {
  const pid = readPid(dataDir);
  if (pid === undefined) return;
  const { status } = spawnSync(PG_CTL, ["stop", "-D", dataDir, "-m", "immediate", "-w", "-t", "60"], { windowsHide: true, stdio: "ignore" });
  if (status !== 0) killPostgres(dataDir);
}

/** Ends the main process of the database in `dataDir` without waiting for it. */
export function killPostgres(dataDir: string): void {
  const pid = readPid(dataDir);
  if (pid === undefined) return;
  try {
    process.kill(pid);
  } catch {
    // it is gone already
  }
}

/** The first line of postmaster.pid is the process id. The file is only there while the database runs. */
function readPid(dataDir: string): number | undefined {
  try {
    const pid = Number(readFileSync(path.join(dataDir, "postmaster.pid"), "utf8").split("\n")[0]);
    return pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}
