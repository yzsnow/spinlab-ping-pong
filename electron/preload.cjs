const { contextBridge, ipcRenderer } = require('electron');

const REPO_URL = 'https://github.com/yzsnow/spinlab-ping-pong';
const RELEASES_URL = `${REPO_URL}/releases`;

contextBridge.exposeInMainWorld('spinlabDesktop', {
  isDesktop: true,
  repoUrl: REPO_URL,
  releasesUrl: RELEASES_URL,
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  setFullscreen: (flag) => ipcRenderer.invoke('window:set-fullscreen', Boolean(flag)),
  getFullscreen: () => ipcRenderer.invoke('window:get-fullscreen'),
  onFullscreenChange: (callback) => {
    const handler = (_event, isFull) => callback(Boolean(isFull));
    ipcRenderer.on('window:fullscreen-changed', handler);
    return () => {
      ipcRenderer.removeListener('window:fullscreen-changed', handler);
    };
  },
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  startLanHost: (config) => ipcRenderer.invoke('lan:start-host', config),
  stopLanHost: () => ipcRenderer.invoke('lan:stop-host'),
  getLanStatus: () => ipcRenderer.invoke('lan:get-status'),
  onUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('updater:status', handler);
    return () => {
      ipcRenderer.removeListener('updater:status', handler);
    };
  },
});
