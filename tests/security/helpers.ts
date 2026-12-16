import bcrypt from "bcryptjs";
import crypto from "crypto";
import { db } from "@workspace/db";
import { usersTable, clientsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";

export const API_ORIGIN_HEADERS = { "X-Requested-With": "agency-os" } as const;

export interface SeededUser {
  id: string;
  email: string;
  password: string;
  token: string;
}

/** Creates a user directly in the test database and returns an access token for it. */
export async function createUser(opts: {
  systemRole?: string;
  role?: string;
  allowedModules?: string[];
  name?: string;
  isActive?: boolean;
} = {}): Promise<SeededUser> {
  const password = `Pw-${crypto.randomBytes(8).toString("hex")}!`;
  const email = `sec-${crypto.randomBytes(6).toString("hex")}@agencyos.test`;
  const [row] = await db
    .insert(usersTable)
    .values({
      name: opts.name ?? "Security Test User",
      email,
      password: await bcrypt.hash(password, 4),
      systemRole: opts.systemRole ?? "EDITOR",
      role: opts.role ?? opts.systemRole ?? "EDITOR",
      allowedModules: opts.allowedModules ?? [],
      isActive: opts.isActive ?? true,
    })
    .returning({ id: usersTable.id, tokenVersion: usersTable.tokenVersion });
  return { id: row.id, email, password, token: signToken(row.id, row.tokenVersion) };
}

/** A second SUPER_ADMIN, so tests can delete / demote roots without touching the seeded one. */
export async function createRoot(): Promise<SeededUser> {
  return createUser({ systemRole: "SUPER_ADMIN", role: "SUPER_ADMIN", name: "Security Test Root" });
}

export async function createClient(assignedTo?: string | null) {
  const [row] = await db
    .insert(clientsTable)
    .values({
      companyName: `Sec Client ${crypto.randomBytes(4).toString("hex")}`,
      assignedTo: assignedTo ?? null,
    })
    .returning({ id: clientsTable.id });
  return row.id;
}

export async function reloadTokenVersion(userId: string): Promise<number> {
  const [row] = await db.select({ tv: usersTable.tokenVersion }).from(usersTable).where(eq(usersTable.id, userId));
  return row.tv;
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** Extracts a cookie value from a supertest response's Set-Cookie header. */
export function readCookie(res: { headers: Record<string, any> }, name: string): string | null {
  const raw = res.headers["set-cookie"] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const line of list) {
    const m = line.match(new RegExp(`^${name}=([^;]*)`));
    if (m) return m[1];
  }
  return null;
}

export function setCookieLine(res: { headers: Record<string, any> }, name: string): string | null {
  const raw = res.headers["set-cookie"] as string[] | string | undefined;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.find((l) => l.startsWith(`${name}=`)) ?? null;
}
