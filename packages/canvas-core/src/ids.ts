const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/**
 * 生成带前缀的短随机 id。优先使用 Web Crypto，保证浏览器、Electron 主进程与 Node 测试环境一致。
 */
export function randomId(prefix: string, size = 12): string {
  const bytes = new Uint8Array(size);
  const source = (globalThis as { crypto?: { getRandomValues<T extends ArrayBufferView>(array: T): T } }).crypto;
  if (source) {
    source.getRandomValues(bytes);
  } else {
    // 极端环境（无 Web Crypto）下的退路：仍然保证 id 互不相同
    for (let i = 0; i < size; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < size; i += 1) {
    out += ALPHABET[(bytes[i] as number) % ALPHABET.length];
  }
  return prefix ? `${prefix}_${out}` : out;
}

export const newProjectId = (): string => randomId('prj', 16);
export const newEdgeId = (): string => randomId('e', 10);
export const newNodeId = (type: string): string => randomId(`n_${type.replace(/[^a-z]/g, '')}`, 10);
export const newVersionId = (): string => randomId('ver', 10);
