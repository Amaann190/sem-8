// `npm run files:migrate [-- --dry-run]`: moves files that are stored as base64 inside Postgres (stored_files.data and
// data: URLs in other columns) onto the upload disk (UPLOADS_DIR). Safe to re-run; --dry-run changes nothing.
// The same code runs at API startup when MIGRATE_DB_FILES=1. Bundled with esbuild on the fly, like db:migrate.
//   DATABASE_URL=postgres://... UPLOADS_DIR=/data/uploads npm run files:migrate -- --dry-run
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "agencyos-files-migrate-"));
const outFile = join(outDir, "files-migrate-cli.mjs");

try {
  await build({
    entryPoints: [resolve(root, "artifacts", "api-server", "src", "files-migrate-cli.ts")],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["pg-native"],
    logLevel: "error",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  await import(pathToFileURL(outFile).href);
} catch (err) {
  console.error(`[files:migrate] FAILED: ${err?.message || err}`);
  process.exitCode = 1;
  rmSync(outDir, { recursive: true, force: true });
}
// On completion the CLI calls process.exit(); the temp folder is in the OS temp dir.
