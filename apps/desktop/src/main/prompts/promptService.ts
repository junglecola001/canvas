import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  parsePromptPack,
  PROMPT_PACK_LIMITS,
  PromptPackValidationError,
  serializePromptPack,
  type PromptPack,
  type PromptPackPrompt
} from '@canvas/canvas-core';
import type {
  CustomPrompt,
  PromptExportInput,
  PromptExportResult,
  PromptImportResult,
  PromptInput,
  PromptLibrary,
  PromptUpdateInput
} from '../../shared/api';
import type { Db } from '../db/database';
import { AppError } from '../errors';
import { makeId } from '../ids';

interface PromptRow {
  id: string;
  pack_id: string | null;
  title: string;
  text: string;
  tags_json: string;
  category: string;
  favorite: number;
  created_at: string;
  updated_at: string;
}

interface CustomPackRow {
  id: string;
  name: string;
  version: string;
  license: string;
  author: string | null;
  description: string | null;
  imported_at: string;
}

function parseTags(json: string): string[] {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

interface NormalizedPromptInput {
  title: string;
  text: string;
  category: string;
  tags: string[];
}

function normalizePromptInput(input: PromptInput): NormalizedPromptInput {
  if (!input || typeof input !== 'object') throw new AppError('prompt_invalid', '提示词内容无效');
  const title = String(input.title ?? '').trim();
  const text = String(input.text ?? '').trim();
  const category = String(input.category ?? '').trim();
  const rawTags = Array.isArray(input.tags) ? input.tags : [];
  const tags: string[] = [];
  for (const raw of rawTags) {
    const tag = String(raw ?? '').trim();
    if (!tag) continue;
    if (tag.length > PROMPT_PACK_LIMITS.maxTagLength) throw new AppError('prompt_invalid', `标签长度不能超过 ${PROMPT_PACK_LIMITS.maxTagLength} 个字符`);
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (!title) throw new AppError('prompt_invalid', '请输入提示词标题');
  if (title.length > PROMPT_PACK_LIMITS.maxTitle) throw new AppError('prompt_invalid', `标题不能超过 ${PROMPT_PACK_LIMITS.maxTitle} 个字符`);
  if (!text) throw new AppError('prompt_invalid', '请输入提示词正文');
  if (text.length > PROMPT_PACK_LIMITS.maxText) throw new AppError('prompt_invalid', `正文不能超过 ${PROMPT_PACK_LIMITS.maxText} 个字符`);
  if (category.length > PROMPT_PACK_LIMITS.maxCategory) throw new AppError('prompt_invalid', `分类不能超过 ${PROMPT_PACK_LIMITS.maxCategory} 个字符`);
  if (tags.length > PROMPT_PACK_LIMITS.maxTags) throw new AppError('prompt_invalid', `标签不能超过 ${PROMPT_PACK_LIMITS.maxTags} 个`);
  return { title, text, category, tags };
}

/**
 * 提示词库：内置包只读（启动时从 bundle 校验加载），用户自建提示词与导入的提示词包存入 SQLite。
 */
export class PromptService {
  private readonly builtin: PromptPack[];

  constructor(
    private readonly db: Db,
    builtinPacks: PromptPack[],
    private readonly now: () => Date = () => new Date()
  ) {
    // 内置包启动时严格校验，任何不合规内容直接报错（开发期尽早暴露）
    this.builtin = builtinPacks.map((pack) => parsePromptPack(pack));
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private rowToCustom(row: PromptRow): CustomPrompt {
    return {
      id: row.id,
      title: row.title,
      text: row.text,
      category: row.category,
      tags: parseTags(row.tags_json),
      favorite: row.favorite === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  private importedPacks(): PromptPack[] {
    const packs = this.db.prepare('SELECT * FROM custom_packs ORDER BY imported_at ASC').all() as unknown as CustomPackRow[];
    return packs.map((pack) => {
      const rows = this.db.prepare('SELECT * FROM prompts WHERE pack_id = ? ORDER BY rowid ASC').all(pack.id) as unknown as PromptRow[];
      const prefix = `imp:${pack.id}:`;
      const prompts: PromptPackPrompt[] = rows.map((row) => ({
        id: row.id.startsWith(prefix) ? row.id.slice(prefix.length) : row.id,
        title: row.title,
        text: row.text,
        category: row.category,
        tags: parseTags(row.tags_json)
      }));
      const result: PromptPack = {
        schemaVersion: 1,
        id: pack.id,
        name: pack.name,
        version: pack.version,
        license: pack.license,
        prompts
      };
      if (pack.description) result.description = pack.description;
      if (pack.author) result.author = pack.author;
      return result;
    });
  }

  /** 按 id 查找内置包或导入包（导出项目包时引用提示词包快照）。 */
  getPack(packId: string): PromptPack | null {
    return [...this.builtin, ...this.importedPacks()].find((pack) => pack.id === packId) ?? null;
  }

  list(): PromptLibrary {
    const customRows = this.db.prepare('SELECT * FROM prompts WHERE pack_id IS NULL ORDER BY updated_at DESC').all() as unknown as PromptRow[];
    const favorites = this.db.prepare('SELECT key FROM favorites').all() as unknown as Array<{ key: string }>;
    return {
      packs: [...this.builtin, ...this.importedPacks()],
      custom: customRows.map((row) => this.rowToCustom(row)),
      favoriteKeys: favorites.map((row) => row.key)
    };
  }

  create(input: PromptInput): CustomPrompt {
    const data = normalizePromptInput(input);
    const id = makeId('prm', 14);
    const now = this.nowIso();
    this.db
      .prepare('INSERT INTO prompts (id, pack_id, title, text, tags_json, category, favorite, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, 0, ?, ?)')
      .run(id, data.title, data.text, JSON.stringify(data.tags), data.category, now, now);
    return this.rowToCustom(this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(id) as unknown as PromptRow);
  }

  update(input: PromptUpdateInput): CustomPrompt {
    const existing = this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(input.id) as unknown as PromptRow | undefined;
    if (!existing) throw new AppError('prompt_not_found', '提示词不存在');
    if (existing.pack_id !== null) throw new AppError('prompt_readonly', '导入的提示词包内容只读，请复制为自定义提示词后再编辑');
    const data = normalizePromptInput(input);
    this.db
      .prepare('UPDATE prompts SET title = ?, text = ?, tags_json = ?, category = ?, updated_at = ? WHERE id = ?')
      .run(data.title, data.text, JSON.stringify(data.tags), data.category, this.nowIso(), input.id);
    return this.rowToCustom(this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(input.id) as unknown as PromptRow);
  }

  delete(id: string): void {
    const existing = this.db.prepare('SELECT * FROM prompts WHERE id = ?').get(id) as unknown as PromptRow | undefined;
    if (!existing) throw new AppError('prompt_not_found', '提示词不存在');
    if (existing.pack_id !== null) throw new AppError('prompt_readonly', '导入的提示词包内容只读，不能单独删除，请删除整个提示词包');
    this.db.prepare('DELETE FROM prompts WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM favorites WHERE key = ?').run(id);
  }

  deletePack(packId: string): void {
    if (this.builtin.some((pack) => pack.id === packId)) throw new AppError('prompt_pack_readonly', '内置提示词包只读，不能删除');
    const existing = this.db.prepare('SELECT id FROM custom_packs WHERE id = ?').get(packId) as { id: string } | undefined;
    if (!existing) throw new AppError('prompt_pack_not_found', '提示词包不存在');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM prompts WHERE pack_id = ?').run(packId);
      this.db.prepare('DELETE FROM custom_packs WHERE id = ?').run(packId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private promptExistsByKey(key: string): boolean {
    const custom = this.db.prepare('SELECT id FROM prompts WHERE id = ? AND pack_id IS NULL').get(key) as { id: string } | undefined;
    if (custom) return true;
    const sep = key.indexOf(':');
    if (sep <= 0) return false;
    const packId = key.slice(0, sep);
    const promptId = key.slice(sep + 1);
    const allPacks = [...this.builtin, ...this.importedPacks()];
    const pack = allPacks.find((item) => item.id === packId);
    return Boolean(pack?.prompts.some((prompt) => prompt.id === promptId));
  }

  toggleFavorite(key: string): { favorite: boolean; favoriteKeys: string[] } {
    if (!this.promptExistsByKey(key)) throw new AppError('prompt_not_found', '提示词不存在');
    const existing = this.db.prepare('SELECT key FROM favorites WHERE key = ?').get(key) as { key: string } | undefined;
    let favorite: boolean;
    if (existing) {
      this.db.prepare('DELETE FROM favorites WHERE key = ?').run(key);
      favorite = false;
    } else {
      this.db.prepare('INSERT INTO favorites (key, created_at) VALUES (?, ?)').run(key, this.nowIso());
      favorite = true;
    }
    const favorites = this.db.prepare('SELECT key FROM favorites ORDER BY created_at ASC').all() as unknown as Array<{ key: string }>;
    const favoriteKeys = favorites.map((row) => row.key);
    if (key.startsWith('prm_')) {
      this.db.prepare('UPDATE prompts SET favorite = ? WHERE id = ?').run(favorite ? 1 : 0, key);
    }
    return { favorite, favoriteKeys };
  }

  /** 从 JSON 文本导入提示词包（单文件 ≤ 2 MB、最多 2000 条，先校验再入库）。 */
  importFromString(json: string): PromptImportResult {
    let pack: PromptPack;
    try {
      pack = parsePromptPack(json);
    } catch (error) {
      if (error instanceof PromptPackValidationError) {
        throw new AppError('prompt_pack_invalid', error.message, error.issues.slice(0, 5).join('\n'));
      }
      throw error;
    }
    if (this.builtin.some((item) => item.id === pack.id)) {
      throw new AppError('prompt_pack_reserved', `不能导入与内置包同名的提示词包：${pack.id}`);
    }
    const existing = this.db.prepare('SELECT id FROM custom_packs WHERE id = ?').get(pack.id) as { id: string } | undefined;
    const now = this.nowIso();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO custom_packs (id, name, version, license, author, description, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, version = excluded.version, license = excluded.license,
             author = excluded.author, description = excluded.description, imported_at = excluded.imported_at`
        )
        .run(pack.id, pack.name, pack.version, pack.license, pack.author ?? null, pack.description ?? null, now);
      this.db.prepare('DELETE FROM prompts WHERE pack_id = ?').run(pack.id);
      const insert = this.db.prepare(
        'INSERT INTO prompts (id, pack_id, title, text, tags_json, category, favorite, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)'
      );
      for (const prompt of pack.prompts) {
        insert.run(`imp:${pack.id}:${prompt.id}`, pack.id, prompt.title, prompt.text, JSON.stringify(prompt.tags), prompt.category, now, now);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { packId: pack.id, packName: pack.name, count: pack.prompts.length, replaced: Boolean(existing) };
  }

  async importFromFile(filePath: string): Promise<PromptImportResult> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new AppError('prompt_pack_not_found', '无法读取提示词包文件');
    }
    if (!info.isFile()) throw new AppError('prompt_pack_invalid', '请选择 JSON 文件');
    if (info.size > PROMPT_PACK_LIMITS.maxBytes) {
      throw new AppError('prompt_pack_too_large', `提示词包文件超过 ${Math.round(PROMPT_PACK_LIMITS.maxBytes / 1024 / 1024)} MB 上限`);
    }
    const text = await readFile(filePath, 'utf8');
    return this.importFromString(text);
  }

  async exportPack(input: PromptExportInput): Promise<PromptExportResult> {
    if (!input?.destPath) throw new AppError('export_invalid', '保存路径无效');
    let pack: PromptPack;
    if (input.packId) {
      const found = [...this.builtin, ...this.importedPacks()].find((item) => item.id === input.packId);
      if (!found) throw new AppError('prompt_pack_not_found', '提示词包不存在');
      pack = found;
    } else if (input.promptIds && input.promptIds.length > 0) {
      if (input.promptIds.length > PROMPT_PACK_LIMITS.maxPrompts) throw new AppError('export_invalid', '导出的提示词过多');
      const prompts: PromptPackPrompt[] = [];
      input.promptIds.forEach((id, index) => {
        const row = this.db.prepare('SELECT * FROM prompts WHERE id = ? AND pack_id IS NULL').get(id) as unknown as PromptRow | undefined;
        if (!row) throw new AppError('prompt_not_found', '要导出的自定义提示词不存在');
        prompts.push({
          id: `prompt-${index + 1}`,
          title: row.title.slice(0, PROMPT_PACK_LIMITS.maxTitle),
          text: row.text.slice(0, PROMPT_PACK_LIMITS.maxText),
          category: row.category.slice(0, PROMPT_PACK_LIMITS.maxCategory),
          tags: parseTags(row.tags_json).slice(0, PROMPT_PACK_LIMITS.maxTags)
        });
      });
      pack = {
        schemaVersion: 1,
        id: `exported.custom-${Date.now()}`,
        name: '导出的自定义提示词',
        version: '1.0.0',
        license: '用户自建内容，由用户自行授权',
        prompts
      };
    } else {
      throw new AppError('export_invalid', '没有可导出的提示词');
    }
    const validated = parsePromptPack(pack);
    return this.writePack(validated, input.destPath);
  }

  private async writePack(pack: PromptPack, destPath: string): Promise<PromptExportResult> {
    await mkdir(dirname(destPath), { recursive: true });
    await writeFile(destPath, serializePromptPack(pack), 'utf8');
    return { path: destPath, count: pack.prompts.length };
  }
}
