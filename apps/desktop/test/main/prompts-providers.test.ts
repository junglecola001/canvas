import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePromptPack, serializePromptPack, PROMPT_PACK_LIMITS } from '@canvas/canvas-core';
import { builtinPacks } from '@canvas/prompt-packs';
import { createTestWorkspace } from '../helpers/workspace';

describe('PromptService', () => {
  it('内置提示词包启动时校验并只读提供', () => {
    const ws = createTestWorkspace();
    try {
      expect(builtinPacks).toHaveLength(4);
      const total = builtinPacks.reduce((sum, pack) => sum + pack.prompts.length, 0);
      expect(total).toBeGreaterThanOrEqual(32);
      for (const pack of builtinPacks) expect(() => parsePromptPack(pack)).not.toThrow();
      const library = ws.ctx.prompts.list();
      expect(library.packs.map((pack) => pack.id)).toEqual(['builtin.studio', 'builtin.landscape', 'builtin.product', 'builtin.illustration']);
      expect(library.custom).toEqual([]);
      expect(() => ws.ctx.prompts.deletePack('builtin.studio')).toThrowError(/只读/);
    } finally {
      ws.cleanup();
    }
  });

  it('自定义提示词：新建、编辑、收藏、删除与校验', () => {
    const ws = createTestWorkspace();
    try {
      const { prompts } = ws.ctx;
      const created = prompts.create({ title: '暖调胶片人像', text: '暖调胶片人像，柔和颗粒', category: '人像', tags: ['胶片', '暖色', '胶片', ' '] });
      expect(created.id).toMatch(/^prm_/);
      expect(created.tags).toEqual(['胶片', '暖色']);

      const updated = prompts.update({ id: created.id, title: '暖调胶片人像 v2', text: '新的正文', category: '人像', tags: ['颗粒'] });
      expect(updated.title).toBe('暖调胶片人像 v2');
      expect(prompts.list().custom[0]?.text).toBe('新的正文');

      expect(() => prompts.create({ title: '', text: 'x' })).toThrowError(/标题/);
      expect(() => prompts.create({ title: 'x', text: '' })).toThrowError(/正文/);
      expect(() => prompts.create({ title: 'x', text: 'y'.repeat(PROMPT_PACK_LIMITS.maxText + 1) })).toThrowError(/正文不能超过/);

      // 收藏
      const fav1 = prompts.toggleFavorite(created.id);
      expect(fav1.favorite).toBe(true);
      expect(prompts.list().custom[0]?.favorite).toBe(true);
      const fav2 = prompts.toggleFavorite('builtin.studio:window-portrait');
      expect(fav2.favorite).toBe(true);
      expect(fav2.favoriteKeys).toContain('builtin.studio:window-portrait');
      expect(() => prompts.toggleFavorite('builtin.studio:does-not-exist')).toThrowError(/不存在/);
      expect(prompts.toggleFavorite('builtin.studio:window-portrait').favorite).toBe(false);

      prompts.delete(created.id);
      expect(prompts.list().custom).toHaveLength(0);
      expect(prompts.list().favoriteKeys).not.toContain(created.id);
      expect(() => prompts.delete('prm_missing')).toThrowError(/不存在/);
    } finally {
      ws.cleanup();
    }
  });

  it('导入提示词包：校验、覆盖、只读与删除', () => {
    const ws = createTestWorkspace();
    try {
      const { prompts } = ws.ctx;
      const packJson = JSON.stringify({
        schemaVersion: 1,
        id: 'user.film',
        name: '我的胶片库',
        version: '1.0.0',
        license: '用户原创',
        prompts: [
          { id: 'f1', title: '胶片一', text: '胶片质感一', category: '胶片', tags: ['颗粒'] },
          { id: 'f2', title: '胶片二', text: '胶片质感二', category: '胶片', tags: ['暖色'] }
        ]
      });
      const first = prompts.importFromString(packJson);
      expect(first).toMatchObject({ packId: 'user.film', count: 2, replaced: false });
      let library = prompts.list();
      const imported = library.packs.find((pack) => pack.id === 'user.film');
      expect(imported?.prompts.map((p) => p.id)).toEqual(['f1', 'f2']);

      // 导入包内容只读：不能单独修改或删除
      const importedRow = ws.ctx.db.prepare('SELECT id FROM prompts WHERE pack_id = ? LIMIT 1').get('user.film') as { id: string };
      expect(() => prompts.update({ id: importedRow.id, title: 'x', text: 'y' })).toThrowError(/只读/);
      expect(() => prompts.delete(importedRow.id)).toThrowError(/只读/);

      // 同 id 再次导入会替换
      const replaced = prompts.importFromString(packJson.replace('胶片一', '胶片一（改）'));
      expect(replaced.replaced).toBe(true);
      library = prompts.list();
      expect(library.packs.filter((p) => p.id === 'user.film')).toHaveLength(1);
      expect(library.packs.find((p) => p.id === 'user.film')?.prompts[0]?.title).toBe('胶片一（改）');

      // 不能覆盖内置包
      expect(() => prompts.importFromString(packJson.replace('user.film', 'builtin.studio'))).toThrowError(/内置包同名/);
      // 非法内容
      expect(() => prompts.importFromString('{"schemaVersion":1}')).toThrowError(/校验失败/);
      expect(() => prompts.importFromString('not json')).toThrowError(/校验失败/);

      prompts.deletePack('user.film');
      expect(prompts.list().packs.find((p) => p.id === 'user.film')).toBeUndefined();
      expect(() => prompts.deletePack('user.film')).toThrowError(/不存在/);
    } finally {
      ws.cleanup();
    }
  });

  it('从文件导入与导出提示词包：大小限制与导出内容可被重新解析', async () => {
    const ws = createTestWorkspace();
    try {
      const { prompts } = ws.ctx;
      const c1 = prompts.create({ title: '自建一', text: '正文一', category: '人像', tags: ['a'] });
      const c2 = prompts.create({ title: '自建二', text: '正文二', category: '风景', tags: ['b'] });
      const customIds = [c1.id, c2.id];

      const exportPath = path.join(ws.dir, 'custom-pack.json');
      const exported = await prompts.exportPack({ promptIds: customIds, destPath: exportPath });
      expect(exported.count).toBe(2);
      const exportedPack = parsePromptPack(readFileSync(exportPath, 'utf8'));
      expect(exportedPack.prompts.map((p) => p.title)).toEqual(['自建一', '自建二']);

      const builtinPath = path.join(ws.dir, 'studio.json');
      await prompts.exportPack({ packId: 'builtin.studio', destPath: builtinPath });
      expect(parsePromptPack(readFileSync(builtinPath, 'utf8')).id).toBe('builtin.studio');

      // 导入导出的自定义包
      const imported = await prompts.importFromFile(exportPath);
      expect(imported.count).toBe(2);
      expect(prompts.list().packs.some((pack) => pack.id === exportedPack.id)).toBe(true);

      // 超过 2 MB 的文件被拒绝
      const hugePath = path.join(ws.dir, 'huge.json');
      writeFileSync(hugePath, `{"schemaVersion":1,"pad":"${'x'.repeat(PROMPT_PACK_LIMITS.maxBytes)}"}`);
      await expect(prompts.importFromFile(hugePath)).rejects.toMatchObject({ code: 'prompt_pack_too_large' });
      await expect(prompts.importFromFile(path.join(ws.dir, 'missing.json'))).rejects.toMatchObject({ code: 'prompt_pack_not_found' });
    } finally {
      ws.cleanup();
    }
  });
});

describe('ProviderService 与密钥保护', () => {
  const capabilities = { supportsEdit: true, maxReferenceImages: 3, sizes: ['1024x1024', '1024x1536'], qualities: ['high'], maxImagesPerRequest: 2 };

  it('保存渠道：密钥只进加密存储，对列表与数据库不可见', () => {
    const ws = createTestWorkspace();
    try {
      const { providers } = ws.ctx;
      const secret = 'sk-live-super-secret-abcdef123456';
      const saved = providers.save({ name: '测试渠道', baseUrl: 'https://api.example.com/v1/', apiKey: secret, models: ['img-1', 'img-1', ' img-2 '], capabilities });
      expect(saved.baseUrl).toBe('https://api.example.com/v1');
      expect(saved.models).toEqual(['img-1', 'img-2']);
      expect(saved.hasKey).toBe(true);
      expect(saved.keyHint).toBe('••••3456');
      expect(JSON.stringify(saved)).not.toContain(secret);
      const listed = providers.list();
      expect(JSON.stringify(listed)).not.toContain(secret);

      // 数据库（含 WAL）里没有明文密钥
      const dbFiles = [path.join(ws.dataDir, 'workspace.db'), path.join(ws.dataDir, 'workspace.db-wal')].filter((file) => existsSync(file));
      for (const file of dbFiles) {
        const bytes = readFileSync(file);
        expect(bytes.includes(Buffer.from(secret))).toBe(false);
      }
      // 密钥文件里也不是明文
      const raw = readFileSync(path.join(ws.dataDir, 'secrets', 'secrets.json'), 'utf8');
      expect(raw).not.toContain(secret);
      // 主进程内部可取回明文
      expect(providers.getWithKey(saved.id).apiKey).toBe(secret);
    } finally {
      ws.cleanup();
    }
  });

  it('更新渠道时留空保持密钥，删除密钥与删除渠道清理密文', () => {
    const ws = createTestWorkspace();
    try {
      const { providers } = ws.ctx;
      const saved = providers.save({ name: '渠道 A', baseUrl: 'https://a.example.com/v1', apiKey: 'sk-key-1111', models: ['m'], capabilities });
      const updated = providers.save({ id: saved.id, name: '渠道 A2', baseUrl: 'https://a.example.com/v2', apiKey: undefined, models: ['m', 'm2'], capabilities: { ...capabilities, supportsEdit: false } });
      expect(updated.hasKey).toBe(true);
      expect(updated.keyHint).toBe('••••1111');
      expect(updated.capabilities.supportsEdit).toBe(false);
      expect(updated.capabilities.maxReferenceImages).toBe(0);
      expect(providers.getWithKey(saved.id).apiKey).toBe('sk-key-1111');

      const newKey = providers.save({ id: saved.id, name: '渠道 A2', baseUrl: 'https://a.example.com/v2', apiKey: 'sk-key-2222', models: ['m'], capabilities });
      expect(newKey.keyHint).toBe('••••2222');
      expect(providers.getWithKey(saved.id).apiKey).toBe('sk-key-2222');

      const deleted = providers.deleteKey(saved.id);
      expect(deleted.hasKey).toBe(false);
      expect(deleted.keyHint).toBeNull();
      expect(providers.getWithKey(saved.id).apiKey).toBeNull();

      providers.save({ id: saved.id, name: '渠道 A2', baseUrl: 'https://a.example.com/v2', apiKey: 'sk-key-3333', models: ['m'], capabilities });
      providers.delete(saved.id);
      expect(providers.list()).toHaveLength(0);
      expect(ws.ctx.secrets.has(`provider:${saved.id}`)).toBe(false);
      expect(ws.ctx.secrets.get(`provider:${saved.id}`)).toBeNull();
    } finally {
      ws.cleanup();
    }
  });

  it('参数校验：名称、Base URL、协议与凭据', () => {
    const ws = createTestWorkspace();
    try {
      const { providers } = ws.ctx;
      expect(() => providers.save({ name: '', baseUrl: 'https://a.com', models: [], capabilities })).toThrowError(/渠道名称/);
      expect(() => providers.save({ name: 'a', baseUrl: 'ftp://a.com', models: [], capabilities })).toThrowError(/http/);
      expect(() => providers.save({ name: 'a', baseUrl: 'https://user:pass@a.com', models: [], capabilities })).toThrowError(/用户名或密码/);
      expect(() => providers.save({ name: 'a', baseUrl: 'not a url', models: [], capabilities })).toThrowError(/格式无效/);
      expect(() => providers.deleteKey('prov_missing')).toThrowError(/不存在/);
      expect(() => providers.save({ id: 'prov_missing', name: 'a', baseUrl: 'https://a.com', models: [], capabilities })).toThrowError(/不存在/);
    } finally {
      ws.cleanup();
    }
  });

  it('fetchModels：携带 Bearer 密钥解析 data[].id，错误映射为可理解提示', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seen.push({ url, auth: headers.get('authorization') });
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'img-b' }, { id: 'img-a' }, { id: 'img-b' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('nope', { status: 500 });
    };
    const ws = createTestWorkspace({ fetchImpl: fakeFetch });
    try {
      const { providers } = ws.ctx;
      const saved = providers.save({ name: '拉取测试', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-fetch-key', models: [], capabilities });
      const models = await providers.fetchModels({ providerId: saved.id });
      expect(models).toEqual(['img-a', 'img-b']);
      expect(seen[0]).toEqual({ url: 'https://api.example.com/v1/models', auth: 'Bearer sk-fetch-key' });

      // 未配置密钥
      providers.deleteKey(saved.id);
      await expect(providers.fetchModels({ providerId: saved.id })).rejects.toMatchObject({ code: 'config_missing_key' });

      // 传入临时密钥与 Base URL（编辑中的表单）
      const direct = await providers.fetchModels({ baseUrl: 'https://other.example.com/v1', apiKey: 'sk-temp' });
      expect(direct).toEqual(['img-a', 'img-b']);
      expect(seen[seen.length - 1]).toEqual({ url: 'https://other.example.com/v1/models', auth: 'Bearer sk-temp' });

      // 失败映射
      const failingFetch: typeof fetch = async () => new Response(JSON.stringify({ error: { message: 'invalid key sk-should-not-leak' } }), { status: 401 });
      const ws2 = createTestWorkspace({ fetchImpl: failingFetch });
      try {
        await expect(ws2.ctx.providers.fetchModels({ baseUrl: 'https://x.example.com/v1', apiKey: 'sk-temp' })).rejects.toMatchObject({ code: 'provider_fetch_failed' });
        try {
          await ws2.ctx.providers.fetchModels({ baseUrl: 'https://x.example.com/v1', apiKey: 'sk-temp' });
        } catch (error) {
          expect((error as Error).message).toContain('HTTP 401');
          expect((error as Error).message).not.toContain('sk-should-not-leak');
        }
      } finally {
        ws2.cleanup();
      }
    } finally {
      ws.cleanup();
    }
  });
});

void serializePromptPack;
