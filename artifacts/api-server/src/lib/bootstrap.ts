import { hash, compare } from "bcryptjs";
import { db } from "@workspace/db";
import { usersTable, holidaysTable } from "@workspace/db/schema";
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { logger, dbLogger } from "./logger";
import { syncAllUsers } from "../services/userService";

interface AdminConfig {
  email: string;
  /** Undefined when no password is configured. There is no built-in default password. */
  password: string | undefined;
  name: string;
}

/** Thrown for configuration errors that must stop the server from starting. */
export class FatalStartupError extends Error {
  readonly fatal = true;
  constructor(message: string) {
    super(message);
    this.name = "FatalStartupError";
  }
}

/**
 * Retrieves initial admin configuration from environment variables.
 * The email may default (it is not a secret); the password never does.
 */
export function getAdminConfig(): AdminConfig {
  const email = (process.env.DEFAULT_ADMIN_EMAIL || process.env.ADMIN_EMAIL || "admin@agencyps.com").trim().toLowerCase();
  const password = process.env.DEFAULT_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || undefined;
  const name = process.env.DEFAULT_ADMIN_NAME || process.env.ADMIN_NAME || "Admin";

  return { email, password, name };
}

/**
 * Performs essential startup environment checks. Missing JWT_SECRET is fatal outside
 * development/test (enforced again by assertJwtConfigured at server start).
 */
export function verifyEnvironment(): void {
  if (!process.env.JWT_SECRET) {
    logger.warn("Bootstrap: JWT_SECRET is not set; only allowed when NODE_ENV is development or test.");
  }
}

/**
 * Seeds the initial Super Admin account when DEFAULT_ADMIN_PASSWORD is configured and the
 * admin email does not exist yet. Does NOT overwrite or reset the password of an existing user.
 *
 * With no password configured nothing is created. In production, if there is also no
 * existing Super Admin, startup is refused. The password is never logged.
 */
export async function seedDefaultAdmin(): Promise<void> {
  const { email, password, name } = getAdminConfig();

  if (!password) {
    const [anyAdmin] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(or(eq(usersTable.systemRole, "SUPER_ADMIN"), eq(usersTable.role, "SUPER_ADMIN")))
      .limit(1);
    if (!anyAdmin) {
      if (process.env.NODE_ENV === "production") {
        throw new FatalStartupError(
          "No admin account exists and DEFAULT_ADMIN_PASSWORD is not set. Set DEFAULT_ADMIN_PASSWORD (and DEFAULT_ADMIN_EMAIL) to create the first admin.",
        );
      }
      logger.warn("Bootstrap: no admin account exists and DEFAULT_ADMIN_PASSWORD is not set; no admin was created.");
    }
    return;
  }

  const [existing] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(sql`lower(${usersTable.email})`, email));

  if (!existing) {
    const passwordHash = await hash(password, 12);
    await db.insert(usersTable).values({
      name,
      email,
      password: passwordHash,
      role: "SUPER_ADMIN",
      systemRole: "SUPER_ADMIN",
      isActive: true,
    });
    logger.info({ email }, "Bootstrap: initial admin user created");
  } else {
    logger.info({ email }, "Bootstrap: admin user already exists, password and profile left unchanged");
  }
}

/** Passwords older builds shipped as fallbacks / defaults. No account should still use one. */
export const OLD_DEFAULT_ADMIN_PASSWORDS = ["Admin@123", "admin123", "admin", "password", "admin@123"] as const;

/**
 * One-time startup check for existing deployments: if a Super Admin's password still matches one of the
 * old well-known defaults, log a loud warning and set users.must_change_password. Login keeps working
 * (the flag is reported to the client as `mustChangePassword`); changing the password clears it.
 * Returns the ids of the accounts that were flagged by this run.
 */
/** `onlyIds` limits the check to those accounts (used by tests; startup checks every Super Admin). */
export async function flagDefaultAdminPasswords(opts: { onlyIds?: string[] } = {}): Promise<string[]> {
  if (opts.onlyIds && opts.onlyIds.length === 0) return [];
  const admins = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      password: usersTable.password,
      mustChangePassword: usersTable.mustChangePassword,
    })
    .from(usersTable)
    .where(
      and(
        isNull(usersTable.deletedAt),
        or(eq(usersTable.systemRole, "SUPER_ADMIN"), eq(usersTable.role, "SUPER_ADMIN")),
        opts.onlyIds ? inArray(usersTable.id, opts.onlyIds) : undefined,
      ),
    );

  const flagged: string[] = [];
  for (const admin of admins) {
    if (!admin.password) continue;
    if (admin.mustChangePassword) {
      logger.warn({ userId: admin.id, email: admin.email }, "SECURITY: this Super Admin must change a default password (flag already set).");
      continue;
    }
    let isDefault = false;
    for (const candidate of OLD_DEFAULT_ADMIN_PASSWORDS) {
      if (await compare(candidate, admin.password).catch(() => false)) {
        isDefault = true;
        break;
      }
    }
    if (!isDefault) continue;
    await db.update(usersTable).set({ mustChangePassword: true }).where(eq(usersTable.id, admin.id));
    flagged.push(admin.id);
    logger.warn(
      { userId: admin.id, email: admin.email },
      "SECURITY WARNING: a Super Admin account still uses a well-known default password. Change it immediately; the account is flagged must_change_password.",
    );
  }
  return flagged;
}

/**
 * Holidays that fall on the same calendar day every year. Lunar-calendar festivals (Holi, Diwali, Dussehra, Ganesh
 * Chaturthi, Eid, ...) move every year, so they cannot be seeded from a fixed list: the old 2026-only list left every
 * later year without holidays. Admins add those per year under Holidays.
 */
export const FIXED_DATE_HOLIDAYS: ReadonlyArray<{ name: string; monthDay: string; type: "NATIONAL" | "FESTIVAL" }> = [
  { name: "Republic Day", monthDay: "01-26", type: "NATIONAL" },
  { name: "Independence Day", monthDay: "08-15", type: "NATIONAL" },
  { name: "Gandhi Jayanti", monthDay: "10-02", type: "NATIONAL" },
  { name: "Christmas", monthDay: "12-25", type: "FESTIVAL" },
];

/**
 * Seeds the fixed-date national holidays for the current and the next calendar year, once per year: a year that
 * already has any holiday row (curated by an admin, or seeded earlier) is left alone, so deleting or editing a seeded
 * holiday is never undone. Data only, idempotent; the unique index on holidays.date backs it up.
 * Returns the years that were seeded.
 */
export async function seedHolidays(now: Date = new Date()): Promise<number[]> {
  const year = now.getUTCFullYear();
  const seeded: number[] = [];
  for (const y of [year, year + 1]) {
    const existing = await db
      .select({ id: holidaysTable.id })
      .from(holidaysTable)
      .where(and(gte(holidaysTable.date, `${y}-01-01`), lte(holidaysTable.date, `${y}-12-31`)))
      .limit(1);
    if (existing.length > 0) continue;
    await db
      .insert(holidaysTable)
      .values(FIXED_DATE_HOLIDAYS.map((h) => ({ name: h.name, date: `${y}-${h.monthDay}`, type: h.type, isPaid: true })))
      .onConflictDoNothing();
    seeded.push(y);
  }
  if (seeded.length > 0) logger.info({ years: seeded }, "Bootstrap: seeded fixed-date national holidays.");
  return seeded;
}

/**
 * Startup data seeding. The schema itself is owned by the SQL migrations in lib/db/drizzle (run by
 * `runMigrations()` before the server listens); nothing here creates or alters tables. Every step is data-only and idempotent:
 * default admin, fixed-date holidays, user/employee/role sync.
 */
export async function bootstrapDatabase(): Promise<void> {
  try {
    verifyEnvironment();
    await seedDefaultAdmin();
    try {
      await flagDefaultAdminPasswords();
    } catch (err) {
      logger.warn({ err }, "Bootstrap: default admin password check failed (continuing)");
    }
    try {
      await seedHolidays();
    } catch (err) {
      logger.warn({ err }, "Bootstrap: holiday seeding failed (continuing)");
    }
    await syncAllUsers();
    dbLogger.info("Bootstrap: database initialization completed successfully.");
  } catch (err) {
    dbLogger.error({ err }, "Bootstrap: database initialization failed.");
    throw err;
  }
}
