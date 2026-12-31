import type {
  AchievementDef,
  BallState,
  CalloutEvent,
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
} from '../types';
import { DEFAULT_SETTINGS, detectDefaultControlMode } from '../types';
import { classifySpin, createBallState, integrateBallRK4, vec3Clone, vec3Lerp } from '../physics/BallPhysics';
import { FIXED_DT } from '../physics/constants';
import { stepCollisions } from '../physics/Collision';
import { predictInterceptAtZ, predictTableLanding } from '../physics/TrajectoryPredictor';
import { GyroController } from '../input/GyroController';
import { HandTracker } from '../input/HandTracker';
import { PaddleController } from '../input/PaddleController';
import { AIOpponent } from './AIOpponent';
import { MatchMode } from './MatchMode';
import { ArcadeMode } from './ArcadeMode';
import { PracticeMode } from './PracticeMode';
import { SceneManager } from '../render/SceneManager';
import { BallVisuals } from '../render/BallVisuals';
import { PaddleVisuals } from '../render/PaddleVisuals';
import { EffectsManager } from '../render/EffectsManager';
import { SoundEngine } from '../audio/SoundEngine';
import { HapticsManager } from '../mobile/HapticsManager';
import { initNativeMobileBridge } from '../mobile/NativeBridge';
import { getPaddleSkin, getTableTheme, getTournamentStage } from '../progression/catalog';
import { PlayerProfileManager } from '../progression/PlayerProfile';

const SETTINGS_STORAGE_KEY = 'spinlab_pp_settings_v2';

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onCallout: (event: CalloutEvent) => void;
  onSettingsChange: (settings: GameSettings) => void;
  onResultSummary: (summary: MatchResultSummary) => void;
}

export class GameEngine {
  public settings: GameSettings;
  public mode: GameModeId = 'tour';
  public inLobby = true;
  public paused = false;
  public readonly profile = new PlayerProfileManager();

  private activeTourStage: TournamentStage | null = null;
  private feverEnergy = 0; // 0..100
  private sessionMaxSpeedKmh = 0;
  private sessionMaxSpinRev = 0;

  private ball: BallState = createBallState();
  private sceneManager: SceneManager;
  private ballVisuals: BallVisuals;
  private playerPaddleVis: PaddleVisuals;
  private aiPaddleVis: PaddleVisuals;
  private effects: EffectsManager;
  private sound = new SoundEngine();
  private haptics = new HapticsManager();

  private handTracker: HandTracker;
  private gyroController: GyroController;
  private paddleController = new PaddleController();
  private aiOpponent = new AIOpponent();
  private matchMode: MatchMode;
  private arcadeMode: ArcadeMode;
  private practiceMode: PracticeMode;

  private callbacks: EngineCallbacks;
  private rafId: number | null = null;
  private lastFrameTimeMs = 0;
  private physicsAccumulator = 0;
  private hitStopTimer = 0;
  private paddleCooldowns: Record<'player' | 'ai', number> = { player: 0, ai: 0 };
  private netCooldown = 0;
  private hudTimer = 0;

  private telemetry: ShotTelemetry = {
    speedKmh: 0,
    spinRevPerSec: 0,
    spinType: 'flat',
  };
  private recentLandings: Array<{ x: number; z: number; by: 'player' | 'ai' | 'launcher' | null }> = [];
  private trackingStatus: TrackingStatus = { state: 'idle', label: '未启动' };

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.callbacks = callbacks;
    this.settings = this.loadSettings();
    this.sound.setVolume(this.settings.masterVolume);
    this.sound.setMuted(this.settings.muted);
    this.sound.setCrowdEnabled(this.settings.crowdAudioEnabled);
    this.haptics.setEnabled(this.settings.hapticsEnabled);

    this.sceneManager = new SceneManager(container);
    this.ballVisuals = new BallVisuals(this.sceneManager.scene);
    this.playerPaddleVis = new PaddleVisuals(this.sceneManager.scene, true, this.settings.paddleOpacity);
    this.aiPaddleVis = new PaddleVisuals(this.sceneManager.scene, false, 1);
    this.effects = new EffectsManager(this.sceneManager.scene);

    // Apply equipped skin & table theme from player profile
    const profData = this.profile.getData();
    this.playerPaddleVis.applySkin(getPaddleSkin(profData.equippedPaddle));
    this.sceneManager.applyTableTheme(getTableTheme(profData.equippedTheme));

    this.handTracker = new HandTracker((status) => {
      if (this.settings.controlMode !== 'camera') return;
      this.trackingStatus = status;
      if (status.state === 'error') {
        const fallbackMode: ControlMode = detectDefaultControlMode() === 'touch' ? 'touch' : 'mouse';
        this.settings.controlMode = fallbackMode;
        this.trackingStatus = this.describeStaticControlStatus(fallbackMode);
        this.saveSettings();
        this.callbacks.onSettingsChange({ ...this.settings });
        if (status.error) {
          this.callbacks.onCallout({
            text: fallbackMode === 'touch' ? '已切换触屏模式' : '已切换鼠标模式',
            subtext: status.error,
            tone: 'warn',
            durationMs: 2200,
          });
        }
      }
    });

    this.gyroController = new GyroController((status) => {
      if (this.settings.controlMode !== 'gyro') return;
      this.trackingStatus = status;
      if (status.state === 'error') {
        const fallbackMode: ControlMode = detectDefaultControlMode() === 'touch' ? 'touch' : 'mouse';
        this.settings.controlMode = fallbackMode;
        this.trackingStatus = this.describeStaticControlStatus(fallbackMode);
        this.saveSettings();
        this.callbacks.onSettingsChange({ ...this.settings });
        if (status.error) {
          this.callbacks.onCallout({
            text: '已切换触屏/鼠标模式',
            subtext: status.error,
            tone: 'warn',
            durationMs: 2200,
          });
        }
      }
    });

    this.paddleController.attachInputElement(this.sceneManager.renderer.domElement);

    this.matchMode = new MatchMode({
      onCallout: (ev) => this.callbacks.onCallout(ev),
      onPointResult: (winner, rallyHits) => {
        this.sound.playPointEvent(winner === 'player');
        if (winner === 'player') {
          this.haptics.successNotification();
          if (rallyHits >= 8) this.sound.playCrowdCheer(false);
        }
        const unlocked = this.profile.recordRallyLength(rallyHits);
        this.announceAchievements(unlocked);
      },
      onMatchOver: (winner, playerScore, aiScore, longestRally) => {
        const won = winner === 'player';
        if (won) {
          this.sound.playCrowdCheer(true);
          this.haptics.successNotification();
        }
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

        this.callbacks.onResultSummary({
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
        });
      },
    });
    this.matchMode.setSimplifiedServe(this.settings.simplifiedServe);

    this.arcadeMode = new ArcadeMode({
      onCallout: (ev) => this.callbacks.onCallout(ev),
      onTargetHit: (target, bullseye, combo) => {
        this.addFeverEnergy(bullseye ? 18 : 12);
        this.sound.playTargetHit(bullseye, combo);
        if (bullseye) this.haptics.heavyImpact();
        else this.haptics.mediumImpact();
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

    // Unlock Web Audio on first user gesture
    const unlockOnce = () => {
      this.sound.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('keydown', unlockOnce);

    // Store-compliant background pause & Capacitor hardware back button
    void initNativeMobileBridge({
      onBackground: () => {
        this.sound.suspendForBackground();
        if (!this.inLobby) {
          this.paused = true;
          this.emitHud();
        }
      },
      onForeground: () => {
        this.sound.resumeFromBackground();
        this.lastFrameTimeMs = performance.now();
        this.emitHud();
      },
      onBackButton: () => {
        if (!this.inLobby) {
          this.setPaused(!this.paused);
        }
      },
    });
  }

  private describeStaticControlStatus(mode: ControlMode): TrackingStatus {
    if (mode === 'touch') return { state: 'touch', label: '触屏划屏模式' };
    if (mode === 'gyro') return { state: 'gyro', label: '陀螺仪挥拍模式' };
    if (mode === 'mouse') return { state: 'mouse', label: '鼠标精准模式' };
    return { state: 'idle', label: '未启动' };
  }

  private describeAiDiff(diff: GameSettings['aiDifficulty']): string {
    return diff === 'rookie' ? '新手' : diff === 'club' ? '进阶' : diff === 'pro' ? '专业' : '大满贯';
  }

  attachPipCanvas(canvas: HTMLCanvasElement | null): void {
    this.handTracker.attachPipCanvas(canvas);
  }

  async start(): Promise<void> {
    await this.activateControlHardware(this.settings.controlMode);

    // Prepare Stage 1 backdrop while sitting in Lobby
    this.activeTourStage = getTournamentStage(this.profile.getData().unlockedTourStage);

    this.lastFrameTimeMs = performance.now();
    const loop = (nowMs: number) => {
      this.rafId = requestAnimationFrame(loop);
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
      this.gyroController.stop();
      await this.handTracker.start();
    } else if (mode === 'gyro') {
      this.handTracker.stop();
      await this.gyroController.start();
    } else {
      this.handTracker.stop();
      this.gyroController.stop();
      this.trackingStatus = this.describeStaticControlStatus(mode);
    }
  }

  dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.handTracker.stop();
    this.gyroController.stop();
    this.paddleController.detachInputElement();
    this.sceneManager.dispose();
  }

  openLobby(): void {
    this.inLobby = true;
    this.paused = false;
    this.ball.active = false;
    // Restore player's chosen equipped table theme in Lobby
    this.sceneManager.applyTableTheme(getTableTheme(this.profile.getData().equippedTheme));
    this.emitHud();
  }

  setPaused(paused: boolean): void {
    if (this.inLobby) return;
    this.paused = paused;
    this.emitHud();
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

  setMode(mode: GameModeId): void {
    this.mode = mode;
    this.inLobby = false;
    this.paused = false;
    this.feverEnergy = 0;
    this.sessionMaxSpeedKmh = 0;
    this.sessionMaxSpinRev = 0;
    this.ballVisuals.clearTrail();
    this.ball = createBallState();
    this.recentLandings = [];
    this.aiOpponent.reset();
    this.paddleCooldowns = { player: 0, ai: 0 };
    this.netCooldown = 0;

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
        subtext: '挥拍穿过发光球即刻发球',
        tone: 'info',
        durationMs: 1200,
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
    this.setMode(this.mode);
  }

  buyOrEquipPaddle(id: PaddleSkinId): { ok: boolean; reason?: string } {
    const res = this.profile.buyOrEquipPaddle(id);
    if (res.ok) {
      this.playerPaddleVis.applySkin(getPaddleSkin(id));
      this.haptics.lightImpact();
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
      this.haptics.lightImpact();
      this.announceAchievements(res.newAchievements);
      this.emitHud();
    }
    return res;
  }

  private announceAchievements(list: AchievementDef[]): void {
    if (list.length === 0) return;
    this.sound.playAchievementUnlock();
    this.haptics.successNotification();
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
    this.haptics.setEnabled(this.settings.hapticsEnabled);
    this.playerPaddleVis.setOpacity(this.settings.paddleOpacity);
    this.matchMode.setSimplifiedServe(this.settings.simplifiedServe);

    if (patch.controlMode && patch.controlMode !== prevControl) {
      this.paddleController.resetFilters();
      await this.activateControlHardware(patch.controlMode);
    }

    this.callbacks.onSettingsChange({ ...this.settings });
    this.emitHud();
  }

  cycleControlMode(): void {
    const isCoarse = detectDefaultControlMode() === 'touch';
    const cycle: ControlMode[] = isCoarse
      ? ['touch', 'gyro', 'camera', 'mouse']
      : ['camera', 'mouse', 'touch', 'gyro'];
    const idx = cycle.indexOf(this.settings.controlMode);
    const next = cycle[(idx + 1) % cycle.length];
    void this.updateSettings({ controlMode: next });
  }

  startCalibration(): void {
    if (this.settings.controlMode === 'gyro') {
      this.gyroController.calibrateNeutral();
      this.haptics.lightImpact();
      this.callbacks.onCallout({
        text: '陀螺仪已居中校准',
        subtext: '当前握持角度已设为正中基准',
        tone: 'good',
        durationMs: 1300,
      });
      return;
    }
    if (this.settings.controlMode !== 'camera') {
      this.callbacks.onCallout({
        text: '触屏/鼠标无需校准',
        subtext: '仅摄像头体感与陀螺仪模式需要校准',
        tone: 'info',
        durationMs: 1400,
      });
      return;
    }
    this.paddleController.calibration.start(performance.now() / 1000, 1.5);
    this.callbacks.onCallout({
      text: '开始 3 秒校准',
      subtext: '请自然持拍对准画面中央',
      tone: 'info',
      durationMs: 1500,
    });
  }

  triggerManualServe(): void {
    this.sound.unlock();
    const pad = this.paddleController.getState();
    if (this.mode === 'match' || this.mode === 'tour') {
      const res = this.matchMode.launchInstantServe(this.ball, pad.vel.x, pad.vel.y);
      if (res.served) {
        this.handleServeLaunchedVisuals(res.impactSpeed, res.tangentialSpeed);
      }
    } else if (this.mode === 'practice') {
      this.practiceMode.fireNow(this.ball);
    }
  }

  private addFeverEnergy(amount: number): void {
    if (!this.settings.feverEnabled) return;
    const wasReady = this.feverEnergy >= 100;
    this.feverEnergy = Math.max(0, Math.min(100, this.feverEnergy + amount));
    if (!wasReady && this.feverEnergy >= 100) {
      this.haptics.mediumImpact();
      this.callbacks.onCallout({
        text: '🔥 烈焰爆冲就绪!',
        subtext: '下一拍大力回球将触发必杀重扣',
        tone: 'gold',
        durationMs: 1200,
      });
    }
  }

  private isFeverReady(): boolean {
    return this.settings.feverEnabled && this.feverEnergy >= 100;
  }

  private handleServeLaunchedVisuals(impactSpeed: number, tangentialSpeed: number): void {
    this.playerPaddleVis.triggerImpactFlash();
    this.haptics.mediumImpact();
    const kmh = Math.hypot(this.ball.vel.x, this.ball.vel.y, this.ball.vel.z) * 3.6;
    const { revPerSec, spinType } = classifySpin(this.ball.vel, this.ball.spin);
    this.telemetry = {
      speedKmh: Math.round(kmh),
      spinRevPerSec: Math.round(revPerSec),
      spinType,
    };
    this.effects.spawnImpactBurst(this.ball.pos, '#fbbf24', 12, 2.6);
    this.sound.playPaddleHit(impactSpeed, tangentialSpeed);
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

  private frame(nowSec: number, dt: number): void {
    // Gentle ambient camera idle render when sitting in Lobby or Paused
    if (this.inLobby || this.paused) {
      const swayX = this.inLobby ? Math.sin(nowSec * 0.45) * 0.55 : this.ball.pos.x;
      this.sceneManager.updateCamera(dt, swayX);
      this.sceneManager.render();
      return;
    }

    // 1. Hardware sensor updates (webcam OR gyroscope)
    const handFrame =
      this.settings.controlMode === 'camera'
        ? this.handTracker.processFrame(nowSec, this.settings.handedness)
        : null;
    const gyroPose =
      this.settings.controlMode === 'gyro'
        ? this.gyroController.samplePose(dt, this.settings.handedness, this.settings.sensitivity)
        : null;

    // 1b. Pre-compute strike-plane intercept at z = 1.42
    const incomingIntercept =
      this.ball.active && this.ball.vel.z > 0.35
        ? predictInterceptAtZ(this.ball.pos, this.ball.vel, this.ball.spin, 1.42, 1.4)
        : null;

    // 2. Player paddle state
    const { paddle: playerPaddle, tossTriggered, calibrationCompleted } =
      this.paddleController.update(
        nowSec,
        dt,
        this.settings.controlMode,
        this.settings.handedness,
        this.settings.sensitivity,
        handFrame,
        {
          assistLevel: this.settings.assistLevel,
          ball: this.ball,
          intercept: incomingIntercept,
          gyroPose,
          projectPointerToZ: (nx, ny, z) => this.sceneManager.screenToWorldOnPlaneZ(nx, ny, z),
        },
      );

    if (calibrationCompleted) {
      this.haptics.successNotification();
      this.callbacks.onCallout({
        text: '校准完成!',
        subtext: '已记录最佳击球位置与基准距离',
        tone: 'good',
        durationMs: 1300,
      });
    }

    const isMatchLike = this.mode === 'match' || this.mode === 'tour';
    const aiDiff = this.getEffectiveAiDifficulty();

    // 3. Mode timers, direct swing-through serve & AI update
    if (isMatchLike && !this.paddleController.calibration.isCalibrating()) {
      const { requestAIServe } = this.matchMode.tick(dt, this.ball);
      if (requestAIServe && this.aiOpponent.performServe(this.ball, aiDiff)) {
        this.matchMode.markAIServeLaunched();
        this.aiPaddleVis.triggerImpactFlash();
        this.sound.playPaddleHit(6.5, 4);
      }

      if (this.matchMode.phase === 'SERVE_READY' && this.matchMode.server === 'player') {
        const direct = this.matchMode.tryDirectSwingServe(
          this.ball,
          playerPaddle,
          this.settings.assistLevel,
        );
        if (direct.served) {
          this.handleServeLaunchedVisuals(direct.impactSpeed, direct.tangentialSpeed);
        } else if (tossTriggered) {
          const instant = this.matchMode.launchInstantServe(
            this.ball,
            playerPaddle.vel.x,
            playerPaddle.vel.y,
          );
          if (instant.served) {
            this.handleServeLaunchedVisuals(instant.impactSpeed, instant.tangentialSpeed);
          }
        }
      }

      this.aiOpponent.update(
        dt,
        this.ball,
        aiDiff,
        this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT',
      );
    } else if (this.mode === 'arcade') {
      this.arcadeMode.tick(dt, this.ball);
    } else if (this.mode === 'practice') {
      this.practiceMode.tick(dt, this.ball);
      if (this.practiceMode.stats.streak >= 10) {
        const unlocked = this.profile.recordPracticeStreak(this.practiceMode.stats.streak);
        this.announceAchievements(unlocked);
      }
    }

    // 4. Fixed 480Hz physics loop with true per-substep paddle interpolation
    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
    } else {
      this.physicsAccumulator += dt;
      const paddles = isMatchLike ? [playerPaddle, this.aiOpponent.getState()] : [playerPaddle];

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

        if (!this.ball.active) continue;

        const t0 = stepIdx / totalSteps;
        const t1 = (stepIdx + 1) / totalSteps;
        for (const s of saved) {
          s.paddle.prevPos = vec3Lerp(s.prevPos, s.pos, t0);
          s.paddle.pos = vec3Lerp(s.prevPos, s.pos, t1);
          s.paddle.prevNormal = vec3Lerp(s.prevNormal, s.normal, t0);
          s.paddle.normal = vec3Lerp(s.prevNormal, s.normal, t1);
        }

        const prevPos = vec3Clone(this.ball.pos);
        integrateBallRK4(this.ball.pos, this.ball.vel, this.ball.spin, FIXED_DT);

        const colRes = stepCollisions({
          ball: this.ball,
          prevBallPos: prevPos,
          paddles,
          paddleCooldowns: this.paddleCooldowns,
          netCooldown: this.netCooldown,
          assistLevel: this.settings.assistLevel,
          targets: this.mode === 'arcade' ? this.arcadeMode.targets : undefined,
          feverReady: this.isFeverReady(),
          subDt: FIXED_DT,
        });
        this.netCooldown = colRes.netCooldown;

        for (const ev of colRes.events) {
          this.handleCollisionVisualsAndAudio(ev, aiDiff, isMatchLike);
          if (isMatchLike) {
            this.matchMode.handleCollisionEvent(ev, this.ball);
          } else if (this.mode === 'arcade') {
            this.arcadeMode.handleCollisionEvent(ev, this.ball);
          } else {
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

    // 5. Update 3D visuals
    const landing =
      this.ball.active && this.ball.vel.z > 0.5
        ? predictTableLanding(this.ball.pos, this.ball.vel, this.ball.spin)
        : null;

    const isServeReady =
      isMatchLike &&
      this.matchMode.phase === 'SERVE_READY' &&
      this.matchMode.server === 'player';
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
      ) <= 0.21;

    this.ballVisuals.update(
      dt,
      nowSec,
      this.ball,
      landing,
      this.settings.showLandingHint,
      isServeReady,
      incomingIntercept,
      reticleAligned,
    );
    this.playerPaddleVis.setStrikeZoneGlow(inStrikeWindow);
    this.playerPaddleVis.setFeverGlow(this.isFeverReady());
    this.playerPaddleVis.update(dt, playerPaddle, true, nowSec);
    this.aiPaddleVis.update(dt, this.aiOpponent.getState(), isMatchLike, nowSec);
    this.effects.syncTargets(this.arcadeMode.targets, this.mode === 'arcade');
    this.effects.update(dt);
    this.sceneManager.updateCamera(dt, this.ball.pos.x);
    this.sceneManager.render();

    // 6. Throttled HUD updates (~20Hz)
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
  ): void {
    if (ev.type === 'paddle') {
      if (ev.owner === 'ai' && isMatchLike) {
        this.aiOpponent.applySmartReturn(this.ball, aiDiff);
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

      if (ev.owner === 'player') {
        if (kmh > this.sessionMaxSpeedKmh) this.sessionMaxSpeedKmh = kmh;
        if (revPerSec > this.sessionMaxSpinRev) this.sessionMaxSpinRev = revPerSec;

        if (ev.isFeverSmash) {
          this.feverEnergy = 0;
          this.sound.playFeverSmash();
          this.haptics.heavyImpact();
          this.sceneManager.addCameraShake(0.042);
          this.hitStopTimer = 0.032;
          this.effects.spawnImpactBurst(ev.point, '#fbbf24', 26, 4.4);
          this.callbacks.onCallout({
            text: '🔥 FEVER SMASH!',
            subtext: `烈焰爆冲 · ${Math.round(kmh)} km/h`,
            tone: 'gold',
            durationMs: 1100,
          });
        } else {
          this.haptics.mediumImpact();
          this.addFeverEnergy(18 + (revPerSec >= 13 ? 12 : 0));
          if (kmh > 72) {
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

        const unlocked = this.profile.recordPlayerShot(kmh, revPerSec, Boolean(ev.isFeverSmash));
        this.announceAchievements(unlocked);
      } else {
        this.effects.spawnImpactBurst(ev.point, '#fde68a', 8, 2.2);
        this.sound.playPaddleHit(ev.impactSpeed, ev.tangentialSpeed);
      }
      return;
    }

    if (ev.type === 'table' || ev.type === 'table_edge') {
      this.sound.playTableBounce(ev.impactSpeed, ev.type === 'table_edge');
      if (ev.type === 'table_edge') this.haptics.lightImpact();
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
      this.sound.playNetHit(ev.type === 'net_cord');
      this.effects.spawnImpactBurst(ev.point, '#e2e8f0', 6, 1.2);
    }
  }

  emitHud(): void {
    const lv = this.profile.getLevelInfo();
    this.callbacks.onHudUpdate({
      mode: this.mode,
      paused: this.paused,
      inLobby: this.inLobby,
      feverEnergy: Math.round(this.feverEnergy),
      feverReady: this.isFeverReady(),
      telemetry: { ...this.telemetry },
      match: this.matchMode.getSnapshot(),
      arcade: this.arcadeMode.getSnapshot(),
      practice: {
        config: { ...this.practiceMode.config },
        stats: {
          ...this.practiceMode.stats,
          recentAttempts: [...this.practiceMode.stats.recentAttempts],
        },
      },
      tourStage: this.activeTourStage,
      profile: this.profile.getData(),
      level: lv.level,
      levelProgress: lv.progress,
      tracking: this.trackingStatus,
      calibrationCountdown: this.paddleController.calibration.getCountdown(),
      recentLandings: [...this.recentLandings],
    });
  }

  private loadSettings(): GameSettings {
    try {
      if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS };
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<GameSettings>) };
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
