/* global window, atob, Image */
// Electron 真实运行时冒烟（本地手动执行，用于验证 preload / IPC / SQLite / CSP 链路）：
//   node tests/e2e/electron-smoke.mjs
// 在临时数据目录中启动已构建的 Electron 主进程（apps/desktop/out），验证：
// 新建项目 → 从提示词库添加提示词节点 → 自动保存 → 关闭应用 → 重新启动后自动恢复项目与节点。
import { _electron as electron } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..', '..', 'apps', 'desktop');
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'canvas-electron-smoke-'));
const dataDir = path.join(tempRoot, 'data');
const configDir = path.join(tempRoot, 'config');

async function launch() {
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, CANVAS_DATA_DIR: dataDir, CANVAS_CONFIG_DIR: configDir, ELECTRON_ENABLE_LOGGING: '1' },
    timeout: 60_000
  });
  const page = await app.firstWindow({ timeout: 60_000 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.waitForLoadState('domcontentloaded');
  return { app, page, errors };
}

let first;
let second;
try {
  first = await launch();
  console.log('[smoke] window title:', await first.page.title());
  const bridgeOk = await first.page.evaluate(() => typeof window.canvasBridge === 'object' && typeof window.canvasBridge.invoke === 'function');
  console.log('[smoke] preload bridge:', bridgeOk);
  if (!bridgeOk) throw new Error('preload bridge 不可用');

  await first.page.getByRole('heading', { name: '我的项目' }).waitFor({ timeout: 30_000 });
  console.log('[smoke] hub visible');

  await first.page.getByPlaceholder('输入新项目名称').fill('Electron 冒烟项目');
  await first.page.getByRole('button', { name: '新建项目' }).click();
  await first.page.getByText('从一条创作流程开始').waitFor({ timeout: 20_000 });

  // 从内置提示词库添加一个提示词节点（走真实 IPC → SQLite 保存）
  const card = first.page.locator('article', { hasText: '窗边自然光人像' }).first();
  await card.getByRole('button', { name: '添加到画布' }).click();
  await first.page.locator('.react-flow__node').first().waitFor({ timeout: 15_000 });
  await first.page.getByRole('banner').getByText('已保存').waitFor({ timeout: 15_000 });
  console.log('[smoke] prompt node added & saved, page errors:', JSON.stringify(first.errors));
  if (first.errors.length > 0) throw new Error(`页面错误：${first.errors.join(' | ')}`);

  // 真实 Electron 下的 asset:// 协议 + sharp 缩略图：通过 preload 桥导入一张 1x1 PNG，并让 <img> 加载缩略图
  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const importEnvelope = await first.page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    return await window.canvasBridge.invoke('assets:importBuffer', { bytes, originalName: 'smoke.png', sourceKind: 'upload' });
  }, pngBase64);
  if (!importEnvelope.ok) throw new Error(`导入素材失败：${JSON.stringify(importEnvelope.error)}`);
  const asset = importEnvelope.data;
  console.log('[smoke] asset imported:', asset.id.slice(0, 20), asset.mime, `${asset.width}x${asset.height}`, asset.url.slice(0, 32));
  if (asset.mime !== 'image/png' || asset.width !== 1 || asset.height !== 1) throw new Error('素材元数据不符合预期');
  const thumb = await first.page.evaluate(
    (thumbUrl) =>
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ ok: true, width: img.naturalWidth, height: img.naturalHeight });
        img.onerror = () => resolve({ ok: false });
        img.src = thumbUrl;
      }),
    asset.thumbUrl
  );
  console.log('[smoke] asset thumbnail via asset:// protocol:', JSON.stringify(thumb));
  if (!thumb.ok || thumb.width < 1) throw new Error('asset:// 缩略图加载失败');
  // 再次从主进程读取素材记录，确认 SQLite 中已登记
  const fetched = await first.page.evaluate(async (assetId) => await window.canvasBridge.invoke('assets:get', assetId), asset.id);
  if (!fetched.ok || fetched.data.id !== asset.id) throw new Error('assets:get 未返回已登记素材');
  const appInfoEnvelope = await first.page.evaluate(async () => await window.canvasBridge.invoke('app:info'));
  console.log('[smoke] app info:', appInfoEnvelope.ok ? `${appInfoEnvelope.data.isElectron} v${appInfoEnvelope.data.version} ${appInfoEnvelope.data.platform}/${appInfoEnvelope.data.arch}` : 'error');
  if (!appInfoEnvelope.ok || appInfoEnvelope.data.isElectron !== true) throw new Error('app:info 未返回 Electron 信息');
  for (const file of ['workspace.db', 'assets', 'thumbs', 'handoff', 'logs']) {
    if (!existsSync(path.join(dataDir, file))) throw new Error(`数据目录缺少 ${file}`);
  }

  await first.app.close();
  first = null;

  // 重新启动：应从 %LOCALAPPDATA% 等价目录（此处为临时 dataDir）恢复最近项目与节点
  second = await launch();
  await second.page.getByRole('banner').getByRole('button', { name: /Electron 冒烟项目/ }).waitFor({ timeout: 30_000 });
  await second.page.locator('.react-flow__node').first().waitFor({ timeout: 15_000 });
  await second.page.getByRole('banner').getByText('已保存').waitFor({ timeout: 15_000 });
  const text = await second.page.locator('.react-flow__node').first().innerText();
  const restoredPrompt = await second.page.locator('.react-flow__node textarea').first().inputValue();
  console.log('[smoke] restored after restart:', text.replace(/\s+/g, ' ').slice(0, 60), '| prompt:', restoredPrompt.slice(0, 20));
  if (!/窗边自然光人像/.test(restoredPrompt)) throw new Error('重启后提示词节点内容未恢复');
  console.log('[smoke] page errors:', JSON.stringify(second.errors));
  if (second.errors.length > 0) throw new Error(`页面错误：${second.errors.join(' | ')}`);
  console.log('[smoke] PASS');
} catch (error) {
  console.error('[smoke] FAIL', error);
  process.exitCode = 1;
} finally {
  for (const session of [first, second]) {
    if (!session) continue;
    try {
      await session.app.close();
    } catch {
      // ignore
    }
  }
  try {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // ignore
  }
}
