import { randomBytes } from 'node:crypto';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  AUTH_LABEL_CLIENT,
  AUTH_LABEL_SERVER,
  computeControlProof,
  ControlClient,
  ControlError,
  extractSessionsFromList,
  findActiveSessionPath
} from '../../src/main/photocraft/controlClient';

type HandlerResult = unknown | { __error: string } | { __close: true };

interface MockFrame {
  id: number | string;
  method: string;
  params: Record<string, unknown>;
}

interface MockControlServer {
  port: number;
  frames: MockFrame[];
  connections: number;
  close: () => Promise<void>;
}

interface MockServerOptions {
  token: string;
  handler?: (frame: MockFrame, connectionIndex: number, connectionFrames: MockFrame[]) => HandlerResult | Promise<HandlerResult>;
  /** 篡改 serverProof 以测试客户端校验 */
  tamperServerProof?: boolean;
}

async function startMockControlServer(opts: MockServerOptions): Promise<MockControlServer> {
  const frames: MockFrame[] = [];
  let connections = 0;
  const server = net.createServer((socket) => {
    const connectionIndex = connections;
    connections += 1;
    const connectionFrames: MockFrame[] = [];
    let buffer = '';
    let clientNonce: string | null = null;
    let serverNonce: string | null = null;
    let authenticated = false;

    const send = (payload: unknown) => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(payload)}\n`);
    };

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const index = buffer.indexOf('\n');
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        const frame = JSON.parse(line) as MockFrame;
        frames.push(frame);
        connectionFrames.push(frame);
        void (async () => {
          if (frame.method === 'auth.challenge') {
            clientNonce = String(frame.params.clientNonce ?? '');
            serverNonce = randomBytes(32).toString('hex');
            const proof = computeControlProof(opts.token, AUTH_LABEL_SERVER, clientNonce, serverNonce);
            const tampered = opts.tamperServerProof ? '0'.repeat(64) : proof;
            send({ id: frame.id, ok: true, result: { serverNonce, serverProof: tampered } });
            return;
          }
          if (frame.method === 'auth') {
            if (!clientNonce || !serverNonce) {
              send({ id: frame.id, ok: false, error: 'authentication required' });
              socket.end();
              return;
            }
            const expected = computeControlProof(opts.token, AUTH_LABEL_CLIENT, clientNonce, serverNonce);
            if (frame.params.proof !== expected) {
              send({ id: frame.id, ok: false, error: 'invalid proof' });
              socket.end();
              return;
            }
            authenticated = true;
            send({ id: frame.id, ok: true, result: { authenticated: true } });
            return;
          }
          if (!authenticated) {
            send({ id: frame.id, ok: false, error: 'authentication required' });
            socket.end();
            return;
          }
          const result = opts.handler ? await opts.handler(frame, connectionIndex, connectionFrames) : { ok: true };
          if (result && typeof result === 'object' && '__close' in result) {
            socket.destroy();
            return;
          }
          if (result && typeof result === 'object' && '__error' in result) {
            send({ id: frame.id, ok: false, error: (result as { __error: string }).__error });
            return;
          }
          send({ id: frame.id, ok: true, result });
        })();
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    frames,
    get connections() {
      return connections;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      })
  };
}

const TOKEN = randomBytes(32).toString('hex');

describe('PhotoCraft 控制协议客户端', () => {
  it('使用 challenge + HMAC 完成认证，TCP 上从不明文发送 token', async () => {
    const server = await startMockControlServer({
      token: TOKEN,
      handler: (frame) => {
        if (frame.method === 'session.list') return { sessions: [{ id: 1, path: 'sessions/eds_1/source.png', active: true }] };
        if (frame.method === 'ui.focus') return { focused: true };
        if (frame.method === 'app.open') return { opened: frame.params.path };
        return { ok: true };
      }
    });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      await client.connect();
      expect(client.isConnected).toBe(true);
      const list = await client.sessionList();
      expect(list.sessions[0].path).toBe('sessions/eds_1/source.png');
      await client.uiFocus();
      const opened = await client.appOpen('sessions/eds_1/source.png');
      expect(opened.opened).toBe('sessions/eds_1/source.png');

      const methods = server.frames.map((frame) => frame.method);
      expect(methods.slice(0, 2)).toEqual(['auth.challenge', 'auth']);
      expect(methods).toEqual(['auth.challenge', 'auth', 'session.list', 'ui.focus', 'app.open']);
      // 任何一帧都不包含明文 token
      for (const frame of server.frames) {
        expect(JSON.stringify(frame)).not.toContain(TOKEN);
      }
      const authFrame = server.frames.find((frame) => frame.method === 'auth')!;
      expect(String(authFrame.params.proof)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      client.close();
      await server.close();
    }
  });

  it('服务端证明校验失败时断开连接，不发送 auth 证明', async () => {
    const server = await startMockControlServer({ token: TOKEN, tamperServerProof: true });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      await expect(client.connect()).rejects.toMatchObject({ code: 'auth_failed' });
      expect(client.isConnected).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(server.frames.map((frame) => frame.method)).toEqual(['auth.challenge']);
    } finally {
      client.close();
      await server.close();
    }
  });

  it('认证被服务端拒绝', async () => {
    const server = await startMockControlServer({ token: randomBytes(32).toString('hex') }); // 服务端使用不同 token
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      await expect(client.connect()).rejects.toMatchObject({ code: 'auth_failed' });
    } finally {
      client.close();
      await server.close();
    }
  });

  it('写请求在可能已发出但未获回复时不自动重试（ambiguous）', async () => {
    const server = await startMockControlServer({
      token: TOKEN,
      handler: (frame) => {
        if (frame.method === 'app.save') return { __close: true };
        return { ok: true };
      }
    });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      await client.connect();
      const error = await client.appSave('sessions/eds_1/outbox/pull-1.png').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ControlError);
      expect((error as ControlError).code).toBe('ambiguous');
      expect((error as ControlError).ambiguous).toBe(true);
      expect(server.frames.filter((frame) => frame.method === 'app.save')).toHaveLength(1);
    } finally {
      client.close();
      await server.close();
    }
  });

  it('只读请求在连接断开后自动重连并重试一次', async () => {
    let attempts = 0;
    const server = await startMockControlServer({
      token: TOKEN,
      handler: (frame) => {
        if (frame.method === 'session.list') {
          attempts += 1;
          if (attempts === 1) return { __close: true };
          return { sessions: [{ path: 'sessions/eds_1/source.png', active: true }] };
        }
        return { ok: true };
      }
    });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      const result = await client.sessionList();
      expect(result.sessions).toHaveLength(1);
      expect(attempts).toBe(2);
      expect(server.frames.filter((frame) => frame.method === 'session.list')).toHaveLength(2);
      expect(server.connections).toBe(2);
    } finally {
      client.close();
      await server.close();
    }
  });

  it('服务端回复 timeout: not run 时可安全重发一次（包括写请求）', async () => {
    let calls = 0;
    const server = await startMockControlServer({
      token: TOKEN,
      handler: (frame) => {
        if (frame.method === 'app.save') {
          calls += 1;
          if (calls === 1) return { __error: 'timeout: not run' };
          return { saved: true };
        }
        return { ok: true };
      }
    });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      const result = await client.appSave('sessions/eds_1/outbox/pull-1.png');
      expect(result).toEqual({ saved: true });
      expect(calls).toBe(2);
    } finally {
      client.close();
      await server.close();
    }
  });

  it('服务端回复 “timeout: no reply” 时视为可能已执行，不自动重发', async () => {
    const server = await startMockControlServer({
      token: TOKEN,
      handler: (frame) => {
        if (frame.method === 'app.save') return { __error: 'timeout: no reply in 60s' };
        return { ok: true };
      }
    });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      const error = await client.appSave('sessions/eds_1/outbox/pull-1.png').catch((caught: unknown) => caught);
      expect((error as ControlError).code).toBe('timeout');
      expect((error as ControlError).ambiguous).toBe(true);
      expect(server.frames.filter((frame) => frame.method === 'app.save')).toHaveLength(1);
    } finally {
      client.close();
      await server.close();
    }
  });

  it('服务端返回普通错误时抛出 remote_error', async () => {
    const server = await startMockControlServer({
      token: TOKEN,
      handler: (frame) => (frame.method === 'ui.focus' ? { __error: 'unknown tool `ui.focus`' } : { ok: true })
    });
    const client = new ControlClient({ port: server.port, token: TOKEN });
    try {
      await expect(client.uiFocus()).rejects.toMatchObject({ code: 'remote_error', message: 'unknown tool `ui.focus`' });
    } finally {
      client.close();
      await server.close();
    }
  });

  it('端口不可用时 connect 失败并带明确错误码', async () => {
    const client = new ControlClient({ port: 1, token: TOKEN, connectTimeoutMs: 800 });
    try {
      await expect(client.connect()).rejects.toMatchObject({ code: 'connect_failed' });
    } finally {
      client.close();
    }
  });
});

describe('session.list 解析', () => {
  it('兼容多种返回形态并找出活动文档路径', () => {
    expect(findActiveSessionPath({ sessions: [{ id: 1, path: 'sessions/eds_1/source.png', active: true }, { id: 2, path: 'sessions/eds_2/source.png' }] })).toBe('sessions/eds_1/source.png');
    expect(findActiveSessionPath([{ id: 'a', documentPath: 'C:/handoff/sessions/eds_1/source.png' }, { id: 'b', documentPath: 'other.png', focused: true }])).toBe('other.png');
    expect(findActiveSessionPath({ sessions: [{ id: 1, document: { path: 'sessions/eds_1/source.png' } }, { id: 2, document: { path: 'sessions/eds_2/source.png' } }], active: 2 })).toBe('sessions/eds_2/source.png');
    expect(findActiveSessionPath({ path: 'sessions/eds_9/source.png', active: true })).toBe('sessions/eds_9/source.png');
    expect(findActiveSessionPath({ sessions: [{ path: 'sessions/eds_1/source.png' }] })).toBe('sessions/eds_1/source.png'); // 只有一个会话时视为活动
    expect(findActiveSessionPath({ sessions: [{ path: 'a.png' }, { path: 'b.png' }] })).toBeNull();
    expect(findActiveSessionPath(null)).toBeNull();
    expect(extractSessionsFromList({ sessions: [{ path: 'x', active: true }] })).toEqual([{ path: 'x', active: true }]);
  });
});
