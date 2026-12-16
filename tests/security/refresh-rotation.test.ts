import { describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { signRefreshToken } from "../../artifacts/api-server/src/lib/jwt";
import { API_ORIGIN_HEADERS, bearer, createUser, readCookie, reloadTokenVersion } from "./helpers";

function claims(token: string): { jti: string; sid: string } {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}

async function loginCookie() {
  const user = await createUser();
  const login = await request(app).post("/api/auth/login").send({ email: user.email, password: user.password });
  expect(login.status).toBe(200);
  return { user, login, rt: readCookie(login, "aos_rt")! };
}

const refresh = (rt: string) =>
  request(app).post("/api/auth/refresh").set(API_ORIGIN_HEADERS).set("Cookie", `aos_rt=${rt}`);

describe("security: refresh rotation and reuse detection", () => {
  it("every refresh issues a different token id (even within one second) and the new cookie works", async () => {
    const { rt } = await loginCookie();
    const first = await refresh(rt);
    expect(first.status).toBe(200);
    const rt2 = readCookie(first, "aos_rt")!;
    expect(claims(rt2).jti).not.toBe(claims(rt).jti);
    expect(claims(rt2).sid).toBe(claims(rt).sid);
    const second = await refresh(rt2);
    expect(second.status).toBe(200);
    expect(claims(readCookie(second, "aos_rt")!).jti).not.toBe(claims(rt2).jti);
  });

  it("the previous cookie is still accepted inside the 10 second grace window and keeps the cookie on the current id", async () => {
    const { rt } = await loginCookie();
    const first = await refresh(rt);
    const rt2 = readCookie(first, "aos_rt")!;
    // Same cookie again, immediately: e.g. two requests from one tab racing.
    const again = await refresh(rt);
    expect(again.status).toBe(200);
    expect(claims(readCookie(again, "aos_rt")!).jti).toBe(claims(rt2).jti);
    // The rotated cookie still works afterwards (nobody was logged out).
    expect((await refresh(rt2)).status).toBe(200);
  });

  it("two truly parallel refreshes with the same cookie both succeed", async () => {
    const { user, rt } = await loginCookie();
    const [a, b] = await Promise.all([refresh(rt), refresh(rt)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const ids = new Set([claims(readCookie(a, "aos_rt")!).jti, claims(readCookie(b, "aos_rt")!).jti]);
    expect(ids.size).toBe(1); // both responses leave the browser on the same current token
    expect(await reloadTokenVersion(user.id)).toBe(1);
  });

  it("reusing an old cookie after the grace window is treated as theft: all sessions die and the cookie is cleared", async () => {
    const { user, login, rt } = await loginCookie();
    const rotated = await refresh(rt);
    const rt2 = readCookie(rotated, "aos_rt")!;

    // Age the rotation beyond the grace window.
    const [row] = await db.select({ s: usersTable.refreshSessions }).from(usersTable).where(eq(usersTable.id, user.id));
    const aged = (row.s ?? []).map((s) => ({ ...s, rotatedAt: Date.now() - 60_000 }));
    await db.update(usersTable).set({ refreshSessions: aged }).where(eq(usersTable.id, user.id));

    const stolen = await refresh(rt);
    expect(stolen.status).toBe(401);
    expect(stolen.headers["set-cookie"]?.[0] ?? "").toMatch(/^aos_rt=;/); // cleared
    expect(await reloadTokenVersion(user.id)).toBe(2);
    // The legitimate (newest) cookie and the old access token are dead too.
    expect((await refresh(rt2)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set(bearer(login.body.token))).status).toBe(401);
  });

  it("logout forgets the session: its cookie cannot be replayed, and no other session is affected", async () => {
    const { user, rt } = await loginCookie();
    const other = await request(app).post("/api/auth/login").send({ email: user.email, password: user.password });
    const otherRt = readCookie(other, "aos_rt")!;

    const out = await request(app).post("/api/auth/logout").set("Cookie", `aos_rt=${rt}`);
    expect(out.status).toBe(200);
    const replay = await refresh(rt);
    expect(replay.status).toBe(401);
    // a replay of an already logged-out session does not sign the user out elsewhere
    expect(await reloadTokenVersion(user.id)).toBe(1);
    expect((await refresh(otherRt)).status).toBe(200);
  });

  it("an invalid or expired cookie is 401 (only a missing cookie is the anonymous 200)", async () => {
    const user = await createUser();
    expect((await refresh("not-a-jwt")).status).toBe(401);
    const expired = signRefreshToken(user.id, 1, { expiresInSeconds: -30 });
    expect((await refresh(expired)).status).toBe(401);
    // A validly signed token that was never registered as a session is rejected too.
    const unregistered = signRefreshToken(user.id, 1);
    expect((await refresh(unregistered)).status).toBe(401);
  });

  it("anonymous refresh (no cookie) returns 200 { token: null, user: null }", async () => {
    const res = await request(app).post("/api/auth/refresh").set(API_ORIGIN_HEADERS);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ token: null, user: null });
    // The CSRF header is still required.
    expect((await request(app).post("/api/auth/refresh")).status).toBe(403);
  });
});
