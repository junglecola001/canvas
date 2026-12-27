import { copyFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors';

export type Db = DatabaseSync;

export interface Migration {
  version: number;
  name: string;
  up(db: Db): void;
}

const INITIAL_SCHEMA = `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  document_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  thumbnail_asset_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  save_count INTEGER NOT NULL DEFAULT 0,
  last_backup_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE project_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  name TEXT NOT NULL,
  node_count INTEGER NOT NULL DEFAULT 0,
  document_json TEXT NOT NULL
);
CREATE INDEX idx_project_backups_project ON project_backups(project_id, id DESC);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  ext TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  original_name TEXT,
  source_kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE folders (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  path_canonical TEXT NOT NULL UNIQUE,
  recursive INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_scan_at TEXT,
  status TEXT NOT NULL DEFAULT 'available'
);

CREATE TABLE folder_entries (
  folder_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  format TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  indexed_at TEXT NOT NULL,
  PRIMARY KEY (folder_id, rel_path)
);
CREATE INDEX idx_folder_entries_status ON folder_entries(folder_id, status);

CREATE TABLE custom_packs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  license TEXT NOT NULL,
  author TEXT,
  description TEXT,
  imported_at TEXT NOT NULL
);

CREATE TABLE prompts (
  id TEXT PRIMARY KEY,
  pack_id TEXT,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  category TEXT NOT NULL DEFAULT '',
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE favorites (
  key TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);

CREATE TABLE providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  models_json TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL,
  key_ref TEXT,
  key_hint TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE generation_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL DEFAULT '',
  request_json TEXT NOT NULL,
  status TEXT NOT NULL,
  error_json TEXT,
  outputs_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX idx_generation_project ON generation_jobs(project_id, created_at DESC);
CREATE INDEX idx_generation_status ON generation_jobs(status);

CREATE TABLE edit_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source_node_id TEXT NOT NULL,
  source_asset_id TEXT,
  source_label TEXT,
  result_node_id TEXT,
  handoff_rel_dir TEXT NOT NULL,
  status TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'managed',
  managed_doc_path TEXT,
  last_version INTEGER NOT NULL DEFAULT 0,
  last_hash TEXT,
  versions_json TEXT NOT NULL DEFAULT '[]',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_edit_sessions_project ON edit_sessions(project_id);

CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    up(db) {
      db.exec(INITIAL_SCHEMA);
    }
  },
  {
    version: 2,
    name: 'output_folder_source_files',
    up(db) {
      db.exec('ALTER TABLE assets ADD COLUMN source_path TEXT');
      db.exec('ALTER TABLE edit_sessions ADD COLUMN source_file TEXT');
    }
  }
];

export function openDatabase(dbPath: string): Db {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

export function getUserVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

/** 迁移前生成 workspace.db.bak，并保留更早的一份为 workspace.db.bak.1（最多两份备份）。 */
export function backupDatabaseFile(dbPath: string, label = 'bak'): string | null {
  if (dbPath === ':memory:' || !existsSync(dbPath)) return null;
  const dir = dirname(dbPath);
  const first = join(dir, `workspace.db.${label}`);
  const second = join(dir, `workspace.db.${label}.1`);
  try {
    if (existsSync(first)) copyFileSync(first, second);
    copyFileSync(dbPath, first);
    return first;
  } catch {
    return null;
  }
}

export interface MigrateResult {
  from: number;
  to: number;
  applied: string[];
  backupPath: string | null;
}

/**
 * 执行带版本号的迁移。任何一步失败都会回滚当前事务并抛出 AppError('migration_failed')，
 * 绝不静默清库；已有数据在迁移前已复制备份。
 */
export function migrateDatabase(db: Db, opts?: { dbPath?: string; migrations?: Migration[] }): MigrateResult {
  const migrations = [...(opts?.migrations ?? MIGRATIONS)].sort((a, b) => a.version - b.version);
  const from = getUserVersion(db);
  const pending = migrations.filter((migration) => migration.version > from);
  let backupPath: string | null = null;
  if (from > 0 && pending.length > 0 && opts?.dbPath) {
    backupPath = backupDatabaseFile(opts.dbPath);
  }
  const applied: string[] = [];
  for (const migration of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
      applied.push(`${migration.version}:${migration.name}`);
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw new AppError(
        'migration_failed',
        `数据库迁移失败（版本 ${migration.version}），已保留原数据。请从 workspace.db.bak 恢复备份后重试。`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  // 迁移全部成功后，迁移前的临时备份不再需要，及时删除以节省空间。
  if (pending.length > 0 && opts?.dbPath && opts.dbPath !== ':memory:') {
    for (const backup of [join(dirname(opts.dbPath), 'workspace.db.bak'), join(dirname(opts.dbPath), 'workspace.db.bak.1')]) {
      try {
        if (existsSync(backup)) unlinkSync(backup);
      } catch {
        // 删除失败不影响启动，后续清理会再次尝试
      }
    }
    backupPath = null;
  }
  return { from, to: getUserVersion(db), applied, backupPath };
}

/** 简单事务封装（同步回调）。嵌套调用请使用 SAVEPOINT，业务层避免嵌套。 */
export function withTransaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw error;
  }
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function deleteMeta(db: Db, key: string): void {
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(key);
}
