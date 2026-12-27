import { beforeEach, describe, expect, it } from 'vitest';
import { EV, type GenerationJob, type PhotoCraftVersionEvent } from '../../src/shared/api';
import { ApiError, api, onEvent } from '../../src/renderer/src/lib/ipc';
import { resetMockBridgeForTests } from '../../src/renderer/src/lib/mockBridge';

function waitEvent<T>(event: string, predicate: (payload: T) => boolean, timeoutMs = 4000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`等待事件 ${event} 超时`));
    }, timeoutMs);
    const off = onEvent<T>(event, (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      off();
      resolve(payload);
    });
  });
}

describe('Mock Bridge 与真实 IPC 契约一致', () => {
  beforeEach(() => {
    resetMockBridgeForTests();
  });

  it('应用信息与配置：浏览器演示模式', async () => {
    const info = await api.appInfo();
    expect(info.isElectron).toBe(false);
    expect(info.name).toBe('Canvas');
    const config = await api.configGet();
    expect(config.theme).toBe('system');
    const updated = await api.configUpdate({ theme: 'dark', concurrency: 3, leftPanelWidth: 420, inspectorWidth: 360, outputDir: 'C:\\Mock\\输出' });
    expect(updated.theme).toBe('dark');
    expect(updated.concurrency).toBe(3);
    expect(updated.leftPanelWidth).toBe(420);
    expect(updated.inspectorWidth).toBe(360);
    expect(updated.outputDir).toBe('C:\\Mock\\输出');
  });

  it('项目生命周期：创建、保存 revision 冲突、备份恢复、重命名、删除', async () => {
    const created = await api.projectsCreate('演示项目');
    expect((await api.projectsList()).map((p) => p.name)).toContain('演示项目');
    const saved = await api.projectsSave({ id: created.id, document: { ...created.document, name: '演示项目' }, baseRevision: created.revision });
    expect(saved.revision).toBe(created.revision + 1);
    await expect(api.projectsSave({ id: created.id, document: created.document, baseRevision: created.revision })).rejects.toBeInstanceOf(ApiError);
    const backups = await api.projectsBackups(created.id);
    expect(backups.length).toBeGreaterThanOrEqual(1);
    const restored = await api.projectsRestoreBackup(backups[0]!.id);
    expect(restored.id).toBe(created.id);
    const renamed = await api.projectsRename(created.id, '新名字');
    expect(renamed.name).toBe('新名字');
    const manual = await api.projectsBackupNow(created.id);
    expect(manual[0]?.reason).toBe('manual');
    await api.projectsDelete({ id: created.id });
    expect(await api.projectsList()).toHaveLength(0);
    await expect(api.projectsGet(created.id)).rejects.toMatchObject({ code: 'project_not_found' });
  });

  it('提示词库：内置只读包、自定义提示词、收藏与导入包', async () => {
    const library = await api.promptsList();
    expect(library.packs.length).toBeGreaterThanOrEqual(4);
    const custom = await api.promptsCreate({ title: '自定义', text: '正文', category: '人像', tags: ['a'] });
    const fav = await api.promptsToggleFavorite(custom.id);
    expect(fav.favorite).toBe(true);
    const imported = await api.promptsImportFile('C:\\Mock\\提示词包\\my-pack.json');
    expect(imported.count).toBe(2);
    const after = await api.promptsList();
    expect(after.packs.some((pack) => pack.id === imported.packId)).toBe(true);
    await expect(api.promptsDeletePack('builtin.studio')).rejects.toMatchObject({ code: 'prompt_pack_readonly' });
    await api.promptsDelete(custom.id);
    expect((await api.promptsList()).custom).toHaveLength(0);
  });

  it('本地文件夹：添加、分页条目、选择校验、移除', async () => {
    const dir = await api.chooseDirectory();
    const folder = await api.foldersAdd({ path: dir as string });
    expect(folder.status).toBe('available');
    expect(folder.entryCount).toBe(8);
    const page = await api.foldersEntries({ folderId: folder.id, page: 1, pageSize: 4 });
    expect(page.items).toHaveLength(4);
    expect(page.total).toBe(8);
    expect(page.items[0]?.thumbUrl).toMatch(/^data:image\/svg\+xml/);
    const entry = await api.foldersEntry({ folderId: folder.id, relPath: 'looks/coat-01.jpg' });
    expect(entry?.name).toBe('coat-01.jpg');
    const check = await api.foldersCheckSelected({ folderId: folder.id, relPaths: ['looks/coat-01.jpg', 'nope.jpg'] });
    expect(check.items.map((item) => item.status)).toEqual(['ok', 'missing']);
    const filtered = await api.foldersEntries({ folderId: folder.id, query: 'STREET' });
    expect(filtered.items.every((item) => item.relPath.toLowerCase().includes('street'))).toBe(true);
    // 资源管理器式目录导航
    const rootPage = await api.foldersEntries({ folderId: folder.id, dir: '' });
    expect(rootPage.items).toHaveLength(0);
    expect(rootPage.directories.map((item) => item.relPath)).toEqual(['looks', 'street', 'studio']);
    expect(rootPage.directories.find((item) => item.relPath === 'looks')?.imageCount).toBe(4);
    const looksPage = await api.foldersEntries({ folderId: folder.id, dir: 'looks' });
    expect(looksPage.items).toHaveLength(4);
    expect(looksPage.items.every((item) => item.relPath.startsWith('looks/'))).toBe(true);
    expect(looksPage.directories).toEqual([]);
    await api.foldersRemove(folder.id);
    expect(await api.foldersList()).toHaveLength(0);
  });

  it('模型渠道：种子渠道含密钥提示，保存时密钥不回传', async () => {
    const providers = await api.providersList();
    expect(providers[0]).toMatchObject({ id: 'prov_demo', hasKey: true });
    expect(JSON.stringify(providers)).not.toContain('sk-demo-only-in-mock');
    const saved = await api.providersSave({
      name: '新渠道',
      baseUrl: 'https://new.example.com/v1',
      apiKey: 'sk-new-secret-key-9999',
      models: ['m1'],
      capabilities: { supportsEdit: true, maxReferenceImages: 2, sizes: ['1024x1024'], qualities: [], maxImagesPerRequest: 2 }
    });
    expect(saved.hasKey).toBe(true);
    expect(saved.keyHint).toBe('••••9999');
    expect(JSON.stringify(saved)).not.toContain('sk-new-secret-key-9999');
    const cleared = await api.providersDeleteKey(saved.id);
    expect(cleared.hasKey).toBe(false);
    expect(await api.providersFetchModels({ baseUrl: 'https://new.example.com/v1', apiKey: 'sk-x' })).toContain('gpt-image-1');
    await expect(api.providersSave({ name: '', baseUrl: 'https://x.com', models: [], capabilities: saved.capabilities })).rejects.toMatchObject({ code: 'provider_invalid' });
  });

  it('生成任务：状态推进到 succeeded 并产出图片；取消运行中任务', async () => {
    const providers = await api.providersList();
    const provider = providers[0]!;
    const events: GenerationJob[] = [];
    const off = onEvent<GenerationJob>(EV.generationUpdate, (job) => events.push(job));
    try {
      const { job } = await api.generationStart({
        projectId: 'prj_demo',
        nodeId: 'n_gen',
        providerId: provider.id,
        model: provider.models[0] as string,
        prompt: '窗边自然光人像',
        params: { size: '1024x1536', n: 2 },
        references: []
      });
      expect(job.status).toBe('queued');
      const done = await waitEvent<GenerationJob>(EV.generationUpdate, (payload) => payload.id === job.id && payload.status === 'succeeded');
      expect(done.outputs).toHaveLength(2);
      expect(done.outputs[0]?.width).toBe(1024);
      expect(done.outputs[0]?.height).toBe(1536);
      expect(done.outputs[0]?.url).toMatch(/^data:image\/svg\+xml/);
      expect(events.map((item) => item.status)).toEqual(expect.arrayContaining(['preparing', 'submitting', 'running', 'downloading', 'succeeded']));
      const fetched = await api.assetsGet(done.outputs[0]!.assetId);
      expect(fetched.id).toBe(done.outputs[0]!.assetId);
      await api.configUpdate({ outputDir: 'C:\\Mock\\输出' });
      const { job: savedJob } = await api.generationStart({
        projectId: 'prj_demo',
        nodeId: 'n_gen_out',
        providerId: provider.id,
        model: provider.models[0] as string,
        prompt: '保存到输出文件夹',
        params: { n: 1 },
        references: []
      });
      const savedDone = await waitEvent<GenerationJob>(EV.generationUpdate, (payload) => payload.id === savedJob.id && payload.status === 'succeeded');
      expect(savedDone.outputs[0]?.savedPath).toMatch(/^C:\\Mock\\输出\\generated-/);
      expect((await api.assetsGet(savedDone.outputs[0]!.assetId)).sourcePath).toBe(savedDone.outputs[0]?.savedPath);
      expect((await api.generationList({ projectId: 'prj_demo' })).length).toBeGreaterThanOrEqual(1);

      // 取消：立即取消一个刚提交的任务
      const { job: second } = await api.generationStart({
        projectId: 'prj_demo',
        nodeId: 'n_gen2',
        providerId: provider.id,
        model: provider.models[0] as string,
        prompt: '要被取消的任务',
        params: { n: 1 },
        references: []
      });
      const canceled = await api.generationCancel(second.id);
      expect(canceled.status).toBe('canceled');
      // 等模拟定时器走完，确认取消后不会变成 succeeded
      await new Promise((resolve) => setTimeout(resolve, 650));
      const list = await api.generationList({ projectId: 'prj_demo' });
      expect(list.find((item) => item.id === second.id)?.status).toBe('canceled');
    } finally {
      off();
    }
  });

  it('生成前置校验：缺提示词、无密钥、参考图超出能力', async () => {
    await expect(
      api.generationStart({ projectId: 'p', nodeId: 'n', providerId: 'prov_demo', model: 'gpt-image-1', prompt: '   ', params: {}, references: [] })
    ).rejects.toMatchObject({ code: 'generation_missing_prompt' });
    await expect(
      api.generationStart({
        projectId: 'p',
        nodeId: 'n',
        providerId: 'prov_demo',
        model: 'gpt-image-1',
        prompt: 'x',
        params: {},
        references: Array.from({ length: 5 }, () => ({ kind: 'asset' as const, assetId: 'sha256:0' }))
      })
    ).rejects.toMatchObject({ code: 'references_too_many' });
    const saved = await api.providersSave({
      name: '无密钥',
      baseUrl: 'https://x.example.com/v1',
      models: ['m'],
      capabilities: { supportsEdit: false, maxReferenceImages: 0, sizes: ['1024x1024'], qualities: [], maxImagesPerRequest: 1 }
    });
    await expect(api.generationStart({ projectId: 'p', nodeId: 'n', providerId: saved.id, model: 'm', prompt: 'x', params: {}, references: [] })).rejects.toMatchObject({
      code: 'config_missing_key'
    });
    await expect(
      api.generationStart({ projectId: 'p', nodeId: 'n', providerId: 'prov_demo', model: 'gpt-image-1', prompt: 'x', params: {}, references: [{ kind: 'asset', assetId: 'sha256:0' }] })
    ).rejects.toBeTruthy();
  });

  it('PhotoCraft 演示：beginEdit 后自动同步版本，拉取最新版本再追加版本', async () => {
    const status = await api.photocraftStatus();
    expect(status.status).toBe('ready');
    const assets = await api.assetsImportPaths({ paths: ['C:\\Mock\\图片\\sample-1.jpg'] });
    const asset = assets[0]!;
    const { session } = await api.photocraftBeginEdit({ projectId: 'prj_pc', sourceNodeId: 'n_img', source: { kind: 'asset', assetId: asset.id } });
    expect(session.mode).toBe('managed');
    const auto = await waitEvent<PhotoCraftVersionEvent>(EV.photocraftVersion, (payload) => payload.session.id === session.id && payload.via === 'sync');
    expect(auto.version.source).toBe('photocraft-sync');
    expect(auto.session.versions).toHaveLength(1);
    expect(auto.url).toMatch(/^data:image\/svg\+xml/);
    const bound = await api.photocraftBindResult({ sessionId: session.id, resultNodeId: 'n_child' });
    expect(bound.resultNodeId).toBe('n_child');
    const pulledEvent = waitEvent<PhotoCraftVersionEvent>(EV.photocraftVersion, (payload) => payload.session.id === session.id && payload.via === 'pull');
    const pulled = await api.photocraftPullLatest({ sessionId: session.id });
    expect(pulled.added).toBe(true);
    const pulledVersion = await pulledEvent;
    expect(pulledVersion.version.source).toBe('photocraft-pull');
    const sessions = await api.photocraftListSessions('prj_pc');
    expect(sessions.length).toBe(1);
    expect(sessions[0]?.versions.length).toBeGreaterThanOrEqual(2);
    await expect(api.photocraftSetPath('C:\\bad\\notepad.exe')).rejects.toMatchObject({ code: 'photocraft_invalid_path' });
    const next = await api.photocraftSetPath('C:\\Apps\\PhotoCraft\\PhotoCraft.exe');
    expect(next.status).toBe('ready');
  });
});
