export const GITHUB_REPO_URL = 'https://github.com/yzsnow/spinlab-ping-pong';
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;

export interface UpdateStatusPayload {
  state: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  currentVersion?: string;
  version?: string;
  percent?: number;
  message?: string;
  releaseUrl?: string;
  silent?: boolean;
  devOnly?: boolean;
}

export interface SpinlabDesktopBridge {
  isDesktop: boolean;
  repoUrl: string;
  releasesUrl: string;
  getVersion: () => Promise<string>;
  quitApp?: () => Promise<boolean>;
  setFullscreen?: (flag: boolean) => Promise<boolean>;
  getFullscreen?: () => Promise<boolean>;
  onFullscreenChange?: (cb: (isFull: boolean) => void) => () => void;
  checkForUpdates: () => Promise<{ ok: boolean }>;
  downloadUpdate: () => Promise<{ ok: boolean }>;
  installUpdate: () => Promise<{ ok: boolean }>;
  openExternal: (url: string) => Promise<boolean>;
  onUpdateStatus: (cb: (payload: UpdateStatusPayload) => void) => () => void;
}

declare global {
  interface Window {
    spinlabDesktop?: SpinlabDesktopBridge;
  }
}

export interface UpdateManagerCallbacks {
  onCallout?: (text: string, subtext: string, tone: 'info' | 'good' | 'gold' | 'warn') => void;
}

export class UpdateManager {
  private bridge = typeof window !== 'undefined' ? window.spinlabDesktop : undefined;
  private state: UpdateStatusPayload['state'] = 'idle';
  private latestVersion: string | null = null;
  private releaseUrl = GITHUB_RELEASES_URL;
  private currentVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.1.1';
  private callbacks: UpdateManagerCallbacks;

  private lobbyBtn = document.getElementById('btn-lobby-update') as HTMLButtonElement | null;
  private versionLabels = Array.from(document.querySelectorAll<HTMLElement>('.app-version-text'));
  private settingsStatus = document.getElementById('update-status-text');
  private settingsBtn = document.getElementById('btn-settings-update') as HTMLButtonElement | null;
  private progressWrap = document.getElementById('update-progress-wrap');
  private progressFill = document.getElementById('update-progress-fill');

  private banner = document.getElementById('update-banner');
  private bannerTitle = document.getElementById('update-banner-title');
  private bannerSub = document.getElementById('update-banner-sub');
  private bannerAction = document.getElementById('btn-banner-update') as HTMLButtonElement | null;
  private bannerClose = document.getElementById('btn-banner-close') as HTMLButtonElement | null;

  constructor(callbacks: UpdateManagerCallbacks = {}) {
    this.callbacks = callbacks;

    this.lobbyBtn?.addEventListener('click', () => this.handlePrimaryAction());
    this.settingsBtn?.addEventListener('click', () => this.handlePrimaryAction());
    this.bannerAction?.addEventListener('click', () => this.handlePrimaryAction());
    this.bannerClose?.addEventListener('click', () => {
      this.banner?.classList.add('hidden');
    });

    // Wire GitHub external links cleanly inside Electron
    for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[data-external-github]'))) {
      link.addEventListener('click', (e) => {
        if (this.bridge) {
          e.preventDefault();
          void this.bridge.openExternal(link.href);
        }
      });
    }

    if (this.bridge) {
      void this.bridge.getVersion().then((v) => {
        if (v) {
          this.currentVersion = v;
          this.syncVersionLabels();
        }
      });

      this.bridge.onUpdateStatus((payload) => {
        this.applyStatus(payload);
      });
    }

    this.syncVersionLabels();
  }

  private syncVersionLabels(): void {
    for (const el of this.versionLabels) {
      el.textContent = `v${this.currentVersion}`;
    }
  }

  private handlePrimaryAction(): void {
    if (this.state === 'available') {
      if (this.bridge) {
        void this.bridge.downloadUpdate();
      } else {
        window.open(this.releaseUrl, '_blank', 'noopener');
      }
      return;
    }

    if (this.state === 'downloaded') {
      if (this.bridge) {
        void this.bridge.installUpdate();
      }
      return;
    }

    if (this.state === 'checking' || this.state === 'downloading') {
      return;
    }

    void this.checkNow();
  }

  async checkNow(): Promise<void> {
    if (this.bridge) {
      await this.bridge.checkForUpdates();
      return;
    }

    // Browser preview fallback: query GitHub Releases API directly
    this.applyStatus({ state: 'checking', message: '正在查询 GitHub 最新版本...' });
    try {
      const res = await fetch('https://api.github.com/repos/yzsnow/spinlab-ping-pong/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) {
        this.applyStatus({
          state: 'not-available',
          message: `当前已是最新版本 (v${this.currentVersion})`,
        });
        return;
      }
      const data = (await res.json()) as { tag_name?: string; html_url?: string };
      const latest = String(data.tag_name || '').replace(/^v/i, '');
      if (latest && latest !== this.currentVersion) {
        this.applyStatus({
          state: 'available',
          version: latest,
          releaseUrl: data.html_url || GITHUB_RELEASES_URL,
          message: `发现新版本 v${latest}`,
        });
      } else {
        this.applyStatus({
          state: 'not-available',
          message: `当前已是最新版本 (v${this.currentVersion})`,
        });
      }
    } catch {
      this.applyStatus({ state: 'error', message: '检查更新失败（无法连接 GitHub）' });
    }
  }

  private applyStatus(payload: UpdateStatusPayload): void {
    this.state = payload.state;
    if (payload.currentVersion) {
      this.currentVersion = payload.currentVersion;
      this.syncVersionLabels();
    }
    if (payload.version) this.latestVersion = payload.version;
    if (payload.releaseUrl) this.releaseUrl = payload.releaseUrl;

    const msg = payload.message || '';
    if (this.settingsStatus && msg) {
      this.settingsStatus.textContent = msg;
    }

    const showProgress = payload.state === 'downloading';
    this.progressWrap?.classList.toggle('hidden', !showProgress);
    if (showProgress && this.progressFill) {
      this.progressFill.style.width = `${Math.max(4, Math.min(100, payload.percent ?? 0))}%`;
    }

    if (payload.state === 'checking') {
      this.setActionText('⏳ 检查中...', true);
    } else if (payload.state === 'available') {
      const ver = this.latestVersion ? `v${this.latestVersion}` : '新版本';
      this.setActionText(`⬇ 下载更新 ${ver}`, false, true);
      this.showBanner(`发现新版本 ${ver}`, '来自 GitHub Releases，点击立即在线下载更新', `⬇ 下载 ${ver}`);
      this.callbacks.onCallout?.(`发现新版本 ${ver}`, '点击右上角或设置中的更新按钮即可在线升级', 'gold');
    } else if (payload.state === 'downloading') {
      const pct = payload.percent ?? 0;
      this.setActionText(`⬇ 下载中 ${pct}%`, true, true);
      this.showBanner(`正在下载新版本 (${pct}%)`, '下载完成后将提示一键重启安装', `${pct}%`);
      if (this.bannerAction) this.bannerAction.disabled = true;
    } else if (payload.state === 'downloaded') {
      const ver = this.latestVersion ? `v${this.latestVersion}` : '新版本';
      this.setActionText('🚀 重启并安装', false, true);
      this.showBanner(`新版本 ${ver} 已就绪!`, '点击立即重启应用完成更新', '🚀 重启安装');
      if (this.bannerAction) this.bannerAction.disabled = false;
      this.callbacks.onCallout?.(`新版本 ${ver} 下载完成`, '点击「重启安装」即可升级到最新版', 'good');
    } else if (payload.state === 'not-available') {
      this.setActionText('🔄 检查更新', false, false);
      if (!payload.silent) {
        this.callbacks.onCallout?.('已是最新版本', `当前版本 v${this.currentVersion}`, 'good');
      }
    } else if (payload.state === 'error') {
      this.setActionText('🔄 重新检查', false, false);
      if (!payload.silent && msg) {
        this.callbacks.onCallout?.('在线更新提示', msg, 'warn');
      }
    }
  }

  private setActionText(text: string, disabled: boolean, highlight = false): void {
    if (this.settingsBtn) {
      this.settingsBtn.textContent = text;
      this.settingsBtn.disabled = disabled;
    }
    if (this.lobbyBtn) {
      this.lobbyBtn.textContent = highlight ? text : `🔄 更新 (${`v${this.currentVersion}`})`;
      this.lobbyBtn.disabled = disabled;
      this.lobbyBtn.classList.toggle('update-ready-pill', highlight);
    }
  }

  private showBanner(title: string, sub: string, btnText: string): void {
    if (!this.banner) return;
    if (this.bannerTitle) this.bannerTitle.textContent = title;
    if (this.bannerSub) this.bannerSub.textContent = sub;
    if (this.bannerAction) {
      this.bannerAction.textContent = btnText;
      this.bannerAction.disabled = false;
    }
    this.banner.classList.remove('hidden');
  }
}
