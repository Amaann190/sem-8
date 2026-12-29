// The clean-up of the browser tests must not leave a database process behind. This one runs with Vitest, not Playwright.
// Run: npx vitest run tests/e2e/setup/stop-postgres.test.ts
import { mkdtempSync, rmSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { expect, it } from "vitest";
import { isPortInUse } from "./checks";
import { detachFromLibrary, stopWindowsPostgres } from "./stop-postgres";

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer().once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

// Only Windows has the fault: elsewhere embedded-postgres asks the database to stop, and does not kill it.
it.runIf(process.platform === "win32")("lets the database shut itself down and frees its port", async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "agencyos-e2e-stop-"));
  const dataDir = path.join(temp, "postgres");
  const port = await freePort();
  let log = "";
  const collect = (message: unknown) => void (log += String(message));
  const postgres = new EmbeddedPostgres({
    databaseDir: dataDir, user: "agency", password: "only-for-this-test", port, persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: collect, onError: collect,
  });
  const client = postgres.getPgClient();
  try {
    await postgres.initialise();
    await postgres.start();
    detachFromLibrary(postgres);
    await client.connect();
    expect(await isPortInUse(port)).toBe(true);

    // The clean-up of the library must leave it alone now. It runs on Ctrl+C, at the same time as ours.
    await postgres.stop();
    expect((await client.query("select 1 as one")).rows).toEqual([{ one: 1 }]);

    stopWindowsPostgres(dataDir);
    expect(await isPortInUse(port)).toBe(false);
    // Written by the main process when all others have ended. A killed database never gets to it.
    await expect.poll(() => log, { timeout: 5000 }).toContain("database system is shut down");
    // Any other way first writes all data to disk, which can take longer than the time limit on a busy machine.
    expect(log).toContain("received immediate shutdown request");
    stopWindowsPostgres(dataDir); // a second call has nothing to do
  } finally {
    stopWindowsPostgres(dataDir);
    rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});
