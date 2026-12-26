import { contextBridge, ipcRenderer } from 'electron';
import { ALLOWED_CHANNELS, ALLOWED_EVENTS, type CanvasBridge } from '../shared/api';

const channelSet = new Set(ALLOWED_CHANNELS);
const eventSet = new Set(ALLOWED_EVENTS);

/**
 * 渲染进程与主进程之间唯一的桥：
 * - 只允许白名单内的 IPC 通道，不暴露 Node / 文件系统 / 任意 ipcRenderer；
 * - 所有调用都返回 { ok, data | error } 信封，由渲染层 ipc.ts 统一拆封。
 */
const bridge: CanvasBridge = {
  invoke(channel: string, payload?: unknown): Promise<unknown> {
    if (!channelSet.has(channel)) {
      return Promise.resolve({
        ok: false,
        error: { code: 'ipc_blocked', message: `不允许的 IPC 通道：${channel}` }
      });
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on(event: string, listener: (payload: any) => void): () => void {
    if (!eventSet.has(event)) {
      throw new Error(`不允许的 IPC 事件：${event}`);
    }
    const wrapped = (_ipcEvent: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on(event, wrapped);
    return () => {
      ipcRenderer.removeListener(event, wrapped);
    };
  }
};

contextBridge.exposeInMainWorld('canvasBridge', bridge);
