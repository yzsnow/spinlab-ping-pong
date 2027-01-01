import type {
  MatchResultSummary,
  PaddleSkinId,
  PlayerProfileData,
  TableThemeId,
  VersusConfig,
} from '../types';
import {
  ACHIEVEMENTS,
  PADDLE_SKINS,
  TABLE_THEMES,
  TOURNAMENT_STAGES,
} from '../progression/catalog';
import { attachDialogLightDismissFallback } from './SettingsModal';

export interface DialogsCallbacks {
  onSelectTourStage: (stageNum: number) => void;
  onBuyOrEquipPaddle: (id: PaddleSkinId) => { ok: boolean; reason?: string };
  onBuyOrEquipTheme: (id: TableThemeId) => { ok: boolean; reason?: string };
  onPauseResume: () => void;
  onPauseRestart: () => void;
  onPauseOpenSettings: () => void;
  onReturnLobby: () => void;
  onQuitApp?: () => void;
  onResultNextTour: (nextStageNum: number) => void;
  onResultReplay: () => void;
  onStartVersus?: (cfg: VersusConfig) => void;
}

export class DialogsManager {
  private tourDialog = document.getElementById('tour-dialog') as HTMLDialogElement;
  private armoryDialog = document.getElementById('armory-dialog') as HTMLDialogElement;
  private profileDialog = document.getElementById('profile-dialog') as HTMLDialogElement;
  private guideDialog = document.getElementById('guide-dialog') as HTMLDialogElement;
  private pauseDialog = document.getElementById('pause-dialog') as HTMLDialogElement;
  private resultDialog = document.getElementById('result-dialog') as HTMLDialogElement;
  private versusDialog = document.getElementById('versus-dialog') as HTMLDialogElement;

  private pendingNextStage: number | null = null;
  private callbacks: DialogsCallbacks;

  constructor(callbacks: DialogsCallbacks) {
    this.callbacks = callbacks;

    for (const dlg of [
      this.tourDialog,
      this.armoryDialog,
      this.profileDialog,
      this.guideDialog,
      this.pauseDialog,
      this.versusDialog,
    ]) {
      attachDialogLightDismissFallback(dlg);
    }

    document.getElementById('btn-versus-start')?.addEventListener('click', () => {
      const pts = Number((document.getElementById('opt-versus-points') as HTMLSelectElement).value);
      const layout = (document.getElementById('opt-versus-layout') as HTMLSelectElement).value as 'mouse' | 'camera';
      this.versusDialog.close();
      callbacks.onStartVersus?.({
        targetPoints: pts === 5 ? 5 : 11,
        leftSideControl: layout === 'camera' ? 'camera' : 'mouse',
      });
    });

    // Result dialog cannot be dismissed by backdrop click; Esc returns cleanly to lobby
    this.resultDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.resultDialog.close();
      callbacks.onReturnLobby();
    });
    this.resultDialog.addEventListener('close', () => {
      this.resultDialog.returnValue = '';
    });

    // When pause dialog is dismissed via Esc or backdrop click, unpause cleanly
    this.pauseDialog.addEventListener('close', () => {
      callbacks.onPauseResume();
    });

    document.getElementById('btn-pause-resume')?.addEventListener('click', () => {
      this.pauseDialog.close();
      callbacks.onPauseResume();
    });
    document.getElementById('btn-pause-restart')?.addEventListener('click', () => {
      this.pauseDialog.close();
      callbacks.onPauseRestart();
    });
    document.getElementById('btn-pause-settings')?.addEventListener('click', () => {
      callbacks.onPauseOpenSettings();
    });
    document.getElementById('btn-pause-lobby')?.addEventListener('click', () => {
      this.pauseDialog.close();
      callbacks.onReturnLobby();
    });
    document.getElementById('btn-pause-quit')?.addEventListener('click', () => {
      callbacks.onQuitApp?.();
    });

    document.getElementById('btn-res-next-tour')?.addEventListener('click', () => {
      const next = this.pendingNextStage;
      this.resultDialog.close();
      if (next !== null) callbacks.onResultNextTour(next);
    });
    document.getElementById('btn-res-replay')?.addEventListener('click', () => {
      this.resultDialog.close();
      callbacks.onResultReplay();
    });
    document.getElementById('btn-res-lobby')?.addEventListener('click', () => {
      this.resultDialog.close();
      callbacks.onReturnLobby();
    });
  }

  openTourSelector(profile: PlayerProfileData): void {
    const list = document.getElementById('tour-stages-list')!;
    list.innerHTML = '';

    for (const stage of TOURNAMENT_STAGES) {
      const unlocked = stage.stage <= profile.unlockedTourStage;
      const cleared = profile.completedTourStages.includes(stage.stage);

      const item = document.createElement('div');
      item.className = `tour-item${unlocked ? '' : ' locked'}`;

      const info = document.createElement('div');
      info.className = 'tour-info';
      const h3 = document.createElement('h3');
      h3.textContent = `${stage.title} · ${stage.rivalTitle}${stage.rivalName}${cleared ? ' ✓已通关' : ''}`;
      const p = document.createElement('p');
      p.textContent = `${stage.description}（${stage.targetPoints}分制 · 首通 +${stage.rewardCoins}🪙）`;
      info.append(h3, p);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = unlocked ? 'chip-btn primary-chip' : 'chip-btn';
      btn.disabled = !unlocked;
      btn.textContent = unlocked ? '挑战 ▶' : '未解锁 🔒';
      if (unlocked) {
        btn.addEventListener('click', () => {
          this.tourDialog.close();
          this.callbacks.onSelectTourStage(stage.stage);
        });
      }

      item.append(info, btn);
      list.appendChild(item);
    }

    if (!this.tourDialog.open) this.tourDialog.showModal();
  }

  openArmory(profile: PlayerProfileData): void {
    this.renderArmory(profile);
    if (!this.armoryDialog.open) this.armoryDialog.showModal();
  }

  renderArmory(profile: PlayerProfileData, feedbackMsg?: string): void {
    document.getElementById('armory-coins')!.textContent = String(profile.coins);
    const noteEl = document.getElementById('armory-feedback')!;
    if (feedbackMsg) {
      noteEl.textContent = feedbackMsg;
    }

    const paddlesEl = document.getElementById('armory-paddles')!;
    paddlesEl.innerHTML = '';
    for (const skin of PADDLE_SKINS) {
      const owned = profile.unlockedPaddles.includes(skin.id);
      const equipped = profile.equippedPaddle === skin.id;

      const card = document.createElement('div');
      card.className = `armory-item${equipped ? ' equipped' : ''}`;

      const top = document.createElement('div');
      top.className = 'armory-top';
      const swatch = document.createElement('span');
      swatch.className = 'swatch-dot';
      swatch.style.background = skin.forehandColor;
      swatch.style.borderColor = skin.rimColor;
      const name = document.createElement('span');
      name.className = 'armory-name';
      name.textContent = skin.name;
      top.append(swatch, name);

      const desc = document.createElement('div');
      desc.className = 'armory-desc';
      desc.textContent = skin.tagline;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = equipped ? 'chip-btn' : owned ? 'chip-btn primary-chip' : 'chip-btn';
      btn.textContent = equipped ? '使用中 ✓' : owned ? '装备' : `解锁 ${skin.price} 🪙`;
      btn.addEventListener('click', () => {
        const res = this.callbacks.onBuyOrEquipPaddle(skin.id);
        if (!res.ok && res.reason) {
          noteEl.textContent = `⚠️ ${res.reason}`;
        } else {
          noteEl.textContent = `✨ 已装备「${skin.name}」！`;
        }
      });

      card.append(top, desc, btn);
      paddlesEl.appendChild(card);
    }

    const themesEl = document.getElementById('armory-themes')!;
    themesEl.innerHTML = '';
    for (const theme of TABLE_THEMES) {
      const owned = profile.unlockedThemes.includes(theme.id);
      const equipped = profile.equippedTheme === theme.id;

      const card = document.createElement('div');
      card.className = `armory-item${equipped ? ' equipped' : ''}`;

      const top = document.createElement('div');
      top.className = 'armory-top';
      const swatch = document.createElement('span');
      swatch.className = 'swatch-dot';
      swatch.style.background = theme.tableTopMid;
      swatch.style.borderColor = theme.lineColor;
      const name = document.createElement('span');
      name.className = 'armory-name';
      name.textContent = theme.name;
      top.append(swatch, name);

      const desc = document.createElement('div');
      desc.className = 'armory-desc';
      desc.textContent = theme.tagline;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = equipped ? 'chip-btn' : owned ? 'chip-btn primary-chip' : 'chip-btn';
      btn.textContent = equipped ? '使用中 ✓' : owned ? '启用主题' : `解锁 ${theme.price} 🪙`;
      btn.addEventListener('click', () => {
        const res = this.callbacks.onBuyOrEquipTheme(theme.id);
        if (!res.ok && res.reason) {
          noteEl.textContent = `⚠️ ${res.reason}`;
        } else {
          noteEl.textContent = `✨ 已启用赛场「${theme.name}」！`;
        }
      });

      card.append(top, desc, btn);
      themesEl.appendChild(card);
    }
  }

  openProfile(profile: PlayerProfileData, level: number): void {
    const statsGrid = document.getElementById('profile-stats-grid')!;
    const winRate =
      profile.stats.matchesPlayed > 0
        ? `${Math.round((profile.stats.matchesWon / profile.stats.matchesPlayed) * 100)}%`
        : '--%';

    const entries: Array<[string, string]> = [
      ['生涯等级', `Lv.${level}`],
      ['总胜场 / 胜率', `${profile.stats.matchesWon} 胜 (${winRate})`],
      ['最高球速', `${profile.stats.maxSpeedKmh} km/h`],
      ['最高转速', `${profile.stats.maxSpinRev} rev/s`],
      ['最长对拉', `${profile.stats.longestRally} 拍`],
      ['街机最高分', `${profile.stats.arcadeHighScore}`],
    ];

    statsGrid.innerHTML = '';
    for (const [label, val] of entries) {
      const box = document.createElement('div');
      box.className = 'mini-stat-box';
      const s = document.createElement('span');
      s.textContent = label;
      const st = document.createElement('strong');
      st.textContent = val;
      box.append(s, st);
      statsGrid.appendChild(box);
    }

    document.getElementById('ach-count')!.textContent =
      `${profile.unlockedAchievements.length}/${ACHIEVEMENTS.length}`;
    const achList = document.getElementById('achievements-list')!;
    achList.innerHTML = '';
    for (const ach of ACHIEVEMENTS) {
      const unlocked = profile.unlockedAchievements.includes(ach.id);
      const card = document.createElement('div');
      card.className = `ach-card${unlocked ? ' unlocked' : ''}`;
      card.innerHTML = `
        <span class="ach-icon">${ach.icon}</span>
        <div class="ach-body">
          <div class="ach-title">${ach.name} ${unlocked ? '✓' : `(+${ach.rewardCoins}🪙)`}</div>
          <div class="ach-desc">${ach.description}</div>
        </div>
      `;
      achList.appendChild(card);
    }

    if (!this.profileDialog.open) this.profileDialog.showModal();
  }

  openGuide(): void {
    if (!this.guideDialog.open) this.guideDialog.showModal();
  }

  openPause(): void {
    if (!this.pauseDialog.open) this.pauseDialog.showModal();
  }

  closePause(): void {
    if (this.pauseDialog.open) this.pauseDialog.close();
  }

  openVersusSetup(): void {
    if (!this.versusDialog.open) this.versusDialog.showModal();
  }

  hasAnyOpenModal(): boolean {
    return (
      this.tourDialog.open ||
      this.armoryDialog.open ||
      this.profileDialog.open ||
      this.guideDialog.open ||
      this.pauseDialog.open ||
      this.resultDialog.open ||
      this.versusDialog.open
    );
  }

  isArmoryOpen(): boolean {
    return this.armoryDialog.open;
  }

  isResultOpen(): boolean {
    return this.resultDialog.open;
  }

  closeResult(): void {
    if (this.resultDialog.open) this.resultDialog.close();
  }

  triggerResultReplay(): void {
    if (this.resultDialog.open) this.resultDialog.close();
    this.callbacks.onResultReplay();
  }

  openResult(summary: MatchResultSummary): void {
    document.getElementById('result-headline')!.textContent = summary.headline;
    document.getElementById('result-subtitle')!.textContent = summary.subtitle;
    document.getElementById('result-score')!.textContent = summary.scoreText;
    document.getElementById('res-coins')!.textContent = String(summary.coinsEarned);
    document.getElementById('res-xp')!.textContent = String(summary.xpEarned);
    document.getElementById('res-speed')!.textContent = `${summary.maxSpeedKmh} km/h`;
    document.getElementById('res-spin')!.textContent = `${summary.maxSpinRev} rev/s`;
    document.getElementById('res-hl-label')!.textContent = summary.highlightStatLabel;
    document.getElementById('res-hl-val')!.textContent = summary.highlightStatValue;

    const achBox = document.getElementById('res-achievements')!;
    if (summary.newAchievements.length > 0) {
      achBox.innerHTML = summary.newAchievements
        .map((a) => `<div>${a.icon} 解锁成就「${a.name}」 (+${a.rewardCoins} 🪙)</div>`)
        .join('');
      achBox.classList.remove('hidden');
    } else {
      achBox.classList.add('hidden');
    }

    this.pendingNextStage = summary.nextTourStage;
    const nextBtn = document.getElementById('btn-res-next-tour')!;
    nextBtn.classList.toggle('hidden', summary.nextTourStage === null);

    if (!this.resultDialog.open) this.resultDialog.showModal();
  }
}
