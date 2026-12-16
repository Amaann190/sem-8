import { defineConfig } from "drizzle-kit";

// `drizzle-kit generate` (npm run db:generate) only reads the schema files and the snapshots in ./drizzle;
// it never connects to a database. Migrations are APPLIED by src/migrate.ts (npm run db:migrate and API startup),
// not by `drizzle-kit migrate` or `drizzle-kit push`: those do not run the guarded converge step for existing databases.
export default defineConfig({
  schema: "./src/schema/*.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
});
