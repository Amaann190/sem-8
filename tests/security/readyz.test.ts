import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { db } from "@workspace/db";
import app from "../../artifacts/api-server/src/app";

describe("health and readiness probes", () => {
  afterEach(() => vi.restoreAllMocks());

  it("/api/readyz is public and returns 200 when the database answers", async () => {
    const res = await request(app).get("/api/readyz");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ready");
  });

  it("/api/readyz returns 503 when the database check fails", async () => {
    vi.spyOn(db, "execute").mockRejectedValueOnce(new Error("connection refused"));
    const res = await request(app).get("/api/readyz");
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toMatch(/refused/);
  });

  it("/api/health stays a liveness probe that does not touch the database", async () => {
    const spy = vi.spyOn(db, "execute").mockRejectedValue(new Error("db down"));
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });
});
