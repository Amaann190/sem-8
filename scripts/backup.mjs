// Backs up the Postgres data and the uploads folder into <out>/agencyos-<UTC time>/ (default ./backups).
// Run it on the server that has the uploads disk. See docs/deployment.md, "Backups and restore".
//   DATABASE_URL=postgres://... UPLOADS_DIR=/data/uploads node scripts/backup.mjs [--out <dir>] [--no-uploads]
import { parseArgs } from "node:util";
import { createBackup, resolveSettings, runCli, summary } from "./lib/backup-core.mjs";

await runCli("backup", async (log) => {
  const { values } = parseArgs({
    options: { out: { type: "string", default: "backups" }, "no-uploads": { type: "boolean", default: false } },
  });
  const { connection, uploadsDir } = await resolveSettings();
  const { dir, manifest } = await createBackup({ connection, uploadsDir, outDir: values.out, skipUploads: values["no-uploads"], log });
  log(`Done: ${summary(manifest)}`);
  log(`Saved to ${dir}`);
});
