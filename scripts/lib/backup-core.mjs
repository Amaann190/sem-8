// Backup and restore of the Postgres data and the uploads folder (scripts/backup.mjs, scripts/restore.mjs).
//
// This is a DATA backup: the schema is not stored, it comes from the migrations in lib/db/drizzle, so a backup is
// restored with the code version it was taken with. It needs only Node and `pg` (no pg_dump).
//
// Layout of one backup folder:
//   manifest.json                       written last; a folder without it (or named *.partial) is not a backup
//   tables/<schema>.<table>.ndjson.gz   one row per line, as JSON text produced by Postgres
//   uploads/...                         copy of UPLOADS_DIR
//
// Row text is never parsed in Node: JSON.parse would round large numbers.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createGunzip, createGzip } from "node:zlib";
import pg from "pg";

export const FORMAT_VERSION = 1;
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATIONS_FOLDER = path.join(REPO_ROOT, "lib", "db", "drizzle");
const MIGRATIONS_TABLE = { schema: "drizzle", name: "__drizzle_migrations" };

const BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_ROWS = 1000;
// A cursor fetches by row count, not by size, so rows are read in groups of similar width. The product of the two
// numbers is the most one fetch can bring into memory; rows above the last limit come one at a time.
const WIDTH_GROUPS = [
  { maxBytes: 4 * 1024, rows: 1000 },
  { maxBytes: 256 * 1024, rows: 16 },
  { maxBytes: null, rows: 1 },
];
// A row arrives as one JavaScript string, and those end at about 512 MB. Past that the database driver throws where
// nothing can catch it, so a row this wide is refused by name before it is fetched.
const MAX_ROW_BYTES = 400 * 1024 * 1024;

/** An expected refusal: the message is complete and safe to print. */
export class BackupError extends Error {}

const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
const qualified = (table) => `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`;
const label = (table) => `${table.schema}.${table.name}`;

/** Text for an error without row data: Postgres data errors (classes 22 and 23) can quote the offending value. */
export function describeError(err) {
  if (typeof err?.code === "string" && /^[0-9A-Z]{5}$/.test(err.code) && err.severity) {
    const where = ["table", "column", "constraint"].filter((k) => err[k]).map((k) => `${k} ${err[k]}`).join(", ");
    const text = /^2[23]/.test(err.code) ? "the data was rejected" : err.message;
    return `Postgres error ${err.code}${where ? ` (${where})` : ""}: ${text}`;
  }
  return err?.message || err?.code || String(err);
}

/** True when the server or the network ended the connection (as opposed to a statement that failed). */
function isConnectionLoss(err) {
  return (
    /^(08...|57P0[1-3]|ECONNRESET|EPIPE|ETIMEDOUT)$/.test(err?.code || "") ||
    /connection terminated|not queryable|connection error/i.test(err?.message || "")
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings

/** The app's own TypeScript helpers, bundled on the fly (same approach as scripts/migrate.mjs). */
export async function loadAppCode() {
  const { build } = await import("esbuild");
  const outDir = fs.mkdtempSync(path.join(tmpdir(), "agencyos-backup-"));
  try {
    const outfile = path.join(outDir, "app-code.mjs");
    await build({
      stdin: {
        contents: `
          export { runMigrations } from "./lib/db/src/migrate";
          export { loadDotEnv, resolveDatabaseConnection } from "./lib/db/src/connection";
          export { resolveUploadsDir } from "./artifacts/api-server/src/lib/uploadsDir";`,
        resolveDir: REPO_ROOT,
        loader: "ts",
      },
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      external: ["pg-native"],
      logLevel: "error",
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    });
    return await import(pathToFileURL(outfile).href);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

/** Database and uploads folder from the environment (and .env, like the app). */
export async function resolveSettings() {
  const app = await loadAppCode();
  app.loadDotEnv();
  const databaseUrl = (process.env.DATABASE_URL || "").trim();
  if (!databaseUrl) throw new BackupError("DATABASE_URL is not set.");
  // The app prefers these two over DATABASE_URL. Working on another database than the app does would go unnoticed.
  for (const name of ["NEON_DATABASE_URL", "SUPABASE_DATABASE_URL"]) {
    const other = (process.env[name] || "").trim();
    if (other && other !== databaseUrl) {
      throw new BackupError(
        `${name} is set to a different value than DATABASE_URL, and the app would use ${name}. Unset it or make both the same, so it is clear which database is meant.`,
      );
    }
  }
  return {
    databaseUrl,
    connection: app.resolveDatabaseConnection(databaseUrl),
    uploadsDir: path.resolve(app.resolveUploadsDir()),
    runMigrations: app.runMigrations,
  };
}

async function withClient(connection, fn) {
  const client = new pg.Client({
    connectionString: connection.connectionString,
    ssl: connection.ssl,
    connectionTimeoutMillis: 15000,
  });
  // Without a listener a dropped connection would crash the process; the cause is reported below.
  let lost = null;
  client.on("error", (err) => (lost ??= err));
  await client.connect();
  try {
    return await fn(client);
  } catch (err) {
    if (!lost && !isConnectionLoss(err)) throw err;
    const failure = new BackupError(`The connection to the database was lost (${describeError(lost ?? err)}).`);
    failure.commitUnknown = err?.commitUnknown;
    throw failure;
  } finally {
    await client.end().catch(() => {});
  }
}

/** Runs `fn` in one transaction. Settings are LOCAL so they also work through a transaction-mode pooler. */
async function inTransaction(client, begin, fn) {
  let committing = false;
  await client.query(begin);
  try {
    // Only pg_catalog on the path: type, table and constraint definitions then come out fully qualified.
    await client.query(`
      SET LOCAL search_path = pg_catalog;
      SET LOCAL timezone = 'UTC';
      SET LOCAL datestyle = 'ISO, MDY';
      SET LOCAL intervalstyle = 'postgres';
      SET LOCAL extra_float_digits = 1;
      SET LOCAL bytea_output = 'hex';
      SET LOCAL row_security = off;
      SET LOCAL statement_timeout = 0;
      SET LOCAL lock_timeout = '60s';
      SET LOCAL idle_in_transaction_session_timeout = 0`);
    const result = await fn();
    committing = true;
    await client.query("COMMIT");
    return result;
  } catch (err) {
    // A connection that breaks during COMMIT leaves it open whether the server still carried it out.
    if (committing && isConnectionLoss(err)) err.commitUnknown = true;
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Catalog

async function listPublicTables(client) {
  const { rows } = await client.query(`
    SELECT 'public' AS schema, c.relname::text AS name
      FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     ORDER BY c.relname`);
  return rows;
}

async function listColumns(client, table) {
  const { rows } = await client.query(
    `SELECT a.attname::text AS name,
            format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS "notNull",
            pg_get_serial_sequence($1, a.attname::text) IS NOT NULL AS sequence
       FROM pg_attribute a
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      ORDER BY a.attnum`,
    [qualified(table)],
  );
  return rows;
}

async function listConstraints(client, type) {
  const { rows } = await client.query(
    `SELECT 'public' AS schema, c.relname::text AS name, k.conname::text AS conname, pg_get_constraintdef(k.oid) AS def
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
      WHERE c.relnamespace = 'public'::regnamespace AND k.contype = $1 AND k.conparentid = 0
      ORDER BY c.relname, k.conname`,
    [type],
  );
  return rows;
}

async function listEnums(client) {
  const { rows } = await client.query(`
    SELECT t.typname::text AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
     WHERE t.typnamespace = 'public'::regnamespace
     GROUP BY t.typname ORDER BY t.typname`);
  return rows;
}

/** Columns whose type is neither built in nor an enum in `public` (a domain, an extension type): restore cannot create it. */
async function listForeignTypes(client) {
  const { rows } = await client.query(`
    SELECT c.relname || '.' || a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_type t ON t.oid = a.atttypid
      JOIN pg_type e ON e.oid = CASE WHEN t.typcategory = 'A' AND t.typelem <> 0 THEN t.typelem ELSE t.oid END
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
       AND e.typnamespace <> 'pg_catalog'::regnamespace
       AND NOT (e.typtype = 'e' AND e.typnamespace = 'public'::regnamespace)
     ORDER BY 1`);
  return rows;
}

async function countRows(client, table) {
  const { rows } = await client.query(`SELECT count(*)::text AS n FROM ${qualified(table)}`);
  return Number(rows[0].n);
}

async function readAppliedMigrations(client) {
  const { rows: found } = await client.query("SELECT to_regclass($1) IS NOT NULL AS ok", [qualified(MIGRATIONS_TABLE)]);
  if (!found[0].ok) return [];
  const { rows } = await client.query(
    `SELECT hash, created_at::text AS created_at FROM ${qualified(MIGRATIONS_TABLE)} ORDER BY created_at, id`,
  );
  return rows;
}

/** What the migrations in this checkout will record (drizzle stores the SHA-256 of each .sql file). */
function readRepoMigrations(folder) {
  const journal = JSON.parse(fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8"));
  return journal.entries.map((entry) => ({
    hash: createHash("sha256").update(fs.readFileSync(path.join(folder, `${entry.tag}.sql`), "utf8")).digest("hex"),
    created_at: String(entry.when),
  }));
}

const sameMigrations = (a, b) =>
  a.length === b.length && a.every((m, i) => m.hash === b[i].hash && m.created_at === b[i].created_at);

// JSON columns travel as text inside the row. Otherwise a JSON `null` could not be told from an SQL NULL, and a `json`
// value stored with line breaks would break the one-row-per-line format.
const isJsonType = (type) => /^jsonb?(\[\])*$/.test(type);

// ---------------------------------------------------------------------------------------------------------------------
// Files

/** Passes data through while computing its size and SHA-256. */
function hashingStream() {
  const hash = createHash("sha256");
  let size = 0;
  const stream = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      size += chunk.length;
      callback(null, chunk);
    },
  });
  return { stream, result: () => ({ size, sha256: hash.digest("hex") }) };
}

async function hashFile(file) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest("hex") };
}

/** Creates `dir` and its missing parents one by one, noting each one it really created. */
async function ensureDir(dir, created) {
  if (fs.existsSync(dir)) return;
  await ensureDir(path.dirname(dir), created);
  try {
    await fs.promises.mkdir(dir);
    created.dirs.push(dir);
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
  }
}

/** Copies one file, never over an existing one. What it creates is noted in `created` before any data is written. */
async function copyFileHashed(from, to, created, mode) {
  await ensureDir(path.dirname(to), created);
  const target = await fs.promises.open(to, "wx", mode);
  created.files.push(to);
  const hashing = hashingStream();
  try {
    await pipeline(fs.createReadStream(from), hashing.stream, target.createWriteStream());
  } finally {
    await target.close().catch(() => {}); // already closed after success; Windows cannot delete an open file
  }
  return hashing.result();
}

/** Removes exactly the files and folders in `created`; a folder that holds anything else stays. */
async function removeCreated(created, warn) {
  for (const file of created.files) {
    await fs.promises.unlink(file).catch((err) => {
      if (err?.code !== "ENOENT") warn(`could not remove ${file} (${err?.code}); delete it before the next restore`);
    });
  }
  // Parents were created before their children.
  for (const dir of [...created.dirs].reverse()) await fs.promises.rmdir(dir).catch(() => {});
}

/** Every regular file below `dir`, as paths relative to it with forward slashes. */
async function listFiles(dir, warn, prefix = "") {
  const files = [];
  for (const entry of await fs.promises.readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!isPlainRelativePath(rel)) warn(`uploads: ${JSON.stringify(rel)} has a name that cannot be restored safely and was not copied`);
    else if (entry.isDirectory()) files.push(...(await listFiles(dir, warn, rel)));
    else if (entry.isFile()) files.push(rel);
    else warn(`uploads: ${rel} is a link or special file and was not copied`);
  }
  return files.sort();
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * True for "a/b.txt": relative, forward slashes only, no drive letter, no empty, "." or ".." segment. A path is judged
 * as written, because "../uploads/x" resolves to somewhere inside a folder that happens to be called "uploads".
 */
function isPlainRelativePath(rel) {
  if (typeof rel !== "string" || /[\\\0]/.test(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split("/").every(
    (part) => part !== "" && part !== "." && part !== ".." && !(process.platform === "win32" && /:|[. ]$/.test(part)),
  );
}

/** Joins a manifest path (already checked by checkManifest) to its folder. */
function safeJoin(base, rel) {
  const full = path.resolve(base, rel);
  if (!isPlainRelativePath(rel) || !isInside(full, base)) throw new BackupError("The manifest contains an unsafe file path.");
  return full;
}

// ---------------------------------------------------------------------------------------------------------------------
// Backup

/** Yields the rows of a table one by one as NDJSON lines, through server-side cursors with a bounded fetch size. */
async function* readTable(client, table, columns, counter, maxRowBytes = MAX_ROW_BYTES) {
  const list = columns.map((c) => (isJsonType(c.type) ? `${quoteIdent(c.name)}::text AS ${quoteIdent(c.name)}` : quoteIdent(c.name)));
  // OFFSET 0 keeps Postgres from building the text of a row twice (for the width test and for the output).
  const lines = `(SELECT row_to_json(t)::text AS line FROM (SELECT ${list.join(", ")} FROM ${qualified(table)}) t OFFSET 0) l`;
  const groups = WIDTH_GROUPS.map((group, i) => {
    const conditions = [];
    if (i > 0) conditions.push(`octet_length(line) > ${WIDTH_GROUPS[i - 1].maxBytes}`);
    if (group.maxBytes) conditions.push(`octet_length(line) <= ${group.maxBytes}`);
    return { rows: group.rows, where: conditions.join(" AND ") };
  });
  // One extra scan tells which groups have rows at all (for most tables that is only the first) and the widest row.
  const { rows: found } = await client.query(
    `SELECT ${groups.map((g, i) => `coalesce(bool_or(${g.where}), false) AS g${i}`).join(", ")}, coalesce(max(octet_length(line)), 0)::float8 AS widest FROM ${lines}`,
  );
  if (found[0].widest > maxRowBytes) {
    const mb = (bytes) => `${Math.ceil(bytes / (1024 * 1024))} MB`;
    throw new BackupError(
      `Table ${label(table)} has a row of ${mb(found[0].widest)}, more than this script can read (${mb(maxRowBytes)} per row), so no backup was made. Use pg_dump or a Neon restore point for this database, or move that value out of the row.`,
    );
  }
  for (const [i, group] of groups.entries()) {
    if (!found[0][`g${i}`]) continue;
    await client.query(`DECLARE backup_cursor NO SCROLL CURSOR FOR SELECT line FROM ${lines} WHERE ${group.where}`);
    for (;;) {
      const { rows } = await client.query(`FETCH FORWARD ${group.rows} FROM backup_cursor`);
      if (rows.length === 0) break;
      for (const { line } of rows) {
        counter.rows += 1;
        if (line.includes("/api/uploads/")) counter.uploadReferences += 1;
        yield `${line}\n`;
      }
    }
    await client.query("CLOSE backup_cursor");
  }
}

async function backupDatabase(connection, dir, warn, maxRowBytes) {
  return withClient(connection, (client) =>
    inTransaction(client, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", async () => {
      const migrations = await readAppliedMigrations(client);
      if (migrations.length === 0) {
        throw new BackupError(
          "This database has no recorded migrations, so a data backup of it could not be restored. Take a Neon restore point or a pg_dump instead, or start the current version of the app on it first.",
        );
      }
      await fs.promises.mkdir(path.join(dir, "tables"));
      const tables = [];
      const sequences = [];
      let uploadReferences = 0;
      for (const table of [...(await listPublicTables(client)), MIGRATIONS_TABLE]) {
        const columns = await listColumns(client, table);
        const file = `tables/${encodeURIComponent(label(table))}.ndjson.gz`;
        const counter = { rows: 0, uploadReferences: 0 };
        const hashing = hashingStream();
        await pipeline(
          // Holds back the cursor until gzip has taken the row, so wide rows do not pile up.
          Readable.from(readTable(client, table, columns, counter, maxRowBytes), { highWaterMark: 1 }),
          createGzip(),
          hashing.stream,
          fs.createWriteStream(path.join(dir, file), { flags: "wx", mode: 0o600 }),
        );
        uploadReferences += counter.uploadReferences;
        tables.push({ schema: table.schema, name: table.name, rows: counter.rows, file, ...hashing.result(), columns });

        for (const column of columns.filter((c) => c.sequence)) {
          const { rows } = await client.query("SELECT pg_get_serial_sequence($1, $2) AS seq", [qualified(table), column.name]);
          const { rows: state } = await client.query(`SELECT last_value::text AS value, is_called AS called FROM ${rows[0].seq}`);
          sequences.push({ schema: table.schema, table: table.name, column: column.name, ...state[0] });
        }
      }
      const { rows: loose } = await client.query(`
        SELECT c.relname::text AS name FROM pg_class c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
           AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i'))`);
      for (const seq of loose) warn(`sequence ${seq.name} belongs to no table column and is not in the backup`);
      const checks = (await listConstraints(client, "c")).map((c) => ({ table: c.name, name: c.conname }));
      for (const { column, type } of await listForeignTypes(client)) {
        warn(`column ${column} has the type ${type}, which restore cannot create; it must exist in the target database first`);
      }
      return { data: { migrations, enums: await listEnums(client), tables, sequences, checks }, uploadReferences };
    }),
  );
}

async function backupUploads(uploadsDir, dir, warn) {
  const files = [];
  const created = { files: [], dirs: [] };
  for (const rel of await listFiles(uploadsDir, warn)) {
    const target = path.join(dir, "uploads", rel);
    try {
      files.push({ path: rel, ...(await copyFileHashed(path.join(uploadsDir, rel), target, created, 0o600)) });
    } catch (err) {
      if (err?.code !== "ENOENT" || fs.existsSync(path.join(uploadsDir, rel))) throw err;
      await fs.promises.rm(target, { force: true });
      warn(`uploads: ${rel} was deleted while the backup ran`);
    }
  }
  return files;
}

/**
 * Writes one backup folder below `outDir` and returns { dir, manifest, warnings }. The database is read in one
 * snapshot first and the uploads after it, so every file a saved row points to is there unless it was deleted meanwhile.
 * A missing uploads folder is an error unless `skipUploads` is set: a nightly job with a wrong path must not look fine.
 */
export async function createBackup({ connection, uploadsDir, outDir, skipUploads = false, now = new Date(), log = () => {}, maxRowBytes }) {
  if (!skipUploads && !fs.statSync(uploadsDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new BackupError(
      `The uploads folder ${uploadsDir} does not exist, so no backup was made. Run this on the server that has the uploads disk and set UPLOADS_DIR like the app does, or pass --no-uploads to save the database only.`,
    );
  }
  if (isInside(outDir, uploadsDir)) {
    throw new BackupError("The backup folder may not be inside the uploads folder (it would be served to users and back itself up). Choose another --out.");
  }
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dir = path.join(path.resolve(outDir), `agencyos-${stamp}`);
  if (fs.existsSync(dir)) throw new BackupError(`${dir} already exists.`);
  const partial = `${dir}.partial`;
  // Password hashes and salaries are in here: readable by the owner only.
  await fs.promises.mkdir(path.dirname(partial), { recursive: true });
  await fs.promises.mkdir(partial, { mode: 0o700 });

  const warnings = [];
  const warn = (message) => {
    warnings.push(message);
    log(`WARNING: ${message}`);
  };
  try {
    log("Reading the database...");
    const { data, uploadReferences } = await backupDatabase(connection, partial, warn, maxRowBytes);
    let uploads = [];
    if (skipUploads) {
      warn("--no-uploads: this backup has the database only, no uploaded files");
    } else {
      log("Copying the uploads folder...");
      uploads = await backupUploads(uploadsDir, partial, warn);
      if (uploads.length === 0) {
        const references = uploadReferences > 0 ? `, but ${uploadReferences} database row(s) link to uploaded files` : "";
        warn(`the uploads folder ${uploadsDir} has no files to back up${references}. Check that UPLOADS_DIR is the folder the app uses.`);
      }
    }
    const manifest = { format: FORMAT_VERSION, createdAt: now.toISOString(), ...data, uploadsSkipped: skipUploads, uploads };
    await fs.promises.writeFile(path.join(partial, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    await fs.promises.rename(partial, dir);
    return { dir, manifest, warnings };
  } catch (err) {
    await fs.promises.rm(partial, { recursive: true, force: true });
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Restore

const IDENT = '(?:[a-z_][a-z0-9_]*|"(?:[^"\\0]|"")+")';
/** What format_type() can produce: numeric(14,2), timestamp(3) with time zone, public."Old kind"[] ... */
const TYPE_PATTERN = new RegExp(`^(?:${IDENT}\\.)?${IDENT}(?: [a-z]+)*(?:\\(\\d+(?:,-?\\d+)?\\))?(?: [a-z]+)*(?:\\[\\])*$`);

/**
 * Checks the shape of every manifest value that later reaches SQL or a file path. A backup may have been stored where
 * others can write, and its hashes only protect the files, not the manifest itself. Names are also always quoted, and
 * column types are additionally resolved by Postgres (assertTypesExist) before they are used.
 */
function checkManifest(manifest) {
  const bad = (what) => new BackupError(`manifest.json is damaged or was changed: ${what}. Nothing was changed.`);
  const isName = (v) => typeof v === "string" && v !== "" && !v.includes("\0") && Buffer.byteLength(v) <= 63;
  const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
  const isFile = (f) => isCount(f?.size) && /^[0-9a-f]{64}$/.test(f?.sha256);

  for (const key of ["migrations", "enums", "tables", "sequences", "checks", "uploads"]) {
    if (!Array.isArray(manifest[key])) throw bad(`the section "${key}" is missing`);
  }
  if (!/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(manifest.createdAt)) throw bad("createdAt is not a time");
  if (!manifest.migrations.every((m) => /^[0-9a-f]{64}$/.test(m?.hash) && /^\d+$/.test(m?.created_at))) throw bad("the migration list is not valid");
  if (!manifest.enums.every((e) => isName(e?.name) && Array.isArray(e.labels) && e.labels.every(isName))) throw bad("an enum type is not valid");

  const sequenceColumns = new Set();
  const tables = new Set();
  for (const table of manifest.tables) {
    const known = table?.schema === "public" || (table?.schema === MIGRATIONS_TABLE.schema && table?.name === MIGRATIONS_TABLE.name);
    if (!known || !isName(table.name) || tables.has(label(table))) throw bad("a table name is not valid");
    tables.add(label(table));
    const name = JSON.stringify(table.name);
    if (!isCount(table.rows) || !isFile(table)) throw bad(`the entry of table ${name} is not valid`);
    if (!isPlainRelativePath(table.file) || !/^tables\/[^/]+$/.test(table.file)) throw bad(`table ${name} has an unsafe file path`);
    if (!Array.isArray(table.columns)) throw bad(`table ${name} has no column list`);
    const columns = new Set();
    for (const column of table.columns) {
      if (!isName(column?.name) || columns.has(column.name)) throw bad(`a column name of table ${name} is not valid`);
      columns.add(column.name);
      if (typeof column.type !== "string" || column.type.length > 200 || !TYPE_PATTERN.test(column.type)) {
        throw bad(`column ${name}.${JSON.stringify(column.name)} has an invalid type ${JSON.stringify(column.type)}`);
      }
      if (typeof column.notNull !== "boolean" || typeof column.sequence !== "boolean") throw bad(`a column of table ${name} is not valid`);
      if (column.sequence) sequenceColumns.add(JSON.stringify([table.schema, table.name, column.name]));
    }
  }
  for (const seq of manifest.sequences) {
    const owned = sequenceColumns.has(JSON.stringify([seq?.schema, seq?.table, seq?.column]));
    if (!owned || !/^-?\d{1,19}$/.test(seq.value) || typeof seq.called !== "boolean") throw bad("a sequence is not valid");
  }
  if (!manifest.checks.every((c) => isName(c?.table) && isName(c?.name))) throw bad("the constraint list is not valid");
  for (const file of manifest.uploads) {
    if (!isPlainRelativePath(file?.path)) throw bad(`the uploaded file path ${JSON.stringify(file?.path)} is unsafe`);
    if (!isFile(file)) throw bad("the entry of an uploaded file is not valid");
  }
}

/** Reads the manifest, checks its contents, and checks every file against it. */
export async function verifyBackup(dir) {
  let manifest;
  try {
    manifest = JSON.parse(await fs.promises.readFile(path.join(dir, "manifest.json"), "utf8"));
  } catch (err) {
    throw new BackupError(`${dir} is not a complete backup: manifest.json is missing or unreadable (${err?.code || "not valid JSON"}).`);
  }
  if (manifest?.format !== FORMAT_VERSION) {
    throw new BackupError(`Unknown backup format ${manifest?.format}; this script reads format ${FORMAT_VERSION}.`);
  }
  checkManifest(manifest);
  const files = [
    ...manifest.tables.map((t) => ({ rel: t.file, full: safeJoin(dir, t.file), expected: t })),
    ...manifest.uploads.map((f) => ({ rel: `uploads/${f.path}`, full: safeJoin(path.join(dir, "uploads"), f.path), expected: f })),
  ];
  const problems = [];
  for (const { rel, full, expected } of files) {
    try {
      const actual = await hashFile(full);
      if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) problems.push(`${rel} was changed or damaged`);
    } catch (err) {
      problems.push(`${rel} cannot be read (${err?.code || err?.message})`);
    }
  }
  if (problems.length > 0) {
    throw new BackupError(
      `The backup failed its integrity check; nothing was changed:\n  ${problems.slice(0, 20).join("\n  ")}${problems.length > 20 ? `\n  ... and ${problems.length - 20} more` : ""}`,
    );
  }
  return manifest;
}

async function tablesWithRows(client) {
  const found = [];
  for (const table of await listPublicTables(client)) {
    const { rows } = await client.query(`SELECT EXISTS (SELECT 1 FROM ${qualified(table)}) AS filled`);
    if (rows[0].filled) found.push(table.name);
  }
  return found;
}

async function listEntries(dir) {
  try {
    return await fs.promises.readdir(dir);
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
}

const receivedData = (what) =>
  new BackupError(
    `The target received data while the restore was running; nothing was changed: ${what}. Stop the app and everything else that uses the target, then restore into a new, empty database and uploads folder.`,
  );

async function assertEmptyTarget(client, uploadsDir) {
  const found = [];
  const filled = await tablesWithRows(client);
  if (filled.length > 0) {
    found.push(`the database has rows in ${filled.length} table(s): ${filled.slice(0, 10).join(", ")}${filled.length > 10 ? ", ..." : ""}`);
  }
  const entries = await listEntries(uploadsDir);
  if (entries.length > 0) found.push(`the uploads folder ${uploadsDir} has ${entries.length} item(s)`);
  if (found.length > 0) {
    throw new BackupError(
      `The target is not empty; nothing was changed:\n  ${found.join("\n  ")}\nRestore into a new, empty database and an empty or missing uploads folder.`,
    );
  }
}

/** Splits a gzipped NDJSON file at LF bytes only (readline would also split at U+2028, which JSON text may contain). */
async function* readLines(file) {
  const source = fs.createReadStream(file);
  const gunzip = createGunzip();
  source.on("error", (err) => gunzip.destroy(err));
  let pending = [];
  for await (const chunk of source.pipe(gunzip)) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      pending.push(chunk.subarray(start, end));
      yield Buffer.concat(pending).toString("utf8");
      pending = [];
      start = end + 1;
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  }
  if (pending.length > 0) throw new BackupError(`${path.basename(file)} ends in the middle of a row.`);
}

async function loadTable(client, table, file) {
  const names = table.columns.map((c) => quoteIdent(c.name)).join(", ");
  const values = table.columns.map((c) => `r.${quoteIdent(c.name)}${isJsonType(c.type) ? `::${c.type}` : ""}`).join(", ");
  const definition = table.columns.map((c) => `${quoteIdent(c.name)} ${isJsonType(c.type) ? "text" : c.type}`).join(", ");
  const insert = `INSERT INTO ${qualified(table)} (${names}) OVERRIDING SYSTEM VALUE
    SELECT ${values} FROM json_to_recordset($1::json) AS r(${definition})`;

  let batch = [];
  let size = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await client.query(insert, [`[${batch.join(",")}]`]);
    batch = [];
    size = 0;
  };
  for await (const line of readLines(file)) {
    const bytes = Buffer.byteLength(line);
    if (batch.length > 0 && (batch.length >= BATCH_ROWS || size + bytes > BATCH_BYTES)) await flush();
    batch.push(line);
    size += bytes;
  }
  await flush();
}

/**
 * Refuses the backup when Postgres does not know one of its column types. `pending` are enum types the restore will
 * create. The type is passed as a parameter; to_regtype() accepts a type and nothing else.
 */
async function assertTypesExist(client, manifest, pending = []) {
  const { rows } = await client.query("SELECT 'public.' || quote_ident(n) AS type FROM unnest($1::text[]) n", [pending.map((e) => e.name)]);
  const known = new Set(rows.map((r) => r.type));
  for (const table of manifest.tables) {
    for (const { name, type } of table.columns) {
      if (known.has(type.replace(/(\[\])+$/, ""))) continue;
      const exists = await client.query("SELECT to_regtype($1) IS NOT NULL AS ok", [type]).then(
        (res) => res.rows[0].ok,
        (err) => {
          if (/^(42|0A|22)/.test(err?.code || "")) return false; // older servers raise instead of returning NULL
          throw err;
        },
      );
      if (!exists) {
        throw new BackupError(`Column ${table.name}.${name} has the type ${JSON.stringify(type)}, which this database does not have. Nothing was changed. If the type comes from an extension or a domain, create it in the target first.`);
      }
      known.add(type);
    }
  }
}

/**
 * Creates the enum types and labels an upgraded source had and the migrations do not. Runs before the load
 * transaction, because Postgres does not allow a new label to be used in the transaction that adds it.
 */
async function createMissingEnums(client, manifest, warn) {
  const existing = new Map((await listEnums(client)).map((e) => [e.name, e.labels]));
  for (const { name, labels } of manifest.enums) {
    const type = `public.${quoteIdent(name)}`;
    const present = existing.get(name);
    if (!present) {
      await client.query(`CREATE TYPE ${type} AS ENUM (${labels.map((l) => client.escapeLiteral(l)).join(", ")})`);
      warn(`enum type ${name} is not part of the migrations; recreated`);
      continue;
    }
    for (const [i, value] of labels.entries()) {
      if (present.includes(value)) continue;
      // Keep the source's order: it decides how the values sort.
      const position = i > 0 ? `AFTER ${client.escapeLiteral(labels[i - 1])}` : `BEFORE ${client.escapeLiteral(present[0])}`;
      await client.query(`ALTER TYPE ${type} ADD VALUE IF NOT EXISTS ${client.escapeLiteral(value)} ${position}`);
      warn(`enum label ${name}.${value} is not part of the migrations; added`);
    }
  }
}

/**
 * Makes the freshly migrated schema able to hold the saved rows. A database that was upgraded from an older version
 * differs from a new one: the converge step keeps unknown tables and columns, and migration 0003 leaves an advisory
 * CHECK off when old rows break it. Without this, exactly those databases could not be restored.
 */
async function matchSourceSchema(client, manifest, warn) {
  const existing = new Set((await listPublicTables(client)).map((t) => t.name));
  for (const table of manifest.tables.filter((t) => t.schema === "public")) {
    if (!existing.has(table.name)) {
      await client.query(`CREATE TABLE ${qualified(table)} ()`);
      warn(`table ${table.name} is not part of the migrations; recreated with its columns only (no keys, defaults or indexes)`);
    }
    const target = new Map((await listColumns(client, table)).map((c) => [c.name, c]));
    for (const column of table.columns) {
      const current = target.get(column.name);
      if (!current) {
        const identity = column.sequence ? " GENERATED BY DEFAULT AS IDENTITY" : "";
        await client.query(`ALTER TABLE ${qualified(table)} ADD COLUMN ${quoteIdent(column.name)} ${column.type}${identity}`);
        if (existing.has(table.name)) warn(`column ${table.name}.${column.name} is not part of the migrations; recreated without default or index`);
      } else if (current.type !== column.type) {
        throw new BackupError(`Column ${table.name}.${column.name} is ${current.type} here but was ${column.type} in the backup.`);
      } else if (current.notNull && !column.notNull) {
        await client.query(`ALTER TABLE ${qualified(table)} ALTER COLUMN ${quoteIdent(column.name)} DROP NOT NULL`);
        warn(`column ${table.name}.${column.name} allowed NULL in the source database; NOT NULL left off`);
      }
    }
  }
  const sourceChecks = new Set(manifest.checks.map((c) => `${c.table}.${c.name}`));
  for (const check of await listConstraints(client, "c")) {
    if (sourceChecks.has(`${check.name}.${check.conname}`)) continue;
    await client.query(`ALTER TABLE ${qualified(check)} DROP CONSTRAINT ${quoteIdent(check.conname)}`);
    warn(`CHECK ${check.conname} on ${check.name} did not exist in the source database; left off`);
  }
}

async function loadDatabase(client, manifest, dir, warn, log) {
  await inTransaction(client, "BEGIN", async () => {
    // The last word on "empty": checked again under locks that keep every other session out until the commit. The
    // migrations insert no rows (0000 to 0005 contain no INSERT; the backfill UPDATE in 0005 finds nothing in an empty
    // database), so any row here was written by somebody else and must not be deleted. A future migration that inserts
    // data has to be handled explicitly at this point.
    const before = await listPublicTables(client);
    if (before.length > 0) await client.query(`LOCK TABLE ${before.map(qualified).join(", ")} IN ACCESS EXCLUSIVE MODE`);
    const filled = await tablesWithRows(client);
    if (filled.length > 0) throw receivedData(`rows in ${filled.slice(0, 10).join(", ")}`);

    await matchSourceSchema(client, manifest, warn);

    // Foreign keys are dropped and re-created from their own definitions. That needs only table ownership (no
    // superuser), copes with cycles and self-references, and re-creating them checks every loaded row.
    const foreignKeys = await listConstraints(client, "f");
    for (const fk of foreignKeys) await client.query(`ALTER TABLE ${qualified(fk)} DROP CONSTRAINT ${quoteIdent(fk.conname)}`);

    // The bookkeeping table was filled by the migrations and has already been compared with the manifest.
    const publicTables = manifest.tables.filter((t) => t.schema === "public");
    for (const table of publicTables) {
      try {
        await loadTable(client, table, safeJoin(dir, table.file));
      } catch (err) {
        if (isConnectionLoss(err)) throw err;
        throw new BackupError(`Loading table ${table.name} failed: ${describeError(err)}`);
      }
    }
    for (const fk of foreignKeys) {
      await client.query(`ALTER TABLE ${qualified(fk)} ADD CONSTRAINT ${quoteIdent(fk.conname)} ${fk.def}`);
    }
    for (const seq of manifest.sequences) {
      await client.query("SELECT setval(pg_get_serial_sequence($1, $2)::regclass, $3::bigint, $4)", [
        qualified({ schema: seq.schema, name: seq.table }),
        seq.column,
        seq.value,
        seq.called,
      ]);
    }

    log("Checking row counts...");
    const expected = new Map(manifest.tables.map((t) => [label(t), t.rows]));
    for (const table of [...(await listPublicTables(client)), MIGRATIONS_TABLE]) {
      const actual = await countRows(client, table);
      const wanted = expected.get(label(table)) ?? 0;
      if (actual !== wanted) throw new BackupError(`Table ${label(table)} has ${actual} row(s) after loading, the backup has ${wanted}.`);
    }
  });
}

/** Restores a backup folder into an empty database and an empty uploads folder. Returns { manifest, warnings }. */
export async function restoreBackup({
  from,
  databaseUrl,
  connection,
  uploadsDir,
  runMigrations,
  migrationsFolder = MIGRATIONS_FOLDER,
  log = () => {},
}) {
  const dir = path.resolve(from);
  log("Verifying the backup files...");
  const manifest = await verifyBackup(dir);

  const wrongVersion = (found) =>
    new BackupError(
      `The backup was taken with ${manifest.migrations.length} migration(s) applied, but ${found}. Check out the commit the backup was taken at (backup time: ${manifest.createdAt}) and run the restore from there.`,
    );
  // Compared before touching the target, and again below with what the database really recorded.
  if (!sameMigrations(readRepoMigrations(migrationsFolder), manifest.migrations)) {
    throw wrongVersion("the migrations in this checkout are different; nothing was changed");
  }
  await withClient(connection, async (client) => {
    await assertTypesExist(client, manifest, manifest.enums);
    await assertEmptyTarget(client, uploadsDir);
  });

  const warnings = [];
  const warn = (message) => {
    warnings.push(message);
    log(`WARNING: ${message}`);
  };

  log("Running the migrations on the empty database...");
  await runMigrations({ connectionString: databaseUrl, migrationsFolder, log: () => {} });
  await withClient(connection, async (client) => {
    if (!sameMigrations(await readAppliedMigrations(client), manifest.migrations)) {
      throw wrongVersion("the target database now has different ones");
    }
    await createMissingEnums(client, manifest, warn);
    await assertTypesExist(client, manifest);
  });

  const created = { files: [], dirs: [] };
  try {
    // Before the database load, so that its commit is the last step and a failed copy leaves no half-restored system.
    // No database connection is open meanwhile: a long copy would let the host drop it as idle.
    if (manifest.uploadsSkipped) warn("this backup was made with --no-uploads; no uploaded files are restored");
    log(`Copying ${manifest.uploads.length} uploaded file(s)...`);
    const entries = await listEntries(uploadsDir);
    if (entries.length > 0) throw receivedData(`${entries.length} item(s) in ${uploadsDir}`);
    await ensureDir(path.resolve(uploadsDir), created);
    for (const file of manifest.uploads) {
      const target = safeJoin(uploadsDir, file.path);
      await copyFileHashed(safeJoin(path.join(dir, "uploads"), file.path), target, created);
      if ((await hashFile(target)).sha256 !== file.sha256) throw new BackupError(`uploads/${file.path} was not copied correctly.`);
    }

    log("Loading the database...");
    await withClient(connection, (client) => loadDatabase(client, manifest, dir, warn, log));
  } catch (err) {
    if (err?.commitUnknown) {
      throw new BackupError(
        `${err.message} It happened during the final commit, so it is not known whether the data was saved. The uploaded files were left in place. If the target database has rows, the restore is complete; if it is empty, empty the uploads folder and run the restore again.`,
      );
    }
    await removeCreated(created, warn);
    throw err;
  }
  return { manifest, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------
// Command line

export function summary(manifest) {
  const rows = manifest.tables.reduce((n, t) => n + t.rows, 0);
  const bytes = manifest.uploads.reduce((n, f) => n + f.size, 0);
  return `${manifest.tables.length} tables, ${rows} rows, ${manifest.uploads.length} uploaded files (${(bytes / 1024 / 1024).toFixed(1)} MB), ${manifest.migrations.length} migrations`;
}

/** Runs a command and turns any failure into one safe line on stderr and exit code 1. */
export async function runCli(name, main) {
  try {
    await main((message) => console.log(`[${name}] ${message}`));
  } catch (err) {
    console.error(`[${name}] FAILED: ${describeError(err)}`);
    process.exitCode = 1;
  }
}
