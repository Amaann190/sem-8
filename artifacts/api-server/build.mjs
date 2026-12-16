import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { rm } from "node:fs/promises";

// Plugins (e.g. 'esbuild-plugin-pino') may use `require` to resolve dependencies
globalThis.require = createRequire(import.meta.url);

const artifactDir = path.dirname(fileURLToPath(import.meta.url));

async function buildAll() {
  const distDir = path.resolve(artifactDir, "dist");
  await rm(distDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});

  await esbuild({
    entryPoints: [path.resolve(artifactDir, "src/index.ts")],
    platform: "node",
    bundle: true,
    format: "esm",
    outdir: distDir,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
    // Everything the server imports is bundled. Only native add-ons and pg's optional native
    // binding (which pg loads lazily inside a try/catch) stay external. Add a package here only
    // if bundling it fails or it loads a native module dynamically.
    // unzipper (a dependency of exceljs) requires the AWS SDK only inside Open.s3(), which we never call.
    external: ["*.node", "pg-native", "@aws-sdk/client-s3"],
    sourcemap: "linked",
    plugins: [
      // pino relies on workers to handle logging, instead of externalizing it we use a plugin to handle it
      esbuildPluginPino({ transports: ["pino-pretty"] })
    ],
    // Make sure packages that are cjs only (e.g. express) but are bundled continue to work in our esm output file
    banner: {
      js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
    `,
    },
  });

  const indexPath = path.resolve(distDir, "index.mjs");
  const { readFile, writeFile, cp } = await import("node:fs/promises");
  const fs = await import("node:fs");
  let code = await readFile(indexPath, "utf8");
  // esbuild-plugin-pino bakes the ABSOLUTE output folder of the build machine into the bundle (to find its worker
  // files). The runtime image only has dist/, so point it at the folder the bundle runs from. The pattern is checked:
  // if a plugin upgrade changes its output, the build fails here instead of shipping a bundle with a dead path.
  const outputDirPattern = /const outputDir = [^;\n]+;/g;
  const patched = code.replace(outputDirPattern, "const outputDir = __dirname;");
  if (patched === code) {
    throw new Error("build.mjs: esbuild-plugin-pino no longer emits `const outputDir = ...;`; review the plugin output before building.");
  }
  await writeFile(indexPath, patched, "utf8");

  // Helper script for the optional headless-browser PDF export (needs python3 + playwright at runtime).
  const pySrc = path.resolve(artifactDir, "src/lib/generate_pdf.py");
  if (fs.existsSync(pySrc)) {
    await cp(pySrc, path.resolve(distDir, "generate_pdf.py"));
  }
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
