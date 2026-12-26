import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import net from 'node:net';

export type ControlErrorCode =
  | 'connect_failed'
  | 'auth_failed'
  | 'timeout'
  | 'ambiguous'
  | 'remote_error'
  | 'connection_lost'
  | 'protocol'
  | 'closed';

export class ControlError extends Error {
  readonly code: ControlErrorCode;
  /** 写请求可能已执行但未收到回复（不可自动重试）。 */
  readonly ambiguous: boolean;

  constructor(code: ControlErrorCode, message: string, opts?: { ambiguous?: boolean }) {
    super(message);
    this.name = 'ControlError';
    this.code = code;
    this.ambiguous = opts?.ambiguous ?? false;
  }
}

export const AUTH_LABEL_SERVER = 'photocraft-control-v1 server';
export const AUTH_LABEL_CLIENT = 'photocraft-control-v1 client';

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_REPLY_BYTES = 8 * 1024 * 1024;
const NONCE_PATTERN = /^[0-9a-f]{64}$/;

/**
 * PhotoCraft 控制协议的 HMAC-SHA256 证明：
 * key = token 的 64 位十六进制字符串（ASCII），message = `<label>\n<clientNonce>\n<serverNonce>`。
 */
export function computeControlProof(token: string, label: string, clientNonce: string, serverNonce: string): string {
  return createHmac('sha256', Buffer.from(token.trim(), 'utf8'))
    .update(`${label}\n${clientNonce}\n${serverNonce}`, 'utf8')
    .digest('hex');
}

export function safeHexEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export interface ControlClientOptions {
  host?: string;
  port: number;
  token: string;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  authTimeoutMs?: number;
  /** 空闲超过该时长后，在下一次请求前主动重连（服务端约 30 秒空闲断开）。 */
  idleReconnectMs?: number;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

/**
 * PhotoCraft 控制通道客户端（每条 TCP 连接一行一条 JSON）：
 * - 连接后先用 `auth.challenge` + HMAC 证明完成 challenge 认证，绝不明文发送 token；
 * - 服务端证明校验失败时立即断开，不发送任何由 token 派生的内容；
 * - 只读请求在连接丢失后最多自动重试一次；写请求（app.open / app.save）在“可能已发出但未获回复”时
 *   绝不自动重发，而是抛出 ambiguous 错误交由上层处理；
 * - 服务端回复 `timeout: not run`（从未派发）视为可安全重发一次；其他 timeout 视为可能已执行。
 */
export class ControlClient {
  private socket: net.Socket | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private connecting: Promise<void> | null = null;
  private connected = false;
  private authenticated = false;
  private lastUsedAt = 0;
  private closed = false;
  private socketError: Error | null = null;
  private readonly host: string;
  private readonly port: number;
  private readonly token: string;
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly idleReconnectMs: number;

  constructor(opts: ControlClientOptions) {
    this.host = opts.host ?? '127.0.0.1';
    this.port = opts.port;
    this.token = opts.token;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 4000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 75_000;
    this.authTimeoutMs = opts.authTimeoutMs ?? 10_000;
    this.idleReconnectMs = opts.idleReconnectMs ?? 20_000;
  }

  get isConnected(): boolean {
    return this.connected && this.authenticated && this.socket !== null && !this.socket.destroyed;
  }

  async connect(): Promise<void> {
    if (this.closed) throw new ControlError('closed', '控制连接已关闭');
    if (this.isConnected) return;
    if (this.connecting) return this.connecting;
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async doConnect(): Promise<void> {
    this.teardownSocket(new ControlError('connection_lost', '连接已重建'));
    this.buffer = '';
    this.socketError = null;
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      socket.setNoDelay(true);
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new ControlError('connect_failed', `连接 PhotoCraft 控制端口 ${this.host}:${this.port} 超时`));
      }, this.connectTimeoutMs);
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(new ControlError('connect_failed', `无法连接 PhotoCraft 控制端口：${error.message}`));
      };
      socket.once('error', fail);
      socket.once('connect', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeListener('error', fail);
        socket.on('data', (chunk: Buffer) => this.onData(chunk));
        socket.on('error', (error: Error) => this.onSocketGone(new ControlError('connection_lost', `控制连接错误：${error.message}`)));
        socket.on('close', () => this.onSocketGone(new ControlError('connection_lost', '控制连接已断开')));
        this.connected = true;
        this.authenticated = false;
        resolve();
      });
    });
    try {
      await this.handshake();
    } catch (error) {
      const controlError = error instanceof ControlError ? error : new ControlError('auth_failed', error instanceof Error ? error.message : '认证失败');
      this.teardownSocket(controlError);
      throw controlError;
    }
  }

  private async handshake(): Promise<void> {
    const clientNonce = randomBytes(32).toString('hex');
    const challenge = await this.send('auth.challenge', { clientNonce }, this.authTimeoutMs);
    const serverNonce = challenge && typeof challenge === 'object' ? String(challenge.serverNonce ?? '') : '';
    const serverProof = challenge && typeof challenge === 'object' ? String(challenge.serverProof ?? '') : '';
    if (!NONCE_PATTERN.test(serverNonce) || !NONCE_PATTERN.test(serverProof)) {
      throw new ControlError('auth_failed', 'PhotoCraft 的认证挑战响应格式不符合协议');
    }
    const expected = computeControlProof(this.token, AUTH_LABEL_SERVER, clientNonce, serverNonce);
    if (!safeHexEqual(expected, serverProof)) {
      // 服务端无法证明自己持有 token：立即断开，不发送 auth 证明
      throw new ControlError('auth_failed', 'PhotoCraft 服务端证明校验失败，已断开连接');
    }
    const proof = computeControlProof(this.token, AUTH_LABEL_CLIENT, clientNonce, serverNonce);
    const auth = await this.send('auth', { proof }, this.authTimeoutMs);
    if (!auth || typeof auth !== 'object' || (auth as { authenticated?: unknown }).authenticated !== true) {
      throw new ControlError('auth_failed', 'PhotoCraft 拒绝了认证证明');
    }
    this.authenticated = true;
    this.lastUsedAt = Date.now();
  }

  /** 发送一帧并等待同一 id 的回复（不做重连/重试）。 */
  private send(method: string, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<any> {
    const socket = this.socket;
    if (!socket || socket.destroyed || !this.connected) {
      return Promise.reject(new ControlError('connection_lost', '控制连接不可用'));
    }
    const id = this.nextId;
    this.nextId += 1;
    const line = `${JSON.stringify({ id, method, params: params ?? {} })}\n`;
    if (Buffer.byteLength(line, 'utf8') > MAX_REQUEST_BYTES) {
      return Promise.reject(new ControlError('protocol', '请求超过 1 MiB 行长上限'));
    }
    this.lastUsedAt = Date.now();
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ControlError('timeout', `等待 PhotoCraft 回复超时（${method}）`, { ambiguous: true }));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        timer,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      try {
        socket.write(line, 'utf8', (error) => {
          if (error) {
            const pending = this.pending.get(id);
            if (pending) {
              this.pending.delete(id);
              pending.reject(new ControlError('connection_lost', `发送请求失败：${error.message}`));
            }
          }
        });
      } catch (error) {
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          pending.reject(new ControlError('connection_lost', `发送请求失败：${error instanceof Error ? error.message : String(error)}`));
        }
      }
    });
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_REPLY_BYTES && !this.buffer.includes('\n')) {
      this.teardownSocket(new ControlError('protocol', 'PhotoCraft 回复超过 8 MiB 上限'));
      return;
    }
    for (;;) {
      const index = this.buffer.indexOf('\n');
      if (index < 0) break;
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      if (Buffer.byteLength(line, 'utf8') > MAX_REPLY_BYTES) {
        this.teardownSocket(new ControlError('protocol', 'PhotoCraft 回复行超过 8 MiB 上限'));
        return;
      }
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        this.teardownSocket(new ControlError('protocol', 'PhotoCraft 回复不是合法 JSON'));
        return;
      }
      if (!message || typeof message !== 'object') continue;
      const id = typeof message.id === 'number' ? message.id : Number(message.id);
      const pending = Number.isFinite(id) ? this.pending.get(id) : undefined;
      if (!pending) continue;
      this.pending.delete(id);
      if (message.ok === true) {
        pending.resolve(message.result);
      } else {
        const errorText = typeof message.error === 'string' ? message.error : '未知错误';
        pending.reject(new ControlError('remote_error', errorText));
      }
    }
  }

  private onSocketGone(error: ControlError): void {
    if (this.closed) return;
    this.connected = false;
    this.authenticated = false;
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
    this.socketError = error;
  }

  private teardownSocket(reason: ControlError): void {
    const socket = this.socket;
    this.socket = null;
    this.connected = false;
    this.authenticated = false;
    for (const pending of this.pending.values()) pending.reject(reason);
    this.pending.clear();
    if (socket) {
      socket.removeAllListeners();
      socket.on('error', () => undefined);
      socket.destroy();
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.isConnected && Date.now() - this.lastUsedAt > this.idleReconnectMs) {
      // 接近服务端 30 秒空闲上限：主动重建连接
      this.teardownSocket(new ControlError('connection_lost', '空闲连接重建'));
    }
    await this.connect();
  }

  /**
   * 发送请求。
   * - retrySafe=true（session.list / ui.inspect / ui.focus 等只读或幂等操作）：连接断开后自动重连并重试一次；
   * - 写请求在“可能已发出”的情况下绝不自动重发，抛出 ambiguous。
   */
  async request(method: string, params?: Record<string, unknown>, opts?: { retrySafe?: boolean }): Promise<any> {
    const retrySafe = opts?.retrySafe === true;
    let attempt = 0;
    for (;;) {
      attempt += 1;
      try {
        await this.ensureConnected();
        return await this.send(method, params, this.requestTimeoutMs);
      } catch (error) {
        if (!(error instanceof ControlError)) throw error;
        if (error.code === 'remote_error') {
          if (error.message.startsWith('timeout: not run')) {
            // 请求从未被派发，可安全重发一次
            if (attempt === 1) continue;
            throw new ControlError('timeout', error.message, { ambiguous: false });
          }
          if (error.message.startsWith('timeout')) {
            throw new ControlError('timeout', `PhotoCraft 处理超时：${error.message}`, { ambiguous: true });
          }
          throw error;
        }
        if (error.code === 'timeout') {
          throw error;
        }
        if (error.code === 'auth_failed' || error.code === 'closed' || error.code === 'protocol') {
          throw error;
        }
        // connection_lost / connect_failed
        if (error.code === 'connect_failed') {
          if (attempt === 1) continue;
          throw error;
        }
        if (retrySafe && attempt === 1) continue;
        if (retrySafe) throw new ControlError('connection_lost', '控制连接已断开，只读请求重试后仍失败');
        throw new ControlError('ambiguous', '请求可能已发送给 PhotoCraft 但未收到回复，未自动重试', { ambiguous: true });
      }
    }
  }

  // ---------- 语义化方法 ----------

  /** 打开 handoff 内的相对路径（写操作，不自动重试）。 */
  appOpen(relPath: string): Promise<any> {
    return this.request('app.open', { path: relPath }, { retrySafe: false });
  }

  /** 导出当前活动文档到 handoff 内的相对路径（写操作，不自动重试）。 */
  appSave(relPath: string): Promise<any> {
    return this.request('app.save', { path: relPath }, { retrySafe: false });
  }

  sessionList(): Promise<any> {
    return this.request('session.list', {}, { retrySafe: true });
  }

  uiFocus(): Promise<any> {
    return this.request('ui.focus', {}, { retrySafe: true });
  }

  uiInspect(): Promise<any> {
    return this.request('ui.inspect', {}, { retrySafe: true });
  }

  close(): void {
    this.closed = true;
    this.teardownSocket(new ControlError('closed', '控制连接已关闭'));
  }
}

export interface SessionListEntry {
  path: string | null;
  active: boolean;
}

function pickString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

/**
 * 归一化 session.list 的返回值。PhotoCraft 不同版本可能返回数组或 {sessions: []}、
 * 文档路径字段名也可能变化，这里做保守的兼容解析，供「取回最新版本」校验活动文档。
 */
export function extractSessionsFromList(result: unknown): SessionListEntry[] {
  let items: unknown[] = [];
  if (Array.isArray(result)) items = result;
  else if (result && typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    if (Array.isArray(obj.sessions)) items = obj.sessions;
    else if (Array.isArray(obj.documents)) items = obj.documents;
    else if (Array.isArray(obj.tabs)) items = obj.tabs;
    else if (typeof obj.path === 'string' || typeof obj.documentPath === 'string') items = [obj];
  }
  const activeId = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>).active : undefined;
  return items.map((raw) => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
    const doc = item.document && typeof item.document === 'object' ? item.document : {};
    const path = pickString(
      item.path,
      item.documentPath,
      item.docPath,
      item.filePath,
      item.file,
      typeof item.name === 'string' && /[\\/]/.test(item.name) ? item.name : null,
      doc.path,
      doc.filePath,
      doc.file,
      typeof item.name === 'string' ? `sessions/${item.name}` : null
    );
    const active =
      item.active === true ||
      item.focused === true ||
      item.current === true ||
      item.isActive === true ||
      item.selected === true ||
      item.isCurrent === true ||
      (activeId !== undefined && (activeId === item.id || activeId === path || activeId === item.name));
    return { path, active };
  });
}

export function findActiveSessionPath(result: unknown): string | null {
  const entries = extractSessionsFromList(result);
  const active = entries.find((entry) => entry.active);
  if (active) return active.path;
  if (entries.length === 1) return entries[0]?.path ?? null;
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    const direct = pickString(obj.activePath, obj.currentPath, obj.activeDocument);
    if (direct) return direct;
  }
  return null;
}
