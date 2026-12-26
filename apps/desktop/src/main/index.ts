import { app, BrowserWindow, Menu, protocol, safeStorage, shell } from 'electron';
import { join } from 'node:path';
import { EV, type AppInfo } from '../shared/api';
import { createAppContext, type AppContext } from './appContext';
import { handleAssetRequest } from './assets/assetProtocol';
import type { EventSink } from './events';
import { registerIpc } from './ipc/register';
import type { SecretCipher } from './secrets/secretStore';

const APP_NAME = 'Canvas';

/** 生产环境：Electron safeStorage（Windows 上由 DPAPI 保护）。 */
class SafeStorageCipher implements SecretCipher {
  isAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }
  encrypt(plain: string): Buffer {
    return safeStorage.encryptString(plain);
  }
  decrypt(data: Buffer): string {
    return safeStorage.decryptString(data);
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  }
]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;
  let ctx: AppContext | null = null;
  let flushing = false;
  let allowClose = false;
  let forceCloseTimer: NodeJS.Timeout | null = null;

  const events: EventSink = {
    emit(event, payload) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(event, payload);
      }
    }
  };

  const focusMainWindow = (): void => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };

  const createWindow = (): BrowserWindow => {
    const config = ctx?.config.get();
    const win = new BrowserWindow({
      width: config?.window.width ?? 1440,
      height: config?.window.height ?? 900,
      minWidth: 1100,
      minHeight: 700,
      show: false,
      title: APP_NAME,
      backgroundColor: '#f6f5f2',
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false
      }
    });

    win.once('ready-to-show', () => win.show());

    // 拒绝新窗口与外部导航，外部链接交给系统浏览器
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      const current = win.webContents.getURL();
      if (url !== current) {
        event.preventDefault();
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      }
    });

    // 关闭前强制渲染进程落盘（最多等待 2 秒）
    win.on('close', (event) => {
      if (allowClose) {
        const bounds = win.getBounds();
        ctx?.config.update({ window: { width: bounds.width, height: bounds.height } });
        return;
      }
      if (win.webContents.isDestroyed()) {
        allowClose = true;
        return;
      }
      event.preventDefault();
      if (flushing) return;
      flushing = true;
      win.webContents.send(EV.requestFlush);
      forceCloseTimer = setTimeout(() => {
        flushing = false;
        allowClose = true;
        if (!win.isDestroyed()) win.close();
      }, 2000);
    });

    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
    });

    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl) {
      void win.loadURL(devUrl);
    } else {
      void win.loadFile(join(__dirname, '../renderer/index.html'));
    }
    return win;
  };

  app.on('second-instance', () => {
    focusMainWindow();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('app.canvas.desktop');
    Menu.setApplicationMenu(null);

    ctx = createAppContext({
      events,
      cipher: new SafeStorageCipher(),
      appVersion: app.getVersion()
    });

    protocol.handle('asset', (request) =>
      handleAssetRequest(
        {
          assets: ctx!.assets,
          thumbs: ctx!.thumbs,
          folders: ctx!.folders,
          logger: ctx!.logger
        },
        request.url
      )
    );

    registerIpc(ctx, {
      getWindow: () => mainWindow,
      getAppInfo: (): Pick<AppInfo, 'name' | 'version' | 'isElectron' | 'versions'> => ({
        name: APP_NAME,
        version: app.getVersion(),
        isElectron: true,
        versions: {
          electron: process.versions.electron ?? null,
          chrome: process.versions.chrome ?? null,
          node: process.versions.node
        }
      }),
      onFlushDone: () => {
        if (!flushing) return;
        flushing = false;
        if (forceCloseTimer) {
          clearTimeout(forceCloseTimer);
          forceCloseTimer = null;
        }
        allowClose = true;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      },
      openExternal: async (url: string) => {
        await shell.openExternal(url);
      }
    });

    mainWindow = createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    allowClose = true;
  });

  app.on('will-quit', () => {
    if (forceCloseTimer) clearTimeout(forceCloseTimer);
    ctx?.dispose();
    ctx = null;
  });
}
