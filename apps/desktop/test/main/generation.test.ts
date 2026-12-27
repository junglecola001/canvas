import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EV, type GenerationJob } from '../../src/shared/api';
import { createAppContext } from '../../src/main/appContext';
import { MemoryEventSink } from '../../src/main/events';
import { silentLogger } from '../../src/main/logger';
import { createTestWorkspace, makeGradientPng, makePng, sleep, waitUntil } from '../helpers/workspace';

interface MockRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  socket: http.IncomingMessage['socket'];
}

interface MockServer {
  url: string;
  requests: MockRequest[];
  close: () => Promise<void>;
}

type Handler = (req: MockRequest, res: http.ServerResponse, index: number) => void | Promise<void>;

async function startMockServer(handler: Handler): Promise<MockServer> {
  const requests: MockRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const entry: MockRequest = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks), socket: req.socket };
      requests.push(entry);
      Promise.resolve(handler(entry, res, requests.length - 1)).catch(() => {
        if (!res.headersSent) res.statusCode = 500;
        res.end('mock error');
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}

function saveProvider(ws: ReturnType<typeof createTestWorkspace>, baseUrl: string, overrides?: { apiKey?: string | null; supportsEdit?: boolean; maxReferenceImages?: number }) {
  return ws.ctx.providers.save({
    name: 'Mock 渠道',
    baseUrl,
    apiKey: overrides?.apiKey === null ? undefined : (overrides?.apiKey ?? 'sk-test-key-123456'),
    models: ['img-model'],
    capabilities: {
      supportsEdit: overrides?.supportsEdit ?? false,
      maxReferenceImages: overrides?.maxReferenceImages ?? 0,
      sizes: ['1024x1024', '1024x1536'],
      qualities: [],
      maxImagesPerRequest: 4
    }
  });
}

describe('GenerationService（OpenAI 兼容 Images API）', () => {
  it('文生图：JSON 请求、b64_json 响应入素材库、状态事件有序', async () => {
    const png = await makeGradientPng(64, 64, 1);
    const server = await startMockServer((req, res) => {
      if (req.url === '/v1/images/generations') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }, { b64_json: png.toString('base64'), revised_prompt: 'revised' }] }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      const provider = saveProvider(ws, `${server.url}/v1`);
      const job = await ws.ctx.generation.start({
        projectId: 'prj_test',
        nodeId: 'n_gen_1',
        providerId: provider.id,
        model: 'img-model',
        prompt: '窗边自然光人像，浅景深',
        params: { size: '1024x1024', n: 2 },
        references: []
      });
      expect(job.status).toBe('queued');
      await ws.ctx.generation.waitForIdle();
      const done = ws.ctx.generation.get(job.id);
      expect(done.status).toBe('succeeded');
      expect(done.outputs).toHaveLength(2);
      expect(done.error).toBeNull();
      expect(done.outputAssetIds).toHaveLength(2);
      // 两张相同内容合并为同一内容寻址素材
      expect(new Set(done.outputAssetIds).size).toBe(1);
      const asset = ws.ctx.assets.get(done.outputs[0]!.assetId);
      expect(asset).toMatchObject({ mime: 'image/png', width: 64, height: 64, sourceKind: 'generated' });
      expect(done.outputs[0]!.url).toBe(asset!.url);

      // 发往上游的请求
      expect(server.requests).toHaveLength(1);
      const sent = server.requests[0]!;
      expect(sent.url).toBe('/v1/images/generations');
      expect(sent.method).toBe('POST');
      expect(sent.headers.authorization).toBe('Bearer sk-test-key-123456');
      expect(JSON.parse(sent.body.toString('utf8'))).toEqual({ model: 'img-model', prompt: '窗边自然光人像，浅景深', n: 2, size: '1024x1024' });

      // 状态事件顺序
      const statuses = ws.events.events
        .filter((item: { event: string; payload: GenerationJob }) => item.event === EV.generationUpdate && item.payload.id === job.id)
        .map((item: { payload: GenerationJob }) => item.payload.status);
      expect(statuses).toEqual(['preparing', 'submitting', 'running', 'succeeded']);

      // 任务记录里不包含 API Key
      const row = ws.ctx.db.prepare('SELECT request_json FROM generation_jobs WHERE id = ?').get(job.id) as { request_json: string };
      expect(row.request_json).not.toContain('sk-test-key-123456');
      expect(ws.ctx.generation.list('prj_test')).toHaveLength(1);
    } finally {
      ws.cleanup();
      await server.close();
    }
  });

  it('生成结果全部保存到设置中选择的输出文件夹，并记录源文件路径', async () => {
    const png = await makeGradientPng(64, 64, 5);
    const server = await startMockServer((req, res) => {
      if (req.url === '/v1/images/generations') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }, { b64_json: png.toString('base64') }] }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      const outputDir = path.join(ws.dir, 'output', 'nested');
      ws.ctx.config.update({ outputDir });
      const provider = saveProvider(ws, `${server.url}/v1`);
      const job = await ws.ctx.generation.start({
        projectId: 'prj_out',
        nodeId: 'n_gen_out',
        providerId: provider.id,
        model: 'img-model',
        prompt: '保存到输出文件夹',
        params: { size: '1024x1024', n: 2 },
        references: []
      });
      await ws.ctx.generation.waitForIdle();
      const done = ws.ctx.generation.get(job.id);
      expect(done.status).toBe('succeeded');
      expect(done.outputs).toHaveLength(2);
      const paths = done.outputs.map((output) => output.savedPath);
      expect(paths.every((item) => typeof item === 'string' && item.startsWith(outputDir))).toBe(true);
      expect(new Set(paths).size).toBe(2);
      for (const savedPath of paths as string[]) {
        expect(existsSync(savedPath)).toBe(true);
        expect(readFileSync(savedPath).equals(png)).toBe(true);
      }
      const asset = ws.ctx.assets.get(done.outputs[0]!.assetId);
      expect(asset?.sourcePath).toBeTruthy();
      expect(existsSync(asset!.sourcePath as string)).toBe(true);
      // 持久化在任务输出里，重新读取仍能看到保存路径
      expect(ws.ctx.generation.get(job.id).outputs[0]!.savedPath).toBe(paths[0]);
    } finally {
      ws.cleanup();
      await server.close();
    }
  });

  it('参考图编辑：multipart 到 /images/edits，文件夹图片作为输入快照，url 结果由后端下载', async () => {
    const folderPng = await makeGradientPng(48, 48, 2);
    const resultPng = await makeGradientPng(80, 60, 3);
    const server = await startMockServer((req, res) => {
      if (req.url === '/v1/images/edits' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ url: `${server.url}/files/result.png` }] }));
        return;
      }
      if (req.url === '/files/result.png') {
        res.setHeader('Content-Type', 'image/png');
        res.end(resultPng);
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      const root = path.join(ws.dir, 'refs');
      mkdirSync(root, { recursive: true });
      writeFileSync(path.join(root, 'coat-01.png'), folderPng);
      writeFileSync(path.join(root, 'coat-02.png'), await makeGradientPng(40, 40, 4));
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      const provider = saveProvider(ws, `${server.url}/v1`, { supportsEdit: true, maxReferenceImages: 3 });

      const single = await ws.ctx.generation.start({
        projectId: 'prj_test',
        nodeId: 'n_gen_1',
        providerId: provider.id,
        model: 'img-model',
        prompt: '把外套换成红色',
        params: { size: '1024x1536', n: 1 },
        references: [{ kind: 'folder', folderId: folder.id, relPath: 'coat-01.png' }]
      });
      await ws.ctx.generation.waitForIdle();
      const done = ws.ctx.generation.get(single.id);
      expect(done.status).toBe('succeeded');
      expect(done.outputs).toHaveLength(1);
      const output = ws.ctx.assets.get(done.outputs[0]!.assetId);
      expect(output).toMatchObject({ mime: 'image/png', width: 80, height: 60 });
      expect(done.inputSnapshotAssetIds).toHaveLength(1);
      const snapshot = ws.ctx.assets.getRow(done.inputSnapshotAssetIds[0]!);
      expect(snapshot).not.toBeNull();

      const editRequest = server.requests.find((r) => r.url === '/v1/images/edits')!;
      expect(editRequest.headers.authorization).toBe('Bearer sk-test-key-123456');
      expect(String(editRequest.headers['content-type'])).toContain('multipart/form-data');
      const bodyText = editRequest.body.toString('latin1');
      expect(bodyText).toContain('name="model"');
      expect(bodyText).toContain('img-model');
      expect(bodyText).toContain('name="prompt"');
      expect(bodyText).toContain('name="image"'); // 单张参考图使用 image 字段
      expect(bodyText).toContain('filename="ref-1.png"');
      // 结果 URL 由后端下载（第二步请求）
      expect(server.requests.some((r) => r.url === '/files/result.png')).toBe(true);
      const statuses = ws.events.events
        .filter((item: { event: string; payload: GenerationJob }) => item.event === EV.generationUpdate && item.payload.id === single.id)
        .map((item: { payload: GenerationJob }) => item.payload.status);
      expect(statuses).toEqual(['preparing', 'submitting', 'running', 'downloading', 'succeeded']);

      // 多张参考图使用 image[] 字段
      server.requests.length = 0;
      const multi = await ws.ctx.generation.start({
        projectId: 'prj_test',
        nodeId: 'n_gen_2',
        providerId: provider.id,
        model: 'img-model',
        prompt: '融合两张参考图的风格',
        params: { size: '1024x1024', n: 1 },
        references: [
          { kind: 'folder', folderId: folder.id, relPath: 'coat-01.png' },
          { kind: 'folder', folderId: folder.id, relPath: 'coat-02.png' }
        ]
      });
      await ws.ctx.generation.waitForIdle();
      const doneMulti = ws.ctx.generation.get(multi.id);
      expect(doneMulti.status).toBe('succeeded');
      expect(doneMulti.inputSnapshotAssetIds.length).toBe(2);
      const multiBody = server.requests.find((r) => r.url === '/v1/images/edits')!.body.toString('latin1');
      expect(multiBody).toContain('name="image[]"');
      expect(multiBody).toContain('filename="ref-1.png"');
      expect(multiBody).toContain('filename="ref-2.png"');
    } finally {
      ws.cleanup();
      await server.close();
    }
  });

  it('提交前校验：缺密钥、缺提示词、缺模型、不支持编辑、参考图过多、失效文件', async () => {
    const server = await startMockServer((_req, res) => {
      res.statusCode = 500;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      const root = path.join(ws.dir, 'refs');
      mkdirSync(root, { recursive: true });
      writeFileSync(path.join(root, 'a.png'), await makePng(20, 20));
      const folder = await ws.ctx.folders.addAndScan({ path: root });
      const provider = saveProvider(ws, `${server.url}/v1`, { supportsEdit: false });
      const base = { projectId: 'prj', nodeId: 'n', providerId: provider.id, model: 'img-model', prompt: 'p', params: {}, references: [] as Array<{ kind: 'folder'; folderId: string; relPath: string }> };

      await expect(ws.ctx.generation.start({ ...base, prompt: '   ' })).rejects.toMatchObject({ code: 'generation_missing_prompt' });
      await expect(ws.ctx.generation.start({ ...base, model: '' })).rejects.toMatchObject({ code: 'generation_no_model' });
      await expect(ws.ctx.generation.start({ ...base, providerId: 'prov_missing' })).rejects.toMatchObject({ code: 'provider_not_found' });
      await expect(ws.ctx.generation.start({ ...base, references: [{ kind: 'folder', folderId: folder.id, relPath: 'a.png' }] })).rejects.toMatchObject({ code: 'capability_unsupported' });
      await expect(ws.ctx.generation.start({ ...base, params: { size: '999x999' } })).rejects.toMatchObject({ code: 'generation_invalid' });

      const editable = saveProvider(ws, `${server.url}/v1`, { supportsEdit: true, maxReferenceImages: 1 });
      await expect(
        ws.ctx.generation.start({
          ...base,
          providerId: editable.id,
          references: [
            { kind: 'folder', folderId: folder.id, relPath: 'a.png' },
            { kind: 'folder', folderId: folder.id, relPath: 'a.png' }
          ]
        })
      ).rejects.toMatchObject({ code: 'references_too_many' });
      await expect(
        ws.ctx.generation.start({ ...base, providerId: editable.id, references: [{ kind: 'folder', folderId: folder.id, relPath: 'missing.png' }] })
      ).rejects.toMatchObject({ code: 'folder_file_missing' });

      const noKey = saveProvider(ws, `${server.url}/v1`, { apiKey: null });
      await expect(ws.ctx.generation.start({ ...base, providerId: noKey.id })).rejects.toMatchObject({ code: 'config_missing_key' });

      // 校验失败不应留下任务
      expect(ws.ctx.generation.list()).toHaveLength(0);
      expect(server.requests).toHaveLength(0);
    } finally {
      ws.cleanup();
      await server.close();
    }
  });

  it('失败分类与重试：401 认证失败、429 限流、畸形响应，重试创建新任务', async () => {
    let mode: 'auth' | 'rate' | 'malformed' | 'ok' = 'auth';
    const png = await makeGradientPng(32, 32, 5);
    const server = await startMockServer((req, res) => {
      if (req.url === '/v1/images/generations') {
        if (mode === 'auth') {
          res.statusCode = 401;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-secret-should-redact' } }));
          return;
        }
        if (mode === 'rate') {
          res.statusCode = 429;
          res.end(JSON.stringify({ error: { message: 'Rate limit reached' } }));
          return;
        }
        if (mode === 'malformed') {
          res.setHeader('Content-Type', 'application/json');
          res.end('{not json');
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      const provider = saveProvider(ws, `${server.url}/v1`);
      const input = { projectId: 'prj', nodeId: 'n_gen', providerId: provider.id, model: 'img-model', prompt: '测试失败分类', params: {}, references: [] };

      const authJob = await ws.ctx.generation.start(input);
      await ws.ctx.generation.waitForIdle();
      let job = ws.ctx.generation.get(authJob.id);
      expect(job.status).toBe('failed');
      expect(job.error).toMatchObject({ category: 'auth', status: 401 });
      expect(job.error?.message).toContain('HTTP 401');
      expect(job.error?.message).not.toContain('sk-secret-should-redact');
      expect(job.finishedAt).not.toBeNull();

      mode = 'rate';
      const rateJob = await ws.ctx.generation.start(input);
      await ws.ctx.generation.waitForIdle();
      job = ws.ctx.generation.get(rateJob.id);
      expect(job.error).toMatchObject({ category: 'rate_limit', status: 429 });

      mode = 'malformed';
      const badJob = await ws.ctx.generation.start(input);
      await ws.ctx.generation.waitForIdle();
      expect(ws.ctx.generation.get(badJob.id).error?.category).toBe('result_parse');

      // 重试创建新任务，旧失败记录保留
      mode = 'ok';
      const retried = ws.ctx.generation.retry(badJob.id);
      expect(retried.id).not.toBe(badJob.id);
      expect(retried.status).toBe('queued');
      await ws.ctx.generation.waitForIdle();
      expect(ws.ctx.generation.get(retried.id).status).toBe('succeeded');
      expect(ws.ctx.generation.get(badJob.id).status).toBe('failed');
      expect(ws.ctx.generation.list()).toHaveLength(4);

      // 查询不存在的任务
      expect(() => ws.ctx.generation.get('gen_missing')).toThrowError(/不存在/);
      expect(() => ws.ctx.generation.cancel(retried.id)).toThrowError(/已经结束/);
    } finally {
      ws.cleanup();
      await server.close();
    }
  });

  it('取消运行中的任务：中止请求、不产出入库；取消排队任务立即生效', async () => {
    const server = await startMockServer(async (req, res) => {
      if (req.url === '/v1/images/generations') {
        // 挂起直到客户端中止连接
        await new Promise<void>((resolve) => {
          req.socket.on('close', () => resolve());
        });
        if (!res.writableEnded) res.end();
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      ws.ctx.config.update({ concurrency: 1 });
      const provider = saveProvider(ws, `${server.url}/v1`);
      const input = { projectId: 'prj', nodeId: 'n_gen', providerId: provider.id, model: 'img-model', prompt: '慢任务', params: {}, references: [] };
      const first = await ws.ctx.generation.start(input);
      await waitUntil(async () => {
        try {
          return ws.ctx.generation.get(first.id).status === 'running';
        } catch {
          return false;
        }
      }, 5000);
      const second = await ws.ctx.generation.start({ ...input, nodeId: 'n_gen_2' });
      expect(ws.ctx.generation.get(second.id).status).toBe('queued');

      const canceledQueued = ws.ctx.generation.cancel(second.id);
      expect(canceledQueued.status).toBe('canceled');
      expect(canceledQueued.error?.category).toBe('canceled');

      ws.ctx.generation.cancel(first.id);
      await ws.ctx.generation.waitForIdle(10_000);
      const done = ws.ctx.generation.get(first.id);
      expect(done.status).toBe('canceled');
      expect(done.outputs).toHaveLength(0);
      expect(done.error?.category).toBe('canceled');
      expect(ws.ctx.assets.allRows()).toHaveLength(0);
    } finally {
      ws.cleanup();
      await server.close();
    }
  });

  it('重启恢复：queued 任务继续执行，已提交/运行中的任务标记 interrupted 且不自动重发', async () => {
    const png = await makeGradientPng(20, 20, 6);
    const promptsSeen: string[] = [];
    const server = await startMockServer((req, res) => {
      if (req.url === '/v1/images/generations') {
        const body = JSON.parse(req.body.toString('utf8')) as { prompt: string };
        promptsSeen.push(body.prompt);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    let second: ReturnType<typeof createAppContext> | null = null;
    try {
      const provider = saveProvider(ws, `${server.url}/v1`);
      const makeRow = (id: string, prompt: string, status: string, created: string) => {
        const request = { model: 'img-model', prompt, params: { size: '1024x1024', n: 1 }, references: [], snapshots: [], providerName: provider.name };
        ws.ctx.db
          .prepare(
            `INSERT INTO generation_jobs (id, project_id, node_id, provider_id, provider_name, request_json, status, error_json, outputs_json, created_at, started_at, finished_at)
             VALUES (?, 'prj', 'n_gen', ?, ?, ?, ?, NULL, '[]', ?, NULL, NULL)`
          )
          .run(id, provider.id, provider.name, JSON.stringify(request), status, created);
      };
      makeRow('gen_interrupted', '运行中被中断的任务', 'running', '2026-12-26T00:00:01.000Z');
      makeRow('gen_queued', '排队待执行的任务', 'queued', '2026-12-26T00:00:02.000Z');
      ws.ctx.dispose();

      const events = new MemoryEventSink();
      second = createAppContext({ dataDir: ws.dataDir, configDir: ws.configDir, events, logger: silentLogger, watchFolders: false, watchPhotocraft: false });
      await second.generation.waitForIdle();
      const interrupted = second.generation.get('gen_interrupted');
      expect(interrupted.status).toBe('interrupted');
      expect(interrupted.error?.category).toBe('interrupted');
      expect(interrupted.finishedAt).not.toBeNull();
      const queued = second.generation.get('gen_queued');
      expect(queued.status).toBe('succeeded');
      expect(queued.outputs).toHaveLength(1);
      // 被中断的任务不会被自动重发
      expect(promptsSeen).toEqual(['排队待执行的任务']);
    } finally {
      second?.dispose();
      ws.cleanup();
      await server.close();
    }
  });

  it('相同输入再跑一次（对已成功任务重试）会生成新任务与新素材', async () => {
    let calls = 0;
    const server = await startMockServer((req, res) => {
      if (req.url === '/v1/images/generations') {
        calls += 1;
        res.setHeader('Content-Type', 'application/json');
        makeGradientPng(24, 24, calls + 10).then((png) => {
          res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
        });
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    const ws = createTestWorkspace();
    try {
      const provider = saveProvider(ws, `${server.url}/v1`);
      const first = await ws.ctx.generation.start({ projectId: 'prj', nodeId: 'n_gen', providerId: provider.id, model: 'img-model', prompt: '同一提示词', params: {}, references: [] });
      await ws.ctx.generation.waitForIdle();
      const second = ws.ctx.generation.retry(first.id);
      await ws.ctx.generation.waitForIdle();
      const a = ws.ctx.generation.get(first.id);
      const b = ws.ctx.generation.get(second.id);
      expect(a.status).toBe('succeeded');
      expect(b.status).toBe('succeeded');
      expect(b.id).not.toBe(a.id);
      expect(b.outputs[0]!.assetId).not.toBe(a.outputs[0]!.assetId);
      expect(calls).toBe(2);
      await sleep(1);
    } finally {
      ws.cleanup();
      await server.close();
    }
  });
});
