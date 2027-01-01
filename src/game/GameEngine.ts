import type {
  AchievementDef,
  BallState,
  CalloutEvent,
  CameraViewId,
  CollisionEvent,
  ControlMode,
  GameModeId,
  GameSettings,
  HudSnapshot,
  MatchResultSummary,
  PaddleSkinId,
  PracticeConfig,
  ShotTelemetry,
  SpinPreset,
  TableThemeId,
  TournamentStage,
  TrackingStatus,
  VersusConfig,
} from '../types';
import { DEFAULT_SETTINGS } from '../types';
import { classifySpin, createBallState, integrateBallRK4, vec3Clone, vec3Lerp } from '../physics/BallPhysics';
import { FIXED_DT } from '../physics/constants';
import { stepCollisions } from '../physics/Collision';
import { predictInterceptAtZ, predictTableLanding } from '../physics/TrajectoryPredictor';
import { HandTracker } from '../input/HandTracker';
import { PaddleController } from '../input/PaddleController';
import { AIOpponent } from './AIOpponent';
import { MatchMode } from './MatchMode';
import { ArcadeMode } from './ArcadeMode';
import { PracticeMode } from './PracticeMode';
import { ReplayManager } from './ReplayManager';
import { TUTORIAL_LESSONS, TutorialMode } from './TutorialMode';
import { CAMERA_VIEW_PRESETS, SceneManager } from '../render/SceneManager';
import { BallVisuals } from '../render/BallVisuals';
import { PaddleVisuals } from '../render/PaddleVisuals';
import { EffectsManager } from '../render/EffectsManager';
import { RefereeVisuals } from '../render/RefereeVisuals';
import { SoundEngine } from '../audio/SoundEngine';
import { RefereeVoice } from '../audio/RefereeVoice';
import { getPaddleSkin, getTableTheme, getTournamentStage } from '../progression/catalog';
import { PlayerProfileManager } from '../progression/PlayerProfile';

const SETTINGS_STORAGE_KEY = 'spinlab_pp_settings_v3';

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onCallout: (event: CalloutEvent) => void;
  onSettingsChange: (settings: GameSettings) => void;
  onResultSummary: (summary: MatchResultSummary) => void;
  onCloseResult?: () => void;
  onTogglePause?: () => void;
}

export class GameEngine {
  public settings: GameSettings;
  public mode: GameModeId = 'tour';
  public inLobby = true;
  public paused = false;
  public readonly profile = new PlayerProfileManager();

  private activeTourStage: TournamentStage | null = null;
  private versusConfig: VersusConfig = { targetPoints: 11, leftSideControl: 'mouse' };
  private feverEnergy = 0; // P1 0..100
  private p2FeverEnergy = 0; // P2 0..100 (versus mode)
  private sessionMaxSpeedKmh = 0;
  private sessionMaxSpinRev = 0;
  private pendingResultSummary: MatchResultSummary | null = null;

  private ball: BallState = createBallState();
  private sceneManager: SceneManager;
  private ballVisuals: BallVisuals;
  private playerPaddleVis: PaddleVisuals;
  private aiPaddleVis: PaddleVisuals;
  private refereeVis: RefereeVisuals;
  private effects: EffectsManager;
  private sound = new SoundEngine();
  private refereeVoice = new RefereeVoice();

  private handTracker: HandTracker;
  private paddleController = new PaddleController('player', 1.42);
  private p2PaddleController = new PaddleController('ai', -1.42);
  private aiOpponent = new AIOpponent();
  private matchMode: MatchMode;
  private arcadeMode: ArcadeMode;
  private practiceMode: PracticeMode;
  private replayManager = new ReplayManager();
  private tutorialMode = new TutorialMode();
  private tutorialFeedActive = false;
  private tutorialServeCounted = false;
  private tutorialCurrentServeLabel: string | null = null;
  private tutorialSpinIdx = 0;

  private callbacks: EngineCallbacks;
  private rafId: number | null = null;
  private lastFrameTimeMs = 0;
  private lastRenderMs = 0;
  private physicsAccumulator = 0;
  private hitStopTimer = 0;
  private trailSparkTimer = 0;
  private paddleCooldowns: Record<'player' | 'ai', number> = { player: 0, ai: 0 };
  private netCooldown = 0;
  private hudTimer = 0;
  private keydownHandler: (e: KeyboardEvent) => void;
  private cleanupFullscreenListener: (() => void) | null = null;

  // Auto quality tier monitoring
  private currentQualityTier: 'low' | 'medium' | 'high' = 'high';
  private perfFrames = 0;
  private perfAccumSec = 0;
  private perfLowStreak = 0;

  private telemetry: ShotTelemetry = {
    speedKmh: 0,
    spinRevPerSec: 0,
    spinType: 'flat',
  };
  private recentLandings: Array<{ x: number; z: number; by: 'player' | 'ai' | 'launcher' | null }> = [];
  private trackingStatus: TrackingStatus = { state: 'mouse', label: '鼠标爽快模式' };

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.callbacks = callbacks;
    this.settings = this.loadSettings();
    this.sound.setVolume(this.settings.masterVolume);
    this.sound.setMuted(this.settings.muted);
    this.sound.setCrowdEnabled(this.settings.crowdAudioEnabled);
    this.refereeVoice.setMuted(this.settings.muted);

    this.sceneManager = new SceneManager(container);
    this.sceneManager.setCameraView(this.settings.cameraView, true);
    this.applyGraphicsQuality(this.settings.graphicsQuality);

    this.ballVisuals = new BallVisuals(this.sceneManager.scene);
    this.playerPaddleVis = new PaddleVisuals(this.sceneManager.scene, true, this.settings.paddleOpacity);
    this.aiPaddleVis = new PaddleVisuals(this.sceneManager.scene, false, 1);
    this.refereeVis = new RefereeVisuals(this.sceneManager.scene);
    this.effects = new EffectsManager(this.sceneManager.scene);

    const profData = this.profile.getData();
    this.playerPaddleVis.applySkin(getPaddleSkin(profData.equippedPaddle));
    this.sceneManager.applyTableTheme(getTableTheme(profData.equippedTheme));

    this.handTracker = new HandTracker((status) => {
      if (this.settings.controlMode !== 'camera' && this.mode !== 'versus') return;
      this.trackingStatus = status;
      if (status.state === 'error' && this.mode !== 'versus' && this.mode !== 'tutorial') {
        this.settings.controlMode = 'mouse';
        this.trackingStatus = { state: 'mouse', label: '鼠标爽快模式' };
        this.saveSettings();
        this.callbacks.onSettingsChange({ ...this.settings });
        if (status.error) {
          this.callbacks.onCallout({
            text: '已切换鼠标模式',
            subtext: status.error,
            tone: 'warn',
            durationMs: 2200,
          });
        }
      }
    });

    this.paddleController.attachInputElement(this.sceneManager.renderer.domElement);

    // Fullscreen sync with Electron main process (F11 / settings toggle)
    if (window.spinlabDesktop?.onFullscreenChange) {
      this.cleanupFullscreenListener = window.spinlabDesktop.onFullscreenChange((isFull) => {
        if (this.settings.fullscreen !== isFull) {
          this.settings.fullscreen = isFull;
          this.saveSettings();
          this.callbacks.onSettingsChange({ ...this.settings });
        }
      });
    }

    this.matchMode = new MatchMode({
      onCallout: (ev) => {
        if (ev.text.includes('LET')) {
          this.refereeVoice.announceLet();
        }
        this.callbacks.onCallout(ev);
      },
      onPointResult: (winner, rallyHits) => {
        this.sound.playPointEvent(winner === 'player');
        this.refereeVis.signalPoint(winner);
        if (rallyHits >= 5 || this.replayManager.shouldTriggerReplay({
          isFeverPoint: false,
          maxSpeedKmh: this.telemetry.speedKmh,
          hadNetCord: false,
          hadEdge: false,
          rallyHits,
          isMatchPoint: false,
          isMatchOver: false,
        })) {
          this.sceneManager.triggerCrowdCheer();
        }
        if (winner === 'player' && rallyHits >= 8) {
          this.sound.playCrowdCheer(false);
        }

        const isMatchOver = this.matchMode.phase === 'MATCH_OVER';
        const isDeuce = this.matchMode.getIsDeuce();
        const isMatchPoint = this.matchMode.getIsMatchPoint();
        if (!isMatchOver && this.mode !== 'tutorial') {
          const srvScore =
            this.matchMode.server === 'player'
              ? this.matchMode.playerScore
              : this.matchMode.aiScore;
          const rcvScore =
            this.matchMode.server === 'player'
              ? this.matchMode.aiScore
              : this.matchMode.playerScore;
          this.refereeVoice.announceScore(srvScore, rcvScore, isDeuce, isMatchPoint);
        }

        if (this.mode !== 'versus' && this.mode !== 'tutorial') {
          const unlocked = this.profile.recordRallyLength(rallyHits);
          this.announceAchievements(unlocked);
        }

        // Trigger 0.4× slow-mo highlight replay on genuinely exciting points only!
        if (
          this.settings.replayEnabled &&
          this.mode !== 'tutorial' &&
          this.mode !== 'versus'
        ) {
          if (this.replayManager.maybeStartHighlightReplay(rallyHits, isMatchPoint, isMatchOver)) {
            this.ballVisuals.clearTrail();
            this.sceneManager.clearCameraShake();
          }
        } else {
          this.replayManager.resetPointMeta();
        }
      },
      onMatchOver: (winner, playerScore, aiScore, longestRally) => {
        const won = winner === 'player';
        this.refereeVis.setStanding(true);
        if (this.mode === 'versus') {
          this.sound.playCrowdCheer(true);
          this.refereeVoice.announceGame(won ? 'Player one' : 'Player two');
          this.exitPointerLockSafe();
          const summary: MatchResultSummary = {
            mode: 'match',
            won,
            headline: won ? '🏆 P1（鼠标方）获胜!' : '🏆 P2（体感方）获胜!',
            subtitle: `本地双人分屏 · ${this.versusConfig.targetPoints} 分制（不计入 XP / 金币）`,
            scoreText: `${playerScore} : ${aiScore}`,
            coinsEarned: 0,
            xpEarned: 0,
            maxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
            maxSpinRev: Math.round(this.sessionMaxSpinRev),
            highlightStatLabel: '最长对拉',
            highlightStatValue: `${longestRally} 拍`,
            newAchievements: [],
            nextTourStage: null,
          };
          this.callbacks.onResultSummary(summary);
          return;
        }

        if (this.mode === 'tutorial') return;

        if (won) this.sound.playCrowdCheer(true);
        this.refereeVoice.announceGame(won ? 'Player' : this.matchMode.rivalLabel);
        const stageNum = this.mode === 'tour' && this.activeTourStage ? this.activeTourStage.stage : null;
        const reward = this.profile.recordMatchComplete({
          won,
          playerScore,
          aiScore,
          longestRally,
          tourStage: stageNum,
        });
        this.announceAchievements(reward.newAchievements);

        const headline = won
          ? stageNum === 5
            ? '🏆 世界总冠军!'
            : stageNum !== null
              ? `🎉 通关 ${this.activeTourStage!.title}`
              : '🎉 比赛获胜!'
          : '惜败一局 · 再接再厉';
        const subtitle =
          this.mode === 'tour' && this.activeTourStage
            ? `对手：${this.activeTourStage.rivalTitle} · ${this.activeTourStage.rivalName}`
            : `难度：${this.describeAiDiff(this.settings.aiDifficulty)}`;

        const summary: MatchResultSummary = {
          mode: this.mode === 'tour' ? 'tour' : 'match',
          won,
          headline,
          subtitle,
          scoreText: `${playerScore} : ${aiScore}`,
          coinsEarned: reward.coinsEarned,
          xpEarned: reward.xpEarned,
          maxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
          maxSpinRev: Math.round(this.sessionMaxSpinRev),
          highlightStatLabel: '最长对拉',
          highlightStatValue: `${longestRally} 拍`,
          newAchievements: reward.newAchievements,
          nextTourStage: reward.nextTourStage,
        };

        if (this.replayManager.isPlaying()) {
          this.pendingResultSummary = summary;
        } else {
          this.callbacks.onResultSummary(summary);
        }
      },
    });

    this.arcadeMode = new ArcadeMode({
      onCallout: (ev) => this.callbacks.onCallout(ev),
      onTargetHit: (target, bullseye, combo) => {
        this.addFeverEnergy(bullseye ? 18 : 12);
        this.sound.playTargetHit(bullseye, combo);
        this.effects.spawnImpactBurst(target.pos, target.color, bullseye ? 24 : 16, 4.2);
        this.sceneManager.addCameraShake(bullseye ? 0.032 : 0.018);
        this.hitStopTimer = bullseye ? 0.024 : 0.014;
      },
      onGameOver: (score, targetsHit, maxCombo, maxSpeedKmh) => {
        if (score >= 800) this.sound.playCrowdCheer(true);
        const reward = this.profile.recordArcadeComplete({
          score,
          targetsHit,
          maxCombo,
          maxSpeedKmh,
        });
        this.announceAchievements(reward.newAchievements);

        this.callbacks.onResultSummary({
          mode: 'arcade',
          won: score > 0,
          headline: score >= 1500 ? '🔥 神射手评级 S!' : '🎯 靶心挑战结束',
          subtitle: `累计击碎 ${targetsHit} 个靶心`,
          scoreText: `${score} 分`,
          coinsEarned: reward.coinsEarned,
          xpEarned: reward.xpEarned,
          maxSpeedKmh: Math.round(Math.max(maxSpeedKmh, this.sessionMaxSpeedKmh)),
          maxSpinRev: Math.round(this.sessionMaxSpinRev),
          highlightStatLabel: '最高连击',
          highlightStatValue: `${maxCombo} 连击`,
          newAchievements: reward.newAchievements,
          nextTourStage: null,
        });
      },
    });

    this.practiceMode = new PracticeMode({
      onCallout: (ev) => this.callbacks.onCallout(ev),
    });

    const unlockOnce = () => {
      this.sound.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('keydown', unlockOnce);

    // Desktop shortcuts: V camera view, P / Esc pause, Space skips replay
    this.keydownHandler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.code === 'KeyV' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        this.cycleCameraView();
      } else if ((e.code === 'KeyP' || e.code === 'Escape') && !this.inLobby) {
        e.preventDefault();
        this.callbacks.onTogglePause?.();
      } else if (e.code === 'Space' && this.replayManager.isPlaying()) {
        e.preventDefault();
        this.skipReplay();
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  private describeAiDiff(diff: GameSettings['aiDifficulty']): string {
    return diff === 'rookie' ? '新手' : diff === 'club' ? '进阶' : diff === 'pro' ? '专业' : '大满贯';
  }

  private applyGraphicsQuality(setting: GameSettings['graphicsQuality']): void {
    this.currentQualityTier = setting === 'auto' ? 'high' : setting;
    this.perfFrames = 0;
    this.perfAccumSec = 0;
    this.perfLowStreak = 0;
    this.sceneManager.applyQualityTier(this.currentQualityTier);
  }

  private applyFullscreen(enabled: boolean): void {
    if (window.spinlabDesktop?.setFullscreen) {
      void window.spinlabDesktop.setFullscreen(enabled);
      return;
    }
    try {
      if (enabled && !document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.();
      } else if (!enabled && document.fullscreenElement) {
        void document.exitFullscreen?.();
      }
    } catch {
      // Ignore browser fullscreen refusal
    }
  }

  private exitPointerLockSafe(): void {
    try {
      if (document.pointerLockElement) {
        document.exitPointerLock?.();
      }
    } catch {
      // Ignore
    }
  }

  private requestPointerLockSafe(): void {
    try {
      this.sceneManager.renderer.domElement.requestPointerLock?.();
    } catch {
      // Ignore if host declines pointer lock
    }
  }

  attachPipCanvas(canvas: HTMLCanvasElement | null): void {
    this.handTracker.attachPipCanvas(canvas);
  }

  async start(): Promise<void> {
    if (window.spinlabDesktop) {
      this.applyFullscreen(this.settings.fullscreen);
    } else {
      this.settings.fullscreen = Boolean(document.fullscreenElement);
      this.callbacks.onSettingsChange({ ...this.settings });
    }
    this.sceneManager.setArenaScoreboardVisible(!this.inLobby);
    await this.activateControlHardware(this.settings.controlMode);
    this.activeTourStage = getTournamentStage(this.profile.getData().unlockedTourStage);

    this.lastFrameTimeMs = performance.now();
    this.lastRenderMs = this.lastFrameTimeMs;
    const loop = (nowMs: number) => {
      this.rafId = requestAnimationFrame(loop);

      // Optional FPS cap limiter (30 / 60 / 120)
      if (this.settings.fpsLimit > 0) {
        const minInterval = 1000 / this.settings.fpsLimit - 0.5;
        if (nowMs - this.lastRenderMs < minInterval) return;
      }
      this.lastRenderMs = nowMs;

      const rawDt = (nowMs - this.lastFrameTimeMs) / 1000;
      this.lastFrameTimeMs = nowMs;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));
      this.frame(nowMs / 1000, dt);
    };
    this.rafId = requestAnimationFrame(loop);
    this.emitHud();
  }

  private async activateControlHardware(mode: ControlMode): Promise<void> {
    if (mode === 'camera') {
      await this.handTracker.start();
    } else if (this.mode !== 'versus' && !(this.mode === 'tutorial' && this.tutorialMode.lessonIndex === 4)) {
      this.handTracker.stop();
      this.trackingStatus = { state: 'mouse', label: '鼠标爽快模式' };
    }
  }

  dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('keydown', this.keydownHandler);
    this.cleanupFullscreenListener?.();
    this.exitPointerLockSafe();
    this.handTracker.stop();
    this.paddleController.detachInputElement();
    this.sceneManager.dispose();
  }

  openLobby(): void {
    this.inLobby = true;
    this.paused = false;
    this.replayManager.skip();
    this.pendingResultSummary = null;
    this.sceneManager.setReplayCamera(false);
    this.exitPointerLockSafe();
    this.ball.active = false;
    this.sceneManager.setArenaScoreboardVisible(false);
    this.sceneManager.applyTableTheme(getTableTheme(this.profile.getData().equippedTheme));
    void this.activateControlHardware(this.settings.controlMode);
    this.emitHud();
  }

  setPaused(paused: boolean): void {
    if (this.inLobby) return;
    this.paused = paused;
    if (paused) {
      this.exitPointerLockSafe();
    } else if (this.mode === 'versus') {
      this.requestPointerLockSafe();
    }
    this.emitHud();
  }

  private finishReplay(): void {
    this.replayManager.skip();
    this.sceneManager.setReplayCamera(false);
    this.sceneManager.clearCameraShake();
    this.ballVisuals.clearTrail();
    if (this.pendingResultSummary) {
      const s = this.pendingResultSummary;
      this.pendingResultSummary = null;
      this.callbacks.onResultSummary(s);
    }
    this.emitHud();
  }

  skipReplay(): void {
    if (!this.replayManager.isPlaying() && !this.sceneManager.isReplayCameraActive()) return;
    this.finishReplay();
  }

  startTourStage(stageNumber?: number): void {
    const unlockedMax = this.profile.getData().unlockedTourStage;
    const targetNum = stageNumber && stageNumber <= unlockedMax ? stageNumber : unlockedMax;
    const stage = getTournamentStage(targetNum);
    this.activeTourStage = stage;
    this.inLobby = false;
    this.paused = false;
    this.setMode('tour');
  }

  startVersusMatch(cfg: VersusConfig): void {
    this.versusConfig = cfg;
    this.setMode('versus');
    void this.handTracker.start();
    this.requestPointerLockSafe();
  }

  startTutorial(lessonIdx?: number): void {
    const completed = this.profile.getData().completedTutorials;
    let targetIdx = lessonIdx;
    if (targetIdx === undefined) {
      const firstUnfinished = TUTORIAL_LESSONS.findIndex((l) => !completed.includes(l.index));
      targetIdx = firstUnfinished >= 0 ? firstUnfinished : 0;
    }
    this.tutorialMode.startLesson(targetIdx);
    this.tutorialServeCounted = false;
    this.tutorialCurrentServeLabel = null;
    this.tutorialSpinIdx = 0;
    this.setMode('tutorial');
    if (targetIdx === 4) {
      void this.handTracker.start();
    }
  }

  skipTutorialCamera(): void {
    if (this.mode !== 'tutorial') return;
    if (this.tutorialMode.completeLessonSkipCamera()) {
      const reward = this.profile.recordTutorialComplete(
        this.tutorialMode.lessonIndex,
        this.tutorialMode.getCurrentDef().rewardCoins,
      );
      this.callbacks.onCallout({
        text: `🎉 第 ${this.tutorialMode.lessonIndex + 1} 课完成!`,
        subtext: reward.firstClear ? `奖励 +${reward.coinsEarned} 🪙` : '已掌握此课程',
        tone: 'gold',
        durationMs: 1600,
      });
      this.emitHud();
    }
  }

  dismissWelcomeToast(): void {
    this.profile.markTutorialPromptSeen();
    this.emitHud();
  }

  setMode(mode: GameModeId): void {
    this.mode = mode;
    this.inLobby = false;
    this.paused = false;
    this.sceneManager.setArenaScoreboardVisible(true);
    this.feverEnergy = 0;
    this.p2FeverEnergy = 0;
    this.sessionMaxSpeedKmh = 0;
    this.sessionMaxSpinRev = 0;
    this.pendingResultSummary = null;
    this.replayManager.resetMatch();
    this.sceneManager.setReplayCamera(false);
    if (mode !== 'versus') this.exitPointerLockSafe();

    this.ballVisuals.clearTrail();
    this.ball = createBallState();
    this.recentLandings = [];
    this.aiOpponent.reset();
    this.p2PaddleController.resetFilters();
    this.paddleCooldowns = { player: 0, ai: 0 };
    this.netCooldown = 0;
    this.matchMode.setHumanP2(mode === 'versus');
    this.refereeVis.setVisible(mode === 'tour' || mode === 'match' || mode === 'versus');
    this.refereeVis.setStanding(false);

    const prof = this.profile.getData();
    this.playerPaddleVis.applySkin(getPaddleSkin(prof.equippedPaddle));

    if (mode === 'tour') {
      const stage = this.activeTourStage ?? getTournamentStage(prof.unlockedTourStage);
      this.activeTourStage = stage;
      this.sceneManager.applyTableTheme(getTableTheme(stage.tableTheme));
      this.aiPaddleVis.setRivalColor(stage.rivalPaddleColor);
      this.aiOpponent.setSpinStyle(stage.spinStyle);
      this.matchMode.configureMatch(stage.targetPoints, stage.rivalName);
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: stage.title,
        subtext: `${stage.rivalTitle} · ${stage.rivalName}（${stage.targetPoints}分制）`,
        tone: 'gold',
        durationMs: 1600,
      });
    } else if (mode === 'match') {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      this.aiPaddleVis.setRivalColor('#dc2626');
      this.aiOpponent.setSpinStyle('balanced');
      this.matchMode.configureMatch(11, 'AI');
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: '11 分制快战',
        subtext: '规范抛球先跳本方台 · W/S/A/D/Q/E 花式旋转发球！',
        tone: 'info',
        durationMs: 1300,
      });
    } else if (mode === 'versus') {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      this.aiPaddleVis.setRivalColor('#38bdf8');
      this.matchMode.configureMatch(this.versusConfig.targetPoints, 'P2');
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: '⚔️ 本地双人对战!',
        subtext: 'P1 鼠标 · P2 混合体感 · 先得 ' + this.versusConfig.targetPoints + ' 分胜',
        tone: 'gold',
        durationMs: 1500,
      });
    } else if (mode === 'arcade') {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      this.arcadeMode.reset();
      this.callbacks.onCallout({
        text: '街机靶心挑战',
        subtext: '60 秒击碎发光靶心!',
        tone: 'gold',
        durationMs: 1200,
      });
    } else if (mode === 'tutorial') {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      const def = this.tutorialMode.getCurrentDef();
      this.tutorialFeedActive = def.index === 0 || def.index === 3 || def.index === 4;
      this.practiceMode.resetStats();
      this.practiceMode.config = {
        preset: def.index === 3 ? 'backspin' : 'flat',
        speedKmh: def.index === 3 ? 36 : 32,
        spinRevPerSec: def.index === 3 ? 30 : 0,
        intervalSec: 2.2,
        placement: def.index === 0 ? 'alternating' : 'center',
        paused: !this.tutorialFeedActive,
      };
      this.matchMode.configureMatch(99, '靶台');
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: `🎓 第 ${def.index + 1} 课 · ${def.title}`,
        subtext: def.objective,
        tone: 'info',
        durationMs: 1600,
      });
    } else {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      this.practiceMode.resetStats();
      this.callbacks.onCallout({
        text: '发球机自由训练',
        subtext: '自由调节旋转、球速与落点',
        tone: 'info',
        durationMs: 1200,
      });
    }
    this.emitHud();
  }

  restartCurrentMode(): void {
    if (this.mode === 'versus') {
      this.startVersusMatch(this.versusConfig);
    } else if (this.mode === 'tutorial') {
      this.startTutorial(this.tutorialMode.lessonIndex);
    } else {
      this.setMode(this.mode);
    }
  }

  buyOrEquipPaddle(id: PaddleSkinId): { ok: boolean; reason?: string } {
    const res = this.profile.buyOrEquipPaddle(id);
    if (res.ok) {
      this.playerPaddleVis.applySkin(getPaddleSkin(id));
      this.announceAchievements(res.newAchievements);
      this.emitHud();
    }
    return res;
  }

  buyOrEquipTheme(id: TableThemeId): { ok: boolean; reason?: string } {
    const res = this.profile.buyOrEquipTheme(id);
    if (res.ok) {
      if (this.inLobby || this.mode !== 'tour') {
        this.sceneManager.applyTableTheme(getTableTheme(id));
      }
      this.announceAchievements(res.newAchievements);
      this.emitHud();
    }
    return res;
  }

  private announceAchievements(list: AchievementDef[]): void {
    if (list.length === 0) return;
    this.sound.playAchievementUnlock();
    const first = list[0];
    this.callbacks.onCallout({
      text: `${first.icon} 解锁成就：${first.name}`,
      subtext: `+${first.rewardCoins} 🪙 · ${first.description}`,
      tone: 'gold',
      durationMs: 2200,
    });
  }

  async updateSettings(patch: Partial<GameSettings>): Promise<void> {
    const prevControl = this.settings.controlMode;
    this.settings = { ...this.settings, ...patch };
    this.saveSettings();

    this.sound.setVolume(this.settings.masterVolume);
    this.sound.setMuted(this.settings.muted);
    this.sound.setCrowdEnabled(this.settings.crowdAudioEnabled);
    this.refereeVoice.setMuted(this.settings.muted);
    this.playerPaddleVis.setOpacity(this.settings.paddleOpacity);

    if (patch.cameraView) {
      this.sceneManager.setCameraView(patch.cameraView, false);
    }
    if (patch.fullscreen !== undefined) {
      this.applyFullscreen(patch.fullscreen);
    }
    if (patch.graphicsQuality !== undefined) {
      this.applyGraphicsQuality(patch.graphicsQuality);
    }
    if (patch.controlMode && patch.controlMode !== prevControl) {
      this.paddleController.resetFilters();
      await this.activateControlHardware(patch.controlMode);
    }

    this.callbacks.onSettingsChange({ ...this.settings });
    this.emitHud();
  }

  cycleControlMode(): void {
    const next: ControlMode = this.settings.controlMode === 'mouse' ? 'camera' : 'mouse';
    void this.updateSettings({ controlMode: next });
  }

  cycleCameraView(): void {
    const order: CameraViewId[] = ['standard', 'low', 'high', 'broadcast'];
    const idx = order.indexOf(this.settings.cameraView);
    const next = order[(idx + 1) % order.length];
    void this.updateSettings({ cameraView: next });
    const preset = CAMERA_VIEW_PRESETS[next];
    this.callbacks.onCallout({
      text: `🎥 视角：${preset.label}`,
      subtext: '随时按 V 键或点击顶部视角按钮切换',
      tone: 'info',
      durationMs: 950,
    });
  }

  startCalibration(): void {
    if (this.settings.controlMode !== 'camera' && this.mode !== 'versus' && this.mode !== 'tutorial') {
      this.callbacks.onCallout({
        text: '鼠标模式无需校准',
        subtext: '切换到「摄像头混合体感」后可进行居中校准',
        tone: 'info',
        durationMs: 1400,
      });
      return;
    }
    const targetCtrl = this.mode === 'versus' ? this.p2PaddleController : this.paddleController;
    targetCtrl.calibration.start(performance.now() / 1000, 1.5);
    this.callbacks.onCallout({
      text: '开始体感校准',
      subtext: '请自然将手掌对准画面中央',
      tone: 'info',
      durationMs: 1500,
    });
  }

  private getEffectiveRealisticSpin(): boolean {
    if (this.mode === 'tutorial' && this.tutorialMode.lessonIndex === 3) {
      return true;
    }
    return this.settings.realisticSpin;
  }

  triggerManualServe(): void {
    this.sound.unlock();
    if (this.replayManager.isPlaying()) {
      this.skipReplay();
      return;
    }
    const pad =
      this.mode === 'versus' && this.matchMode.server === 'ai'
        ? this.p2PaddleController.getState()
        : this.paddleController.getState();
    const spinKey = this.paddleController.getActiveServeSpinKey();
    const isServeMode =
      this.mode === 'match' ||
      this.mode === 'tour' ||
      this.mode === 'versus' ||
      (this.mode === 'tutorial' && !this.tutorialFeedActive);

    if (isServeMode) {
      if (this.matchMode.phase === 'MATCH_OVER') {
        this.callbacks.onCloseResult?.();
        this.restartCurrentMode();
      } else if (
        this.matchMode.phase === 'SERVE_READY' &&
        (this.matchMode.server === 'player' || this.mode === 'versus')
      ) {
        if (this.matchMode.triggerPlayerToss(this.ball, pad.pos.x, pad.pos.z)) {
          this.ballVisuals.clearTrail();
          this.handleServeTossVisuals(false);
        }
      } else if (this.matchMode.isTossStrikeWindowOpen()) {
        const res = this.matchMode.strikeTossedBallNow(
          this.ball,
          pad.vel.x,
          pad.vel.y,
          this.settings.assistLevel,
          spinKey,
          this.mode === 'versus' && this.matchMode.server === 'ai'
            ? 'camera'
            : this.settings.controlMode,
          this.getEffectiveRealisticSpin(),
        );
        if (res.served) {
          this.tutorialServeCounted = false;
          this.tutorialCurrentServeLabel = res.serveSpinLabel;
          this.handleServeLaunchedVisuals(
            res.impactSpeed,
            res.tangentialSpeed,
            res.perfect,
            res.serveSpinLabel,
          );
        }
      }
    } else if (this.mode === 'practice' || this.mode === 'tutorial') {
      this.practiceMode.fireNow(this.ball, this.getEffectiveRealisticSpin());
    }
  }

  private handleServeTossVisuals(highToss = false): void {
    this.sound.playBallToss();
    this.effects.spawnImpactBurst(
      this.ball.pos,
      highToss ? '#fbbf24' : '#38bdf8',
      highToss ? 12 : 8,
      highToss ? 2.2 : 1.6,
    );
    if (highToss) {
      this.callbacks.onCallout({
        text: '☁️ 高抛发球!',
        subtext: '旋转增强 1.3× · 绿环瞬间击球',
        tone: 'info',
        durationMs: 750,
      });
    }
    this.emitHud();
  }

  private addFeverEnergy(amount: number, target: 'player' | 'ai' = 'player'): void {
    if (!this.settings.feverEnabled) return;
    if (target === 'ai') {
      const was = this.p2FeverEnergy >= 100;
      this.p2FeverEnergy = Math.max(0, Math.min(100, this.p2FeverEnergy + amount));
      if (!was && this.p2FeverEnergy >= 100) {
        this.callbacks.onCallout({
          text: '🔥 P2 烈焰爆冲就绪!',
          tone: 'gold',
          durationMs: 1000,
        });
      }
      return;
    }
    const wasReady = this.feverEnergy >= 100;
    this.feverEnergy = Math.max(0, Math.min(100, this.feverEnergy + amount));
    if (!wasReady && this.feverEnergy >= 100) {
      this.callbacks.onCallout({
        text: '🔥 烈焰爆冲就绪!',
        subtext: '下一拍回球将轰出金色火焰必杀球',
        tone: 'gold',
        durationMs: 1200,
      });
    }
  }

  private isFeverReady(target: 'player' | 'ai' = 'player'): boolean {
    if (!this.settings.feverEnabled) return false;
    return target === 'ai' ? this.p2FeverEnergy >= 100 : this.feverEnergy >= 100;
  }

  private handleServeLaunchedVisuals(
    impactSpeed: number,
    tangentialSpeed: number,
    isPerfect = false,
    serveSpinLabel: string | null = null,
  ): void {
    const isP2 = this.mode === 'versus' && this.matchMode.server === 'ai';
    // Prevent same-frame secondary paddle collision from hijacking the legal serve trajectory!
    this.paddleCooldowns[isP2 ? 'ai' : 'player'] = 0.18;
    if (isP2) this.aiPaddleVis.triggerImpactFlash();
    else this.playerPaddleVis.triggerImpactFlash();

    const kmh = Math.hypot(this.ball.vel.x, this.ball.vel.y, this.ball.vel.z) * 3.6;
    const { revPerSec, spinType } = classifySpin(this.ball.vel, this.ball.spin);
    this.telemetry = {
      speedKmh: Math.round(kmh),
      spinRevPerSec: Math.round(revPerSec),
      spinType,
    };

    if (isPerfect) {
      this.addFeverEnergy(18, isP2 ? 'ai' : 'player');
      this.sceneManager.addCameraShake(0.025);
      this.effects.spawnImpactBurst(this.ball.pos, '#38bdf8', 22, 3.8);
      this.sound.playTargetHit(true, 4);
      this.callbacks.onCallout({
        text: serveSpinLabel ? `⚡ 完美 · ${serveSpinLabel}` : '⚡ PERFECT SERVE!',
        subtext: `完美加速发球 · ${Math.round(kmh)} km/h`,
        tone: 'gold',
        durationMs: 1050,
      });
    } else {
      this.effects.spawnImpactBurst(this.ball.pos, '#fbbf24', 12, 2.6);
      this.sound.playPaddleHit(impactSpeed, tangentialSpeed);
      if (serveSpinLabel) {
        this.callbacks.onCallout({
          text: serveSpinLabel,
          subtext: `${Math.round(kmh)} km/h · ${Math.round(revPerSec)} rev/s`,
          tone: 'info',
          durationMs: 900,
        });
      }
    }
  }

  setPracticePreset(preset: SpinPreset): void {
    this.practiceMode.applyPreset(preset);
    this.emitHud();
  }

  updatePracticeConfig(patch: Partial<PracticeConfig>): void {
    this.practiceMode.config = { ...this.practiceMode.config, ...patch };
    this.emitHud();
  }

  private getEffectiveAiDifficulty(): GameSettings['aiDifficulty'] {
    if (this.mode === 'tour' && this.activeTourStage) {
      return this.activeTourStage.difficulty;
    }
    return this.settings.aiDifficulty;
  }

  private advanceTutorialProgress(): void {
    if (this.mode !== 'tutorial') return;
    if (this.tutorialMode.recordProgress(1)) {
      this.practiceMode.config.paused = true;
      const def = this.tutorialMode.getCurrentDef();
      const reward = this.profile.recordTutorialComplete(def.index, def.rewardCoins);
      this.sound.playAchievementUnlock();
      this.callbacks.onCallout({
        text: `🎉 第 ${def.index + 1} 课完成!`,
        subtext: reward.firstClear
          ? `已奖励 +${reward.coinsEarned} 🪙 · 点击「下一课」继续`
          : '再次练习完成，继续下一课吧！',
        tone: 'gold',
        durationMs: 1800,
      });
    }
    this.emitHud();
  }

  private frame(nowSec: number, dt: number): void {
    if (this.inLobby || this.paused) {
      const swayX = this.inLobby ? Math.sin(nowSec * 0.45) * 0.55 : this.ball.pos.x;
      this.sceneManager.updateCamera(dt, swayX);
      this.sceneManager.render();
      return;
    }

    // Auto graphics quality monitor (only active when set to 'auto')
    if (this.settings.graphicsQuality === 'auto') {
      this.perfFrames += 1;
      this.perfAccumSec += dt;
      if (this.perfAccumSec >= 2.0) {
        const avgFps = this.perfFrames / this.perfAccumSec;
        this.perfFrames = 0;
        this.perfAccumSec = 0;
        if (avgFps < 45) {
          this.perfLowStreak += 1;
          if (this.perfLowStreak >= 2 && this.currentQualityTier !== 'low') {
            this.perfLowStreak = 0;
            this.currentQualityTier = this.currentQualityTier === 'high' ? 'medium' : 'low';
            this.sceneManager.applyQualityTier(this.currentQualityTier);
            this.callbacks.onCallout({
              text: '画质自动优化',
              subtext: `检测到帧率偏低，已平滑切至${this.currentQualityTier === 'medium' ? '中' : '低'}画质`,
              tone: 'info',
              durationMs: 1600,
            });
          }
        } else {
          this.perfLowStreak = 0;
        }
      }
    }

    // Slow-motion highlight replay playback (0.4× speed)
    if (this.replayManager.isPlaying()) {
      const rf = this.replayManager.step(dt);
      if (!rf) {
        this.finishReplay();
        return;
      }
      const fakeBall: BallState = {
        ...this.ball,
        pos: rf.ballPos,
        vel: rf.ballVel,
        spin: rf.ballSpin,
        active: rf.ballActive,
        fadeOut: 1,
        isFeverShot: rf.isFever,
        isPerfectServe: rf.isPerfect,
      };
      this.ballVisuals.update(dt * 0.4, nowSec, fakeBall, null, false, false, false, null, false, false, false, false);
      this.playerPaddleVis.update(
        dt,
        { ...this.paddleController.getState(), pos: rf.p1Pos, normal: rf.p1Norm },
        true,
        nowSec,
      );
      this.aiPaddleVis.update(
        dt,
        { ...this.aiOpponent.getState(), pos: rf.p2Pos, normal: rf.p2Norm },
        true,
        nowSec,
      );
      this.sceneManager.setReplayCamera(true, rf.ballPos);
      this.sceneManager.updateCamera(dt, rf.ballPos.x);
      this.effects.update(dt * 0.4);
      this.sceneManager.render();
      this.hudTimer += dt;
      if (this.hudTimer >= 0.08) {
        this.hudTimer = 0;
        this.emitHud();
      }
      return;
    }

    if (this.sceneManager.isReplayCameraActive()) {
      this.sceneManager.setReplayCamera(false);
    }

    const isVersus = this.mode === 'versus';
    const isTutorial = this.mode === 'tutorial';
    const isTutorialServe = isTutorial && !this.tutorialFeedActive;
    const isMatchLike = this.mode === 'match' || this.mode === 'tour' || isVersus;
    const effectiveRealSpin = this.getEffectiveRealisticSpin();
    const useCamera =
      isVersus ||
      this.settings.controlMode === 'camera' ||
      (isTutorial && this.tutorialMode.lessonIndex === 4);

    // 1. Webcam hybrid tracker
    const handFrame = useCamera ? this.handTracker.processFrame(nowSec, this.settings.handedness) : null;

    // 1b. Pre-compute strike-plane intercept
    const incomingIntercept =
      this.ball.active && this.ball.vel.z > 0.35
        ? predictInterceptAtZ(
            this.ball.pos,
            this.ball.vel,
            this.ball.spin,
            1.42,
            1.4,
            1 / 120,
            effectiveRealSpin,
          )
        : null;

    const p2Intercept =
      isVersus && this.ball.active && this.ball.vel.z < -0.35
        ? predictInterceptAtZ(
            this.ball.pos,
            this.ball.vel,
            this.ball.spin,
            -1.42,
            1.4,
            1 / 120,
            effectiveRealSpin,
          )
        : null;

    // 2. Player 1 paddle (in versus mode, ALWAYS mouse with NO vertical magnet)
    const p1Mode: ControlMode = isVersus ? 'mouse' : this.settings.controlMode;
    const { paddle: playerPaddle, tossTriggered, highToss, calibrationCompleted } =
      this.paddleController.update(
        nowSec,
        dt,
        p1Mode,
        this.settings.handedness,
        this.settings.sensitivity,
        isVersus ? null : handFrame,
        {
          assistLevel: this.settings.assistLevel,
          verticalMagnet: this.settings.verticalMagnet,
          ball: this.ball,
          intercept: incomingIntercept,
          projectPointerToZ: isVersus
            ? undefined
            : (nx, ny, z) => this.sceneManager.screenToWorldOnPlaneZ(nx, ny, z),
        },
      );

    // 2b. Player 2 paddle (in versus mode, ALWAYS hybrid camera with inverted horizontal axis)
    const p2Update = isVersus
      ? this.p2PaddleController.update(
          nowSec,
          dt,
          'camera',
          this.settings.handedness,
          this.settings.sensitivity,
          handFrame,
          {
            assistLevel: this.settings.assistLevel,
            verticalMagnet: this.settings.verticalMagnet,
            ball: this.ball,
            intercept: p2Intercept,
            invertHorizontal: true,
            planeZ: -1.42,
            skipGlobalTriggers: true,
          },
        )
      : null;

    if (calibrationCompleted || p2Update?.calibrationCompleted) {
      if (isTutorial && this.tutorialMode.lessonIndex === 4) {
        this.tutorialMode.markCalibrated();
      }
      this.callbacks.onCallout({
        text: '体感校准完成!',
        subtext: '已记录舒适的手掌中心区域',
        tone: 'good',
        durationMs: 1300,
      });
    }

    const aiDiff = this.getEffectiveAiDifficulty();

    // 3. Mode timers, 2-step Toss -> Hit serve & AI update
    if ((isMatchLike || isTutorialServe) && !this.paddleController.calibration.isCalibrating()) {
      if (
        this.ball.active &&
        (this.matchMode.phase === 'MATCH_OVER' || this.matchMode.phase === 'POINT_END')
      ) {
        const nextFade = Math.max(0, (this.ball.fadeOut ?? 1) - dt * 2.8);
        this.ball.fadeOut = nextFade;
        if (nextFade <= 0.02) {
          this.ball.active = false;
          this.ballVisuals.clearTrail();
        }
      }

      if (isMatchLike && this.matchMode.phase === 'MATCH_OVER' && tossTriggered) {
        this.callbacks.onCloseResult?.();
        this.restartCurrentMode();
        return;
      }

      if (isTutorialServe) {
        this.matchMode.server = 'player';
        if (this.matchMode.phase === 'POINT_END') {
          this.matchMode.phase = 'SERVE_READY';
          this.ball.active = false;
        }
      }

      const activeServerPad =
        isVersus && this.matchMode.server === 'ai' && p2Update ? p2Update.paddle : playerPaddle;
      const { requestAIServe } = this.matchMode.tick(dt, this.ball, activeServerPad.pos.x);
      if (
        !isVersus &&
        !isTutorialServe &&
        requestAIServe &&
        this.aiOpponent.performServe(this.ball, aiDiff, effectiveRealSpin)
      ) {
        this.replayManager.resetPointMeta();
        this.ballVisuals.clearTrail();
        this.matchMode.markAIServeLaunched();
        this.aiPaddleVis.triggerImpactFlash();
        this.sound.playPaddleHit(6.5, 4);
      }

      const serverIsP2 = isVersus && this.matchMode.server === 'ai';
      const serverTossTriggered = serverIsP2
        ? Boolean(p2Update?.tossTriggered || tossTriggered)
        : tossTriggered;
      const spinKey = this.paddleController.getActiveServeSpinKey();

      if (
        this.matchMode.phase === 'SERVE_READY' &&
        (this.matchMode.server === 'player' || isVersus)
      ) {
        if (serverTossTriggered) {
          if (
            this.matchMode.triggerPlayerToss(
              this.ball,
              activeServerPad.pos.x,
              activeServerPad.pos.z,
              false,
              serverIsP2 ? Boolean(p2Update?.highToss) : highToss,
            )
          ) {
            this.replayManager.resetPointMeta();
            this.ballVisuals.clearTrail();
            this.handleServeTossVisuals(serverIsP2 ? Boolean(p2Update?.highToss) : highToss);
          }
        }
      } else if (
        this.matchMode.phase === 'SERVE_TOSS' &&
        (this.matchMode.server === 'player' || isVersus)
      ) {
        if (this.matchMode.isTossStrikeWindowOpen()) {
          const ctrlMode = serverIsP2 ? 'camera' : this.settings.controlMode;
          const hit = this.matchMode.tryHitTossedServe(
            this.ball,
            activeServerPad,
            this.settings.assistLevel,
            spinKey,
            ctrlMode,
            effectiveRealSpin,
          );
          if (hit.served) {
            this.tutorialServeCounted = false;
            this.tutorialCurrentServeLabel = hit.serveSpinLabel;
            this.handleServeLaunchedVisuals(
              hit.impactSpeed,
              hit.tangentialSpeed,
              hit.perfect,
              hit.serveSpinLabel,
            );
          } else if (serverTossTriggered) {
            const clickHit = this.matchMode.strikeTossedBallNow(
              this.ball,
              activeServerPad.vel.x,
              activeServerPad.vel.y,
              this.settings.assistLevel,
              spinKey,
              ctrlMode,
              effectiveRealSpin,
            );
            if (clickHit.served) {
              this.tutorialServeCounted = false;
              this.tutorialCurrentServeLabel = clickHit.serveSpinLabel;
              this.handleServeLaunchedVisuals(
                clickHit.impactSpeed,
                clickHit.tangentialSpeed,
                clickHit.perfect,
                clickHit.serveSpinLabel,
              );
            }
          }
        }
      }

      if (!isVersus && !isTutorialServe) {
        this.aiOpponent.update(
          dt,
          this.ball,
          aiDiff,
          this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT',
          effectiveRealSpin,
        );
      }
    } else if (this.mode === 'arcade') {
      this.arcadeMode.tick(dt, this.ball, effectiveRealSpin);
    } else if (this.mode === 'practice') {
      this.practiceMode.tick(dt, this.ball, effectiveRealSpin);
      if (this.practiceMode.stats.streak >= 10) {
        const unlocked = this.profile.recordPracticeStreak(this.practiceMode.stats.streak);
        this.announceAchievements(unlocked);
      }
    } else if (isTutorial && this.tutorialFeedActive) {
      if (this.tutorialMode.lessonIndex === 3 && !this.ball.active) {
        const presets: SpinPreset[] = ['backspin', 'leftspin', 'rightspin', 'topspin'];
        this.practiceMode.applyPreset(presets[this.tutorialSpinIdx % presets.length]);
      }
      this.practiceMode.tick(dt, this.ball, effectiveRealSpin);
    }

    // 4. Fixed physics loop
    const farPaddle = isVersus && p2Update ? p2Update.paddle : this.aiOpponent.getState();
    const useTwoPaddles = isMatchLike && !isTutorialServe;

    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
    } else {
      this.physicsAccumulator += dt;
      const paddles = useTwoPaddles ? [playerPaddle, farPaddle] : [playerPaddle];

      const maxStepsPerFrame = 28;
      const totalSteps = Math.min(maxStepsPerFrame, Math.floor(this.physicsAccumulator / FIXED_DT));

      const saved = paddles.map((p) => ({
        paddle: p,
        prevPos: vec3Clone(p.prevPos),
        pos: vec3Clone(p.pos),
        prevNormal: vec3Clone(p.prevNormal),
        normal: vec3Clone(p.normal),
      }));

      for (let stepIdx = 0; stepIdx < totalSteps; stepIdx++) {
        this.physicsAccumulator -= FIXED_DT;
        if (!this.ball.active || this.ball.resting) continue;

        const t0 = stepIdx / totalSteps;
        const t1 = (stepIdx + 1) / totalSteps;
        for (const s of saved) {
          s.paddle.prevPos = vec3Lerp(s.prevPos, s.pos, t0);
          s.paddle.pos = vec3Lerp(s.prevPos, s.pos, t1);
          s.paddle.prevNormal = vec3Lerp(s.prevNormal, s.normal, t0);
          s.paddle.normal = vec3Lerp(s.prevNormal, s.normal, t1);
        }

        const prevPos = vec3Clone(this.ball.pos);
        integrateBallRK4(this.ball.pos, this.ball.vel, this.ball.spin, FIXED_DT, effectiveRealSpin);

        const isDeadPhase =
          isMatchLike &&
          (this.matchMode.phase === 'POINT_END' || this.matchMode.phase === 'MATCH_OVER');
        const colRes = stepCollisions({
          ball: this.ball,
          prevBallPos: prevPos,
          paddles,
          paddleCooldowns: this.paddleCooldowns,
          netCooldown: this.netCooldown,
          assistLevel: this.settings.assistLevel,
          targets: this.mode === 'arcade' ? this.arcadeMode.targets : undefined,
          feverReady: this.isFeverReady('player'),
          isP2Human: isVersus,
          p2FeverReady: isVersus && this.isFeverReady('ai'),
          ignorePlayerPaddle:
            isDeadPhase ||
            ((isMatchLike || isTutorialServe) &&
              (this.matchMode.phase === 'SERVE_TOSS' || this.matchMode.phase === 'SERVE_READY')),
          ignoreAIPaddle: isDeadPhase
            ? true
            : isVersus
              ? this.matchMode.phase === 'SERVE_TOSS' || this.matchMode.phase === 'SERVE_READY'
              : this.ball.bouncesOnAI < 1 || this.ball.lastHitBy === 'ai',
          realisticSpin: effectiveRealSpin,
          isDeadBall: isDeadPhase,
          subDt: FIXED_DT,
        });
        this.netCooldown = colRes.netCooldown;

        for (const ev of colRes.events) {
          this.handleCollisionVisualsAndAudio(ev, aiDiff, isMatchLike, isVersus);
          if (isMatchLike) {
            this.matchMode.handleCollisionEvent(ev, this.ball);
          } else if (isTutorialServe) {
            if (
              (ev.type === 'table' || ev.type === 'table_edge') &&
              ev.point.z < 0 &&
              this.ball.bouncesOnPlayer >= 1 &&
              !this.tutorialServeCounted
            ) {
              const li = this.tutorialMode.lessonIndex;
              if (li === 1 || (li === 2 && Boolean(this.tutorialCurrentServeLabel))) {
                this.tutorialServeCounted = true;
                this.advanceTutorialProgress();
              } else if (li === 2) {
                this.callbacks.onCallout({
                  text: '请使用花式键位!',
                  subtext: '抛球后按住 W/S/A/D/Q/E 或长按空格高抛再击球',
                  tone: 'warn',
                  durationMs: 1100,
                });
              }
            }
            if (
              ev.type === 'floor' ||
              ((ev.type === 'table' || ev.type === 'table_edge') &&
                (ev.point.z < 0 || this.ball.bouncesOnPlayer >= 2 || (this.ball.hitNet && ev.point.z >= 0)))
            ) {
              this.ball.active = false;
              this.matchMode.phase = 'SERVE_READY';
              this.matchMode.server = 'player';
            }
          } else if (this.mode === 'arcade') {
            this.arcadeMode.handleCollisionEvent(ev, this.ball);
          } else if (this.mode === 'practice') {
            this.practiceMode.handleCollisionEvent(ev, this.ball);
          } else if (isTutorial && this.tutorialFeedActive) {
            if (ev.type === 'paddle' && ev.owner === 'player') {
              this.tutorialSpinIdx += 1;
              if (this.tutorialMode.lessonIndex === 0 || this.tutorialMode.lessonIndex === 3 || this.tutorialMode.lessonIndex === 4) {
                this.advanceTutorialProgress();
              }
            }
            this.practiceMode.handleCollisionEvent(ev, this.ball);
          }
        }
      }

      for (const s of saved) {
        s.paddle.prevPos = s.prevPos;
        s.paddle.pos = s.pos;
        s.paddle.prevNormal = s.prevNormal;
        s.paddle.normal = s.normal;
      }
    }

    // Record highlight replay frames
    if (isMatchLike && !isVersus && (this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT')) {
      this.replayManager.record(dt, this.ball, playerPaddle, farPaddle);
    }

    // 4b. Skill ball trail particles
    if (this.ball.active && (this.ball.isFeverShot || this.ball.isPerfectServe)) {
      this.trailSparkTimer += dt;
      const emitInterval = this.ball.isFeverShot ? 0.014 : 0.022;
      if (this.trailSparkTimer >= emitInterval) {
        this.trailSparkTimer = 0;
        if (this.ball.isFeverShot) {
          this.effects.spawnTrailSpark(this.ball.pos, '#ff7b00', '#fde047', 3);
        } else {
          this.effects.spawnTrailSpark(this.ball.pos, '#38bdf8', '#fef08a', 2);
        }
      }
    }

    // 5. Update 3D visuals, referee & LED scoreboard
    const landing =
      this.ball.active && this.ball.vel.z > 0.5
        ? predictTableLanding(this.ball.pos, this.ball.vel, this.ball.spin, 1.6, 1 / 120, effectiveRealSpin)
        : null;

    const isServeReady =
      (isMatchLike || isTutorialServe) &&
      this.matchMode.phase === 'SERVE_READY' &&
      (this.matchMode.server === 'player' || isVersus);
    const isServeToss =
      (isMatchLike || isTutorialServe) &&
      this.matchMode.phase === 'SERVE_TOSS' &&
      (this.matchMode.server === 'player' || isVersus);
    const tossStrikeReady = isServeToss && this.matchMode.isTossStrikeWindowOpen();
    const isPerfectToss = isServeToss && this.matchMode.isPerfectTossWindow();
    const inStrikeWindow =
      this.ball.active &&
      this.ball.vel.z > 0.3 &&
      this.ball.pos.z > 0.85 &&
      this.ball.pos.z < 1.65;

    const reticleAligned =
      incomingIntercept !== null &&
      Math.hypot(
        playerPaddle.pos.x - incomingIntercept.pos.x,
        playerPaddle.pos.y - incomingIntercept.pos.y,
      ) <= 0.24;

    this.ballVisuals.update(
      dt,
      nowSec,
      this.ball,
      landing,
      this.settings.showLandingHint,
      this.settings.showStrikeReticle,
      isServeReady,
      incomingIntercept,
      reticleAligned,
      isServeToss,
      tossStrikeReady,
      isPerfectToss,
    );
    this.playerPaddleVis.setStrikeZoneGlow(inStrikeWindow);
    this.playerPaddleVis.setFeverGlow(this.isFeverReady('player'));
    this.playerPaddleVis.update(dt, playerPaddle, true, nowSec);
    this.aiPaddleVis.setFeverGlow(isVersus && this.isFeverReady('ai'));
    this.aiPaddleVis.update(dt, farPaddle, useTwoPaddles, nowSec);

    if (isMatchLike) {
      this.refereeVis.updateScore(this.matchMode.playerScore, this.matchMode.aiScore);
      this.refereeVis.setStanding(
        this.matchMode.getIsMatchPoint() ||
          this.matchMode.getIsDeuce() ||
          this.matchMode.phase === 'MATCH_OVER',
      );
      const refereeTrackBall =
        (this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT') &&
        this.ball.active &&
        !this.ball.resting;
      this.refereeVis.update(dt, this.ball.pos.z, refereeTrackBall);
      this.sceneManager.updateArenaScoreboard(
        isVersus ? 'P1' : 'YOU',
        this.matchMode.playerScore,
        isVersus ? 'P2' : this.matchMode.rivalLabel,
        this.matchMode.aiScore,
        isVersus ? 'LOCAL 2P VERSUS' : this.mode === 'tour' ? 'WORLD TOUR' : 'SPINLAB ARENA',
      );
    }

    this.effects.syncTargets(this.arcadeMode.targets, this.mode === 'arcade');
    this.effects.update(dt);
    this.sceneManager.updateCamera(dt, this.ball.pos.x);

    if (isVersus) {
      this.sceneManager.renderSplitScreen(this.versusConfig.leftSideControl === 'mouse');
    } else {
      this.sceneManager.render();
    }

    this.hudTimer += dt;
    if (this.hudTimer >= 0.05) {
      this.hudTimer = 0;
      this.emitHud();
    }
  }

  private handleCollisionVisualsAndAudio(
    ev: CollisionEvent,
    aiDiff: GameSettings['aiDifficulty'],
    isMatchLike: boolean,
    isVersus: boolean,
  ): void {
    if (ev.type === 'paddle') {
      if (ev.owner === 'ai' && isMatchLike && !isVersus) {
        this.aiOpponent.applySmartReturn(this.ball, aiDiff, this.getEffectiveRealisticSpin());
        this.aiPaddleVis.triggerImpactFlash();
      } else if (ev.owner === 'ai') {
        this.aiPaddleVis.triggerImpactFlash();
      } else {
        this.playerPaddleVis.triggerImpactFlash();
      }

      const kmh = Math.hypot(this.ball.vel.x, this.ball.vel.y, this.ball.vel.z) * 3.6;
      const { revPerSec, spinType } = classifySpin(this.ball.vel, this.ball.spin);
      this.telemetry = {
        speedKmh: Math.round(kmh),
        spinRevPerSec: Math.round(revPerSec),
        spinType,
      };
      this.replayManager.noteShot(kmh, Boolean(ev.isFeverSmash));

      const hitter = ev.owner === 'ai' ? 'ai' : 'player';
      if (ev.owner === 'player' || isVersus) {
        if (kmh > this.sessionMaxSpeedKmh) this.sessionMaxSpeedKmh = kmh;
        if (revPerSec > this.sessionMaxSpinRev) this.sessionMaxSpinRev = revPerSec;

        if (ev.isFeverSmash) {
          if (hitter === 'ai') this.p2FeverEnergy = 0;
          else this.feverEnergy = 0;
          this.sound.playFeverSmash();
          this.sceneManager.addCameraShake(0.045);
          this.hitStopTimer = 0.032;
          this.effects.spawnImpactBurst(ev.point, '#fbbf24', 28, 4.6);
          this.callbacks.onCallout({
            text: hitter === 'ai' ? '🔥 P2 FEVER SMASH!' : '🔥 FEVER SMASH!',
            subtext: `烈焰爆冲 · ${Math.round(kmh)} km/h`,
            tone: 'gold',
            durationMs: 1100,
          });
        } else {
          this.addFeverEnergy(24 + (revPerSec >= 10 ? 12 : 0), hitter);
          if (kmh > 64) {
            this.sceneManager.addCameraShake(0.022);
            this.hitStopTimer = 0.02;
          }
          const skin = getPaddleSkin(this.profile.getData().equippedPaddle);
          const sparkColor =
            spinType === 'topspin'
              ? '#ff5a2a'
              : spinType === 'backspin'
                ? '#38bdf8'
                : spinType === 'sidespin'
                  ? '#c084fc'
                  : skin.sparkColor;
          this.effects.spawnImpactBurst(ev.point, sparkColor, ev.impactSpeed > 10 ? 14 : 9, 2.6);
          this.sound.playPaddleHit(ev.impactSpeed, ev.tangentialSpeed);
        }

        if (!isVersus && ev.owner === 'player') {
          const unlocked = this.profile.recordPlayerShot(kmh, revPerSec, Boolean(ev.isFeverSmash));
          this.announceAchievements(unlocked);
        }
      } else {
        this.effects.spawnImpactBurst(ev.point, '#fde68a', 8, 2.2);
        this.sound.playPaddleHit(ev.impactSpeed, ev.tangentialSpeed);
      }
      return;
    }

    if (ev.type === 'table' || ev.type === 'table_edge') {
      if (ev.type === 'table_edge') this.replayManager.noteEdge();
      if (
        (isMatchLike &&
          (this.matchMode.phase === 'POINT_END' || this.matchMode.phase === 'MATCH_OVER')) ||
        ev.impactSpeed < 0.35
      ) {
        return;
      }
      this.sound.playTableBounce(ev.impactSpeed, ev.type === 'table_edge');
      this.effects.spawnTableRipple(ev.point, ev.type === 'table_edge' ? '#f59e0b' : '#93c5fd');
      this.recentLandings.push({
        x: ev.point.x,
        z: ev.point.z,
        by: this.ball.lastHitBy,
      });
      if (this.recentLandings.length > 10) this.recentLandings.shift();
      return;
    }

    if (ev.type === 'net' || ev.type === 'net_cord') {
      if (ev.type === 'net_cord') this.replayManager.noteNetCord();
      this.sound.playNetHit(ev.type === 'net_cord');
      this.effects.spawnImpactBurst(ev.point, '#e2e8f0', 6, 1.2);
    }
  }

  emitHud(): void {
    const lv = this.profile.getLevelInfo();
    const effReal = this.getEffectiveRealisticSpin();
    let incomingSpinHint: string | null = null;
    if (this.ball.active && this.ball.vel.z > 0.45) {
      const info = classifySpin(this.ball.vel, this.ball.spin);
      if (info.revPerSec >= 6) {
        if (info.spinType === 'backspin') {
          incomingSpinHint = effReal ? '↓ 下旋来球 · 上提' : '↓ 下旋来球';
        } else if (info.spinType === 'topspin') {
          incomingSpinHint = effReal ? '↑ 上旋来球 · 压拍' : '↑ 上旋来球';
        } else if (info.spinType === 'sidespin') {
          incomingSpinHint = effReal ? '⇄ 侧旋来球 · 反向拨' : '⇄ 侧旋来球';
        }
      }
    }
    const prof = this.profile.getData();
    this.callbacks.onHudUpdate({
      mode: this.mode,
      paused: this.paused,
      inLobby: this.inLobby,
      replayPlaying: this.replayManager.isPlaying(),
      feverEnergy: Math.round(this.feverEnergy),
      feverReady: this.isFeverReady('player'),
      telemetry: { ...this.telemetry, incomingSpinHint },
      match: this.matchMode.getSnapshot(this.settings.controlMode),
      arcade: this.arcadeMode.getSnapshot(),
      versus:
        this.mode === 'versus'
          ? {
              targetPoints: this.versusConfig.targetPoints,
              leftSideControl: this.versusConfig.leftSideControl,
              p1FeverEnergy: Math.round(this.feverEnergy),
              p2FeverEnergy: Math.round(this.p2FeverEnergy),
              p1FeverReady: this.isFeverReady('player'),
              p2FeverReady: this.isFeverReady('ai'),
            }
          : undefined,
      tutorial:
        this.mode === 'tutorial' ? this.tutorialMode.getSnapshot(prof.completedTutorials) : undefined,
      practice: {
        config: { ...this.practiceMode.config },
        stats: {
          ...this.practiceMode.stats,
          recentAttempts: [...this.practiceMode.stats.recentAttempts],
        },
      },
      tourStage: this.activeTourStage,
      profile: prof,
      level: lv.level,
      levelProgress: lv.progress,
      tracking: this.trackingStatus,
      calibrationCountdown:
        this.mode === 'versus'
          ? this.p2PaddleController.calibration.getCountdown()
          : this.paddleController.calibration.getCountdown(),
      recentLandings: [...this.recentLandings],
    });
  }

  private loadSettings(): GameSettings {
    try {
      if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS };
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw) as Partial<GameSettings>;
      const merged = { ...DEFAULT_SETTINGS, ...parsed };
      if (merged.assistLevel === 'pro') {
        merged.assistLevel = 'standard';
      }
      if (merged.controlMode !== 'mouse' && merged.controlMode !== 'camera') {
        merged.controlMode = 'mouse';
      }
      if (!CAMERA_VIEW_PRESETS[merged.cameraView]) {
        merged.cameraView = 'standard';
      }
      if (
        merged.graphicsQuality !== 'auto' &&
        merged.graphicsQuality !== 'low' &&
        merged.graphicsQuality !== 'medium' &&
        merged.graphicsQuality !== 'high'
      ) {
        merged.graphicsQuality = 'auto';
      }
      if (
        merged.fpsLimit !== 0 &&
        merged.fpsLimit !== 30 &&
        merged.fpsLimit !== 60 &&
        merged.fpsLimit !== 120
      ) {
        merged.fpsLimit = 0;
      }
      return merged;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private saveSettings(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
      }
    } catch {
      // Ignore storage errors
    }
  }
}
