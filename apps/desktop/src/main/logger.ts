import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export interface Logger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export const MAX_LOG_BYTES = 512 * 1024;
export const KEEP_LOG_FILES = 2;

/** 脱敏：遮蔽常见密钥形态（sk-...、Bearer ...、64 位十六进制 token、长 base64 data URL）。 */
export function redactSecrets(input: string): string {
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\b[A-Fa-f0-9]{64}\b/g, '[REDACTED_HEX64]')
    .replace(/data:image\/[a-z+]+;base64,[A-Za-z0-9+/=]+/gi, '[REDACTED_IMAGE_DATA]');
}

/** 清洗上游错误文本：去控制字符、脱敏、折叠空白、限长。 */
export function sanitizeUpstreamMessage(text: string, maxLength = 400): string {
  const cleaned = redactSecrets(String(text ?? ''))
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

function rotateIfNeeded(file: string): void {
  try {
    if (!existsSync(file)) return;
    if (statSync(file).size < MAX_LOG_BYTES) return;
    // 先删除超过保留份数的旧日志，再依次轮转，避免无限累积
    for (let index = KEEP_LOG_FILES; index < KEEP_LOG_FILES + 32; index += 1) {
      const stale = `${file}.${index}`;
      if (existsSync(stale)) unlinkSync(stale);
    }
    const oldest = `${file}.${KEEP_LOG_FILES - 1}`;
    if (existsSync(oldest)) unlinkSync(oldest);
    for (let index = KEEP_LOG_FILES - 2; index >= 1; index -= 1) {
      const from = `${file}.${index}`;
      const to = `${file}.${index + 1}`;
      if (existsSync(from)) renameSync(from, to);
    }
    renameSync(file, `${file}.1`);
  } catch {
    // 日志轮转失败不影响主流程
  }
}

export interface LoggerOptions {
  console?: boolean;
  now?: () => Date;
  fileName?: string;
}

export function createLogger(logsDir: string, opts?: LoggerOptions): Logger {
  const file = join(logsDir, opts?.fileName ?? 'canvas.log');
  const now = opts?.now ?? (() => new Date());
  const toConsole = opts?.console ?? false;
  try {
    mkdirSync(logsDir, { recursive: true });
  } catch {
    // 忽略：日志目录不可写时退化为仅控制台
  }

  const write = (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => {
    const record: Record<string, unknown> = { ts: now().toISOString(), level, event };
    if (fields) {
      for (const [key, value] of Object.entries(fields)) {
        // 绝不写入的字段名（即使调用方误传）
        if (/key|token|secret|password|authorization|promptText/i.test(key)) continue;
        record[key] = value;
      }
    }
    let line: string;
    try {
      line = redactSecrets(JSON.stringify(record));
    } catch {
      line = JSON.stringify({ ts: record.ts, level, event });
    }
    if (toConsole) {
      (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
    }
    try {
      rotateIfNeeded(file);
      appendFileSync(file, `${line}\n`, 'utf8');
    } catch {
      // 忽略写入失败
    }
  };

  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields)
  };
}

/** 测试与浏览器环境下使用的静默 logger。 */
export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
};
