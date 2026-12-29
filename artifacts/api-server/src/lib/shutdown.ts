/**
 * Graceful shutdown. On SIGTERM/SIGINT the process stops taking new work, lets in-flight requests finish for a limited
 * time, closes the database pool and exits 0. Everything it touches is passed in, so it is unit-tested with fakes
 * (tests/unit/shutdown.test.ts); src/index.ts only wires it.
 */
export const DRAIN_TIMEOUT_MS = 20_000;
/** pool.end() waits for checked-out clients (a background job may hold one), so it gets a limit of its own. */
export const POOL_END_TIMEOUT_MS = 5_000;
/** How long a crash waits for `beforeExit` (sending the alert) before the process ends anyway. */
export const CRASH_EXIT_WAIT_MS = 3_000;
const IDLE_SWEEP_MS = 250;
/** Under `npm start`, one Ctrl+C arrives twice: from the terminal and forwarded by npm. */
export const REPEATED_SIGNAL_MS = 2_000;

let draining = false;

/**
 * True from the first shutdown signal on. /api/readyz answers 503 while it is; only requests on connections that are
 * already open see that, because the port closes at the same moment.
 */
export function isDraining(): boolean {
  return draining;
}

interface ShutdownLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  fatal(obj: object, msg: string): void;
}

export interface ShutdownDeps {
  server: {
    close(callback: (err?: Error) => void): unknown;
    closeIdleConnections(): void;
    closeAllConnections(): void;
  };
  pool: { end(): Promise<void> };
  /** Stop functions of the background timers. */
  stopFns: Array<() => void>;
  logger: ShutdownLogger;
  exit?: (code: number) => void;
  drainTimeoutMs?: number;
  poolEndTimeoutMs?: number;
}

/** Resolves true when `work` settles in time, false when the limit passes first. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createShutdown(deps: ShutdownDeps) {
  const { server, pool, stopFns, logger } = deps;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const drainTimeoutMs = deps.drainTimeoutMs ?? DRAIN_TIMEOUT_MS;
  const poolEndTimeoutMs = deps.poolEndTimeoutMs ?? POOL_END_TIMEOUT_MS;
  let running: Promise<void> | null = null;
  let startedAt = 0;

  async function run(reason: string): Promise<void> {
    draining = true;
    logger.info({ reason, drainTimeoutMs }, "Shutting down: waiting for in-flight requests to finish");

    for (const stop of stopFns) {
      try {
        stop();
      } catch (err) {
        logger.warn({ err }, "Shutdown: a background timer could not be stopped");
      }
    }

    // A server that never listened reports an error here, which also means there is nothing left to close.
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    // A keep-alive connection that was busy just now goes idle when its response ends; close those too.
    const sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS);
    const drained = await settledWithin(closed, drainTimeoutMs);
    clearInterval(sweep);
    if (!drained) {
      logger.warn({ drainTimeoutMs }, "Shutdown: requests still running after the time limit; closing their connections");
      server.closeAllConnections();
    }

    const poolEnd = pool.end().catch((err) => logger.warn({ err }, "Shutdown: closing the database pool failed"));
    if (!(await settledWithin(poolEnd, poolEndTimeoutMs))) {
      logger.warn({ poolEndTimeoutMs }, "Shutdown: database connections still busy; exiting anyway");
    }
    logger.info({ reason }, "Shutdown complete");
    exit(0);
  }

  /** Idempotent: later calls return the shutdown already in progress. */
  function shutdown(reason: string): Promise<void> {
    if (!running) {
      startedAt = Date.now();
      running = run(reason);
    }
    return running;
  }

  /**
   * Signal handler: the first signal drains. A repeat within REPEATED_SIGNAL_MS is the same keypress and is ignored; a
   * later one exits at once (code 1, because the drain was cut short).
   */
  function onSignal(signal: string): void {
    if (running) {
      if (Date.now() - startedAt < REPEATED_SIGNAL_MS) return;
      logger.warn({ signal }, "Second signal during shutdown; exiting now");
      exit(1);
      return;
    }
    void shutdown(signal);
  }

  return { shutdown, onSignal };
}

type ProcessEvents = Pick<NodeJS.EventEmitter, "on">;

export function installSignalHandlers(onSignal: (signal: string) => void, proc: ProcessEvents = process): void {
  proc.on("SIGTERM", () => onSignal("SIGTERM"));
  proc.on("SIGINT", () => onSignal("SIGINT"));
}

/**
 * Records a crash in the application log before the process ends (Node alone prints it to stderr only). With
 * `beforeExit` the exit waits for it, at most CRASH_EXIT_WAIT_MS; a second crash in that time exits at once.
 */
export function installCrashHandlers(
  logger: ShutdownLogger,
  exit: (code: number) => void = (code) => process.exit(code),
  proc: ProcessEvents = process,
  beforeExit?: () => Promise<unknown>,
): void {
  let exiting = false;
  function exitAfterCrash(): void {
    if (!beforeExit || exiting) {
      exit(1);
      return;
    }
    exiting = true;
    void settledWithin(Promise.resolve().then(beforeExit), CRASH_EXIT_WAIT_MS)
      .catch(() => false)
      .then(() => exit(1));
  }
  proc.on("uncaughtException", (err: unknown) => {
    logger.fatal({ err }, "FATAL: uncaught exception");
    exitAfterCrash();
  });
  proc.on("unhandledRejection", (err: unknown) => {
    logger.fatal({ err }, "FATAL: unhandled promise rejection");
    exitAfterCrash();
  });
}
