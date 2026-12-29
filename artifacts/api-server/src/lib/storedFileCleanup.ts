// Removes an uploaded file once nothing in the database refers to it any more.
//
// The same upload can be shown from many places: task attachments are copied into content posts, and links sit in
// text columns, JSON lists, report snapshots and free text. So the check does not work from a list of columns. It asks
// Postgres which tables exist and searches the text form of every whole row for the file name, which also covers
// soft-deleted rows, logs and any table or column added later.
//
// Keeping an orphan is harmless, losing a file that is still shown is not: any doubt or error keeps the file.
import { db, storedFilesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import { isDraining } from "./shutdown";
import { getStorageProvider } from "./storage";

export type FileCleanupOutcome = "removed" | "still-referenced" | "not-an-upload" | "stopped" | "failed";

/** Used when a call gives no options. Past the search time limit Postgres gives up and the file is kept. */
export const cleanupDefaults: Required<CleanupOptions> = { graceMs: 30_000, searchTimeoutMs: 10_000 };

// Every upload gets a random UUID name, whatever path stored it. Anything else in the folder was not put there by the
// app and is never removed. The address must be this server's own (no host), otherwise it is somebody else's file.
const UPLOAD_URL =
  /^\/api(?:\/v1)?\/uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,10})$/i;

/** The stored file name behind an upload link, or null when the link is not one of our uploads. */
export function uploadedFileName(url: unknown): string | null {
  return typeof url === "string" ? (UPLOAD_URL.exec(url.trim())?.[1] ?? null) : null;
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const quoteLiteral = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * The name of a table with a row that mentions the file, or null when there is none. All tables are searched by one
 * statement, so a link that moves from one table to another meanwhile cannot slip through between two searches.
 */
export async function findFileReference(
  filename: string,
  searchTimeoutMs = cleanupDefaults.searchTimeoutMs,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.trunc(searchTimeoutMs)}`));
    // stored_files is the register of the files themselves, not a use of them.
    const tables = await tx.execute<{ name: string }>(sql`
      SELECT c.relname::text AS name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'm', 'f') AND c.relname <> 'stored_files'
       ORDER BY c.relname`);
    if (tables.rows.length === 0) throw new Error("No tables found to search for file references");

    const needle = quoteLiteral(filename.toLowerCase());
    const searches = tables.rows.map(
      ({ name }) =>
        `(SELECT ${quoteLiteral(name)}::text AS name FROM public.${quoteIdent(name)} AS whole_row_
           WHERE strpos(lower(whole_row_::text), ${needle}) > 0 LIMIT 1)`,
    );
    const hit = await tx.execute<{ name: string }>(sql.raw(`${searches.join("\nUNION ALL\n")}\nLIMIT 1`));
    return hit.rows[0]?.name ?? null;
  });
}

export interface CleanupOptions {
  /** Pause between the two searches. */
  graceMs?: number;
  /** Longest a single search may run. */
  searchTimeoutMs?: number;
}

let lastTurn: Promise<unknown> = Promise.resolve();

/**
 * Runs one cleanup step at a time. Every search reads all tables, so many deletions at once would otherwise take the
 * database connections that requests need.
 */
function takeTurn<T>(step: () => Promise<T>): Promise<T> {
  const turn = lastTurn.then(step);
  lastTurn = turn.catch(() => {}); // a failed step does not stop the ones behind it
  return turn;
}

/**
 * Removes the file behind `url` from storage and from `stored_files`, unless a row refers to it. Call it after the row
 * that held the link is gone. It searches twice: a request that was still saving the link during the first search has
 * finished by the second. The pause is outside the turns, so cleanups wait side by side. Never throws: a failure is
 * logged and the file stays, as it does when the server shuts down before the cleanup is done.
 */
export async function removeUnreferencedUpload(url: unknown, options: CleanupOptions = {}): Promise<FileCleanupOutcome> {
  const filename = uploadedFileName(url);
  if (!filename) return "not-an-upload";
  const { graceMs, searchTimeoutMs } = { ...cleanupDefaults, ...options };

  /** One search, and the removal when `remove` is set. Null: nothing refers to the file and it is still there. */
  const step = async (remove: boolean): Promise<FileCleanupOutcome | null> => {
    // The database pool is about to close: start nothing new.
    if (isDraining()) {
      logger.info({ filename }, "The server is shutting down; an uploaded file was not checked and stays");
      return "stopped";
    }
    const usedIn = await findFileReference(filename, searchTimeoutMs);
    if (usedIn) {
      logger.info({ filename, usedIn }, "Kept an uploaded file that is still in use");
      return "still-referenced";
    }
    if (!remove) return null;
    // Disk first: if this fails the register still knows the file. The register row has to go as well, because old
    // rows carry a copy of the content that the download handler serves and writes back to disk. A download between
    // the two steps may have done just that, so the disk is cleared once more.
    const storage = getStorageProvider();
    await storage.deleteFile(filename);
    await db.delete(storedFilesTable).where(eq(storedFilesTable.filename, filename));
    await storage.deleteFile(filename);
    logger.info({ filename }, "Removed an uploaded file that nothing refers to any more");
    return "removed";
  };

  try {
    const early = await takeTurn(() => step(false));
    if (early) return early;
    // unref: a waiting cleanup does not hold up a shutdown.
    await new Promise<void>((resolve) => void setTimeout(resolve, graceMs).unref());
    return (await takeTurn(() => step(true))) ?? "failed";
  } catch (err) {
    logger.error({ err, filename }, "Could not remove an uploaded file; it may still be stored");
    return "failed";
  }
}

const running = new Set<Promise<FileCleanupOutcome>>();

/** Starts the removal in the background, so a request never waits for it. */
export function scheduleUploadCleanup(url: unknown): void {
  const cleanup = removeUnreferencedUpload(url).finally(() => running.delete(cleanup));
  running.add(cleanup);
}

/** Resolves when every cleanup started so far has ended (for tests). */
export async function uploadCleanupsFinished(): Promise<void> {
  await Promise.all(running);
}
