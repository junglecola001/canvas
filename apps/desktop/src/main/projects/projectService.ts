import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  collectAssetIds,
  createEmptyDocument,
  newProjectId,
  parseProjectDocument,
  serializePromptPack,
  type CanvasNode,
  type ImageNode,
  type ProjectDocument,
  type PromptPack
} from '@canvas/canvas-core';
import type {
  ExportPackageInput,
  ExportPackageResult,
  ImportPackageInput,
  ImportPackageResult,
  ProjectBackup,
  ProjectDeleteInput,
  ProjectRecord,
  ProjectSaveInput,
  ProjectSummary,
  SaveResult
} from '../../shared/api';
import type { Db } from '../db/database';
import { withTransaction } from '../db/database';
import { AppError } from '../errors';
import type { Logger } from '../logger';
import type { AssetStore } from '../assets/assetStore';
import { assetThumbUrl } from '../assets/urls';
import { collectReferencedAssetIds } from '../assets/references';

interface ProjectRow {
  id: string;
  name: string;
  document_json: string;
  schema_version: number;
  thumbnail_asset_id: string | null;
  revision: number;
  save_count: number;
  last_backup_at: string | null;
  created_at: string;
  updated_at: string;
}

interface BackupRow {
  id: number;
  project_id: string;
  created_at: string;
  reason: string;
  name: string;
  node_count: number;
  document_json: string;
}

export interface ProjectServiceDeps {
  db: Db;
  assets: AssetStore;
  logger?: Logger;
  now?: () => Date;
  resolvePromptPack?: (packId: string) => PromptPack | null;
  appVersion?: string;
}

const BACKUP_INTERVAL_MS = 10 * 60 * 1000;
const BACKUP_EVERY_SAVES = 50;
const BACKUP_KEEP = 5;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_PACKAGE_UNZIPPED_BYTES = 1024 * 1024 * 1024;
const PACKAGE_FORMAT = 'canvas.project-package';
const PACKAGE_VERSION = 1;

function parseDocLoose(json: string): ProjectDocument | null {
  try {
    return parseProjectDocument(json);
  } catch {
    return null;
  }
}

function firstImageAsset(doc: ProjectDocument): string | null {
  for (const node of doc.nodes) {
    if (node.type === 'image') {
      if (node.data.assetId) return node.data.assetId;
      const version = node.data.versions[node.data.currentVersion - 1];
      if (version?.assetId) return version.assetId;
    }
  }
  return null;
}

/**
 * 项目管理：SQLite 中的文档是唯一权威副本；保存带单调递增 revision，拒绝旧 revision 覆盖。
 * 负责备份轮转、恢复、项目包导出与导入。
 */
export class ProjectService {
  private readonly db: Db;
  private readonly assets: AssetStore;
  private readonly logger?: Logger;
  private readonly now: () => Date;
  private readonly resolvePromptPack?: (packId: string) => PromptPack | null;
  private readonly appVersion: string;

  constructor(deps: ProjectServiceDeps) {
    this.db = deps.db;
    this.assets = deps.assets;
    this.logger = deps.logger;
    this.now = deps.now ?? (() => new Date());
    this.resolvePromptPack = deps.resolvePromptPack;
    this.appVersion = deps.appVersion ?? '0.1.0';
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private row(id: string): ProjectRow | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as unknown as ProjectRow | undefined;
    return row ?? null;
  }

  private requireRow(id: string): ProjectRow {
    if (typeof id !== 'string' || !id) throw new AppError('project_not_found', '项目不存在');
    const row = this.row(id);
    if (!row) throw new AppError('project_not_found', '项目不存在或已被删除');
    return row;
  }

  private rowToRecord(row: ProjectRow): ProjectRecord {
    let document: ProjectDocument;
    try {
      document = parseProjectDocument(row.document_json);
    } catch (error) {
      throw new AppError('project_corrupt', `项目「${row.name}」的文档已损坏，无法读取`, error instanceof Error ? error.message : undefined);
    }
    return {
      id: row.id,
      name: row.name,
      document,
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private rowToSummary(row: ProjectRow): ProjectSummary {
    const doc = parseDocLoose(row.document_json);
    const assetIds = doc ? collectAssetIds(doc) : [];
    return {
      id: row.id,
      name: row.name,
      nodeCount: doc ? doc.nodes.length : 0,
      assetCount: assetIds.length,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      thumbnailAssetId: row.thumbnail_asset_id,
      thumbnailUrl: row.thumbnail_asset_id ? assetThumbUrl(row.thumbnail_asset_id) : null
    };
  }

  list(): ProjectSummary[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as unknown as ProjectRow[];
    return rows.map((row) => this.rowToSummary(row));
  }

  create(name?: string): ProjectRecord {
    const rawName = typeof name === 'string' ? name.trim() : '';
    const finalName = (rawName || '未命名项目').slice(0, 120);
    const doc = createEmptyDocument(finalName, { now: this.nowIso() });
    const now = this.nowIso();
    this.db
      .prepare(
        `INSERT INTO projects (id, name, document_json, schema_version, thumbnail_asset_id, revision, save_count, last_backup_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, 1, 0, NULL, ?, ?)`
      )
      .run(doc.id, doc.name, JSON.stringify(doc), doc.schemaVersion, now, now);
    this.logger?.info('project.created', { projectId: doc.id });
    return this.get(doc.id);
  }

  get(id: string): ProjectRecord {
    return this.rowToRecord(this.requireRow(id));
  }

  save(input: ProjectSaveInput): SaveResult {
    if (!input || typeof input !== 'object') throw new AppError('document_invalid', '保存请求无效');
    const { id, baseRevision } = input;
    if (typeof baseRevision !== 'number' || !Number.isFinite(baseRevision) || baseRevision < 0) {
      throw new AppError('revision_invalid', '保存请求缺少有效的 revision');
    }
    const parsed = parseProjectDocument(input.document);
    if (parsed.id !== id) throw new AppError('document_invalid', '文档 id 与项目不匹配');
    const now = this.nowIso();
    const document: ProjectDocument = { ...parsed, name: parsed.name.trim().slice(0, 120) || '未命名项目', updatedAt: now };
    const json = JSON.stringify(document);
    if (Buffer.byteLength(json, 'utf8') > MAX_DOCUMENT_BYTES) throw new AppError('document_too_large', '文档过大，无法保存');

    return withTransaction(this.db, () => {
      const row = this.requireRow(id);
      if (row.revision !== baseRevision) {
        throw new AppError('revision_conflict', '项目已在其他位置被更新，当前修改未保存。请重新打开项目后再试。');
      }
      const nextRevision = row.revision + 1;
      const nextSaveCount = row.save_count + 1;
      const thumbnail = firstImageAsset(document);
      let backupCreated = false;
      const lastBackupMs = row.last_backup_at ? Date.parse(row.last_backup_at) : Number.NaN;
      const shouldBackup =
        nextSaveCount === 1 || nextSaveCount % BACKUP_EVERY_SAVES === 0 || !Number.isFinite(lastBackupMs) || nowMs(this.now()) - lastBackupMs >= BACKUP_INTERVAL_MS;
      if (shouldBackup) {
        this.insertBackup(id, document.name, document, 'auto', now);
        backupCreated = true;
      }
      this.db
        .prepare(
          `UPDATE projects SET name = ?, document_json = ?, schema_version = ?, thumbnail_asset_id = ?, revision = ?, save_count = ?,
             last_backup_at = CASE WHEN ? = 1 THEN ? ELSE last_backup_at END, updated_at = ? WHERE id = ?`
        )
        .run(document.name, json, document.schemaVersion, thumbnail, nextRevision, nextSaveCount, backupCreated ? 1 : 0, now, now, id);
      return { id, revision: nextRevision, updatedAt: now, backupCreated };
    });
  }

  private insertBackup(projectId: string, name: string, document: ProjectDocument, reason: string, createdAt: string): void {
    this.db
      .prepare('INSERT INTO project_backups (project_id, created_at, reason, name, node_count, document_json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(projectId, createdAt, reason, name, document.nodes.length, JSON.stringify(document));
    this.db
      .prepare(
        `DELETE FROM project_backups WHERE project_id = ? AND id NOT IN (
           SELECT id FROM project_backups WHERE project_id = ? ORDER BY id DESC LIMIT ?
         )`
      )
      .run(projectId, projectId, BACKUP_KEEP);
  }

  rename(id: string, name: string): ProjectRecord {
    const nextName = String(name ?? '').trim().slice(0, 120);
    if (!nextName) throw new AppError('project_invalid', '项目名称不能为空');
    return withTransaction(this.db, () => {
      const row = this.requireRow(id);
      const document = this.rowToRecord(row).document;
      const now = this.nowIso();
      const nextDoc: ProjectDocument = { ...document, name: nextName, updatedAt: now };
      this.db
        .prepare('UPDATE projects SET name = ?, document_json = ?, revision = ?, updated_at = ? WHERE id = ?')
        .run(nextName, JSON.stringify(nextDoc), row.revision + 1, now, id);
      return this.get(id);
    });
  }

  async delete(input: ProjectDeleteInput): Promise<void> {
    const id = typeof input === 'string' ? input : input?.id;
    const deleteExclusive = typeof input === 'object' && input?.deleteExclusiveAssets === true;
    const row = this.requireRow(id);
    const doc = parseDocLoose(row.document_json);
    const candidates = doc ? collectAssetIds(doc) : [];
    withTransaction(this.db, () => {
      this.db.prepare('DELETE FROM project_backups WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    });
    if (deleteExclusive && candidates.length > 0) {
      const referenced = collectReferencedAssetIds(this.db);
      for (const assetId of candidates) {
        if (!referenced.has(assetId)) {
          await this.assets.deleteAsset(assetId);
        }
      }
    }
    this.logger?.info('project.deleted', { projectId: id, deleteExclusiveAssets: deleteExclusive });
  }

  backups(projectId: string): ProjectBackup[] {
    this.requireRow(projectId);
    const rows = this.db.prepare('SELECT * FROM project_backups WHERE project_id = ? ORDER BY id DESC LIMIT ?').all(projectId, BACKUP_KEEP) as unknown as BackupRow[];
    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      createdAt: row.created_at,
      reason: row.reason,
      name: row.name,
      nodeCount: row.node_count,
      sizeBytes: Buffer.byteLength(row.document_json, 'utf8')
    }));
  }

  backupNow(projectId: string, reason = 'manual'): ProjectBackup[] {
    const row = this.requireRow(projectId);
    const record = this.rowToRecord(row);
    this.insertBackup(projectId, record.name, record.document, reason, this.nowIso());
    return this.backups(projectId);
  }

  restoreBackup(backupId: number): ProjectRecord {
    const backup = this.db.prepare('SELECT * FROM project_backups WHERE id = ?').get(backupId) as unknown as BackupRow | undefined;
    if (!backup) throw new AppError('backup_not_found', '备份不存在');
    const restored = parseProjectDocument(backup.document_json);
    return withTransaction(this.db, () => {
      const row = this.requireRow(backup.project_id);
      const now = this.nowIso();
      const document: ProjectDocument = { ...restored, updatedAt: now };
      this.db
        .prepare('UPDATE projects SET name = ?, document_json = ?, schema_version = ?, revision = ?, updated_at = ? WHERE id = ?')
        .run(document.name, JSON.stringify(document), document.schemaVersion, row.revision + 1, now, row.id);
      return this.get(row.id);
    });
  }

  // ---------- 项目包导出 / 导入 ----------

  async exportPackage(input: ExportPackageInput): Promise<ExportPackageResult> {
    if (!input?.destPath) throw new AppError('export_invalid', '请选择保存位置');
    const record = this.get(input.projectId);
    const original = record.document;
    // 导出包不包含外部文件夹授权与原路径：文件夹节点替换为占位 id，清空已选相对路径
    const externalFolders: Array<{ nodeId: string; needsAuthorization: true }> = [];
    const folderPlaceholder = new Map<string, string>();
    const exportDoc: ProjectDocument = {
      ...original,
      updatedAt: this.nowIso(),
      nodes: original.nodes.map((node): CanvasNode => {
        if (node.type !== 'folder-ref') return node;
        let placeholder = folderPlaceholder.get(node.data.folderId);
        if (!placeholder) {
          placeholder = `external_${folderPlaceholder.size + 1}`;
          folderPlaceholder.set(node.data.folderId, placeholder);
        }
        externalFolders.push({ nodeId: node.id, needsAuthorization: true });
        return { ...node, data: { folderId: placeholder, selectedPaths: [], recursive: false } };
      })
    };
    const assetIds = collectAssetIds(exportDoc);
    const entries: Zippable = {};
    const manifestAssets: Array<Record<string, unknown>> = [];
    let exportedAssets = 0;
    for (const assetId of assetIds) {
      const row = this.assets.getRow(assetId);
      if (!row) continue;
      try {
        const bytes = await this.assets.readBytes(assetId);
        const entryName = `${row.sha256}.${row.ext}`;
        entries[`assets/${entryName}`] = [new Uint8Array(bytes), { level: 0 }];
        manifestAssets.push({
          id: row.id,
          sha256: row.sha256,
          mime: row.mime,
          ext: row.ext,
          width: row.width,
          height: row.height,
          bytes: row.bytes,
          originalName: row.original_name,
          path: `assets/${entryName}`
        });
        exportedAssets += 1;
      } catch {
        // 缺失素材不写入包，文档中保留引用，导入后显示缺失占位
      }
    }
    const packIds = new Set<string>();
    for (const node of exportDoc.nodes) {
      if (node.type === 'prompt' && node.data.origin?.kind === 'pack' && node.data.origin.packId) {
        packIds.add(node.data.origin.packId);
      }
    }
    const manifest = {
      format: PACKAGE_FORMAT,
      version: PACKAGE_VERSION,
      exportedAt: this.nowIso(),
      app: 'Canvas',
      appVersion: this.appVersion,
      project: { id: exportDoc.id, name: exportDoc.name },
      assets: manifestAssets,
      promptPacks: [] as Array<{ id: string; name: string; version: string; path: string }>,
      externalFolders
    };
    for (const packId of packIds) {
      const pack = this.resolvePromptPack?.(packId) ?? null;
      if (!pack) continue;
      const fileName = pack.id.replace(/[^a-zA-Z0-9._-]/g, '_');
      entries[`packs/${fileName}.json`] = strToU8(serializePromptPack(pack));
      manifest.promptPacks.push({ id: pack.id, name: pack.name, version: pack.version, path: `packs/${fileName}.json` });
    }
    entries['project.json'] = strToU8(JSON.stringify(exportDoc, null, 2));
    entries['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2));
    const zipped = zipSync(entries, { level: 6 });
    await mkdir(dirname(input.destPath), { recursive: true });
    await writeFile(input.destPath, zipped);
    this.logger?.info('project.exported', { projectId: exportDoc.id, assets: exportedAssets, bytes: zipped.byteLength });
    return { path: input.destPath, assetCount: exportedAssets, bytes: zipped.byteLength };
  }

  async importPackage(input: ImportPackageInput): Promise<ImportPackageResult> {
    if (!input?.path) throw new AppError('package_invalid', '请选择项目包文件');
    let info;
    try {
      info = await stat(input.path);
    } catch {
      throw new AppError('package_not_found', '项目包文件不存在');
    }
    if (!info.isFile()) throw new AppError('package_invalid', '请选择 .canvas.zip 项目包');
    if (info.size > MAX_PACKAGE_BYTES) throw new AppError('package_too_large', '项目包超过 512 MiB 上限');
    const raw = await readFile(input.path);
    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = unzipSync(new Uint8Array(raw), {
        filter: (file) => {
          // 只读取我们认识的白名单条目，忽略路径穿越与目录项
          return (
            (file.name === 'project.json' || file.name === 'manifest.json' || /^assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(file.name) || /^packs\/[a-zA-Z0-9._-]+\.json$/.test(file.name)) &&
            !file.name.includes('..')
          );
        }
      });
    } catch {
      throw new AppError('package_invalid', '项目包不是合法的 zip 文件');
    }
    let totalUnzipped = 0;
    for (const bytes of Object.values(unzipped)) {
      totalUnzipped += bytes.byteLength;
      if (totalUnzipped > MAX_PACKAGE_UNZIPPED_BYTES) throw new AppError('package_invalid', '项目包解压后内容过大');
    }
    const manifestBytes = unzipped['manifest.json'];
    const projectBytes = unzipped['project.json'];
    if (!manifestBytes || !projectBytes) throw new AppError('package_invalid', '项目包缺少 manifest.json 或 project.json');
    let manifest: any;
    try {
      manifest = JSON.parse(strFromU8(manifestBytes));
    } catch {
      throw new AppError('package_invalid', '项目包清单不是合法 JSON');
    }
    if (!manifest || manifest.format !== PACKAGE_FORMAT || manifest.version !== PACKAGE_VERSION) {
      throw new AppError('package_invalid', '项目包格式或版本不受支持');
    }
    let parsed: ProjectDocument;
    try {
      parsed = parseProjectDocument(strFromU8(projectBytes));
    } catch (error) {
      throw new AppError('package_invalid', '项目包中的文档校验失败', error instanceof Error ? error.message : undefined);
    }
    // 导入素材
    const idMap = new Map<string, string>();
    let importedAssets = 0;
    let missingAssets = 0;
    const assetsManifest: any[] = Array.isArray(manifest.assets) ? manifest.assets : [];
    for (const item of assetsManifest) {
      const entryPath = typeof item?.path === 'string' ? item.path : '';
      const bytes = unzipped[entryPath];
      if (!bytes) {
        missingAssets += 1;
        continue;
      }
      try {
        const record = await this.assets.ingestBytes(bytes, {
          sourceKind: 'project-import',
          originalName: typeof item.originalName === 'string' ? item.originalName : null
        });
        if (typeof item.id === 'string' && item.id !== record.id) idMap.set(item.id, record.id);
        importedAssets += 1;
      } catch {
        missingAssets += 1;
      }
    }
    const remapAsset = (assetId: string | null | undefined): string | null | undefined => {
      if (typeof assetId !== 'string') return assetId;
      return idMap.get(assetId) ?? assetId;
    };
    const nodes: CanvasNode[] = parsed.nodes.map((node): CanvasNode => {
      if (node.type !== 'image') return node;
      const data: ImageNode['data'] = {
        ...node.data,
        assetId: remapAsset(node.data.assetId) ?? null,
        versions: node.data.versions.map((version) => ({ ...version, assetId: idMap.get(version.assetId) ?? version.assetId })),
        derivedFromAssetId: remapAsset(node.data.derivedFromAssetId) ?? null
      };
      return { ...node, data };
    });
    const now = this.nowIso();
    let name = parsed.name;
    const clash = this.db.prepare('SELECT id FROM projects WHERE name = ?').get(name) as { id: string } | undefined;
    if (clash) name = `${name}（导入）`.slice(0, 120);
    const document: ProjectDocument = {
      ...parsed,
      id: newProjectId(),
      name,
      createdAt: now,
      updatedAt: now,
      nodes
    };
    this.db
      .prepare(
        `INSERT INTO projects (id, name, document_json, schema_version, thumbnail_asset_id, revision, save_count, last_backup_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 0, NULL, ?, ?)`
      )
      .run(document.id, document.name, JSON.stringify(document), document.schemaVersion, firstImageAsset(document), now, now);
    this.logger?.info('project.imported', { projectId: document.id, importedAssets, missingAssets });
    return { project: this.get(document.id), importedAssets, missingAssets };
  }
}

function nowMs(date: Date): number {
  return date.getTime();
}

export { basename };
