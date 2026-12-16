// Entry for `npm run db:migrate` (bundled on the fly by scripts/migrate.mjs). Runs exactly the code the API runs at startup.
import { runMigrations } from "./migrate";

runMigrations()
  .then((res) => {
    console.log(`[Migrations] done: ${res.mode}, ${res.appliedBefore} -> ${res.appliedAfter} migrations recorded.`);
    process.exit(0);
  })
  .catch((err) => {
    console.error(`[Migrations] FAILED: ${err?.message || err}`);
    process.exit(1);
  });
