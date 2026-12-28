// `npm run db:demo`: fills a LOCAL, EMPTY database with about two months of linked demo data (docs/development.md,
// "Demo data"). It refuses production, any database that is not on this machine, and any database that already holds
// data. The code is artifacts/api-server/src/demo/; it is bundled with esbuild on the fly, like files:migrate.
//   DATABASE_URL=postgres://... npm run db:demo
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// esbuild-plugin-pino calls `require` to find pino's worker files (same setup as artifacts/api-server/build.mjs).
globalThis.require = createRequire(import.meta.url);
const { default: esbuildPluginPino } = await import("esbuild-plugin-pino");

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "agencyos-demo-seed-"));

// The log worker may still hold its file for a moment on Windows; a leftover temp folder is harmless.
process.on("exit", () => {
  try {
    rmSync(outDir, { recursive: true, force: true });
  } catch {
    // left in the OS temp folder
  }
});

let exitCode = 1;
try {
  await build({
    entryPoints: { "demo-seed": resolve(root, "artifacts", "api-server", "src", "demo", "main.ts") },
    outdir: outDir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["*.node", "pg-native", "@aws-sdk/client-s3"],
    logLevel: "error",
    plugins: [esbuildPluginPino({ transports: ["pino-pretty"] })],
    banner: {
      js: [
        "import { createRequire as __cr } from 'node:module';",
        "import __path from 'node:path';",
        "import __url from 'node:url';",
        "globalThis.require = __cr(import.meta.url);",
        "globalThis.__filename = __url.fileURLToPath(import.meta.url);",
        "globalThis.__dirname = __path.dirname(globalThis.__filename);",
      ].join("\n"),
    },
  });
  const { runDemoSeed } = await import(pathToFileURL(join(outDir, "demo-seed.mjs")).href);
  exitCode = await runDemoSeed({ root, workDir: outDir });
} catch (err) {
  console.error(`[db:demo] FAILED: ${err?.message || err}`);
}
process.exit(exitCode);
