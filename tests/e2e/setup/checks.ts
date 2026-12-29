import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";

/** Throws when the built app is not in `distDir`. The suite tests what is built; it never builds by itself. */
export function requireBuild(distDir: string): void {
  const missing = ["index.mjs", path.join("public", "index.html")].filter((file) => !existsSync(path.join(distDir, file)));
  if (missing.length === 0) return;
  throw new Error(
    `The built app is missing: ${missing.map((file) => path.join(distDir, file)).join(" and ")}. ` +
      "Run `npm run build` first, or `npm run test:e2e`, which builds and then tests.",
  );
}

/** Throws when something answers on the port. A running server or database is never reused and never stopped. */
export async function requireFreePort(port: number, variable: string, use: string): Promise<void> {
  if (!(await isPortInUse(port))) return;
  throw new Error(
    `Port ${port} is already in use, and the browser tests need it for ${use}. ` +
      `Stop the program that uses it (it may be left over from a stopped test run), or set ${variable} to a free port.`,
  );
}

export async function isPortInUse(port: number): Promise<boolean> {
  const answers = await Promise.all(["127.0.0.1", "::1"].map((host) => isListening(host, port)));
  return answers.includes(true);
}

function isListening(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.setTimeout(2000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
