// Entry for `npm run files:migrate` (bundled on the fly by scripts/files-migrate.mjs).
//   npm run files:migrate -- --dry-run     report counts and bytes, change nothing
//   npm run files:migrate                  move files stored as base64 in Postgres onto the upload disk
// Exit code 1 if any file failed or the run could not start; 0 otherwise (files left in place on purpose are listed).
// @workspace/db loads the workspace .env itself.
import { pool } from "@workspace/db";
import { migrateDbFiles } from "./lib/dbFileMigration";

const dryRun = process.argv.includes("--dry-run");
try {
  const report = await migrateDbFiles({ dryRun });
  if (report.leftInPlace.length) {
    console.log(`[files:migrate] ${report.leftInPlace.length} file(s) were left in the database:`);
    for (const line of report.leftInPlace) console.log(`  - ${line}`);
  }
  await pool.end();
  process.exit(report.totals.failed > 0 || report.locked ? 1 : 0);
} catch (err: any) {
  console.error(`[files:migrate] FAILED: ${err?.message || err}`);
  await pool.end().catch(() => {});
  process.exit(1);
}
