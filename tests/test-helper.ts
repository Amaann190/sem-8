import { db } from "@workspace/db";
import { usersTable } from "@workspace/db/schema";
import { sql } from "drizzle-orm";
import { signToken } from "../artifacts/api-server/src/lib/jwt";
import { TEST_ADMIN_EMAIL } from "./setup/test-env";

/**
 * A signed-in Super Admin for integration tests: always the fixed admin the global setup seeds (never "any
 * Super Admin", because other tests create Super Admins and deliberately revoke their sessions), signed with
 * its current token version so a session revoke elsewhere can't leave this token stale.
 */
export async function getTestAdmin(): Promise<{ token: string; id: string }> {
  const [admin] = await db
    .select({ id: usersTable.id, tokenVersion: usersTable.tokenVersion })
    .from(usersTable)
    .where(sql`lower(${usersTable.email}) = ${TEST_ADMIN_EMAIL.toLowerCase()}`)
    .limit(1);

  if (!admin) {
    throw new Error(`The seeded test admin ${TEST_ADMIN_EMAIL} is missing from the test database`);
  }
  return { token: signToken(admin.id, admin.tokenVersion), id: admin.id };
}
