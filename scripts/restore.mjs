// Restores a backup made by scripts/backup.mjs into an EMPTY database and an empty (or missing) uploads folder.
// Stop the app first. See docs/deployment.md, "Backups and restore".
//   DATABASE_URL=postgres://... UPLOADS_DIR=/data/uploads node scripts/restore.mjs --from <backup dir>
import { parseArgs } from "node:util";
import { BackupError, resolveSettings, restoreBackup, runCli, summary } from "./lib/backup-core.mjs";

await runCli("restore", async (log) => {
  const { values } = parseArgs({ options: { from: { type: "string" } } });
  if (!values.from) throw new BackupError("Usage: node scripts/restore.mjs --from <backup dir>");
  const settings = await resolveSettings();
  log(`Target: database "${settings.connection.database}" on ${settings.connection.host}, uploads folder ${settings.uploadsDir}`);
  const { manifest } = await restoreBackup({ ...settings, from: values.from, log });
  log(`Done: ${summary(manifest)}`);
});
