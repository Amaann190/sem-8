// npm on Windows can drop the packages of other platforms from package-lock.json. CI (Linux) and the Docker image
// (Alpine, musl) then fail on a native module that is missing. This test finds that before a push.
// Run: npx vitest run --config vitest.unit.config.ts tests/unit/lockfile-platforms.test.ts
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Entry = { version?: string; link?: boolean; optionalDependencies?: Record<string, string> };
type Packages = Record<string, Entry>;

const packages: Packages = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../package-lock.json"), "utf8")).packages;

const LINUX = [
  "node_modules/@rollup/rollup-linux-x64-gnu",
  "node_modules/@esbuild/linux-x64",
  "node_modules/lightningcss-linux-x64-gnu",
  "node_modules/@tailwindcss/oxide-linux-x64-gnu",
  "node_modules/@embedded-postgres/linux-x64",
];
const ALPINE = [
  "node_modules/@rollup/rollup-linux-x64-musl",
  "node_modules/lightningcss-linux-x64-musl",
  "node_modules/@tailwindcss/oxide-linux-x64-musl",
];

/** Only for macOS, and never needed to build or run. */
const NOT_NEEDED = new Set(["fsevents"]);

const missingEntries = (lock: Packages): string[] => [...LINUX, ...ALPINE].filter((key) => !lock[key]?.version);

/** The entry Node would load for `name` from the package at `from`: its own node_modules, then each folder above. */
function resolves(lock: Packages, from: string, name: string): boolean {
  let folder = from;
  for (;;) {
    if (lock[`${folder ? `${folder}/` : ""}node_modules/${name}`]) return true;
    if (!folder) return false;
    folder = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";
  }
}

const unresolvedOptional = (lock: Packages): string[] =>
  Object.entries(lock).flatMap(([from, entry]) =>
    Object.keys(entry.optionalDependencies ?? {})
      .filter((name) => !NOT_NEEDED.has(name) && !resolves(lock, from, name))
      .map((name) => `${from || "(root)"} -> ${name}`),
  );

function without(key: string): Packages {
  expect(packages, `${key} is in the lockfile`).toHaveProperty([key]);
  const copy = { ...packages };
  delete copy[key];
  return copy;
}

describe("package-lock.json", () => {
  it("has the native packages of Linux and Alpine", () => {
    expect(missingEntries(packages)).toEqual([]);
  });

  it("has an entry for every optional dependency", () => {
    expect(unresolvedOptional(packages)).toEqual([]);
  });

  it.each([...LINUX, ...ALPINE])("is refused without %s", (key) => {
    const broken = without(key);
    expect(missingEntries(broken)).toEqual([key]);
    expect(unresolvedOptional(broken).join("\n")).toContain(` -> ${key.replace("node_modules/", "")}`);
  });

  it("is refused without the package of another platform", () => {
    const broken = without("node_modules/@esbuild/darwin-arm64");
    expect(missingEntries(broken)).toEqual([]);
    expect(unresolvedOptional(broken).join("\n")).toContain(" -> @esbuild/darwin-arm64");
  });
});
