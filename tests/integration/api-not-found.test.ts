import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { getTestAdmin } from "../test-helper";

describe("unknown API routes", () => {
  let token = "";
  beforeAll(async () => {
    token = (await getTestAdmin()).token;
  });

  it("answers JSON 404 with the error shape for a signed-in user", async () => {
    const res = await request(app).get("/api/this-route-does-not-exist").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(typeof res.body.message).toBe("string");
    expect(res.text).not.toMatch(/Cannot GET/);
  });

  it("never returns the HTML error page, signed in or not", async () => {
    for (const method of ["get", "post", "delete"] as const) {
      const res = await request(app)[method]("/api/v1/nope/nothing");
      expect(res.headers["content-type"]).toMatch(/application\/json/);
      expect(res.text).not.toMatch(/<html|Cannot (GET|POST|DELETE)/i);
    }
  });
});
