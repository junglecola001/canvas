import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createAppContext, type AppContext, type AppContextOptions } from '../../src/main/appContext';
import { MemoryEventSink } from '../../src/main/events';
import { silentLogger } from '../../src/main/logger';

export interface TestWorkspace {
  ctx: AppContext;
  events: MemoryEventSink;
  dir: string;
  dataDir: string;
  configDir: string;
  cleanup: () => void;
}

export function createTestWorkspace(opts?: Partial<AppContextOptions>): TestWorkspace {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'canvas-test-'));
  const dataDir = path.join(dir, 'data');
  const configDir = path.join(dir, 'config');
  const events = new MemoryEventSink();
  const ctx = createAppContext({
    dataDir,
    configDir,
    events,
    logger: silentLogger,
    watchFolders: false,
    watchPhotocraft: false,
    ...opts,
    photoCraft: { applyAcl: false, ...(opts?.photoCraft ?? {}) }
  });
  return {
    ctx,
    events,
    dir,
    dataDir,
    configDir,
    cleanup: () => {
      try {
        ctx.dispose();
      } catch {
        // ignore
      }
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      } catch {
        // Windows 上偶发文件占用导致临时目录清理失败，不影响测试结论
      }
    }
  };
}

export async function makePng(width = 64, height = 48, color = { r: 200, g: 120, b: 60 }): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}

export async function makeJpeg(width = 80, height = 60, color = { r: 40, g: 110, b: 200 }): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).jpeg({ quality: 80 }).toBuffer();
}

export async function makeGradientPng(width = 120, height = 90, seed = 1): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      raw[idx] = (x * 2 + seed * 30) % 256;
      raw[idx + 1] = (y * 2 + seed * 50) % 256;
      raw[idx + 2] = ((x + y) * 3 + seed * 70) % 256;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

/** 生成最小的 24 位 BMP 文件（width x height，红色纯色）。 */
export function makeBmp24(width = 4, height = 3): Buffer {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowSize * height;
  const buffer = Buffer.alloc(54 + pixelBytes);
  buffer.write('BM', 0, 'ascii');
  buffer.writeUInt32LE(54 + pixelBytes, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(height, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(pixelBytes, 34);
  for (let i = 0; i < pixelBytes; i += 3) {
    buffer[54 + i] = 30;
    buffer[54 + i + 1] = 60;
    buffer[54 + i + 2] = 200;
  }
  return buffer;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000, intervalMs = 40): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时');
    await sleep(intervalMs);
  }
}
