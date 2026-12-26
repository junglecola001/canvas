import { newProjectId } from './ids';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  SCHEMA_VERSION,
  VIEWPORT_DEFAULT,
  projectDocumentSchema,
  type ProjectDocument,
  type Viewport
} from './schema';

export class DocumentValidationError extends Error {
  readonly issues: string[];
  constructor(message: string, issues: string[] = []) {
    super(message);
    this.name = 'DocumentValidationError';
    this.issues = issues;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function createEmptyDocument(name: string, opts?: { id?: string; now?: string }): ProjectDocument {
  const now = opts?.now ?? nowIso();
  const trimmed = name.trim() || '未命名项目';
  return {
    schemaVersion: SCHEMA_VERSION,
    id: opts?.id ?? newProjectId(),
    name: trimmed.slice(0, 120),
    createdAt: now,
    updatedAt: now,
    viewport: { ...VIEWPORT_DEFAULT },
    nodes: [],
    edges: []
  };
}

/**
 * 把旧版本文档迁移到当前 schema。当前只有 v1；保留迁移表结构，后续版本在其中追加。
 */
export function migrateDocument(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const doc = { ...(raw as Record<string, unknown>) };
  let version = typeof doc.schemaVersion === 'number' ? doc.schemaVersion : 1;
  if (version > SCHEMA_VERSION) {
    throw new DocumentValidationError(`文档版本 ${version} 高于当前支持的版本 ${SCHEMA_VERSION}`);
  }
  // 迁移循环占位：未来版本在此按 version 依次 transform。
  while (version < SCHEMA_VERSION) {
    version += 1;
    doc.schemaVersion = version;
  }
  return doc;
}

/** 解析、迁移并严格校验文档（接受对象或 JSON 字符串）。 */
export function parseProjectDocument(input: unknown): ProjectDocument {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new DocumentValidationError('文档不是合法的 JSON');
    }
  }
  const migrated = migrateDocument(raw);
  const result = projectDocumentSchema.safeParse(migrated);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
    throw new DocumentValidationError(`文档校验失败：${issues[0] ?? '未知错误'}`, issues);
  }
  return result.data;
}

export function isValidDocument(input: unknown): input is ProjectDocument {
  return projectDocumentSchema.safeParse(input).success;
}

export function clampViewport(viewport: Viewport): Viewport {
  return {
    x: Number.isFinite(viewport.x) ? viewport.x : 0,
    y: Number.isFinite(viewport.y) ? viewport.y : 0,
    zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(viewport.zoom) ? viewport.zoom : 1))
  };
}

export function serializeDocument(doc: ProjectDocument): string {
  return JSON.stringify(doc);
}

/** 方便地构造一个符合 schema 的新文档对象（用于测试与 mock）。 */
export function withDocumentName(doc: ProjectDocument, name: string, now = nowIso()): ProjectDocument {
  return { ...doc, name: name.trim().slice(0, 120) || doc.name, updatedAt: now };
}
