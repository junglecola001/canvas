import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function timestampForFile(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function normalizeExt(ext: string | null | undefined, mime?: string): string {
  const raw = (ext ?? '').replace(/^\./, '').toLowerCase();
  if (/^[a-z0-9]{2,5}$/.test(raw)) return raw;
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  return 'png';
}

/**
 * 把生成结果写入用户在设置中选择的输出文件夹。
 * 文件名带时间戳、任务短 id 与序号，遇到重名自动追加序号，确保每次生成都独立保存。
 */
export async function saveGeneratedOutput(opts: {
  dir: string;
  bytes: Uint8Array;
  ext?: string | null;
  mime?: string;
  jobId: string;
  index: number;
  now?: Date;
}): Promise<string> {
  const dir = opts.dir.trim();
  if (!dir) throw new Error('输出文件夹为空');
  await mkdir(dir, { recursive: true });
  const now = opts.now ?? new Date();
  const stamp = timestampForFile(now);
  const shortJob = opts.jobId.replace(/[^a-zA-Z0-9]/g, '').slice(-6) || 'gen';
  const ext = normalizeExt(opts.ext, opts.mime);
  const base = `generated-${stamp}-${shortJob}-${opts.index + 1}`;
  for (let suffix = 1; suffix < 1000; suffix += 1) {
    const name = suffix === 1 ? `${base}.${ext}` : `${base}-${suffix}.${ext}`;
    const target = join(dir, name);
    if (existsSync(target)) continue;
    try {
      await writeFile(target, opts.bytes, { flag: 'wx' });
      return target;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error('无法在输出文件夹中生成唯一文件名');
}
