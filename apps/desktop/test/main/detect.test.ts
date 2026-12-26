import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectPhotoCraft, parseSemver, validatePhotoCraftExecutable } from '../../src/main/photocraft/detect';

async function makeFakeExe(dir: string, name = 'PhotoCraft.exe'): Promise<string> {
  const file = path.join(dir, name);
  writeFileSync(file, Buffer.concat([Buffer.from('MZ', 'ascii'), Buffer.alloc(64)]));
  return file;
}

describe('PhotoCraft 检测', () => {
  it('parseSemver 解析正式版与 nightly 版本号', () => {
    expect(parseSemver('0.24.6')).toEqual({ major: 0, minor: 24, patch: 6, prerelease: false });
    expect(parseSemver('PhotoCraft 0.24.6-nightly.20261225')).toMatchObject({ major: 0, minor: 24, patch: 6, prerelease: true });
    expect(parseSemver('no version here')).toBeNull();
    expect(parseSemver(null)).toBeNull();
  });

  it('validatePhotoCraftExecutable 校验存在性、PE 头与文件名', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'canvas-detect-'));
    try {
      const exe = await makeFakeExe(dir);
      expect(await validatePhotoCraftExecutable(exe)).toEqual({ ok: true });
      const notPe = path.join(dir, 'PhotoCraft-bad.exe');
      writeFileSync(notPe, 'not a pe file');
      expect((await validatePhotoCraftExecutable(notPe)).ok).toBe(false);
      const wrongName = await makeFakeExe(dir, 'OtherApp.exe');
      expect((await validatePhotoCraftExecutable(wrongName)).reason).toMatch(/文件名/);
      expect((await validatePhotoCraftExecutable(path.join(dir, 'missing.exe'))).reason).toMatch(/不存在/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('检测顺序：显式设置 → 注册表 → 常见目录；显式路径无效时直接报告 invalid', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'canvas-detect-'));
    try {
      const exe = await makeFakeExe(dir);
      const common = [path.join(dir, 'common', 'PhotoCraft.exe')];
      const probeVersion = async () => '0.24.6';

      const fromConfig = await detectPhotoCraft(exe, { queryRegistry: async () => null, commonPaths: common, probeVersion });
      expect(fromConfig).toMatchObject({ status: 'ready', path: exe, version: '0.24.6', source: 'config' });

      const invalidConfig = await detectPhotoCraft(path.join(dir, 'nope.exe'), { queryRegistry: async () => exe, commonPaths: common, probeVersion });
      expect(invalidConfig.status).toBe('invalid');
      expect(invalidConfig.message).toMatch(/不存在/);

      const fromRegistry = await detectPhotoCraft(null, { queryRegistry: async () => exe, commonPaths: common, probeVersion });
      expect(fromRegistry).toMatchObject({ status: 'ready', source: 'registry' });

      // 常见目录候选：把 exe 放进 common 路径
      const { mkdirSync, copyFileSync } = await import('node:fs');
      mkdirSync(path.dirname(common[0] as string), { recursive: true });
      copyFileSync(exe, common[0] as string);
      const fromCommon = await detectPhotoCraft(null, { queryRegistry: async () => null, commonPaths: common, probeVersion });
      expect(fromCommon).toMatchObject({ status: 'ready', source: 'common' });

      const notFound = await detectPhotoCraft(null, { queryRegistry: async () => null, commonPaths: [path.join(dir, 'none', 'PhotoCraft.exe')], probeVersion });
      expect(notFound.status).toBe('not_installed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('版本过旧时标记 incompatible；读取不到版本号时保守标记 ready', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'canvas-detect-'));
    try {
      const exe = await makeFakeExe(dir);
      const old = await detectPhotoCraft(exe, { probeVersion: async () => '0.12.0', queryRegistry: async () => null, commonPaths: [] });
      expect(old.status).toBe('incompatible');
      const unknown = await detectPhotoCraft(exe, { probeVersion: async () => null, queryRegistry: async () => null, commonPaths: [] });
      expect(unknown.status).toBe('ready');
      expect(unknown.version).toBeNull();
      expect(unknown.controlNote).toContain('PhotoCraft');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
