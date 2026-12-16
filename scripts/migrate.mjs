// `npm run db:migrate`: applies pending schema migrations to DATABASE_URL (or MIGRATION_DATABASE_URL), the same code
// the API runs at startup (lib/db/src/migrate.ts). Bundled with esbuild on the fly, so it needs no build step and
// no TypeScript runner. Exit code 1 on any failure.
//   DATABASE_URL=postgres://... npm run db:migrate
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "agencyos-migrate-"));
const outFile = join(outDir, "migrate-cli.mjs");

try {
  await build({
    entryPoints: [resolve(root, "lib", "db", "src", "migrate-cli.ts")],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["pg-native"],
    logLevel: "error",
    // CommonJS dependencies (pg, dotenv) inside an ES module bundle
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  process.env.MIGRATIONS_DIR ||= resolve(root, "lib", "db", "drizzle");
  await import(pathToFileURL(outFile).href);
} catch (err) {
  console.error(`[Migrations] FAILED: ${err?.message || err}`);
  process.exitCode = 1;
  rmSync(outDir, { recursive: true, force: true });
}
// On success migrate-cli calls process.exit(0); the temp folder is in the OS temp dir.
