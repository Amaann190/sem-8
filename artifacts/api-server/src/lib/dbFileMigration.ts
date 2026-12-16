// D-23: move files that are stored as base64 inside Postgres onto the upload disk.
//
// What is moved:
//   1. stored_files.data (the old base64 copy of small uploads). The file is written to <uploads>/<filename>, i.e. the
//      name every existing /api/uploads/<filename> link already uses. The row keeps its metadata, gets url + sha256 and
//      its `data` column becomes NULL.
//   2. Every other text / json / jsonb column in the public schema whose value is a `data:<type>;base64,...` URL, or
//      a JSON value that contains such strings (avatars, logos, receipts, media lists...). Each one is written to a new
//      random file name and replaced by /api/uploads/<name>.
//
// Safety rules (never lose a file):
//   - a file is written to a temporary name and renamed, then read back and compared (size and sha256) BEFORE the row
//     is touched;
//   - the row is updated in its own transaction, only if it still holds exactly the value that was read (so a
//     concurrent edit is never overwritten);
//   - a file whose type is not on the upload allow-list (SVG, HTML, ...), that is not valid base64, that conflicts
//     with an existing different file, or whose update fails, stays in the database and is logged and counted;
//   - one failing row never stops the run; re-running picks up whatever is left (idempotent: a migrated row no
//     longer matches). A crash between "file written" and "row updated" can leave one unreferenced file (harmless).
//   - one run at a time (Postgres advisory lock).
// Reads work for old and new rows during the transition: the upload handler still serves stored_files rows that
// have `data`, and URL columns simply hold either a data URL or /api/uploads/<name>.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { ALLOWED_UPLOAD_EXTENSIONS, extensionForMime } from "./uploadPolicy";
import { resolveUploadsDir } from "./uploadsDir";

export interface MigrateDbFilesOptions {
  /** Report only: nothing is written to disk or to the database. */
  dryRun?: boolean;
  /** Defaults to the app's upload folder (UPLOADS_DIR). */
  uploadsDir?: string;
  log?: (message: string) => void;
  /** Defaults to the app's pool. */
  pool?: pg.Pool;
}

export interface FileMigrationCounts {
  found: number;
  migrated: number;
  /** Left in place on purpose (type not allowed, bad data, conflict) or after an error. */
  skipped: number;
  failed: number;
  /** Decoded bytes of the files found. */
  bytes: number;
}

export interface MigrateDbFilesReport {
  dryRun: boolean;
  /** True when another run holds the lock; nothing was done. */
  locked: boolean;
  storedFiles: FileMigrationCounts;
  columns: Array<FileMigrationCounts & { table: string; column: string }>;
  totals: FileMigrationCounts;
  /** One line per file that stayed in the database, with the reason. */
  leftInPlace: string[];
}

const emptyCounts = (): FileMigrationCounts => ({ found: 0, migrated: 0, skipped: 0, failed: 0, bytes: 0 });
const ADVISORY_LOCK_KEY = 7_302_023_001;
const DATA_URL = /^data:([a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*)((?:;[a-z0-9-]+=[^;,]*)*);base64,([\s\S]*)$/i;
const BASE64_BODY = /^[A-Za-z0-9+/]*={0,2}$/;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;
const sha256 = (buf: Buffer) => crypto.createHash("sha256").update(buf).digest("hex");
const md5 = (text: string) => crypto.createHash("md5").update(text, "utf8").digest("hex");

/** Strict base64 decode: returns null for anything that is not canonical base64 (a lossy decode could corrupt a file). */
function decodeBase64(body: string): Buffer | null {
  const compact = body.replace(/\s+/g, "");
  if (!compact || compact.length % 4 === 1 || !BASE64_BODY.test(compact)) return null;
  const buf = Buffer.from(compact, "base64");
  const canonical = buf.toString("base64").replace(/=+$/, "");
  return canonical === compact.replace(/=+$/, "") ? buf : null;
}

/** Writes via a temporary name then renames; reads the final file back and checks size and sha256. */
async function writeAndVerify(target: string, data: Buffer, hash: string): Promise<void> {
  const tmp = `${target}.tmp-${crypto.randomBytes(6).toString("hex")}`;
  try {
    await fs.promises.writeFile(tmp, data, { flag: "wx" });
    await fs.promises.rename(tmp, target);
  } catch (err) {
    await fs.promises.unlink(tmp).catch(() => {});
    throw err;
  }
  const back = await fs.promises.readFile(target);
  if (back.length !== data.length || sha256(back) !== hash) {
    throw new Error(`read-back check failed for ${path.basename(target)} (size ${back.length} vs ${data.length})`);
  }
}

interface ColumnInfo {
  table: string;
  column: string;
  dataType: string;
  pk: string;
}

async function discoverColumns(client: pg.PoolClient, leftInPlace: string[], log: (m: string) => void): Promise<ColumnInfo[]> {
  const cols = await client.query<{ table_name: string; column_name: string; data_type: string }>(
    `SELECT c.table_name, c.column_name, c.data_type
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public'
        AND c.data_type IN ('text', 'character varying', 'json', 'jsonb')
        AND c.table_name <> 'stored_files'
      ORDER BY c.table_name, c.ordinal_position`,
  );
  const pks = await client.query<{ table_name: string; column_name: string; n: number }>(
    `SELECT cl.relname AS table_name, a.attname AS column_name, i.indnkeyatts AS n
       FROM pg_index i
       JOIN pg_class cl ON cl.oid = i.indrelid
       JOIN pg_namespace ns ON ns.oid = cl.relnamespace AND ns.nspname = 'public'
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
      WHERE i.indisprimary`,
  );
  const pkByTable = new Map<string, string>();
  const composite = new Set<string>();
  for (const r of pks.rows) {
    if (Number(r.n) === 1) pkByTable.set(r.table_name, r.column_name);
    else composite.add(r.table_name);
  }
  const out: ColumnInfo[] = [];
  const warned = new Set<string>();
  for (const c of cols.rows) {
    const pk = pkByTable.get(c.table_name);
    if (!pk) {
      // Only matters if the table actually holds a data URL; checked lazily by the caller via a count.
      if (!warned.has(c.table_name)) {
        warned.add(c.table_name);
        const reason = composite.has(c.table_name) ? "a composite primary key" : "no primary key";
        const hit = await client.query(
          `SELECT 1 FROM ${quoteIdent(c.table_name)} t WHERE t::text LIKE '%data:%;base64,%' LIMIT 1`,
        );
        if (hit.rowCount) {
          leftInPlace.push(`${c.table_name}: has ${reason} and holds data URLs; not handled, move them by hand`);
          log(`[files:migrate] ${c.table_name}: ${reason}, rows with data URLs are NOT migrated`);
        }
      }
      continue;
    }
    out.push({ table: c.table_name, column: c.column_name, dataType: c.data_type, pk });
  }
  return out;
}

function isJsonType(dataType: string) {
  return dataType === "json" || dataType === "jsonb";
}

/** Collects the paths of every string inside a JSON value that is a base64 data URL. */
function collectDataUrls(value: unknown, trail: Array<string | number> = [], out: Array<{ trail: Array<string | number>; value: string }> = []) {
  if (typeof value === "string") {
    if (value.startsWith("data:") && DATA_URL.test(value)) out.push({ trail, value });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => collectDataUrls(v, [...trail, i], out));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) collectDataUrls(v, [...trail, k], out);
  }
  return out;
}

function setAtTrail(root: any, trail: Array<string | number>, value: string) {
  let node = root;
  for (let i = 0; i < trail.length - 1; i++) node = node[trail[i] as any];
  node[trail[trail.length - 1] as any] = value;
}

export async function migrateDbFiles(options: MigrateDbFilesOptions = {}): Promise<MigrateDbFilesReport> {
  const dryRun = Boolean(options.dryRun);
  const log = options.log ?? ((m: string) => console.log(m));
  const uploadsDir = options.uploadsDir ?? resolveUploadsDir();
  const pool = options.pool ?? (await import("@workspace/db")).pool;

  const report: MigrateDbFilesReport = {
    dryRun,
    locked: false,
    storedFiles: emptyCounts(),
    columns: [],
    totals: emptyCounts(),
    leftInPlace: [],
  };
  const skip = (counts: FileMigrationCounts, where: string, why: string) => {
    counts.skipped++;
    report.leftInPlace.push(`${where}: ${why}`);
    log(`[files:migrate] left in place: ${where}: ${why}`);
  };
  const fail = (counts: FileMigrationCounts, where: string, err: unknown) => {
    counts.failed++;
    const message = (err as Error)?.message || String(err);
    report.leftInPlace.push(`${where}: error: ${message}`);
    log(`[files:migrate] FAILED, left in place: ${where}: ${message}`);
  };

  const client = await pool.connect();
  try {
    const lock = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [ADVISORY_LOCK_KEY]);
    if (!lock.rows[0]?.ok) {
      report.locked = true;
      log("[files:migrate] another run holds the lock; nothing done");
      return report;
    }
    try {
      if (!dryRun) await fs.promises.mkdir(uploadsDir, { recursive: true });

      // 1. stored_files.data -> <uploads>/<filename>
      const storedIds = await client.query<{ id: string }>(
        "SELECT id FROM stored_files WHERE data IS NOT NULL ORDER BY created_at, id",
      );
      for (const { id } of storedIds.rows) {
        const counts = report.storedFiles;
        let createdFile: string | null = null;
        try {
          const rowRes = await client.query<{ id: string; filename: string; size: number; data: string | null }>(
            "SELECT id, filename, size, data FROM stored_files WHERE id = $1 AND data IS NOT NULL",
            [id],
          );
          const row = rowRes.rows[0];
          if (!row) continue; // migrated or deleted meanwhile
          counts.found++;
          const where = `stored_files ${row.filename}`;
          const ext = path.extname(row.filename).replace(/^\./, "").toLowerCase();
          if (path.basename(row.filename) !== row.filename || !row.filename || row.filename.startsWith(".")) {
            skip(counts, where, "unsafe file name");
            continue;
          }
          if (!Object.prototype.hasOwnProperty.call(ALLOWED_UPLOAD_EXTENSIONS, ext)) {
            counts.bytes += Math.floor(((row.data || "").length * 3) / 4);
            skip(counts, where, `file type .${ext || "(none)"} is not allowed by the upload policy`);
            continue;
          }
          const data = decodeBase64(row.data || "");
          if (!data) {
            skip(counts, where, "data is not valid base64");
            continue;
          }
          counts.bytes += data.length;
          if (data.length !== Number(row.size)) {
            skip(counts, where, `decoded size ${data.length} does not match the recorded size ${row.size}`);
            continue;
          }
          const hash = sha256(data);
          if (dryRun) continue;

          const target = path.join(uploadsDir, row.filename);
          if (fs.existsSync(target)) {
            const existing = await fs.promises.readFile(target);
            if (existing.length !== data.length || sha256(existing) !== hash) {
              skip(counts, where, "a different file with this name already exists on disk (not overwritten)");
              continue;
            }
            // Same content is already on disk: nothing to write, the checks above are the verification.
          } else {
            await writeAndVerify(target, data, hash);
            createdFile = target;
          }

          await client.query("BEGIN");
          try {
            const upd = await client.query(
              `UPDATE stored_files
                  SET data = NULL, url = $2, sha256 = $3, migrated_at = now()
                WHERE id = $1 AND data IS NOT NULL AND md5(data) = $4`,
              [row.id, `/api/uploads/${row.filename}`, hash, md5(row.data || "")],
            );
            if (upd.rowCount !== 1) throw new Error("row changed while migrating");
            await client.query("COMMIT");
          } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            throw err;
          }
          createdFile = null; // committed: the file is now the only copy
          counts.migrated++;
        } catch (err) {
          if (createdFile) await fs.promises.unlink(createdFile).catch(() => {});
          fail(counts, `stored_files id ${id}`, err);
        }
      }

      // 2. data URLs in other columns -> new random files
      const columns = await discoverColumns(client, report.leftInPlace, log);
      for (const col of columns) {
        const counts: FileMigrationCounts & { table: string; column: string } = { table: col.table, column: col.column, ...emptyCounts() };
        const tbl = quoteIdent(col.table);
        const cn = quoteIdent(col.column);
        const pk = quoteIdent(col.pk);
        const ids = await client.query<{ id: string }>(
          `SELECT ${pk}::text AS id FROM ${tbl} WHERE ${cn}::text LIKE '%data:%;base64,%' ORDER BY ${pk}`,
        );
        for (const { id } of ids.rows) {
          const created: string[] = [];
          const where = `${col.table}.${col.column} ${id}`;
          try {
            const rowRes = await client.query<{ v: string | null }>(
              `SELECT ${cn}::text AS v FROM ${tbl} WHERE ${pk}::text = $1`,
              [id],
            );
            const original = rowRes.rows[0]?.v;
            if (original == null || !original.includes("data:")) continue;

            // What is in the cell: a bare data URL, a JSON value holding data URLs, or text that merely mentions one.
            let replacements: Array<{ trail: Array<string | number>; value: string }>;
            let parsed: any = null;
            let bare = false;
            if (!isJsonType(col.dataType) && original.startsWith("data:")) {
              bare = true;
              replacements = [{ trail: [], value: original }];
            } else {
              try {
                parsed = JSON.parse(original);
              } catch {
                parsed = undefined;
              }
              if (parsed === undefined || parsed === null || typeof parsed !== "object") {
                counts.found++;
                skip(counts, where, "a data URL is embedded in free text, not handled");
                continue;
              }
              replacements = collectDataUrls(parsed);
              if (replacements.length === 0) continue;
            }

            // Decode and check every file first; the row moves only if at least one can be moved.
            const planned: Array<{ trail: Array<string | number>; data: Buffer; ext: string; hash: string }> = [];
            for (const r of replacements) {
              counts.found++;
              const m = DATA_URL.exec(r.value);
              if (!m) {
                skip(counts, where, "not a base64 data URL");
                continue;
              }
              const ext = extensionForMime(m[1]);
              if (!ext) {
                counts.bytes += Math.floor((m[3].length * 3) / 4);
                skip(counts, where, `type ${m[1].toLowerCase()} is not allowed by the upload policy`);
                continue;
              }
              const data = decodeBase64(m[3]);
              if (!data) {
                skip(counts, where, "data is not valid base64");
                continue;
              }
              counts.bytes += data.length;
              planned.push({ trail: r.trail, data, ext, hash: sha256(data) });
            }
            if (dryRun || planned.length === 0) continue;

            const urls: string[] = [];
            for (const p of planned) {
              const name = `${crypto.randomUUID()}.${p.ext}`;
              const target = path.join(uploadsDir, name);
              await writeAndVerify(target, p.data, p.hash);
              created.push(target);
              urls.push(`/api/uploads/${name}`);
            }

            let nextValue: string;
            if (bare) {
              nextValue = urls[0];
            } else {
              planned.forEach((p, i) => setAtTrail(parsed, p.trail, urls[i]));
              nextValue = JSON.stringify(parsed);
            }

            await client.query("BEGIN");
            try {
              const cast = isJsonType(col.dataType) ? `$3::${col.dataType}` : "$3";
              const upd = await client.query(
                `UPDATE ${tbl} SET ${cn} = ${cast} WHERE ${pk}::text = $1 AND ${cn}::text = $2`,
                [id, original, nextValue],
              );
              if (upd.rowCount !== 1) throw new Error("row changed while migrating");
              await client.query("COMMIT");
            } catch (err) {
              await client.query("ROLLBACK").catch(() => {});
              throw err;
            }
            created.length = 0; // committed
            counts.migrated += planned.length;
          } catch (err) {
            for (const f of created) await fs.promises.unlink(f).catch(() => {});
            fail(counts, where, err);
          }
        }
        if (counts.found > 0) report.columns.push(counts);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
  }

  for (const c of [report.storedFiles, ...report.columns]) {
    report.totals.found += c.found;
    report.totals.migrated += c.migrated;
    report.totals.skipped += c.skipped;
    report.totals.failed += c.failed;
    report.totals.bytes += c.bytes;
  }
  log(formatReport(report));
  return report;
}

export function formatReport(r: MigrateDbFilesReport): string {
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(2)} MB`;
  const line = (label: string, c: FileMigrationCounts) =>
    `  ${label}: found ${c.found}, ${r.dryRun ? "would move" : "moved"} ${r.dryRun ? c.found - c.skipped - c.failed : c.migrated}, left in place ${c.skipped}, failed ${c.failed}, ${mb(c.bytes)}`;
  const lines = [`[files:migrate] ${r.dryRun ? "DRY RUN (nothing changed)" : "done"}`, line("stored_files", r.storedFiles)];
  for (const c of r.columns) lines.push(line(`${c.table}.${c.column}`, c));
  lines.push(line("TOTAL", r.totals));
  return lines.join("\n");
}
