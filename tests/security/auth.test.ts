import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { signRefreshToken, signToken } from "../../artifacts/api-server/src/lib/jwt";
import { TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD } from "../setup/test-env";
import { API_ORIGIN_HEADERS, bearer, createUser, readCookie, setCookieLine } from "./helpers";

describe("security: login (4.1)", () => {
  it("rejects wildcard emails (LIKE/ILIKE injection)", async () => {
    for (const email of ["%", "%@%", "test-admin%", "_est-admin@agencyos.test"]) {
      const res = await request(app).post("/api/auth/login").send({ email, password: TEST_ADMIN_PASSWORD });
      expect(res.status, `email ${email}`).toBe(401);
      expect(res.body.token).toBeUndefined();
    }
  });

  it("rejects the old hard-coded backdoor passwords for the super admin", async () => {
    for (const password of ["admin@123", "admin123", "password"]) {
      const res = await request(app).post("/api/auth/login").send({ email: TEST_ADMIN_EMAIL, password });
      expect(res.status, `password ${password}`).toBe(401);
      expect(res.body.token).toBeUndefined();
    }
  });

  it("logs in with the exact email and the real password (case-insensitive email)", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: TEST_ADMIN_EMAIL.toUpperCase(), password: TEST_ADMIN_PASSWORD });
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.user.email).toBe(TEST_ADMIN_EMAIL);
    // The refresh token is never in the body.
    expect(JSON.stringify(res.body)).not.toMatch(/refresh/i);
    const cookie = setCookieLine(res, "aos_rt");
    expect(cookie).toBeTruthy();
    expect(cookie!).toMatch(/HttpOnly/i);
    expect(cookie!).toMatch(/SameSite=Strict/i);
    expect(cookie!).toMatch(/Path=\/api\/auth/);
  });

  it("the old backdoor did not rewrite the admin password (real password still works)", async () => {
    const res = await request(app).post("/api/auth/login").send({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASSWORD });
    expect(res.status).toBe(200);
  });
});

describe("security: tokens (5.1-2)", () => {
  it("a refresh token is rejected when used as an access token", async () => {
    const user = await createUser();
    const refresh = signRefreshToken(user.id, 1);
    const res = await request(app).get("/api/auth/me").set(bearer(refresh));
    expect(res.status).toBe(401);
  });

  it("an access token is rejected by /auth/refresh (cookie must hold a refresh token)", async () => {
    const user = await createUser();
    const res = await request(app)
      .post("/api/auth/refresh")
      .set(API_ORIGIN_HEADERS)
      .set("Cookie", `aos_rt=${signToken(user.id, 1)}`);
    expect(res.status).toBe(401);
  });

  it("refresh needs the cookie AND the CSRF header, and rotates the cookie", async () => {
    const login = await request(app).post("/api/auth/login").send({ email: TEST_ADMIN_EMAIL, password: TEST_ADMIN_PASSWORD });
    const rt = readCookie(login, "aos_rt");
    expect(rt).toBeTruthy();

    // cookie but no CSRF header
    const noHeader = await request(app).post("/api/auth/refresh").set("Cookie", `aos_rt=${rt}`);
    expect(noHeader.status).toBe(403);

    // header but no cookie at all: anonymous visitor, not an error
    const noCookie = await request(app).post("/api/auth/refresh").set(API_ORIGIN_HEADERS);
    expect(noCookie.status).toBe(200);
    expect(noCookie.body).toEqual({ token: null, user: null });

    // the refresh token in a body or Authorization header is never accepted
    const inBody = await request(app).post("/api/auth/refresh").set(API_ORIGIN_HEADERS).send({ refreshToken: rt });
    expect(inBody.status).toBe(200);
    expect(inBody.body.token).toBeNull();
    const inHeader = await request(app).post("/api/auth/refresh").set(API_ORIGIN_HEADERS).set(bearer(rt!));
    expect(inHeader.status).toBe(200);
    expect(inHeader.body.token).toBeNull();

    const ok = await request(app).post("/api/auth/refresh").set(API_ORIGIN_HEADERS).set("Cookie", `aos_rt=${rt}`);
    expect(ok.status).toBe(200);
    expect(typeof ok.body.token).toBe("string");
    expect(readCookie(ok, "aos_rt")).toBeTruthy();
  });

  it("logout?all=1 bumps tokenVersion so older tokens stop working", async () => {
    const user = await createUser();
    const login = await request(app).post("/api/auth/login").send({ email: user.email, password: user.password });
    const rt = readCookie(login, "aos_rt")!;
    const out = await request(app)
      .post("/api/auth/logout?all=1")
      .set(API_ORIGIN_HEADERS)
      .set("Cookie", `aos_rt=${rt}`);
    expect(out.status).toBeLessThan(300);
    const stale = await request(app).get("/api/auth/me").set(bearer(login.body.token));
    expect(stale.status).toBe(401);
  });

  it("CORS never allows credentials for an unknown origin", async () => {
    const res = await request(app).get("/api/healthz").set("Origin", "https://localhost.evil.com");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });
});
