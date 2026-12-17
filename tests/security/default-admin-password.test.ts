import bcrypt from "bcryptjs";
import crypto from "crypto";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { flagDefaultAdminPasswords } from "../../artifacts/api-server/src/lib/bootstrap";
import { bearer, createRoot, createUser } from "./helpers";

async function rootWithPassword(password: string) {
  const root = await createRoot();
  await db.update(usersTable).set({ password: await bcrypt.hash(password, 4) }).where(eq(usersTable.id, root.id));
  return { ...root, password };
}

describe("security: old default admin passwords (startup check)", () => {
  it("flags a Super Admin that still uses an old default, leaves others alone, and does not block login", async () => {
    const weak = await rootWithPassword("Admin@123");
    const strong = await rootWithPassword(`Str0ng-${crypto.randomBytes(6).toString("hex")}!`);
    // Not a Super Admin: never touched even if the password is a default.
    const plainUser = await createUser();
    await db.update(usersTable).set({ password: await bcrypt.hash("admin123", 4) }).where(eq(usersTable.id, plainUser.id));

    const mine = [weak.id, strong.id, plainUser.id];
    const flagged = await flagDefaultAdminPasswords({ onlyIds: mine });
    expect(flagged).toContain(weak.id);
    expect(flagged).not.toContain(strong.id);
    expect(flagged).not.toContain(plainUser.id);

    const [row] = await db.select({ f: usersTable.mustChangePassword }).from(usersTable).where(eq(usersTable.id, weak.id));
    expect(row.f).toBe(true);
    const [strongRow] = await db.select({ f: usersTable.mustChangePassword }).from(usersTable).where(eq(usersTable.id, strong.id));
    expect(strongRow.f).toBe(false);

    // Login still works and reports the flag.
    const login = await request(app).post("/api/auth/login").send({ email: weak.email, password: "Admin@123" });
    expect(login.status).toBe(200);
    expect(login.body.mustChangePassword).toBe(true);
    const ok = await request(app).post("/api/auth/login").send({ email: strong.email, password: strong.password });
    expect(ok.body.mustChangePassword).toBe(false);

    // Idempotent: a second run flags nothing new for the same account.
    expect(await flagDefaultAdminPasswords({ onlyIds: mine })).not.toContain(weak.id);

    // Changing the password clears the flag.
    const change = await request(app)
      .post("/api/auth/change-password")
      .set(bearer(login.body.token))
      .send({ currentPassword: "Admin@123", newPassword: `New-${crypto.randomBytes(6).toString("hex")}-Pw1!` });
    expect(change.status).toBe(200);
    const [after] = await db.select({ f: usersTable.mustChangePassword }).from(usersTable).where(eq(usersTable.id, weak.id));
    expect(after.f).toBe(false);
  });

  it.each(["admin123", "admin", "password", "admin@123"])("detects the old default %s", async (pw) => {
    const root = await rootWithPassword(pw);
    expect(await flagDefaultAdminPasswords({ onlyIds: [root.id] })).toContain(root.id);
  });
});
