import type {
  AIDifficulty,
  CalloutEvent,
  ControlMode,
  GameModeId,
  GameSettings,
  HudSnapshot,
  PlacementMode,
  PracticeConfig,
  SpinPreset,
} from '../types';
import { TABLE_HALF_LENGTH, TABLE_HALF_WIDTH } from '../physics/constants';
import { TOURNAMENT_STAGES, getTournamentStage } from '../progression/catalog';
import { CAMERA_VIEW_PRESETS } from '../render/SceneManager';

export interface HudCallbacks {
  onModeChange: (mode: GameModeId) => void;
  onStartTour: () => void;
  onOpenTourSelect: () => void;
  onOpenLobby: () => void;
  onOpenArmory: () => void;
  onOpenProfile: () => void;
  onOpenGuide: () => void;
  onToggleControl: () => void;
  onToggleCameraView: () => void;
  onOpenSettings: () => void;
  onPause: () => void;
  onRestart: () => void;
  onServeClick: () => void;
  onCalibrate: () => void;
  onAiDifficultyChange: (diff: AIDifficulty) => void;
  onPracticePreset: (preset: SpinPreset) => void;
  onPracticeConfigChange: (patch: Partial<PracticeConfig>) => void;
  onPracticeFireNow: () => void;
}

const SPIN_LABELS: Record<string, string> = {
  flat: '● 平击',
  topspin: '↑ 上旋',
  backspin: '↓ 下旋',
  sidespin: '⇄ 侧旋',
};

const CONTROL_BADGES: Record<ControlMode, { chip: string; full: string; tip: string }> = {
  camera: {
    chip: '☝️ 指尖体感',
    full: '☝️ 摄像头指尖体感',
    tip: '伸出食指即可控拍 · 食指向上一挑抛球 · 最高点绿环击球触发完美发球 · 按 V 切视角',
  },
  mouse: {
    chip: '🖱️ 鼠标',
    full: '🖱️ 鼠标爽快操控',
    tip: '发球：单击左键/空格抛球 → 移动或再点左键击球（最高点绿环完美加速）· 按 V 切视角',
  },
};

export class HudManager {
  private lobbyOverlay = document.getElementById('lobby-overlay')!;
  private lobbyLevel = document.getElementById('lobby-level')!;
  private lobbyXpFill = document.getElementById('lobby-xp-fill')!;
  private lobbyCoins = document.getElementById('lobby-coins')!;
  private lobbyTourProgress = document.getElementById('lobby-tour-progress')!;
  private lobbyTourDesc = document.getElementById('lobby-tour-desc')!;
  private lobbyArcadeBest = document.getElementById('lobby-arcade-best')!;
  private btnLobbyControl = document.getElementById('btn-lobby-control') as HTMLButtonElement;

  private ingameHud = document.getElementById('ingame-hud')!;

  private calloutBox = document.getElementById('callout-box')!;
  private calloutMain = document.getElementById('callout-main')!;
  private calloutSub = document.getElementById('callout-sub')!;
  private calloutTimeout: number | null = null;

  private modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn'));
  private btnToggleControl = document.getElementById('btn-toggle-control') as HTMLButtonElement;
  private btnToggleView = document.getElementById('btn-toggle-view') as HTMLButtonElement;
  private boardMatch = document.getElementById('board-match')!;
  private boardArcade = document.getElementById('board-arcade')!;
  private boardPractice = document.getElementById('board-practice')!;

  private scorePlayer = document.getElementById('score-player')!;
  private scoreAi = document.getElementById('score-ai')!;
  private labelOpponent = document.getElementById('label-opponent')!;
  private matchTag = document.getElementById('match-tag')!;
  private tourStageChip = document.getElementById('tour-stage-chip')!;
  private dotPlayerServe = document.getElementById('dot-player-serve')!;
  private dotAiServe = document.getElementById('dot-ai-serve')!;
  private quickAiDiff = document.getElementById('quick-ai-diff') as HTMLSelectElement;

  private arcadeTimer = document.getElementById('arcade-timer')!;
  private arcadeScore = document.getElementById('arcade-score')!;
  private arcadeCombo = document.getElementById('arcade-combo')!;
  private arcadeHigh = document.getElementById('arcade-high')!;

  private practiceStreak = document.getElementById('practice-streak')!;
  private practiceAcc = document.getElementById('practice-acc')!;
  private practiceAvg = document.getElementById('practice-avg')!;
  private practiceDrawer = document.getElementById('practice-drawer')!;
  private btnPracticePause = document.getElementById('btn-practice-pause') as HTMLButtonElement;
  private presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.preset-btn'));
  private rangePSpeed = document.getElementById('range-p-speed') as HTMLInputElement;
  private lblPSpeed = document.getElementById('lbl-p-speed')!;
  private rangePSpin = document.getElementById('range-p-spin') as HTMLInputElement;
  private lblPSpin = document.getElementById('lbl-p-spin')!;
  private rangePInterval = document.getElementById('range-p-interval') as HTMLInputElement;
  private lblPInterval = document.getElementById('lbl-p-interval')!;
  private selectPPlacement = document.getElementById('select-p-placement') as HTMLSelectElement;

  private teleSpeed = document.getElementById('tele-speed')!;
  private teleSpin = document.getElementById('tele-spin')!;
  private teleSpinPill = document.getElementById('tele-spin-pill')!;
  private feverLabel = document.getElementById('fever-label')!;
  private feverPct = document.getElementById('fever-pct')!;
  private feverFill = document.getElementById('fever-fill')!;
  private miniRadar = document.getElementById('mini-radar')!;
  private radarDots = document.getElementById('radar-dots')!;

  private servePromptWrap = document.getElementById('serve-prompt-wrap')!;
  private btnServePrompt = document.getElementById('btn-serve-prompt') as HTMLButtonElement;
  private controlTip = document.getElementById('control-tip')!;

  private calOverlay = document.getElementById('calibration-overlay')!;
  private calNum = document.getElementById('cal-num')!;

  private webcamPip = document.getElementById('webcam-pip')!;
  private pipBody = document.getElementById('pip-body')!;
  private pipAltOverlay = document.getElementById('pip-alt-overlay')!;
  private pipAltTitle = document.getElementById('pip-alt-title')!;
  private btnQuickCal = document.getElementById('btn-quick-cal') as HTMLButtonElement;
  private trackingDot = document.getElementById('tracking-dot')!;
  private trackingLabel = document.getElementById('tracking-label')!;
  private pipCollapsed = false;

  public readonly pipCanvas = document.getElementById('pip-canvas') as HTMLCanvasElement;

  constructor(callbacks: HudCallbacks) {
    // Lobby actions
    document.getElementById('btn-start-tour')?.addEventListener('click', () => callbacks.onStartTour());
    document.getElementById('btn-choose-stage')?.addEventListener('click', () => callbacks.onOpenTourSelect());
    document.getElementById('btn-start-match')?.addEventListener('click', () => callbacks.onModeChange('match'));
    document.getElementById('btn-start-arcade')?.addEventListener('click', () => callbacks.onModeChange('arcade'));
    document.getElementById('btn-start-practice')?.addEventListener('click', () => callbacks.onModeChange('practice'));
    document.getElementById('btn-open-armory')?.addEventListener('click', () => callbacks.onOpenArmory());
    document.getElementById('btn-lobby-coins')?.addEventListener('click', () => callbacks.onOpenArmory());
    document.getElementById('btn-open-profile')?.addEventListener('click', () => callbacks.onOpenProfile());
    document.getElementById('btn-open-guide')?.addEventListener('click', () => callbacks.onOpenGuide());
    document.getElementById('btn-lobby-settings')?.addEventListener('click', () => callbacks.onOpenSettings());
    this.btnLobbyControl.addEventListener('click', () => callbacks.onToggleControl());

    // In-game HUD actions
    document.getElementById('btn-back-lobby')?.addEventListener('click', () => callbacks.onOpenLobby());
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as GameModeId;
        if (mode === 'tour') callbacks.onStartTour();
        else callbacks.onModeChange(mode);
      });
    }

    this.btnToggleControl.addEventListener('click', () => callbacks.onToggleControl());
    this.btnToggleView.addEventListener('click', () => callbacks.onToggleCameraView());
    document.getElementById('btn-open-settings')?.addEventListener('click', () => callbacks.onOpenSettings());
    document.getElementById('btn-pause')?.addEventListener('click', () => callbacks.onPause());
    document.getElementById('btn-restart')?.addEventListener('click', () => callbacks.onRestart());
    this.btnServePrompt.addEventListener('click', () => callbacks.onServeClick());
    this.btnQuickCal.addEventListener('click', () => callbacks.onCalibrate());

    this.quickAiDiff.addEventListener('change', () => {
      callbacks.onAiDifficultyChange(this.quickAiDiff.value as AIDifficulty);
    });

    document.getElementById('btn-practice-fire')?.addEventListener('click', () => callbacks.onPracticeFireNow());
    this.btnPracticePause.addEventListener('click', () => {
      const isPaused = this.btnPracticePause.dataset.paused === 'true';
      callbacks.onPracticeConfigChange({ paused: !isPaused });
    });

    for (const btn of this.presetBtns) {
      btn.addEventListener('click', () => {
        callbacks.onPracticePreset(btn.dataset.preset as SpinPreset);
      });
    }

    this.rangePSpeed.addEventListener('input', () => {
      const val = Number(this.rangePSpeed.value);
      this.lblPSpeed.textContent = `${val} km/h`;
      callbacks.onPracticeConfigChange({ speedKmh: val });
    });
    this.rangePSpin.addEventListener('input', () => {
      const val = Number(this.rangePSpin.value);
      this.lblPSpin.textContent = `${val} rev/s`;
      callbacks.onPracticeConfigChange({ spinRevPerSec: val });
    });
    this.rangePInterval.addEventListener('input', () => {
      const val = Number(this.rangePInterval.value);
      this.lblPInterval.textContent = `${val.toFixed(1)} s`;
      callbacks.onPracticeConfigChange({ intervalSec: val });
    });
    this.selectPPlacement.addEventListener('change', () => {
      callbacks.onPracticeConfigChange({ placement: this.selectPPlacement.value as PlacementMode });
    });

    const collapseBtn = document.getElementById('btn-pip-collapse') as HTMLButtonElement;
    collapseBtn.addEventListener('click', () => {
      this.pipCollapsed = !this.pipCollapsed;
      this.pipBody.classList.toggle('hidden', this.pipCollapsed);
      collapseBtn.textContent = this.pipCollapsed ? '+' : '−';
    });
  }

  syncSettings(settings: GameSettings): void {
    const meta = CONTROL_BADGES[settings.controlMode] ?? CONTROL_BADGES.mouse;
    const viewPreset = CAMERA_VIEW_PRESETS[settings.cameraView] ?? CAMERA_VIEW_PRESETS.standard;
    this.btnToggleControl.textContent = meta.chip;
    this.btnToggleView.textContent = `🎥 ${viewPreset.label}`;
    this.btnLobbyControl.textContent = `操控：${meta.full}（点击切换）`;
    this.controlTip.textContent = meta.tip;
    this.quickAiDiff.value = settings.aiDifficulty;

    this.miniRadar.classList.toggle('hidden', !settings.showMiniRadar);
    this.webcamPip.classList.toggle('hidden', !settings.showWebcamPip);
    this.pipAltOverlay.classList.toggle('hidden', settings.controlMode === 'camera');
    this.pipAltTitle.textContent = meta.full;
    this.btnQuickCal.classList.toggle('hidden', settings.controlMode !== 'camera');
  }

  showCallout(event: CalloutEvent): void {
    if (this.calloutTimeout !== null) {
      window.clearTimeout(this.calloutTimeout);
    }
    this.calloutMain.textContent = event.text;
    this.calloutSub.textContent = event.subtext ?? '';
    this.calloutBox.className = `callout-box tone-${event.tone}`;
    void this.calloutBox.offsetWidth;
    this.calloutBox.classList.remove('hidden');

    this.calloutTimeout = window.setTimeout(() => {
      this.calloutBox.classList.add('hidden');
      this.calloutTimeout = null;
    }, event.durationMs ?? 1100);
  }

  update(snap: HudSnapshot): void {
    // Toggle Lobby vs In-game HUD cleanly
    this.lobbyOverlay.classList.toggle('hidden', !snap.inLobby);
    this.ingameHud.classList.toggle('hidden', snap.inLobby);

    // Sync Lobby profile badges
    this.lobbyLevel.textContent = `Lv.${snap.level}`;
    this.lobbyXpFill.style.width = `${Math.max(8, Math.round(snap.levelProgress * 100))}%`;
    this.lobbyCoins.textContent = String(snap.profile.coins);

    const curStage = getTournamentStage(snap.profile.unlockedTourStage);
    const clearedAll = snap.profile.completedTourStages.length >= TOURNAMENT_STAGES.length;
    this.lobbyTourProgress.textContent = clearedAll
      ? '🏆 全满贯通关'
      : `第 ${curStage.stage}/5 站 · ${curStage.rivalName}`;
    this.lobbyTourDesc.textContent = `${curStage.title}（${curStage.rivalTitle}·${curStage.rivalName}）：${curStage.description}`;
    this.lobbyArcadeBest.textContent = `最高 ${Math.max(snap.arcade.highScore, snap.profile.stats.arcadeHighScore)}`;

    if (snap.inLobby) return;

    // Active mode tab & panels
    for (const btn of this.modeButtons) {
      btn.classList.toggle('active', btn.dataset.mode === snap.mode);
    }
    const isMatchLike = snap.mode === 'match' || snap.mode === 'tour';
    this.boardMatch.classList.toggle('hidden', !isMatchLike);
    this.boardArcade.classList.toggle('hidden', snap.mode !== 'arcade');
    this.boardPractice.classList.toggle('hidden', snap.mode !== 'practice');
    this.practiceDrawer.classList.toggle('hidden', snap.mode !== 'practice');

    if (isMatchLike) {
      this.scorePlayer.textContent = String(snap.match.playerScore);
      this.scoreAi.textContent = String(snap.match.aiScore);
      this.labelOpponent.textContent = snap.match.rivalLabel;
      this.dotPlayerServe.classList.toggle('active', snap.match.server === 'player');
      this.dotAiServe.classList.toggle('active', snap.match.server === 'ai');

      this.quickAiDiff.classList.toggle('hidden', snap.mode === 'tour');
      this.tourStageChip.classList.toggle('hidden', snap.mode !== 'tour');
      if (snap.mode === 'tour' && snap.tourStage) {
        this.tourStageChip.textContent = `第${snap.tourStage.stage}站`;
      }

      this.matchTag.textContent = snap.match.isDeuce
        ? 'DEUCE'
        : snap.match.isMatchPoint
          ? 'MATCH PT'
          : snap.match.rallyHits > 3
            ? `${snap.match.rallyHits} 拍`
            : `${snap.match.targetPoints}分制`;
    }

    if (snap.mode === 'arcade') {
      this.arcadeTimer.textContent = snap.arcade.timeRemaining.toFixed(1);
      this.arcadeScore.textContent = String(snap.arcade.score);
      this.arcadeCombo.textContent =
        snap.arcade.multiplier >= 5 ? 'x5 🔥' : `x${snap.arcade.multiplier}`;
      this.arcadeHigh.textContent = String(snap.arcade.highScore);
    }

    if (snap.mode === 'practice') {
      const att = snap.practice.stats.recentAttempts;
      const pct = att.length > 0 ? Math.round((att.filter(Boolean).length / att.length) * 100) : null;
      this.practiceStreak.textContent = String(snap.practice.stats.streak);
      this.practiceAcc.textContent = pct !== null ? `${pct}%` : '--%';
      this.practiceAvg.textContent = `${snap.practice.stats.avgSpeedKmh}`;

      const cfg = snap.practice.config;
      this.btnPracticePause.dataset.paused = String(cfg.paused);
      this.btnPracticePause.textContent = cfg.paused ? '继续' : '暂停';
      for (const btn of this.presetBtns) {
        btn.classList.toggle('active', btn.dataset.preset === cfg.preset);
      }
      this.rangePSpeed.value = String(cfg.speedKmh);
      this.lblPSpeed.textContent = `${cfg.speedKmh} km/h`;
      this.rangePSpin.value = String(cfg.spinRevPerSec);
      this.lblPSpin.textContent = `${cfg.spinRevPerSec} rev/s`;
      this.rangePInterval.value = String(cfg.intervalSec);
      this.lblPInterval.textContent = `${cfg.intervalSec.toFixed(1)} s`;
      this.selectPPlacement.value = cfg.placement;
    }

    // Serve / Restart prompt
    let promptText: string | null = null;
    if (isMatchLike) {
      promptText = snap.match.servePrompt;
    } else if (snap.mode === 'arcade' && snap.arcade.gameOver) {
      promptText = `最终得分 ${snap.arcade.score} · 点击再来一局`;
    }
    this.servePromptWrap.classList.toggle('hidden', !promptText);
    if (promptText) this.btnServePrompt.textContent = promptText;

    // Telemetry & Fever Bar
    this.teleSpeed.textContent = String(snap.telemetry.speedKmh);
    this.teleSpin.textContent = String(snap.telemetry.spinRevPerSec);
    this.teleSpinPill.className = `spin-pill ${snap.telemetry.spinType}`;
    this.teleSpinPill.textContent =
      snap.telemetry.incomingSpinHint ?? SPIN_LABELS[snap.telemetry.spinType] ?? '● 平击';

    this.feverPct.textContent = snap.feverReady ? 'MAX!' : `${snap.feverEnergy}%`;
    this.feverLabel.textContent = snap.feverReady ? '🔥 必杀就绪' : '🔥 爆冲能量';
    this.feverFill.style.width = `${snap.feverEnergy}%`;
    this.feverFill.classList.toggle('ready', snap.feverReady);

    this.updateRadar(snap.recentLandings);

    this.trackingDot.className = `status-dot ${snap.tracking.state}`;
    this.trackingLabel.textContent = snap.tracking.label;

    const showCal = snap.calibrationCountdown !== null;
    this.calOverlay.classList.toggle('hidden', !showCal);
    if (showCal) {
      this.calNum.textContent = String(Math.max(1, snap.calibrationCountdown!));
    }
  }

  private updateRadar(landings: HudSnapshot['recentLandings']): void {
    const svgNS = 'http://www.w3.org/2000/svg';
    this.radarDots.innerHTML = '';
    const n = landings.length;
    for (let i = 0; i < n; i++) {
      const l = landings[i];
      const cx = 50 + (l.x / TABLE_HALF_WIDTH) * 42;
      const cy = 80 + (l.z / TABLE_HALF_LENGTH) * 72;
      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', String(Math.max(8, Math.min(92, cx))));
      dot.setAttribute('cy', String(Math.max(8, Math.min(152, cy))));
      dot.setAttribute('r', i === n - 1 ? '4.2' : '2.8');
      const opacity = (i + 1) / n;
      dot.setAttribute('fill', l.by === 'player' ? '#fb923c' : '#38bdf8');
      dot.setAttribute('fill-opacity', String(0.3 + opacity * 0.7));
      this.radarDots.appendChild(dot);
    }
  }
}
