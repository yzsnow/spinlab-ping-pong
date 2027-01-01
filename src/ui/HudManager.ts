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
  onOpenVersusSetup: () => void;
  onStartTutorial: (lessonIdx?: number) => void;
  onSkipTutorialCamera: () => void;
  onDismissWelcome: () => void;
  onSkipReplay: () => void;
  onOpenLobby: () => void;
  onOpenArmory: () => void;
  onOpenProfile: () => void;
  onOpenGuide: () => void;
  onToggleControl: () => void;
  onToggleCameraView: () => void;
  onOpenSettings: () => void;
  onQuitApp?: () => void;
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
    chip: '✋ 混合体感',
    full: '✋ 摄像头混合体感',
    tip: '掌心+指尖混合定位 · 上挑抛球 · 绿环击球触发完美发球 · V 切视角 · P/Esc 暂停',
  },
  mouse: {
    chip: '🖱️ 鼠标',
    full: '🖱️ 鼠标爽快操控',
    tip: '抛球后按 W上旋 S下旋 A/D侧旋 Q/E侧上·下（长按空格高抛）· V 切视角 · P/Esc 暂停',
  },
};

export class HudManager {
  private lobbyOverlay = document.getElementById('lobby-overlay')!;
  private lobbyModeDeck = document.getElementById('lobby-mode-deck')!;
  private slantCards = Array.from(document.querySelectorAll<HTMLElement>('.slant-card'));
  private activeCardIdx = 0;

  private lobbyLevel = document.getElementById('lobby-level')!;
  private lobbyXpFill = document.getElementById('lobby-xp-fill')!;
  private lobbyCoins = document.getElementById('lobby-coins')!;
  private lobbyTourProgress = document.getElementById('lobby-tour-progress')!;
  private lobbyTourDesc = document.getElementById('lobby-tour-desc')!;
  private lobbyArcadeBest = document.getElementById('lobby-arcade-best')!;
  private lobbyTutorialProgress = document.getElementById('lobby-tutorial-progress')!;
  private welcomeToast = document.getElementById('lobby-welcome-toast')!;
  private btnLobbyControl = document.getElementById('btn-lobby-control') as HTMLButtonElement;

  private ingameHud = document.getElementById('ingame-hud')!;
  private splitDivider = document.getElementById('split-divider')!;
  private splitBadgeLeft = document.getElementById('split-badge-left')!;
  private splitBadgeRight = document.getElementById('split-badge-right')!;
  private versusFeverP1 = document.getElementById('versus-fever-p1')!;
  private versusFeverP2 = document.getElementById('versus-fever-p2')!;
  private vP1Pct = document.getElementById('v-p1-pct')!;
  private vP1Fill = document.getElementById('v-p1-fill')!;
  private vP2Pct = document.getElementById('v-p2-pct')!;
  private vP2Fill = document.getElementById('v-p2-fill')!;

  private tutorialBanner = document.getElementById('tutorial-banner')!;
  private tutTitle = document.getElementById('tut-title')!;
  private tutHint = document.getElementById('tut-hint')!;
  private tutPills = document.getElementById('tut-lesson-pills')!;
  private tutProgFill = document.getElementById('tut-prog-fill')!;
  private tutProgText = document.getElementById('tut-prog-text')!;
  private btnTutSkipCam = document.getElementById('btn-tut-skip-cam') as HTMLButtonElement;
  private btnTutNext = document.getElementById('btn-tut-next') as HTMLButtonElement;
  private currentTutLesson = 0;

  private replayBanner = document.getElementById('replay-banner') as HTMLButtonElement;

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

  private hudBottomLeft = document.querySelector('.hud-bottom-left') as HTMLElement;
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
  private pipCameraActive = false;
  private currentControlMode: ControlMode = 'mouse';

  public readonly pipCanvas = document.getElementById('pip-canvas') as HTMLCanvasElement;

  constructor(callbacks: HudCallbacks) {
    // Apex/OW2 style slanted card hover, keyboard arrows, wheel & Enter launch
    this.slantCards.forEach((card, idx) => {
      card.addEventListener('pointerenter', () => this.setActiveCard(idx));
      card.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        if (this.activeCardIdx !== idx) {
          this.setActiveCard(idx);
        } else {
          this.launchCardMode(card.dataset.modeKey ?? 'tour', callbacks);
        }
      });
    });

    this.lobbyOverlay.addEventListener(
      'wheel',
      (e) => {
        if (this.lobbyOverlay.classList.contains('hidden')) return;
        if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 12) return;
        const dir = e.deltaY + e.deltaX > 0 ? 1 : -1;
        this.setActiveCard((this.activeCardIdx + dir + this.slantCards.length) % this.slantCards.length);
      },
      { passive: true },
    );

    window.addEventListener('keydown', (e) => {
      if (this.lobbyOverlay.classList.contains('hidden')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'ArrowRight') {
        this.setActiveCard((this.activeCardIdx + 1) % this.slantCards.length);
      } else if (e.code === 'ArrowLeft') {
        this.setActiveCard((this.activeCardIdx - 1 + this.slantCards.length) % this.slantCards.length);
      } else if (e.code === 'Enter') {
        const card = this.slantCards[this.activeCardIdx];
        if (card) this.launchCardMode(card.dataset.modeKey ?? 'tour', callbacks);
      }
    });

    // Lobby actions
    document.getElementById('btn-start-tour')?.addEventListener('click', () => callbacks.onStartTour());
    document.getElementById('btn-choose-stage')?.addEventListener('click', () => callbacks.onOpenTourSelect());
    document.getElementById('btn-start-match')?.addEventListener('click', () => callbacks.onModeChange('match'));
    document.getElementById('btn-start-versus')?.addEventListener('click', () => callbacks.onOpenVersusSetup());
    document.getElementById('btn-start-arcade')?.addEventListener('click', () => callbacks.onModeChange('arcade'));
    document.getElementById('btn-start-practice')?.addEventListener('click', () => callbacks.onModeChange('practice'));
    document.getElementById('btn-start-tutorial')?.addEventListener('click', () => callbacks.onStartTutorial());
    document.getElementById('btn-welcome-tutorial')?.addEventListener('click', () => {
      callbacks.onDismissWelcome();
      callbacks.onStartTutorial(0);
    });
    document.getElementById('btn-welcome-dismiss')?.addEventListener('click', () => callbacks.onDismissWelcome());

    document.getElementById('btn-open-armory')?.addEventListener('click', () => callbacks.onOpenArmory());
    document.getElementById('btn-lobby-coins')?.addEventListener('click', () => callbacks.onOpenArmory());
    document.getElementById('btn-open-profile')?.addEventListener('click', () => callbacks.onOpenProfile());
    document.getElementById('btn-open-guide')?.addEventListener('click', () => callbacks.onOpenGuide());
    document.getElementById('btn-lobby-settings')?.addEventListener('click', () => callbacks.onOpenSettings());
    document.getElementById('btn-lobby-quit')?.addEventListener('click', () => callbacks.onQuitApp?.());
    this.btnLobbyControl.addEventListener('click', () => callbacks.onToggleControl());

    // In-game HUD actions
    document.getElementById('btn-back-lobby')?.addEventListener('click', () => callbacks.onOpenLobby());
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as GameModeId;
        if (mode === 'tour') callbacks.onStartTour();
        else if (mode === 'versus') callbacks.onOpenVersusSetup();
        else if (mode === 'tutorial') callbacks.onStartTutorial();
        else callbacks.onModeChange(mode);
      });
    }

    this.replayBanner.addEventListener('click', () => callbacks.onSkipReplay());
    this.btnTutSkipCam.addEventListener('click', () => callbacks.onSkipTutorialCamera());
    this.btnTutNext.addEventListener('click', () => {
      if (this.currentTutLesson < 4) callbacks.onStartTutorial(this.currentTutLesson + 1);
      else callbacks.onOpenLobby();
    });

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

    // Build tutorial lesson pills 1..5
    for (let i = 0; i < 5; i++) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'tut-pill';
      pill.textContent = `L${i + 1}`;
      pill.dataset.lesson = String(i);
      pill.addEventListener('click', () => callbacks.onStartTutorial(i));
      this.tutPills.appendChild(pill);
    }
  }

  private setActiveCard(idx: number): void {
    this.activeCardIdx = idx;
    this.slantCards.forEach((c, i) => {
      c.classList.toggle('active-card', i === idx);
    });
    // Subtle horizontal parallax shift tied to selected card
    const offset = (2.5 - idx) * 6;
    this.lobbyModeDeck.style.transform = `translateX(${offset}px)`;
  }

  private launchCardMode(key: string, callbacks: HudCallbacks): void {
    if (key === 'tour') callbacks.onStartTour();
    else if (key === 'match') callbacks.onModeChange('match');
    else if (key === 'versus') callbacks.onOpenVersusSetup();
    else if (key === 'arcade') callbacks.onModeChange('arcade');
    else if (key === 'practice') callbacks.onModeChange('practice');
    else if (key === 'tutorial') callbacks.onStartTutorial();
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
    this.currentControlMode = settings.controlMode;
    this.pipCameraActive = settings.controlMode === 'camera';
    this.pipBody.classList.toggle('hidden', this.pipCollapsed || !this.pipCameraActive);
    this.webcamPip.classList.toggle('compact-mouse', !this.pipCameraActive);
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
    this.lobbyOverlay.classList.toggle('hidden', !snap.inLobby);
    this.ingameHud.classList.toggle('hidden', snap.inLobby);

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
    this.lobbyTutorialProgress.textContent = `${snap.profile.completedTutorials.length}/5 课`;
    this.welcomeToast.classList.toggle('hidden', snap.profile.tutorialPromptSeen);

    if (snap.inLobby) return;

    const isVersus = snap.mode === 'versus';
    const isTutorial = snap.mode === 'tutorial';
    const isMatchLike = snap.mode === 'match' || snap.mode === 'tour' || isVersus;

    this.replayBanner.classList.toggle('hidden', !snap.replayPlaying);

    // Split-screen 2P overlays
    this.splitDivider.classList.toggle('hidden', !isVersus);
    this.splitBadgeLeft.classList.toggle('hidden', !isVersus);
    this.splitBadgeRight.classList.toggle('hidden', !isVersus);
    this.versusFeverP1.classList.toggle('hidden', !isVersus);
    this.versusFeverP2.classList.toggle('hidden', !isVersus);
    this.hudBottomLeft.classList.toggle('hidden', isVersus);

    if (isVersus && snap.versus) {
      const leftMouse = snap.versus.leftSideControl === 'mouse';
      this.splitBadgeLeft.textContent = leftMouse ? 'P1 · 🖱️ 鼠标' : 'P2 · ✋ 体感';
      this.splitBadgeRight.textContent = leftMouse ? 'P2 · ✋ 体感' : 'P1 · 🖱️ 鼠标';
      this.vP1Pct.textContent = snap.versus.p1FeverReady ? 'MAX!' : `${snap.versus.p1FeverEnergy}%`;
      this.vP1Fill.style.width = `${snap.versus.p1FeverEnergy}%`;
      this.vP1Fill.classList.toggle('ready', snap.versus.p1FeverReady);
      this.vP2Pct.textContent = snap.versus.p2FeverReady ? 'MAX!' : `${snap.versus.p2FeverEnergy}%`;
      this.vP2Fill.style.width = `${snap.versus.p2FeverEnergy}%`;
      this.vP2Fill.classList.toggle('ready', snap.versus.p2FeverReady);
    }

    // Tutorial banner
    this.tutorialBanner.classList.toggle('hidden', !isTutorial || !snap.tutorial);
    if (isTutorial && snap.tutorial) {
      this.currentTutLesson = snap.tutorial.lessonIndex;
      this.tutTitle.textContent = `第 ${snap.tutorial.lessonIndex + 1} 课 · ${snap.tutorial.title}`;
      this.tutHint.textContent = snap.tutorial.hint;
      const pct = Math.min(100, Math.round((snap.tutorial.progress / Math.max(1, snap.tutorial.target)) * 100));
      this.tutProgFill.style.width = `${pct}%`;
      this.tutProgText.textContent = snap.tutorial.lessonCleared
        ? '✅ 已完成'
        : `${snap.tutorial.progress}/${snap.tutorial.target}`;
      this.btnTutSkipCam.classList.toggle(
        'hidden',
        !snap.tutorial.requiresCamera || snap.tutorial.lessonCleared,
      );
      this.btnTutNext.classList.toggle('hidden', !snap.tutorial.lessonCleared);
      this.btnTutNext.textContent = snap.tutorial.lessonIndex < 4 ? '下一课 ▶' : '返回大厅';

      const pillEls = Array.from(this.tutPills.querySelectorAll<HTMLButtonElement>('.tut-pill'));
      for (const el of pillEls) {
        const li = Number(el.dataset.lesson);
        el.classList.toggle('active', li === snap.tutorial.lessonIndex);
        el.classList.toggle('done', snap.tutorial.completedLessons.includes(li));
      }
    }

    // Active mode tab & panels
    for (const btn of this.modeButtons) {
      btn.classList.toggle('active', btn.dataset.mode === snap.mode);
    }
    this.boardMatch.classList.toggle('hidden', !isMatchLike);
    this.boardArcade.classList.toggle('hidden', snap.mode !== 'arcade');
    this.boardPractice.classList.toggle('hidden', snap.mode !== 'practice');
    this.practiceDrawer.classList.toggle('hidden', snap.mode !== 'practice');

    if (isMatchLike) {
      this.scorePlayer.textContent = String(snap.match.playerScore);
      this.scoreAi.textContent = String(snap.match.aiScore);
      this.labelOpponent.textContent = isVersus ? 'P2' : snap.match.rivalLabel;
      this.dotPlayerServe.classList.toggle('active', snap.match.server === 'player');
      this.dotAiServe.classList.toggle('active', snap.match.server === 'ai');

      this.quickAiDiff.classList.toggle('hidden', snap.mode !== 'match');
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
    if (snap.replayPlaying) {
      promptText = null;
    } else if (isMatchLike) {
      promptText = snap.match.servePrompt;
    } else if (isTutorial && snap.tutorial && (snap.tutorial.lessonIndex === 1 || snap.tutorial.lessonIndex === 2)) {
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

    const showCamPip = isVersus || this.currentControlMode === 'camera';
    if (showCamPip !== this.pipCameraActive) {
      this.pipCameraActive = showCamPip;
      this.pipBody.classList.toggle('hidden', this.pipCollapsed || !showCamPip);
      this.webcamPip.classList.toggle('compact-mouse', !showCamPip);
      this.pipAltOverlay.classList.toggle('hidden', showCamPip);
      this.btnQuickCal.classList.toggle('hidden', !showCamPip);
    }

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
