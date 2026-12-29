// Types of the parts of backup-core.mjs that TypeScript code uses (tests/integration/backup-restore.test.ts).
// Keep them in step with the functions there; the module itself is plain JavaScript and is not checked against them.
import type { ClientConfig } from "pg";
import type { runMigrations } from "../../lib/db/src/migrate";

export interface BackupFile {
  size: number;
  sha256: string;
}

export interface BackupTable extends BackupFile {
  schema: string;
  name: string;
  columns: Array<{ name: string; type: string }>;
  file: string;
  rows: number;
}

/** The parts of manifest.json that callers read. */
export interface BackupManifest {
  format: number;
  createdAt: string;
  migrations: Array<{ hash: string; created_at: string }>;
  tables: BackupTable[];
  uploadsSkipped: boolean;
  uploads: Array<BackupFile & { path: string }>;
}

export interface CreateBackupOptions {
  connection: ClientConfig;
  uploadsDir: string;
  outDir: string;
  skipUploads?: boolean;
  now?: Date;
  log?: (message: string) => void;
  maxRowBytes?: number;
}

export interface RestoreBackupOptions {
  from: string;
  databaseUrl: string;
  connection: ClientConfig;
  uploadsDir: string;
  runMigrations: typeof runMigrations;
  migrationsFolder?: string;
  log?: (message: string) => void;
}

export function createBackup(options: CreateBackupOptions): Promise<{ dir: string; manifest: BackupManifest; warnings: string[] }>;
export function restoreBackup(options: RestoreBackupOptions): Promise<{ manifest: BackupManifest; warnings: string[] }>;
