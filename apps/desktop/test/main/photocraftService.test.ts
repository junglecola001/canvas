import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AUTH_LABEL_CLIENT, AUTH_LABEL_SERVER, computeControlProof } from '../../src/main/photocraft/controlClient';
import type { SpawnImpl } from '../../src/main/photocraft/photocraftService';
import { EV, type PhotoCraftStatus, type PhotoCraftVersionEvent } from '../../src/shared/api';
import { createTestWorkspace, makeGradientPng, makePng, sleep } from '../helpers/workspace';

interface Frame {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

interface MockPhotoCraftController {
  frames: Frame[];
  opened: string[];
  saved: string[];
  activeDocPath: string | null;
  saveCounter: number;
  sockets: Set<net.Socket>;
}

interface MockPhotoCraftHandle {
  port: number;
  controller: MockPhotoCraftController;
  close: () => Promise<void>;
}

function startMockPhotoCraft(port: number, token: string, handoffDir: string, controller: MockPhotoCraftController): Promise<MockPhotoCraftHandle> {
  const server = net.createServer((socket) => {
    controller.sockets.add(socket);
    let buffer = '';
    let clientNonce: string | null = null;
    let serverNonce: string | null = null;
    let authenticated = false;
    const send = (payload: unknown) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(payload)}\n`);
    };
    socket.on('close', () => controller.sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const index = buffer.indexOf('\n');
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const frame = JSON.parse(line) as Frame;
        if (frame.method === 'auth.challenge') {
          clientNonce = String(frame.params.clientNonce ?? '');
          serverNonce = randomBytes(32).toString('hex');
          send({ id: frame.id, ok: true, result: { serverNonce, serverProof: computeControlProof(token, AUTH_LABEL_SERVER, clientNonce, serverNonce) } });
          continue;
        }
        if (frame.method === 'auth') {
          const expected = computeControlProof(token, AUTH_LABEL_CLIENT, clientNonce ?? '', serverNonce ?? '');
          if (frame.params.proof !== expected) {
            send({ id: frame.id, ok: false, error: 'invalid proof' });
            socket.end();
            return;
          }
          authenticated = true;
          send({ id: frame.id, ok: true, result: { authenticated: true } });
          continue;
        }
        if (!authenticated) {
          send({ id: frame.id, ok: false, error: 'authentication required' });
          socket.end();
          return;
        }
        controller.frames.push(frame);
        void (async () => {
          switch (frame.method) {
            case 'session.list': {
              send({
                id: frame.id,
                ok: true,
                result: { sessions: controller.activeDocPath ? [{ path: controller.activeDocPath, active: true }] : [] }
              });
              return;
            }
            case 'ui.focus':
              send({ id: frame.id, ok: true, result: { focused: true } });
              return;
            case 'app.open': {
              const rel = String(frame.params.path ?? '');
              controller.opened.push(rel);
              send({ id: frame.id, ok: true, result: { opened: rel } });
              return;
            }
            case 'app.save': {
              const rel = String(frame.params.path ?? '');
              if (rel.startsWith('/') || rel.includes('..') || !rel.startsWith('sessions/')) {
                send({ id: frame.id, ok: false, error: 'path outside automation roots' });
                return;
              }
              controller.saveCounter += 1;
              const abs = path.join(handoffDir, ...rel.split('/'));
              mkdirSync(path.dirname(abs), { recursive: true });
              writeFileSync(abs, await makeGradientPng(40, 30, 20 + controller.saveCounter));
              controller.saved.push(rel);
              send({ id: frame.id, ok: true, result: { saved: rel } });
              return;
            }
            default:
              send({ id: frame.id, ok: false, error: `unknown tool \`${frame.method}\`` });
          }
        })();
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port,
        controller,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of controller.sockets) socket.destroy();
            server.close(() => done());
          })
      });
    });
  });
}

interface FakePhotoCraftOptions {
  /** 'managed' 启动模拟控制服务器；'never-listens' 不监听端口（触发超时降级）；'throw' 控制参数直接抛错 */
  mode?: 'managed' | 'never-listens' | 'throw';
  detects?: PhotoCraftStatus;
}

/** 伪造 PhotoCraft 进程：受管模式在指定端口启动模拟控制服务器；直接打开模式记录传入的文件路径。 */
function makeFakePhotoCraft(opts?: FakePhotoCraftOptions) {
  const controller: MockPhotoCraftController = { frames: [], opened: [], saved: [], activeDocPath: null, saveCounter: 0, sockets: new Set() };
  const handles: MockPhotoCraftHandle[] = [];
  const pending: Promise<unknown>[] = [];
  const directOpens: string[] = [];
  const spawnCalls: Array<{ exe: string; args: string[] }> = [];
  const mode = opts?.mode ?? 'managed';

  const api = {
    handoffDir: '',
    controller,
    directOpens,
    spawnCalls,
    spawnImpl: ((exe: string, args: string[]) => {
      spawnCalls.push({ exe, args });
      if (args[0] === '--control') {
        if (mode === 'throw') throw new Error('模拟：受管实例启动失败');
        if (mode === 'managed') {
          const port = Number(args[1]);
          const tokenFile = args[3] as string;
          const token = readFileSync(tokenFile, 'utf8').trim();
          const promise = startMockPhotoCraft(port, token, api.handoffDir, controller).then((handle) => {
            handles.push(handle);
            return handle;
          });
          pending.push(promise);
        }
        // 'never-listens'：不监听任何端口
        return { pid: undefined };
      }
      directOpens.push(args[0] as string);
      return { pid: undefined };
    }) as SpawnImpl,
    detect: async (): Promise<PhotoCraftStatus> =>
      opts?.detects ?? {
        status: 'ready',
        path: 'C:\\Fake\\PhotoCraft.exe',
        version: '0.24.6',
        source: 'config',
        message: '已就绪（PhotoCraft 0.24.6）',
        controlNote: '测试'
      },
    cleanup: async () => {
      await Promise.allSettled(pending);
      for (const handle of handles) await handle.close();
    }
  };
  return api;
}

describe('PhotoCraftService 受管实例链路', () => {
  it('beginEdit 启动受管实例、challenge 认证、app.open，保存后自动同步新版本并按哈希去重', async () => {
    const fake = makeFakePhotoCraft({ mode: 'managed' });
    const ws = createTestWorkspace({ watchPhotocraft: true, photoCraft: { detect: fake.detect, spawnImpl: fake.spawnImpl, waitForInstanceMs: 4000 } });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const asset = await ws.ctx.assets.ingestBytes(await makePng(50, 40), { sourceKind: 'generated', originalName: 'gen.png' });
      const result = await ws.ctx.photocraft.beginEdit({
        projectId: 'prj_1',
        sourceNodeId: 'n_img_1',
        source: { kind: 'asset', assetId: asset.id },
        sourceLabel: 'gen.png'
      });
      expect(result.session.mode).toBe('managed');
      expect(result.session.status).toBe('editing');
      expect(result.message).toContain('PhotoCraft');
      const sessionId = result.session.id;
      expect(result.session.managedDocPath).toBe(`sessions/${sessionId}/source.png`);
      expect(result.session.sourceAssetId).toBe(asset.id);

      // 受管实例启动参数符合约定
      const managedCall = fake.spawnCalls.find((call) => call.args[0] === '--control')!;
      expect(managedCall.exe).toBe('C:\\Fake\\PhotoCraft.exe');
      expect(managedCall.args[2]).toBe('--control-token-file');
      expect(managedCall.args[4]).toBe('--automation-read-root');
      expect(managedCall.args[5]).toBe(ws.ctx.paths.handoffDir);
      expect(managedCall.args[6]).toBe('--automation-write-root');
      expect(managedCall.args[7]).toBe(ws.ctx.paths.handoffDir);
      const tokenFile = managedCall.args[3] as string;
      expect(tokenFile.startsWith(path.join(ws.ctx.paths.handoffDir, 'control'))).toBe(true);
      expect(readFileSync(tokenFile, 'utf8')).toMatch(/^[0-9a-f]{64}$/);

      // 控制协议：先认证，再打开 handoff 内的相对路径并聚焦
      const methods = fake.controller.frames.map((frame) => frame.method);
      expect(methods).toContain('session.list');
      expect(methods).toContain('app.open');
      expect(fake.controller.opened).toEqual([`sessions/${sessionId}/source.png`]);

      // source.png 是 handoff 目录中的 PNG，素材库原素材未被修改
      const absSource = path.join(ws.ctx.paths.handoffDir, 'sessions', sessionId, 'source.png');
      expect(existsSync(absSource)).toBe(true);
      expect(readFileSync(absSource).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect((await ws.ctx.assets.readBytes(asset.id)).equals(await makePng(50, 40))).toBe(true);

      // 等文件监听就绪，模拟用户在 PhotoCraft 中 Ctrl+S 就地保存
      await sleep(400);
      const edited1 = await makeGradientPng(60, 45, 7);
      writeFileSync(absSource, edited1);
      const event = await ws.events.waitFor<PhotoCraftVersionEvent>(EV.photocraftVersion, (payload) => payload.session.id === sessionId, 10_000);
      expect(event.via).toBe('sync');
      expect(event.version.source).toBe('photocraft-sync');
      expect(event.version.sessionId).toBe(sessionId);
      expect(event.width).toBe(60);
      expect(event.height).toBe(45);
      expect(event.session.versions).toHaveLength(1);
      expect(event.session.lastVersion).toBe(1);
      const savedAsset = ws.ctx.assets.get(event.version.assetId);
      expect(savedAsset).toMatchObject({ mime: 'image/png', width: 60, height: 45, sourceKind: 'photocraft-edit' });
      expect(event.version.assetId).not.toBe(asset.id);
      // 原素材仍可读取
      expect(ws.ctx.assets.get(asset.id)).not.toBeNull();

      // 同一份内容再次触发事件（重复保存）不会产生重复版本
      await sleep(250);
      writeFileSync(absSource, edited1);
      await sleep(1500);
      const versionsCount = ws.events.events.filter(
        (item: { event: string; payload: PhotoCraftVersionEvent }) => item.event === EV.photocraftVersion && item.payload.session.id === sessionId
      ).length;
      expect(versionsCount).toBe(1);
      expect(ws.ctx.photocraft.getSession(sessionId).versions).toHaveLength(1);

      // outbox 中出现新文件也被监听并入库（via = pull）
      writeFileSync(path.join(ws.ctx.paths.handoffDir, 'sessions', sessionId, 'outbox', 'manual-1.png'), await makeGradientPng(60, 45, 8));
      const second = await ws.events.waitFor<PhotoCraftVersionEvent>(
        EV.photocraftVersion,
        (payload) => payload.session.id === sessionId && payload.version.id !== event.version.id,
        10_000
      );
      expect(second.via).toBe('pull');
      expect(ws.ctx.photocraft.getSession(sessionId).versions).toHaveLength(2);
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 30_000);

  it('手动「取回最新版本」：校验活动文档、app.save 到 outbox 并入库；活动文档不属于本会话时拒绝', async () => {
    const fake = makeFakePhotoCraft({ mode: 'managed' });
    const ws = createTestWorkspace({ photoCraft: { detect: fake.detect, spawnImpl: fake.spawnImpl, waitForInstanceMs: 4000, pullWaitMs: 4000 } });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const asset = await ws.ctx.assets.ingestBytes(await makePng(64, 64), { sourceKind: 'upload' });
      const { session } = await ws.ctx.photocraft.beginEdit({ projectId: 'prj_2', sourceNodeId: 'n_img_2', source: { kind: 'asset', assetId: asset.id } });
      fake.controller.activeDocPath = `sessions/${session.id}/source.png`;
      await sleep(300);

      const pulled = await ws.ctx.photocraft.pullLatest({ sessionId: session.id });
      expect(pulled.added).toBe(true);
      expect(pulled.session.versions).toHaveLength(1);
      expect(pulled.session.versions[0]!.source).toBe('photocraft-pull');
      const savedCall = fake.controller.saved[0]!;
      expect(savedCall).toMatch(new RegExp(`^sessions/${session.id}/outbox/pull-1-\\d+\\.png$`));
      const versionAsset = ws.ctx.assets.get(pulled.session.versions[0]!.assetId);
      expect(versionAsset).not.toBeNull();

      // 用户切到别的标签页：活动文档不属于本会话 → 拒绝且不调用 app.save
      fake.controller.activeDocPath = 'sessions/other-session/source.png';
      const savedBefore = fake.controller.saved.length;
      await expect(ws.ctx.photocraft.pullLatest({ sessionId: session.id })).rejects.toMatchObject({ code: 'photocraft_not_active' });
      expect(fake.controller.saved.length).toBe(savedBefore);

      // 无法确定活动文档
      fake.controller.activeDocPath = null;
      await expect(ws.ctx.photocraft.pullLatest({ sessionId: session.id })).rejects.toMatchObject({ code: 'photocraft_not_active' });

      // 绑定结果节点 & 会话列表
      const bound = ws.ctx.photocraft.bindResult({ sessionId: session.id, resultNodeId: 'n_image_child' });
      expect(bound.resultNodeId).toBe('n_image_child');
      expect(ws.ctx.photocraft.listSessions('prj_2')).toHaveLength(1);
      expect(ws.ctx.photocraft.listSessions('other')).toHaveLength(0);
      await expect(ws.ctx.photocraft.pullLatest({ sessionId: 'eds_missing' })).rejects.toMatchObject({ code: 'session_not_found' });
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 30_000);

  it('源文件位于输出文件夹时：读取该源文件编辑，并把 PhotoCraft 修改写回同一源文件', async () => {
    const fake = makeFakePhotoCraft({ mode: 'managed' });
    const ws = createTestWorkspace({ watchPhotocraft: true, photoCraft: { detect: fake.detect, spawnImpl: fake.spawnImpl, waitForInstanceMs: 4000 } });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const original = await makePng(50, 40);
      const sourceFile = path.join(ws.dir, 'output', 'generated-1.png');
      mkdirSync(path.dirname(sourceFile), { recursive: true });
      writeFileSync(sourceFile, original);
      const asset = await ws.ctx.assets.ingestBytes(original, { sourceKind: 'generated', originalName: 'generated-1.png' });
      ws.ctx.assets.setSourcePath(asset.id, sourceFile);

      const result = await ws.ctx.photocraft.beginEdit({
        projectId: 'prj_src',
        sourceNodeId: 'n_src_1',
        source: { kind: 'asset', assetId: asset.id }
      });
      expect(result.session.sourceFile).toBe(sourceFile);
      const sessionId = result.session.id;
      const handoffSource = path.join(ws.ctx.paths.handoffDir, 'sessions', sessionId, 'source.png');
      expect(readFileSync(handoffSource).equals(original)).toBe(true);

      // 模拟 PhotoCraft 先改 handoff 中的工作文件并保存
      await sleep(400);
      const edited = await makeGradientPng(60, 45, 11);
      writeFileSync(handoffSource, edited);
      const event = await ws.events.waitFor<PhotoCraftVersionEvent>(EV.photocraftVersion, (payload) => payload.session.id === sessionId, 10_000);
      // 修改写回用户输出文件夹中的源文件，且新版本素材继续指向该源文件
      expect(readFileSync(sourceFile).equals(edited)).toBe(true);
      expect(ws.ctx.assets.get(event.version.assetId)?.sourcePath).toBe(sourceFile);

      // 用户再次编辑：读取的是已经更新的源文件，而不是素材库中的旧字节
      const updatedBytes = await makeGradientPng(70, 50, 13);
      writeFileSync(sourceFile, updatedBytes);
      fake.controller.activeDocPath = null;
      const second = await ws.ctx.photocraft.beginEdit({
        projectId: 'prj_src',
        sourceNodeId: 'n_src_2',
        source: { kind: 'asset', assetId: event.version.assetId }
      });
      expect(second.session.sourceFile).toBe(sourceFile);
      const secondHandoff = path.join(ws.ctx.paths.handoffDir, 'sessions', second.session.id, 'source.png');
      const { convertToPng } = await import('../../src/main/assets/imageCodec');
      const expectedPng = await convertToPng(updatedBytes);
      expect(readFileSync(secondHandoff).equals(expectedPng.bytes)).toBe(true);
      const secondAsset = ws.ctx.assets.get(event.version.assetId);
      expect(secondAsset?.sourcePath).toBe(sourceFile);
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 30_000);

  it('同一个受管实例服务多个会话，不重复启动受管进程', async () => {
    const fake = makeFakePhotoCraft({ mode: 'managed' });
    const ws = createTestWorkspace({ photoCraft: { detect: fake.detect, spawnImpl: fake.spawnImpl, waitForInstanceMs: 4000 } });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const asset = await ws.ctx.assets.ingestBytes(await makePng(30, 30), { sourceKind: 'upload' });
      const first = await ws.ctx.photocraft.beginEdit({ projectId: 'prj', sourceNodeId: 'n1', source: { kind: 'asset', assetId: asset.id } });
      const second = await ws.ctx.photocraft.beginEdit({ projectId: 'prj', sourceNodeId: 'n2', source: { kind: 'asset', assetId: asset.id } });
      expect(second.session.id).not.toBe(first.session.id);
      expect(fake.spawnCalls.filter((call) => call.args[0] === '--control')).toHaveLength(1);
      expect(fake.controller.opened).toEqual([`sessions/${first.session.id}/source.png`, `sessions/${second.session.id}/source.png`]);
      // 校验 config（若已生成）里未保存任何 token
      const configRaw = existsSync(ws.ctx.paths.configPath) ? readFileSync(ws.ctx.paths.configPath, 'utf8') : '';
      expect(configRaw).not.toMatch(/[0-9a-f]{64}/);
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 30_000);
});

describe('PhotoCraftService 降级与未安装', () => {
  it('控制通道不可用（启动超时）时降级为直接打开文件 + 文件监听，手动取回禁用', async () => {
    const fake = makeFakePhotoCraft({ mode: 'never-listens' });
    const ws = createTestWorkspace({ watchPhotocraft: true, photoCraft: { detect: fake.detect, spawnImpl: fake.spawnImpl, waitForInstanceMs: 600 } });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const asset = await ws.ctx.assets.ingestBytes(await makePng(32, 32), { sourceKind: 'upload' });
      const result = await ws.ctx.photocraft.beginEdit({ projectId: 'prj', sourceNodeId: 'n1', source: { kind: 'asset', assetId: asset.id } });
      expect(result.session.mode).toBe('degraded');
      expect(result.session.status).toBe('degraded');
      expect(result.session.managedDocPath).toBeNull();
      expect(result.message).toContain('直接打开');
      const sourcePath = path.join(ws.ctx.paths.handoffDir, 'sessions', result.session.id, 'source.png');
      expect(fake.directOpens).toEqual([sourcePath]);
      expect(existsSync(sourcePath)).toBe(true);

      await sleep(400);
      writeFileSync(sourcePath, await makeGradientPng(48, 40, 9));
      const event = await ws.events.waitFor<PhotoCraftVersionEvent>(EV.photocraftVersion, (payload) => payload.session.id === result.session.id, 10_000);
      expect(event.via).toBe('sync');
      expect(event.session.versions).toHaveLength(1);

      await expect(ws.ctx.photocraft.pullLatest({ sessionId: result.session.id })).rejects.toMatchObject({ code: 'photocraft_degraded' });
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 30_000);

  it('受管实例启动抛错时同样降级直接打开', async () => {
    const fake = makeFakePhotoCraft({ mode: 'throw' });
    const ws = createTestWorkspace({ photoCraft: { detect: fake.detect, spawnImpl: fake.spawnImpl, waitForInstanceMs: 600 } });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const asset = await ws.ctx.assets.ingestBytes(await makePng(20, 20), { sourceKind: 'upload' });
      const result = await ws.ctx.photocraft.beginEdit({ projectId: 'prj', sourceNodeId: 'n1', source: { kind: 'asset', assetId: asset.id } });
      expect(result.session.mode).toBe('degraded');
      expect(fake.directOpens).toHaveLength(1);
      expect(fake.directOpens[0]?.endsWith('source.png')).toBe(true);
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 20_000);

  it('未检测到 PhotoCraft 时给出明确错误码，不创建会话、不启动进程', async () => {
    const fake = makeFakePhotoCraft({ mode: 'throw' });
    const ws = createTestWorkspace({
      photoCraft: {
        detect: async () => ({ status: 'not_installed', path: null, version: null, source: null, message: '未检测到 PhotoCraft', controlNote: '测试' }),
        spawnImpl: fake.spawnImpl
      }
    });
    fake.handoffDir = ws.ctx.paths.handoffDir;
    try {
      const asset = await ws.ctx.assets.ingestBytes(await makePng(16, 16), { sourceKind: 'upload' });
      await expect(ws.ctx.photocraft.beginEdit({ projectId: 'prj', sourceNodeId: 'n1', source: { kind: 'asset', assetId: asset.id } })).rejects.toMatchObject({ code: 'photocraft_not_installed' });
      expect(ws.ctx.photocraft.listSessions()).toHaveLength(0);
      expect(fake.spawnCalls).toHaveLength(0);
      expect((await ws.ctx.photocraft.status()).status).toBe('not_installed');
      await expect(ws.ctx.photocraft.setPath('C:\\does\\not\\exist\\PhotoCraft.exe')).rejects.toMatchObject({ code: 'photocraft_invalid_path' });
      // 清除自定义路径 → 重新自动检测
      const cleared = await ws.ctx.photocraft.setPath(null);
      expect(cleared.status).toBe('not_installed');
    } finally {
      await fake.cleanup();
      ws.cleanup();
    }
  }, 20_000);
});
