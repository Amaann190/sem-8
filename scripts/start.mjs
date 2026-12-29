// Cross-platform launcher: sets env vars then loads the built server.
// Usage: node scripts/start.mjs [--dev]   (--dev builds first if dist is missing and defaults PORT=3000)
import { existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "dist", "index.mjs");
const dev = process.argv.includes("--dev");

if (dev && !existsSync(entry)) {
  execSync("npm run build", { stdio: "inherit", cwd: root });
}
if (!existsSync(entry)) {
  console.error("dist/index.mjs not found. Run `npm run build` first.");
  process.exit(1);
}

process.env.SERVE_STATIC = "true";
if (dev) process.env.PORT ||= "3000";

// Same as --enable-source-maps on Render and Docker: stack traces show source files,
// and the error alerts recognise a database outage by the source paths in the stack.
process.setSourceMapsEnabled(true);

await import(pathToFileURL(entry).href);
