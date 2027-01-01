const { app, BrowserWindow, Menu, ipcMain, protocol, session, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('node:fs');
const path = require('node:path');

const APP_SCHEME = 'app';
const APP_HOST = 'spinlab';
const GITHUB_OWNER = 'yzsnow';
const GITHUB_REPO = 'spinlab-ping-pong';
const GITHUB_REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

// Register secure custom protocol BEFORE app.whenReady() so:
// 1. Origin `app://spinlab` stays identical across restarts -> localStorage saves persist forever!
// 2. Chromium treats it as a Secure Context -> webcam getUserMedia & WASM streaming work 100% offline!
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
}

let mainWindow = null;
let silentCheckInProgress = false;

function sendUpdateStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('updater:status', {
      currentVersion: app.getVersion(),
      repoUrl: GITHUB_REPO_URL,
      ...payload,
    });
  }
}

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function setupAutoUpdater() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;

  // Bind directly to GitHub Releases for yzsnow/spinlab-ping-pong
  try {
    autoUpdater.setFeedURL({
      provider: 'github',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      releaseType: 'release',
    });
  } catch {
    // Fallback to packaged resources/app-update.yml if setFeedURL throws in dev
  }

  autoUpdater.on('checking-for-update', () => {
    sendUpdateStatus({
      state: 'checking',
      message: '正在检查 GitHub 最新版本...',
      silent: silentCheckInProgress,
    });
  });

  autoUpdater.on('update-available', (info) => {
    silentCheckInProgress = false;
    sendUpdateStatus({
      state: 'available',
      version: info.version,
      releaseUrl: `${GITHUB_REPO_URL}/releases/tag/v${info.version}`,
      message: `发现新版本 v${info.version}`,
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    const wasSilent = silentCheckInProgress;
    silentCheckInProgress = false;
    sendUpdateStatus({
      state: 'not-available',
      version: info?.version || app.getVersion(),
      message: `当前已是最新版本 (v${app.getVersion()})`,
      silent: wasSilent,
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendUpdateStatus({
      state: 'downloading',
      percent: Math.round(progress.percent || 0),
      bytesPerSecond: progress.bytesPerSecond || 0,
      message: `正在下载更新... ${Math.round(progress.percent || 0)}%`,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    sendUpdateStatus({
      state: 'downloaded',
      version: info.version,
      message: `新版本 v${info.version} 已下载就绪，重启即可完成安装`,
    });
  });

  autoUpdater.on('error', (err) => {
    const wasSilent = silentCheckInProgress;
    silentCheckInProgress = false;
    if (wasSilent) return; // Don't interrupt offline players on startup silent check
    const rawMsg = err && err.message ? String(err.message) : '检查更新失败';
    sendUpdateStatus({
      state: 'error',
      message: rawMsg.includes('404')
        ? '尚未检测到已发布的在线更新包，请稍后重试'
        : `检查更新失败（请确认网络连接）`,
    });
  });
}

async function checkUpdatesWithFallback(silent = false) {
  silentCheckInProgress = silent;

  if (app.isPackaged) {
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch (err) {
      if (!silent) {
        sendUpdateStatus({
          state: 'error',
          message: `检查更新失败：${err?.message || '网络不可用'}`,
        });
      }
      silentCheckInProgress = false;
      return { ok: false };
    }
  }

  // Dev / unpackaged mode: check GitHub Releases API directly so update check works during dev!
  sendUpdateStatus({
    state: 'checking',
    message: '正在查询 GitHub 最新版本...',
    silent,
  });
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SpinLab-PingPong-Updater' },
    });
    if (!res.ok) {
      if (!silent) {
        sendUpdateStatus({
          state: 'not-available',
          version: app.getVersion(),
          message: `当前版本 v${app.getVersion()}（开发模式）`,
        });
      }
      silentCheckInProgress = false;
      return { ok: true };
    }
    const data = await res.json();
    const latestTag = String(data.tag_name || '').replace(/^v/i, '');
    if (latestTag && compareSemver(latestTag, app.getVersion()) > 0) {
      sendUpdateStatus({
        state: 'available',
        version: latestTag,
        releaseUrl: data.html_url || `${GITHUB_REPO_URL}/releases`,
        message: `发现新版本 v${latestTag}（开发模式请前往 GitHub 下载）`,
        devOnly: true,
      });
    } else if (!silent) {
      sendUpdateStatus({
        state: 'not-available',
        version: app.getVersion(),
        message: `当前已是最新版本 (v${app.getVersion()})`,
      });
    }
    silentCheckInProgress = false;
    return { ok: true };
  } catch {
    if (!silent) {
      sendUpdateStatus({
        state: 'error',
        message: '检查更新失败（无法连接到 GitHub）',
      });
    }
    silentCheckInProgress = false;
    return { ok: false };
  }
}

function registerIpcHandlers() {
  ipcMain.handle('app:get-version', () => app.getVersion());

  ipcMain.handle('app:quit', () => {
    app.quit();
    return true;
  });

  ipcMain.handle('window:set-fullscreen', (_event, flag) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFullScreen(Boolean(flag));
      return mainWindow.isFullScreen();
    }
    return false;
  });

  ipcMain.handle('window:get-fullscreen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      return mainWindow.isFullScreen();
    }
    return false;
  });

  ipcMain.handle('updater:check', async () => checkUpdatesWithFallback(false));

  ipcMain.handle('updater:download', async () => {
    if (!app.isPackaged) {
      void shell.openExternal(`${GITHUB_REPO_URL}/releases/latest`);
      return { ok: true };
    }
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true };
    } catch (err) {
      sendUpdateStatus({
        state: 'error',
        message: `下载更新失败：${err?.message || '请稍后重试或前往 GitHub 手动下载'}`,
      });
      return { ok: false };
    }
  });

  ipcMain.handle('updater:install', () => {
    if (app.isPackaged) {
      autoUpdater.quitAndInstall(false, true);
    }
    return { ok: true };
  });

  ipcMain.handle('app:open-external', (_event, url) => {
    if (typeof url === 'string' && url.startsWith(GITHUB_REPO_URL)) {
      void shell.openExternal(url);
      return true;
    }
    return false;
  });
}

function registerAppProtocol() {
  const distDir = path.join(__dirname, '..', 'dist');

  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      let reqPath = decodeURIComponent(url.pathname || '/');
      if (reqPath === '/' || reqPath === '') {
        reqPath = '/index.html';
      }

      const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      let filePath = path.join(distDir, safeRel);
      if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }

      const ext = path.extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const data = await fs.promises.readFile(filePath);

      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000',
        },
      });
    } catch (err) {
      return new Response(`Not found: ${String(err)}`, { status: 404 });
    }
  });
}

function createWindow() {
  Menu.setApplicationMenu(null);

  const iconPath = path.join(__dirname, '..', 'build', 'icon.ico');
  const preloadPath = path.join(__dirname, 'preload.cjs');

  const win = new BrowserWindow({
    title: 'SpinLab乒乓',
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    center: true,
    fullscreen: true,
    show: false,
    backgroundColor: '#0a1220',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow = win;

  win.once('ready-to-show', () => {
    win.show();
    // Quietly check for updates 4s after startup when packaged
    if (app.isPackaged) {
      setTimeout(() => {
        void checkUpdatesWithFallback(true);
      }, 4000);
    }
  });

  // Sync fullscreen changes (including F11 / OS exit) back to renderer settings
  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', true);
  });
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('window:fullscreen-changed', false);
  });

  // F11 toggles fullscreen cleanly
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    }
  });

  // Open GitHub links in system browser; allow local privacy-policy popup cleanly
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(GITHUB_REPO_URL)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    if (url.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 780,
          height: 680,
          autoHideMenuBar: true,
          backgroundColor: '#0a1220',
          icon: fs.existsSync(iconPath) ? iconPath : undefined,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  const devUrl = process.env.ELECTRON_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadURL(`${APP_SCHEME}://${APP_HOST}/index.html`);
  }
}

app.whenReady().then(() => {
  registerAppProtocol();
  setupAutoUpdater();
  registerIpcHandlers();

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (
      requestingOrigin.startsWith(`${APP_SCHEME}://${APP_HOST}`) ||
      requestingOrigin.startsWith('http://localhost') ||
      requestingOrigin.startsWith('http://127.0.0.1')
    ) {
      return permission === 'media' || permission === 'fullscreen' || permission === 'pointerLock';
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    const isTrusted =
      url.startsWith(`${APP_SCHEME}://${APP_HOST}`) ||
      url.startsWith('http://localhost') ||
      url.startsWith('http://127.0.0.1');
    callback(
      isTrusted &&
        (permission === 'media' || permission === 'fullscreen' || permission === 'pointerLock'),
    );
  });

  createWindow();

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
