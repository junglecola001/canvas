import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors';

export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

/**
 * 仅用于测试的“无加密”cipher（base64），生产环境使用 Electron safeStorage（Windows 上为 DPAPI）。
 */
export class InsecureBase64Cipher implements SecretCipher {
  isAvailable(): boolean {
    return true;
  }
  encrypt(plain: string): Buffer {
    return Buffer.from(`plain:${plain}`, 'utf8');
  }
  decrypt(data: Buffer): string {
    const text = data.toString('utf8');
    return text.startsWith('plain:') ? text.slice(6) : text;
  }
}

/**
 * 密钥库：加密后的密文以 JSON 文件保存在 secretsDir 中；
 * 明文密钥只在内存中短暂存在，不进入数据库、配置、日志或任何 IPC 返回值。
 */
export class SecretStore {
  private readonly file: string;
  private cache: Record<string, string> | null = null;

  constructor(
    private readonly dir: string,
    private readonly cipher: SecretCipher
  ) {
    this.file = join(dir, 'secrets.json');
    mkdirSync(dir, { recursive: true });
  }

  private load(): Record<string, string> {
    if (this.cache) return this.cache;
    try {
      if (existsSync(this.file)) {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, string>;
        this.cache = parsed && typeof parsed === 'object' ? parsed : {};
      } else {
        this.cache = {};
      }
    } catch {
      this.cache = {};
    }
    return this.cache;
  }

  private persist(): void {
    const data = JSON.stringify(this.load(), null, 2);
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.file);
  }

  has(keyRef: string): boolean {
    return typeof this.load()[keyRef] === 'string';
  }

  set(keyRef: string, value: string): void {
    if (!this.cipher.isAvailable()) {
      throw new AppError('secure_storage_unavailable', '系统安全存储不可用，无法保存密钥');
    }
    const encrypted = this.cipher.encrypt(value);
    this.load()[keyRef] = encrypted.toString('base64');
    this.persist();
  }

  get(keyRef: string): string | null {
    const encoded = this.load()[keyRef];
    if (!encoded) return null;
    try {
      if (!this.cipher.isAvailable()) return null;
      return this.cipher.decrypt(Buffer.from(encoded, 'base64'));
    } catch {
      return null;
    }
  }

  delete(keyRef: string): void {
    const store = this.load();
    if (!(keyRef in store)) return;
    delete store[keyRef];
    this.persist();
  }
}
