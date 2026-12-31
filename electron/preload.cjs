const { contextBridge, ipcRenderer } = require('electron');

const REPO_URL = 'https://github.com/yzsnow/spinlab-ping-pong';
const RELEASES_URL = `${REPO_URL}/releases`;

contextBridge.exposeInMainWorld('spinlabDesktop', {
  isDesktop: true,
  repoUrl: REPO_URL,
  releasesUrl: RELEASES_URL,
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  onUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('updater:status', handler);
    return () => {
      ipcRenderer.removeListener('updater:status', handler);
    };
  },
});
