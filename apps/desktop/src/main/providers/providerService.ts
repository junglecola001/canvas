import type {
  FetchModelsInput,
  ProviderCapabilities,
  ProviderInput,
  ProviderRecord
} from '../../shared/api';
import type { Db } from '../db/database';
import { AppError } from '../errors';
import { makeId } from '../ids';
import type { Logger } from '../logger';
import { sanitizeUpstreamMessage } from '../logger';
import type { SecretStore } from '../secrets/secretStore';

interface ProviderRow {
  id: string;
  name: string;
  base_url: string;
  models_json: string;
  capabilities_json: string;
  key_ref: string | null;
  key_hint: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProviderWithKey {
  record: ProviderRecord;
  apiKey: string | null;
}

export const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  supportsEdit: false,
  maxReferenceImages: 0,
  sizes: ['1024x1024'],
  qualities: [],
  maxImagesPerRequest: 4
};

export function normalizeBaseUrl(raw: string): string {
  const value = String(raw ?? '').trim();
  if (!value) throw new AppError('provider_invalid', '请填写 Base URL');
  if (value.length > 500) throw new AppError('provider_invalid', 'Base URL 过长');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError('provider_invalid', 'Base URL 格式无效，例如 https://api.example.com/v1');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AppError('provider_invalid', 'Base URL 只支持 http/https');
  if (url.username || url.password) throw new AppError('provider_invalid', 'Base URL 不能包含用户名或密码');
  return url.toString().replace(/\/+$/, '');
}

export function normalizeCapabilities(raw: Partial<ProviderCapabilities> | undefined): ProviderCapabilities {
  const supportsEdit = raw?.supportsEdit === true;
  const maxReferenceImages = supportsEdit
    ? Math.min(10, Math.max(1, Math.floor(Number(raw?.maxReferenceImages) || 1)))
    : 0;
  const normalizeList = (list: unknown, fallback: string[], max: number, maxLength: number): string[] => {
    if (!Array.isArray(list)) return fallback;
    const out: string[] = [];
    for (const item of list) {
      const text = String(item ?? '').trim().slice(0, maxLength);
      if (text && !out.includes(text)) out.push(text);
      if (out.length >= max) break;
    }
    return out.length ? out : fallback;
  };
  return {
    supportsEdit,
    maxReferenceImages,
    sizes: normalizeList(raw?.sizes, ['1024x1024'], 20, 40),
    qualities: normalizeList(raw?.qualities, [], 10, 40),
    maxImagesPerRequest: Math.min(8, Math.max(1, Math.floor(Number(raw?.maxImagesPerRequest) || 4)))
  };
}

export function maskKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

/**
 * 模型渠道服务：渠道配置存 SQLite，API Key 仅以密文存入 SecretStore。
 * 对渲染进程只返回 hasKey 与掩码提示，任何方法都不会回传明文密钥。
 */
export class ProviderService {
  constructor(
    private readonly db: Db,
    private readonly secrets: SecretStore,
    private readonly logger?: Logger,
    private readonly now: () => Date = () => new Date(),
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {}

  private nowIso(): string {
    return this.now().toISOString();
  }

  private keyRef(id: string): string {
    return `provider:${id}`;
  }

  private rowToRecord(row: ProviderRow): ProviderRecord {
    let models: string[] = [];
    try {
      const parsed = JSON.parse(row.models_json);
      if (Array.isArray(parsed)) models = parsed.filter((item): item is string => typeof item === 'string');
    } catch {
      models = [];
    }
    let capabilities: ProviderCapabilities;
    try {
      capabilities = normalizeCapabilities(JSON.parse(row.capabilities_json));
    } catch {
      capabilities = { ...DEFAULT_CAPABILITIES };
    }
    return {
      id: row.id,
      name: row.name,
      baseUrl: row.base_url,
      models,
      capabilities,
      hasKey: Boolean(row.key_ref && this.secrets.has(row.key_ref)),
      keyHint: row.key_hint,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  list(): ProviderRecord[] {
    const rows = this.db.prepare('SELECT * FROM providers ORDER BY created_at ASC').all() as unknown as ProviderRow[];
    return rows.map((row) => this.rowToRecord(row));
  }

  getRecord(id: string): ProviderRecord {
    const row = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as ProviderRow | undefined;
    if (!row) throw new AppError('provider_not_found', '模型渠道不存在');
    return this.rowToRecord(row);
  }

  getApiKey(providerId: string): string | null {
    const row = this.db.prepare('SELECT key_ref FROM providers WHERE id = ?').get(providerId) as { key_ref: string | null } | undefined;
    if (!row?.key_ref) return null;
    return this.secrets.get(row.key_ref);
  }

  /** 仅供主进程内部（生成队列）使用：同时返回配置与明文密钥。 */
  getWithKey(providerId: string): ProviderWithKey {
    const row = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(providerId) as unknown as ProviderRow | undefined;
    if (!row) throw new AppError('provider_not_found', '模型渠道不存在');
    const apiKey = row.key_ref ? this.secrets.get(row.key_ref) : null;
    return { record: this.rowToRecord(row), apiKey };
  }

  save(input: ProviderInput): ProviderRecord {
    if (!input || typeof input !== 'object') throw new AppError('provider_invalid', '渠道配置无效');
    const name = String(input.name ?? '').trim();
    if (!name) throw new AppError('provider_invalid', '请填写渠道名称');
    if (name.length > 80) throw new AppError('provider_invalid', '渠道名称不能超过 80 个字符');
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const models: string[] = [];
    for (const raw of Array.isArray(input.models) ? input.models : []) {
      const model = String(raw ?? '').trim().slice(0, 120);
      if (model && !models.includes(model)) models.push(model);
      if (models.length >= 100) break;
    }
    const capabilities = normalizeCapabilities(input.capabilities);
    const now = this.nowIso();
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';

    if (input.id) {
      const existing = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(input.id) as unknown as ProviderRow | undefined;
      if (!existing) throw new AppError('provider_not_found', '模型渠道不存在');
      let keyRef = existing.key_ref;
      let keyHint = existing.key_hint;
      if (apiKey) {
        keyRef = this.keyRef(input.id);
        this.secrets.set(keyRef, apiKey);
        keyHint = maskKeyHint(apiKey);
      }
      this.db
        .prepare('UPDATE providers SET name = ?, base_url = ?, models_json = ?, capabilities_json = ?, key_ref = ?, key_hint = ?, updated_at = ? WHERE id = ?')
        .run(name, baseUrl, JSON.stringify(models), JSON.stringify(capabilities), keyRef, keyHint, now, input.id);
      return this.getRecord(input.id);
    }

    const id = makeId('prov', 12);
    let keyRef: string | null = null;
    let keyHint: string | null = null;
    if (apiKey) {
      keyRef = this.keyRef(id);
      this.secrets.set(keyRef, apiKey);
      keyHint = maskKeyHint(apiKey);
    }
    this.db
      .prepare('INSERT INTO providers (id, name, base_url, models_json, capabilities_json, key_ref, key_hint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, baseUrl, JSON.stringify(models), JSON.stringify(capabilities), keyRef, keyHint, now, now);
    this.logger?.info('provider.saved', { providerId: id, hasKey: Boolean(keyRef) });
    return this.getRecord(id);
  }

  deleteKey(id: string): ProviderRecord {
    const row = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as ProviderRow | undefined;
    if (!row) throw new AppError('provider_not_found', '模型渠道不存在');
    if (row.key_ref) this.secrets.delete(row.key_ref);
    this.db.prepare('UPDATE providers SET key_ref = NULL, key_hint = NULL, updated_at = ? WHERE id = ?').run(this.nowIso(), id);
    this.logger?.info('provider.key_deleted', { providerId: id });
    return this.getRecord(id);
  }

  delete(id: string): void {
    const row = this.db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as ProviderRow | undefined;
    if (!row) throw new AppError('provider_not_found', '模型渠道不存在');
    if (row.key_ref) this.secrets.delete(row.key_ref);
    this.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    this.logger?.info('provider.deleted', { providerId: id });
  }

  /** 从兼容的 GET {baseUrl}/models 拉取模型列表。 */
  async fetchModels(input: FetchModelsInput): Promise<string[]> {
    let baseUrl = '';
    let apiKey: string | null = null;
    let providerId: string | undefined;
    if (input?.providerId) {
      const found = this.getWithKey(input.providerId);
      baseUrl = found.record.baseUrl;
      apiKey = found.apiKey;
      providerId = input.providerId;
    }
    if (input?.baseUrl) baseUrl = normalizeBaseUrl(input.baseUrl);
    if (typeof input?.apiKey === 'string' && input.apiKey.trim()) apiKey = input.apiKey.trim();
    if (!baseUrl) throw new AppError('provider_invalid', '请先填写 Base URL');
    if (!apiKey) throw new AppError('config_missing_key', '请先填写 API Key（或先保存渠道后再拉取模型）');
    let response: Response;
    try {
      response = await this.fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000)
      });
    } catch {
      this.logger?.warn('provider.fetch_models_failed', { providerId, reason: 'network' });
      throw new AppError('provider_fetch_failed', '无法连接到渠道，请检查 Base URL 与网络');
    }
    if (!response.ok) {
      let body: string;
      try {
        body = await response.text();
      } catch {
        body = '';
      }
      const message = sanitizeUpstreamMessage(body, 200);
      throw new AppError('provider_fetch_failed', `拉取模型失败（HTTP ${response.status}）${message ? `：${message}` : ''}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new AppError('provider_fetch_failed', '渠道返回的模型列表不是合法 JSON');
    }
    const list = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown[] }).data)
        ? (payload as { data: unknown[] }).data
        : [];
    const ids: string[] = [];
    for (const item of list) {
      let id: string | null = null;
      if (typeof item === 'string') id = item;
      else if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') id = (item as { id: string }).id;
      if (id && !ids.includes(id)) ids.push(id.slice(0, 120));
      if (ids.length >= 500) break;
    }
    if (ids.length === 0) throw new AppError('provider_fetch_failed', '渠道没有返回任何模型');
    return ids.sort((a, b) => a.localeCompare(b));
  }
}
