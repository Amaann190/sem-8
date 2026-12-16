import { db, usersTable, agencySettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";

// The admin password is never hard-coded and never printed. Provide it via DEFAULT_ADMIN_PASSWORD.
async function seed() {
  console.log("Seeding database...");

  const email = (process.env.DEFAULT_ADMIN_EMAIL || process.env.ADMIN_EMAIL || "admin@agencyps.com").trim().toLowerCase();
  const password = process.env.DEFAULT_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;

  const [existing] = await db
    .select()
    .from(usersTable)
    .where(eq(sql`lower(${usersTable.email})`, email))
    .limit(1);

  if (!existing) {
    if (!password) {
      throw new Error("Set DEFAULT_ADMIN_PASSWORD to create the admin user.");
    }
    const passwordHash = await bcrypt.hash(password, 12);
    await db.insert(usersTable).values({
      id: crypto.randomUUID(),
      email,
      password: passwordHash,
      name: process.env.DEFAULT_ADMIN_NAME || "Super Admin",
      role: "SUPER_ADMIN",
      systemRole: "SUPER_ADMIN",
      isActive: true,
    });
    console.log(`Admin user created: ${email}`);
  } else {
    console.log("Admin user already exists");
  }

  const [settings] = await db
    .select()
    .from(agencySettingsTable)
    .where(eq(agencySettingsTable.id, "default"))
    .limit(1);

  if (!settings) {
    await db.insert(agencySettingsTable).values({
      id: "default",
      agencyName: "AGENCY OS",
      primaryColor: "#6366f1",
      currency: "INR",
      taxLabel: "GST",
      taxPercent: 18,
      workDayStart: "09:00",
      workDayEnd: "18:00",
    });
    console.log("Agency settings created");
  }

  console.log("Seeding complete!");
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seeding failed:", err);
  process.exit(1);
});
