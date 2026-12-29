// Graceful shutdown with fakes: no real server, pool, signals or process.exit.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

type Shutdown = typeof import("../../artifacts/api-server/src/lib/shutdown");

let mod: Shutdown;

function setup(options: { poolEnd?: () => Promise<void> } = {}) {
  const calls: string[] = [];
  let finishClose: () => void = () => {};
  const server = {
    close: vi.fn((cb: () => void) => {
      calls.push("server.close");
      finishClose = cb;
    }),
    closeIdleConnections: vi.fn(),
    closeAllConnections: vi.fn(() => {
      calls.push("closeAllConnections");
    }),
  };
  const pool = {
    end: vi.fn(async () => {
      calls.push("pool.end");
      await options.poolEnd?.();
    }),
  };
  const stopFns = [vi.fn(() => void calls.push("stop timer")), vi.fn()];
  const logger = { info: vi.fn(), warn: vi.fn(), fatal: vi.fn() };
  const exit = vi.fn((code: number) => void calls.push(`exit ${code}`));
  const { shutdown, onSignal } = mod.createShutdown({ server, pool, stopFns, logger, exit });
  return { calls, server, pool, stopFns, logger, exit, shutdown, onSignal, finishRequests: () => finishClose() };
}

beforeEach(async () => {
  // The draining flag belongs to the module, so every test gets a fresh copy.
  vi.resetModules();
  mod = await import("../../artifacts/api-server/src/lib/shutdown");
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("graceful shutdown", () => {
  it("drains, then closes the pool, then exits 0", async () => {
    const t = setup();
    t.onSignal("SIGTERM");
    await vi.advanceTimersByTimeAsync(5_000);
    // A request is still running: the pool must stay usable.
    expect(t.pool.end).not.toHaveBeenCalled();
    expect(t.exit).not.toHaveBeenCalled();
    expect(t.server.closeIdleConnections.mock.calls.length).toBeGreaterThan(1);

    t.finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.calls).toEqual(["stop timer", "server.close", "pool.end", "exit 0"]);
    expect(t.server.closeAllConnections).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("force-closes what is left after the time limit and still exits 0", async () => {
    const t = setup();
    t.onSignal("SIGTERM");
    await vi.advanceTimersByTimeAsync(mod.DRAIN_TIMEOUT_MS - 1);
    expect(t.server.closeAllConnections).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls).toEqual(["stop timer", "server.close", "closeAllConnections", "pool.end", "exit 0"]);
  });

  it("exits even when the pool never finishes closing or fails to close", async () => {
    const hanging = setup({ poolEnd: () => new Promise(() => {}) });
    hanging.onSignal("SIGTERM");
    hanging.finishRequests();
    await vi.advanceTimersByTimeAsync(mod.POOL_END_TIMEOUT_MS);
    expect(hanging.exit).toHaveBeenCalledExactlyOnceWith(0);

    const failing = setup({ poolEnd: () => Promise.reject(new Error("boom")) });
    failing.onSignal("SIGTERM");
    failing.finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    expect(failing.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("ignores the same Ctrl+C arriving twice and still drains", async () => {
    const t = setup();
    t.onSignal("SIGINT");
    t.onSignal("SIGINT");
    await vi.advanceTimersByTimeAsync(mod.REPEATED_SIGNAL_MS - 1);
    t.onSignal("SIGINT");
    expect(t.exit).not.toHaveBeenCalled();
    t.finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("a later second signal during the drain exits at once", async () => {
    const t = setup();
    t.onSignal("SIGTERM");
    await vi.advanceTimersByTimeAsync(mod.REPEATED_SIGNAL_MS);
    t.onSignal("SIGINT");
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(t.pool.end).not.toHaveBeenCalled();
  });

  it("is idempotent: calling shutdown twice runs it once", async () => {
    const t = setup();
    const first = t.shutdown("test");
    const second = t.shutdown("test again");
    expect(second).toBe(first);
    t.finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    await first;
    expect(t.server.close).toHaveBeenCalledTimes(1);
    expect(t.pool.end).toHaveBeenCalledTimes(1);
    expect(t.stopFns[0]).toHaveBeenCalledTimes(1);
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("a stop function that throws does not block the shutdown", async () => {
    const t = setup();
    t.stopFns[0].mockImplementation(() => {
      throw new Error("cannot stop");
    });
    t.onSignal("SIGTERM");
    t.finishRequests();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.stopFns[1]).toHaveBeenCalled();
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});

describe("process handlers", () => {
  it("SIGTERM and SIGINT both reach the shutdown", () => {
    const proc = new EventEmitter();
    const onSignal = vi.fn();
    mod.installSignalHandlers(onSignal, proc);
    proc.emit("SIGTERM");
    proc.emit("SIGINT");
    expect(onSignal.mock.calls).toEqual([["SIGTERM"], ["SIGINT"]]);
  });

  it.each(["uncaughtException", "unhandledRejection"])("logs %s before exiting with code 1", (event) => {
    const proc = new EventEmitter();
    const order: string[] = [];
    const logger = { info: vi.fn(), warn: vi.fn(), fatal: vi.fn(() => void order.push("log")) };
    mod.installCrashHandlers(logger, (code) => void order.push(`exit ${code}`), proc);
    const err = new Error("boom");
    proc.emit(event, err);
    expect(order).toEqual(["log", "exit 1"]);
    expect(logger.fatal).toHaveBeenCalledWith({ err }, expect.any(String));
  });
});

describe("a crash with something to finish first", () => {
  function crashSetup(beforeExit: () => Promise<unknown>) {
    const proc = new EventEmitter();
    const order: string[] = [];
    const logger = { info: vi.fn(), warn: vi.fn(), fatal: vi.fn(() => void order.push("log")) };
    mod.installCrashHandlers(logger, (code) => void order.push(`exit ${code}`), proc, beforeExit);
    return { proc, order };
  }

  it.each(["uncaughtException", "unhandledRejection"])("%s logs, waits for it, then exits 1 without a leftover timer", async (event) => {
    let finish: () => void = () => {};
    const t = crashSetup(() => new Promise<void>((resolve) => { finish = resolve; }));
    t.proc.emit(event, new Error("boom"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.order).toEqual(["log"]);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.order).toEqual(["log", "exit 1"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits at most 3 seconds", async () => {
    const t = crashSetup(() => new Promise(() => {}));
    t.proc.emit("uncaughtException", new Error("boom"));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(t.order).toEqual(["log"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.order).toEqual(["log", "exit 1"]);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("no"))],
    ["throws", () => { throw new Error("no"); }],
  ])("still exits 1 when it %s", async (_name, beforeExit) => {
    const t = crashSetup(beforeExit);
    t.proc.emit("uncaughtException", new Error("boom"));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.order).toEqual(["log", "exit 1"]);
  });

  it("a second crash during the wait is logged and exits at once", async () => {
    const t = crashSetup(() => new Promise(() => {}));
    t.proc.emit("uncaughtException", new Error("boom"));
    await vi.advanceTimersByTimeAsync(10);
    t.proc.emit("unhandledRejection", new Error("again"));
    expect(t.order).toEqual(["log", "log", "exit 1"]);
  });
});

describe("readiness while draining", () => {
  it("/api/readyz answers 503 without asking the database; /api/health stays 200", async () => {
    vi.useRealTimers();
    const { db } = await import("@workspace/db");
    const execute = vi.spyOn(db, "execute").mockResolvedValue({ rows: [] } as any);
    const { default: app } = await import("../../artifacts/api-server/src/app");
    expect((await request(app).get("/api/readyz")).status).toBe(200);
    execute.mockClear();

    const t = setup();
    expect(mod.isDraining()).toBe(false);
    t.onSignal("SIGTERM");
    expect(mod.isDraining()).toBe(true);
    const res = await request(app).get("/api/readyz");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "draining" });
    expect(execute).not.toHaveBeenCalled();
    expect((await request(app).get("/api/health")).status).toBe(200);
    t.finishRequests();
  });
});
