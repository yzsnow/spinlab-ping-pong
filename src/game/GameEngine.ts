import type {
  AchievementDef,
  ArmedSkillId,
  BallState,
  CalloutEvent,
  CameraViewId,
  CollisionEvent,
  ControlMode,
  GameModeId,
  GameSettings,
  HudSnapshot,
  LanMatchConfig,
  LanRole,
  MatchResultSummary,
  MatchSnapshot,
  PaddleSkinId,
  PaddleState,
  PaddleTrait,
  PracticeConfig,
  RallySpinCommand,
  RoguePerkId,
  RubberId,
  ServeSpinKey,
  ShotTelemetry,
  SkillLoadout,
  SpinPreset,
  TableThemeId,
  TacticalSkillDef,
  TournamentStage,
  TrackingStatus,
  VersusConfig,
} from '../types';
import { DEFAULT_SETTINGS } from '../types';
import {
  LanClient,
  type LanEventPacket,
  type LanGuestInputPacket,
  type LanGuestServeActionPacket,
  type LanHostStartResult,
  type LanStatePacket,
  serializeBall,
  serializePaddle,
  serializeVec3,
} from '../net/LanClient';
import {
  applyAirWobble,
  classifySpin,
  createBallState,
  integrateBallRK4,
  vec3Clone,
  vec3Lerp,
} from '../physics/BallPhysics';
import {
  FIXED_DT,
  PADDLE_RADIUS,
} from '../physics/constants';
import { stepCollisions } from '../physics/Collision';
import {
  predictInterceptAtZ,
  predictTableLanding,
  solveShotVelocity,
} from '../physics/TrajectoryPredictor';
import { HandTracker } from '../input/HandTracker';
import { PaddleController } from '../input/PaddleController';
import { AIOpponent } from './AIOpponent';
import { MatchMode } from './MatchMode';
import { ArcadeMode } from './ArcadeMode';
import { PracticeMode } from './PracticeMode';
import { RoguelikeMode } from './RoguelikeMode';
import { ReplayManager } from './ReplayManager';
import { TUTORIAL_LESSONS, TutorialMode } from './TutorialMode';
import { CAMERA_VIEW_PRESETS, SceneManager } from '../render/SceneManager';
import { BallVisuals } from '../render/BallVisuals';
import { PaddleVisuals } from '../render/PaddleVisuals';
import { EffectsManager } from '../render/EffectsManager';
import { RefereeVisuals } from '../render/RefereeVisuals';
import { SoundEngine } from '../audio/SoundEngine';
import { RefereeVoice } from '../audio/RefereeVoice';
import {
  TOURNAMENT_STAGES,
  getPaddleSkin,
  getRubberSheet,
  getSpinStyleWeakness,
  getTableTheme,
  getTacticalSkill,
  getTournamentStage,
  getUltimateSkill,
} from '../progression/catalog';
import { PlayerProfileManager } from '../progression/PlayerProfile';

const SETTINGS_STORAGE_KEY = 'spinlab_pp_settings_v3';

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onCallout: (event: CalloutEvent) => void;
  onSettingsChange: (settings: GameSettings) => void;
  onResultSummary: (summary: MatchResultSummary) => void;
  onRogueDraftOpen?: () => void;
  onCloseResult?: () => void;
  onTogglePause?: () => void;
  onLanMatchStarted?: (role: LanRole) => void;
  onLanStatusChange?: (status: { state: 'waiting' | 'connected' | 'disconnected' | 'error'; message?: string }) => void;
}

export class GameEngine {
  public settings: GameSettings;
  public mode: GameModeId = 'tour';
  public inLobby = true;
  public paused = false;
  public readonly profile = new PlayerProfileManager();

  private activeTourStage: TournamentStage | null = null;
  private lastPlayedTourStageNum = 1;
  private pendingNextTourStage: number | null = null;
  private matchOverGraceTimer = 0;
  private versusConfig: VersusConfig = { targetPoints: 11, bestOfGames: 3, leftSideControl: 'mouse' };
  private lanClient!: LanClient;
  private lanRole: LanRole | null = null;
  private lanConfig: LanMatchConfig | null = null;
  private lanHostName = '主机 P1';
  private lanGuestName = '对手 P2';
  private lanConnected = false;
  private lanRttMs: number | null = null;
  private lanSendAccum = 0;
  private lanWaitingRematch = false;
  private lanOpponentRematch = false;
  private remoteGuestPaddle: PaddleState = {
    pos: { x: 0, y: 1.02, z: -1.42 },
    prevPos: { x: 0, y: 1.02, z: -1.42 },
    vel: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 0.08, z: 0.99 },
    prevNormal: { x: 0, y: 0.08, z: 0.99 },
    radius: PADDLE_RADIUS,
    owner: 'ai',
    isForehand: true,
  };
  private remoteGuestTargetPos = { x: 0, y: 1.02, z: -1.42 };
  private remoteGuestTargetVel = { x: 0, y: 0, z: 0 };
  private remoteGuestTargetNormal = { x: 0, y: 0.08, z: 0.99 };
  private remoteGuestDropShot = false;
  private remoteGuestSpinCmd: RallySpinCommand = 'none';
  private remoteGuestServeSpinKey: ServeSpinKey = 'none';
  private remoteHostPaddle: PaddleState = {
    pos: { x: 0, y: 1.02, z: 1.42 },
    prevPos: { x: 0, y: 1.02, z: 1.42 },
    vel: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 0.08, z: -0.99 },
    prevNormal: { x: 0, y: 0.08, z: -0.99 },
    radius: PADDLE_RADIUS,
    owner: 'player',
    isForehand: true,
  };
  private remoteHostTargetPos = { x: 0, y: 1.02, z: 1.42 };
  private remoteHostTargetVel = { x: 0, y: 0, z: 0 };
  private remoteHostTargetNormal = { x: 0, y: 0.08, z: -0.99 };
  private guestMatchSnapshot: MatchSnapshot = {
    phase: 'SERVE_READY',
    playerScore: 0,
    aiScore: 0,
    targetPoints: 11,
    bestOfGames: 3,
    playerGames: 0,
    aiGames: 0,
    currentGameNumber: 1,
    gameHistory: [],
    server: 'player',
    isDeuce: false,
    isMatchPoint: false,
    winner: null,
    rallyHits: 0,
    longestRally: 0,
    servePrompt: null,
    rivalLabel: '主机 P1',
  };
  private feverEnergy = 0; // P1 0..100
  private p2FeverEnergy = 0; // P2 0..100 (versus mode)
  private armedSkill: ArmedSkillId = 'none';
  private armedSkillTimer = 0;
  private armedSkillCost = 35;
  private bulletTimeRemaining = 0;
  private bulletTimeDuration = 2.2;
  private shieldCharges = 0;
  private shieldTimer = 0; // 0 = no time limit (used by roguelike start_shield perk)
  private shieldPermanent = false;
  private powerCounterTimer = 0;
  private isTwiddled = false;
  private lastPlayerShotWasChop = false;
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
  private rogueMode = new RoguelikeMode();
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
    this.refereeVoice.setVolume(this.settings.masterVolume);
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
    this.syncPlayerEquipmentVisuals(profData);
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
      onTryPlayerShieldSave: () => {
        if (this.shieldCharges <= 0) return false;
        this.shieldCharges -= 1;
        if (this.shieldCharges === 0) {
          this.shieldTimer = 0;
          this.shieldPermanent = false;
        }
        // Miracle lob save: pops a towering defensive lob right back over the net to AI baseline!
        const startPos = { x: Math.max(-0.5, Math.min(0.5, this.ball.pos.x)), y: 0.92, z: 1.48 };
        const lobSpin = { x: 20, y: 0, z: 0 };
        this.ball.pos = { ...startPos };
        this.ball.vel = solveShotVelocity(
          startPos,
          (Math.random() - 0.5) * 0.45,
          -1.02,
          lobSpin,
          0.95,
          0.38,
          this.getEffectiveRealisticSpin(),
        );
        this.ball.spin = lobSpin;
        this.ball.active = true;
        this.ball.resting = false;
        this.ball.bouncesOnPlayer = 0;
        this.ball.bouncesOnAI = 0;
        this.ball.hitNet = false;
        this.ball.lastHitBy = 'player';
        this.ball.isChanceBall = false;
        this.sound.playShieldSave();
        this.effects.spawnImpactBurst(startPos, '#22d3ee', 26, 4.2);
        this.callbacks.onCallout({
          text: '海底捞月!',
          subtext: `远台高球神救继续回合 · 剩余 ${this.shieldCharges} 次`,
          tone: 'gold',
          durationMs: 1100,
        });
        this.emitHud();
        return true;
      },
      onPointResult: (winner, rallyHits) => {
        this.sound.playPointEvent(winner === 'player');
        this.refereeVis.signalPoint(winner);
        this.aiOpponent.resetPointPosture();
        this.bulletTimeRemaining = 0;
        this.armedSkill = 'none';
        this.armedSkillTimer = 0;
        this.powerCounterTimer = 0;
        this.lastPlayerShotWasChop = false;
        if (this.mode === 'lan' && this.lanRole === 'host') {
          this.sendLanEvent({ type: 'lan_event', ev: 'point', winner, rallyHits });
        }
        if (this.mode === 'roguelike') {
          this.rogueMode.resetRingsForPoint();
        }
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
        const isGameEnd = this.matchMode.phase === 'GAME_END';
        const isDeuce = this.matchMode.getIsDeuce();
        const isMatchPoint = this.matchMode.getIsMatchPoint();
        if (!isMatchOver && !isGameEnd && this.mode !== 'tutorial') {
          const srvScore =
            this.matchMode.server === 'player'
              ? this.matchMode.playerScore
              : this.matchMode.aiScore;
          const rcvScore =
            this.matchMode.server === 'player'
              ? this.matchMode.aiScore
              : this.matchMode.playerScore;
          const gamesToWin = Math.ceil(this.matchMode.bestOfGames / 2);
          const isDecider =
            this.matchMode.bestOfGames === 1 ||
            this.matchMode.playerGames === gamesToWin - 1 ||
            this.matchMode.aiGames === gamesToWin - 1;
          this.refereeVoice.announceScore(
            srvScore,
            rcvScore,
            isDeuce,
            isMatchPoint,
            isDecider ? 'match' : 'game',
          );
        }

        if (this.mode !== 'versus' && this.mode !== 'tutorial') {
          const unlocked = this.profile.recordRallyLength(rallyHits);
          this.announceAchievements(unlocked);
        }

        // Trigger 0.4× slow-mo highlight replay on genuinely exciting points only!
        if (
          this.settings.replayEnabled &&
          this.mode !== 'tutorial' &&
          this.mode !== 'versus' &&
          this.mode !== 'roguelike'
        ) {
          if (this.replayManager.maybeStartHighlightReplay(rallyHits, isMatchPoint, isMatchOver)) {
            this.ballVisuals.clearTrail();
            this.sceneManager.clearCameraShake();
          }
        } else {
          this.replayManager.resetPointMeta();
        }
      },
      onGameOver: (gameWinner) => {
        this.sound.playCrowdCheer(false);
        if (this.mode === 'lan' && this.lanRole === 'host') {
          this.sendLanEvent({ type: 'lan_event', ev: 'game_over', winner: gameWinner });
        }
        if (this.mode !== 'tutorial') {
          const winnerVoice =
            this.mode === 'versus'
              ? gameWinner === 'player'
                ? 'Player one'
                : 'Player two'
              : gameWinner === 'player'
                ? 'Player'
                : this.getRivalVoiceLabel();
          this.refereeVoice.announceGame(winnerVoice, false);
        }
        this.applyPerGameStartBuffs();
      },
      onMatchOver: (winner, playerScore, aiScore, longestRally, playerGames, aiGames, gameHistory) => {
        const won = winner === 'player';
        this.refereeVis.setStanding(true);
        // Flush any buffered click/Space from the winning shot so it NEVER auto-restarts old stage!
        this.paddleController.consumeServeTrigger();
        this.matchOverGraceTimer = 0.85;

        const scoreText =
          this.matchMode.bestOfGames > 1
            ? `大比分 ${playerGames}:${aiGames}（${gameHistory.map((g) => `${g.player}-${g.ai}`).join(' / ')}）`
            : `${playerScore} : ${aiScore}`;

        if (this.mode === 'lan' && this.lanRole === 'host') {
          this.sound.playCrowdCheer(true);
          this.sendLanEvent({
            type: 'lan_event',
            ev: 'match_over',
            winner,
            playerScore,
            aiScore,
            playerGames,
            aiGames,
            longestRally,
            gameHistory,
            scoreText,
            maxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
            maxSpinRev: Math.round(this.sessionMaxSpinRev),
          });
          this.lanWaitingRematch = false;
          this.lanOpponentRematch = false;
          this.callbacks.onResultSummary({
            mode: 'lan',
            won,
            headline: won ? '🏆 对战获胜!' : `惜败 ${this.lanGuestName}`,
            subtitle: `局域网联机 · ${this.matchMode.bestOfGames}局${Math.ceil(this.matchMode.bestOfGames / 2)}胜制`,
            scoreText,
            coinsEarned: 0,
            xpEarned: 0,
            maxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
            maxSpinRev: Math.round(this.sessionMaxSpinRev),
            highlightStatLabel: '最长对拉',
            highlightStatValue: `${longestRally} 拍`,
            newAchievements: [],
            nextTourStage: null,
          });
          return;
        }

        if (this.mode === 'versus') {
          this.sound.playCrowdCheer(true);
          this.refereeVoice.announceGame(
            won ? 'Player one' : 'Player two',
            this.matchMode.bestOfGames > 1,
          );
          this.exitPointerLockSafe();
          const summary: MatchResultSummary = {
            mode: 'match',
            won,
            headline: won ? '🏆 P1（鼠标方）获胜!' : '🏆 P2（体感方）获胜!',
            subtitle: `本地双人分屏 · ${this.matchMode.bestOfGames}局制（不计入 XP / 金币）`,
            scoreText,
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

        // Roguelike stage flow: draft next perk on win, offer endless on stage 5, lose 1 heart on defeat!
        if (this.mode === 'roguelike') {
          if (won) {
            this.sound.playCrowdCheer(true);
            this.rogueMode.onStageWon();
            this.emitHud();
            this.callbacks.onRogueDraftOpen?.();
          } else {
            const loss = this.rogueMode.onStageLost();
            if (!loss.runOver) {
              this.callbacks.onCallout({
                text: `💔 失去 1 颗心 · 剩余 ${loss.heartsLeft} 颗`,
                subtext: '重新挑战当前狂想关卡！',
                tone: 'warn',
                durationMs: 1800,
              });
              window.setTimeout(() => {
                if (this.mode === 'roguelike' && !this.inLobby && this.matchMode.phase === 'MATCH_OVER') {
                  this.startCurrentRogueStage();
                }
              }, 1450);
            } else {
              const reward = this.profile.recordRoguelikeComplete({
                stageReached: this.rogueMode.stage,
                clearedMainRun: this.rogueMode.stage > 5,
                perksCollected: this.rogueMode.getTotalPerksCount(),
              });
              this.callbacks.onResultSummary({
                mode: 'roguelike',
                won: this.rogueMode.stage > 5,
                headline: this.rogueMode.stage > 5 ? '♾️ 无尽狂想止步' : '💔 狂想闯关结束',
                subtitle: `止步第 ${this.rogueMode.stage} 关 · 构筑 ${this.rogueMode.getTotalPerksCount()} 层词条`,
                scoreText: `第 ${this.rogueMode.stage} 关`,
                coinsEarned: reward.coinsEarned,
                xpEarned: reward.xpEarned,
                maxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
                maxSpinRev: Math.round(this.sessionMaxSpinRev),
                highlightStatLabel: '收集词条',
                highlightStatValue: `${this.rogueMode.getTotalPerksCount()} 层`,
                newAchievements: reward.newAchievements,
                nextTourStage: null,
              });
            }
          }
          return;
        }

        if (won) this.sound.playCrowdCheer(true);
        this.refereeVoice.announceGame(
          won ? 'Player' : this.getRivalVoiceLabel(),
          this.matchMode.bestOfGames > 1,
        );
        const stageNum = this.mode === 'tour' ? this.lastPlayedTourStageNum : null;
        const playedStageDef = stageNum !== null ? getTournamentStage(stageNum) : null;
        const reward = this.profile.recordMatchComplete({
          won,
          playerScore,
          aiScore,
          longestRally,
          tourStage: stageNum,
        });
        this.announceAchievements(reward.newAchievements);

        // Immediately advance activeTourStage so even Space/click fallback moves to next stage!
        if (this.mode === 'tour' && won && reward.nextTourStage !== null) {
          this.pendingNextTourStage = reward.nextTourStage;
          this.activeTourStage = getTournamentStage(reward.nextTourStage);
        } else {
          this.pendingNextTourStage = null;
        }

        const headline = won
          ? stageNum === TOURNAMENT_STAGES.length
            ? '🏆 世界总冠军!'
            : playedStageDef !== null
              ? `🎉 通关 ${playedStageDef.title}`
              : '🎉 比赛获胜!'
          : '惜败一局 · 再接再厉';
        const subtitle =
          this.mode === 'tour' && playedStageDef
            ? `对手：${playedStageDef.rivalTitle} · ${playedStageDef.rivalName}`
            : `难度：${this.describeAiDiff(this.settings.aiDifficulty)} · ${this.matchMode.bestOfGames}局${Math.ceil(this.matchMode.bestOfGames / 2)}胜`;

        const summary: MatchResultSummary = {
          mode: this.mode === 'tour' ? 'tour' : 'match',
          won,
          headline,
          subtitle,
          scoreText,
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

    this.lanClient = new LanClient({
      onPeerJoined: (guestName) => {
        if (this.lanRole !== 'host' || !this.lanConfig) return;
        this.lanGuestName = (guestName || '对手 P2').slice(0, 16);
        this.lanConnected = true;
        this.lanWaitingRematch = false;
        this.lanOpponentRematch = false;
        this.callbacks.onLanStatusChange?.({ state: 'connected', message: `${this.lanGuestName} 已加入` });
        this.beginLanHostMatch();
      },
      onPeerLeft: () => {
        if (this.lanRole !== 'host') return;
        this.lanConnected = false;
        this.lanRttMs = null;
        this.callbacks.onLanStatusChange?.({ state: 'disconnected', message: '对手已断开连接' });
        if (this.mode === 'lan' && !this.inLobby) {
          this.paused = true;
          this.callbacks.onCallout({
            text: '对手已断开连接',
            subtext: '等待对方重连，或返回大厅',
            tone: 'warn',
            durationMs: 2600,
          });
          this.emitHud();
        }
      },
      onHostLeft: () => {
        if (this.lanRole !== 'guest') return;
        this.lanConnected = false;
        this.lanRttMs = null;
        this.callbacks.onLanStatusChange?.({ state: 'disconnected', message: '主机已关闭房间' });
        this.callbacks.onCallout({
          text: '主机已关闭房间',
          subtext: '已自动返回主大厅',
          tone: 'warn',
          durationMs: 2400,
        });
        this.lanRole = null;
        this.openLobby();
      },
      onWelcome: (payload) => {
        this.lanConfig = payload.config;
        this.lanHostName = payload.hostName || payload.config?.hostName || '主机 P1';
        this.lanConnected = true;
        this.callbacks.onLanStatusChange?.({ state: 'connected', message: `已连接主机 ${this.lanHostName}` });
      },
      onStart: (payload) => {
        this.beginLanGuestMatch(payload.config, payload.hostName, payload.guestName);
      },
      onState: (packet) => {
        if (this.mode === 'lan' && this.lanRole === 'guest') {
          this.applyLanStatePacket(packet);
        }
      },
      onGuestInput: (packet) => {
        if (this.mode === 'lan' && this.lanRole === 'host') {
          this.applyLanGuestInput(packet);
        }
      },
      onGuestServeAction: (packet) => {
        if (this.mode === 'lan' && this.lanRole === 'host') {
          this.handleLanGuestServeAction(packet);
        }
      },
      onEvent: (packet) => {
        if (this.mode === 'lan' && this.lanRole === 'guest') {
          this.applyLanEventPacket(packet);
        }
      },
      onRematch: () => {
        this.lanOpponentRematch = true;
        if (this.lanRole === 'host' && this.lanWaitingRematch) {
          this.beginLanHostMatch();
        } else if (this.lanRole === 'host') {
          this.callbacks.onCallout({
            text: `${this.lanGuestName} 请求再来一局`,
            subtext: '点击「再来一局」立即开始',
            tone: 'info',
            durationMs: 2200,
          });
          this.emitHud();
        } else {
          this.callbacks.onCallout({
            text: `${this.lanHostName} 已准备好`,
            subtext: '点击「再来一局」立即开始',
            tone: 'info',
            durationMs: 2200,
          });
          this.emitHud();
        }
      },
      onError: (message) => {
        this.callbacks.onLanStatusChange?.({ state: 'error', message });
        this.callbacks.onCallout({ text: '局域网提示', subtext: message, tone: 'warn', durationMs: 2400 });
      },
      onRttUpdate: (rttMs) => {
        this.lanRttMs = rttMs;
      },
    });

    const unlockOnce = () => {
      this.sound.unlock();
      this.refereeVoice.unlock();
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
      } else if (
        !this.inLobby &&
        !this.paused &&
        !this.replayManager.isPlaying() &&
        this.mode !== 'versus' &&
        !this.isServeInputPhase()
      ) {
        if (e.code === 'KeyQ' && !e.repeat) {
          this.triggerSkill('trick');
        } else if (e.code === 'KeyE' && !e.repeat) {
          this.triggerSkill('bullet');
        } else if (e.code === 'KeyR' && !e.repeat) {
          this.toggleTwiddle();
        } else if (e.code === 'Space' && !e.repeat && this.feverEnergy >= 100 && this.settings.feverEnabled) {
          e.preventDefault();
          this.triggerSkill('ultimate');
        }
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
  }

  private getRivalVoiceLabel(): string {
    if (this.mode === 'tour' && this.activeTourStage?.rivalVoiceName) {
      return this.activeTourStage.rivalVoiceName;
    }
    return this.matchMode.rivalLabel;
  }

  private describeAiDiff(diff: GameSettings['aiDifficulty']): string {
    return diff === 'rookie' ? '新手' : diff === 'club' ? '进阶' : diff === 'pro' ? '专业' : '大满贯';
  }

  private isMobileDevice(): boolean {
    if (typeof window === 'undefined') return false;
    return (
      window.matchMedia?.('(pointer: coarse)').matches ||
      Math.min(window.innerWidth, window.innerHeight) <= 640
    );
  }

  private applyGraphicsQuality(setting: GameSettings['graphicsQuality']): void {
    this.currentQualityTier =
      setting === 'auto' ? (this.isMobileDevice() ? 'medium' : 'high') : setting;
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
    if (this.lanRole === 'host') {
      void this.lanClient.stopHostSession();
    } else {
      this.lanClient.disconnect();
    }
    this.paddleController.detachInputElement();
    this.sceneManager.dispose();
  }

  openLobby(): void {
    this.inLobby = true;
    this.paused = false;
    if (this.mode === 'lan') {
      if (this.lanRole === 'host') {
        void this.lanClient.stopHostSession();
      } else {
        this.lanClient.disconnect();
      }
      this.lanRole = null;
      this.lanConnected = false;
      this.lanRttMs = null;
      this.lanWaitingRematch = false;
      this.lanOpponentRematch = false;
    }
    this.sceneManager.setPerspectiveSide('near', true);
    this.playerPaddleVis.setOpacity(this.settings.paddleOpacity);
    this.aiPaddleVis.setOpacity(1);
    this.paddleController.setServeHoldMode(false);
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

  setTouchDropShot(active: boolean): void {
    this.paddleController.setTouchDropShot(active);
  }

  setTouchServeSpinKey(key: ServeSpinKey): void {
    this.paddleController.setTouchServeSpinKey(key);
  }

  triggerTouchServe(highToss = false): void {
    this.sound.unlock();
    if (this.mode === 'lan' && this.lanRole === 'guest') {
      const spinKey = this.paddleController.getActiveServeSpinKey();
      if (this.guestMatchSnapshot.phase === 'SERVE_READY' && this.guestMatchSnapshot.server === 'ai') {
        this.lanClient.send({ type: 'guest_serve_action', action: 'toss', highToss, spinKey });
      } else if (this.guestMatchSnapshot.phase === 'SERVE_TOSS' && this.guestMatchSnapshot.server === 'ai') {
        this.lanClient.send({ type: 'guest_serve_action', action: 'strike', highToss, spinKey });
      } else {
        this.paddleController.triggerTouchServe(highToss);
      }
      return;
    }
    this.paddleController.triggerTouchServe(highToss);
  }

  async startLanHost(config: LanMatchConfig): Promise<LanHostStartResult> {
    this.lanRole = 'host';
    this.lanConfig = config;
    this.lanHostName = config.hostName || '主机 P1';
    this.lanConnected = false;
    this.lanRttMs = null;
    const res = await this.lanClient.startHostSession(config);
    if (!res.ok) {
      this.lanRole = null;
    } else {
      this.callbacks.onLanStatusChange?.({ state: 'waiting', message: '等待对手连接...' });
    }
    return res;
  }

  async stopLanHost(): Promise<void> {
    await this.lanClient.stopHostSession();
    this.lanRole = null;
    this.lanConnected = false;
    this.lanRttMs = null;
    if (this.mode === 'lan' && !this.inLobby) {
      this.openLobby();
    }
  }

  async joinLanMatch(wsUrl: string, guestName: string): Promise<{ ok: boolean; error?: string }> {
    this.lanRole = 'guest';
    this.lanGuestName = guestName.trim().slice(0, 16) || '对手 P2';
    this.lanConnected = false;
    this.lanRttMs = null;
    const res = await this.lanClient.connectAsGuest(wsUrl, this.lanGuestName);
    if (!res.ok) {
      this.lanRole = null;
    }
    return res;
  }

  requestLanRematch(): void {
    if (this.mode !== 'lan') return;
    this.lanWaitingRematch = true;
    this.lanClient.send({ type: 'lan_rematch' });
    if (this.lanRole === 'host' && this.lanOpponentRematch) {
      this.beginLanHostMatch();
    } else {
      this.callbacks.onCallout({
        text: '已请求再来一局',
        subtext: '等待对方确认...',
        tone: 'info',
        durationMs: 1800,
      });
      this.emitHud();
    }
  }

  private beginLanHostMatch(): void {
    const cfg = this.lanConfig;
    if (!cfg) return;
    this.mode = 'lan';
    this.lanRole = 'host';
    this.inLobby = false;
    this.paused = false;
    this.lanWaitingRematch = false;
    this.lanOpponentRematch = false;
    this.lanSendAccum = 0;
    this.matchOverGraceTimer = 0;
    this.feverEnergy = 0;
    this.p2FeverEnergy = 0;
    this.sessionMaxSpeedKmh = 0;
    this.sessionMaxSpinRev = 0;
    this.ballVisuals.clearTrail();
    this.ball = createBallState();
    this.recentLandings = [];
    this.paddleCooldowns = { player: 0, ai: 0 };
    this.netCooldown = 0;
    this.sceneManager.setArenaScoreboardVisible(true);
    this.sceneManager.setPerspectiveSide('near', true);
    this.sceneManager.applyTableTheme(getTableTheme(this.profile.getData().equippedTheme));
    this.playerPaddleVis.setOpacity(this.settings.paddleOpacity);
    this.aiPaddleVis.setOpacity(1);
    this.aiPaddleVis.setRivalColor('#38bdf8');
    this.aiPaddleVis.setScaleMultiplier(1.0);
    this.playerPaddleVis.setScaleMultiplier(1.0);
    this.refereeVis.setVisible(true);
    this.refereeVis.setStanding(false);
    this.matchMode.setHumanP2(true);
    this.matchMode.configureMatch(cfg.targetPoints, this.lanGuestName, cfg.bestOfGames);
    this.matchMode.reset();
    this.remoteGuestPaddle.pos = { x: 0, y: 1.02, z: -1.42 };
    this.remoteGuestPaddle.prevPos = { x: 0, y: 1.02, z: -1.42 };
    this.remoteGuestTargetPos = { x: 0, y: 1.02, z: -1.42 };
    this.remoteGuestDropShot = false;
    this.remoteGuestSpinCmd = 'none';
    this.remoteGuestServeSpinKey = 'none';

    this.lanClient.send({
      type: 'lan_start',
      config: cfg,
      hostName: this.lanHostName,
      guestName: this.lanGuestName,
    });
    this.callbacks.onCloseResult?.();
    this.callbacks.onLanMatchStarted?.('host');
    this.callbacks.onCallout({
      text: '🌐 局域网对战开始!',
      subtext: `${this.lanHostName} vs ${this.lanGuestName}（${cfg.bestOfGames}局/${cfg.targetPoints}分）`,
      tone: 'gold',
      durationMs: 1600,
    });
    this.emitHud();
  }

  private beginLanGuestMatch(config: LanMatchConfig, hostName: string, guestName: string): void {
    this.mode = 'lan';
    this.lanRole = 'guest';
    this.lanConfig = config;
    this.lanHostName = hostName || config.hostName || '主机 P1';
    this.lanGuestName = guestName || this.lanGuestName;
    this.inLobby = false;
    this.paused = false;
    this.lanWaitingRematch = false;
    this.lanOpponentRematch = false;
    this.lanSendAccum = 0;
    this.feverEnergy = 0;
    this.p2FeverEnergy = 0;
    this.sessionMaxSpeedKmh = 0;
    this.sessionMaxSpinRev = 0;
    this.ballVisuals.clearTrail();
    this.ball = createBallState();
    this.recentLandings = [];
    this.sceneManager.setArenaScoreboardVisible(true);
    this.sceneManager.setPerspectiveSide('far', true);
    this.sceneManager.applyTableTheme(getTableTheme(this.profile.getData().equippedTheme));
    this.playerPaddleVis.setOpacity(1);
    this.aiPaddleVis.setOpacity(this.settings.paddleOpacity);
    this.aiPaddleVis.setRivalColor('#38bdf8');
    this.aiPaddleVis.setScaleMultiplier(1.0);
    this.playerPaddleVis.setScaleMultiplier(1.0);
    this.refereeVis.setVisible(true);
    this.refereeVis.setStanding(false);
    this.guestMatchSnapshot = {
      phase: 'SERVE_READY',
      playerScore: 0,
      aiScore: 0,
      targetPoints: config.targetPoints,
      bestOfGames: config.bestOfGames,
      playerGames: 0,
      aiGames: 0,
      currentGameNumber: 1,
      gameHistory: [],
      server: 'player',
      isDeuce: false,
      isMatchPoint: false,
      winner: null,
      rallyHits: 0,
      longestRally: 0,
      servePrompt: null,
      rivalLabel: this.lanHostName,
    };
    this.remoteHostPaddle.pos = { x: 0, y: 1.02, z: 1.42 };
    this.remoteHostPaddle.prevPos = { x: 0, y: 1.02, z: 1.42 };
    this.remoteHostTargetPos = { x: 0, y: 1.02, z: 1.42 };
    this.callbacks.onCloseResult?.();
    this.callbacks.onLanMatchStarted?.('guest');
    this.callbacks.onCallout({
      text: '🌐 已进入对局!',
      subtext: `你（远端）vs ${this.lanHostName}（${config.bestOfGames}局/${config.targetPoints}分）`,
      tone: 'gold',
      durationMs: 1600,
    });
    this.emitHud();
  }

  private sendLanEvent(packet: LanEventPacket): void {
    if (this.mode === 'lan' && this.lanRole === 'host') {
      this.lanClient.send(packet);
    }
  }

  private applyLanGuestInput(packet: LanGuestInputPacket): void {
    this.remoteGuestTargetPos = { x: packet.p[0], y: packet.p[1], z: packet.p[2] };
    this.remoteGuestTargetVel = { x: packet.v[0], y: packet.v[1], z: packet.v[2] };
    this.remoteGuestTargetNormal = { x: packet.n[0], y: packet.n[1], z: packet.n[2] };
    this.remoteGuestPaddle.isForehand = Boolean(packet.fh);
    this.remoteGuestDropShot = Boolean(packet.ds);
    this.remoteGuestSpinCmd = packet.sc || 'none';
    this.remoteGuestServeSpinKey = packet.sk || 'none';
  }

  private handleLanGuestServeAction(packet: LanGuestServeActionPacket): void {
    if (this.matchMode.server !== 'ai') return;
    const cfg = this.lanConfig;
    if (packet.action === 'toss' && this.matchMode.phase === 'SERVE_READY') {
      if (
        this.matchMode.triggerPlayerToss(
          this.ball,
          this.remoteGuestPaddle.pos.x,
          this.remoteGuestPaddle.pos.z,
          false,
          Boolean(packet.highToss),
        )
      ) {
        this.ballVisuals.clearTrail();
        this.handleServeTossVisuals(Boolean(packet.highToss));
        this.sendLanEvent({
          type: 'lan_event',
          ev: 'serve_toss',
          point: serializeVec3(this.ball.pos),
          highToss: Boolean(packet.highToss),
        });
      }
    } else if (packet.action === 'strike' && this.matchMode.isTossStrikeWindowOpen()) {
      const res = this.matchMode.strikeTossedBallNow(
        this.ball,
        this.remoteGuestPaddle.vel.x,
        this.remoteGuestPaddle.vel.y,
        this.settings.assistLevel,
        packet.spinKey || this.remoteGuestServeSpinKey,
        'mouse',
        Boolean(cfg?.realisticSpin),
      );
      if (res.served) {
        this.handleServeLaunchedVisuals(
          res.impactSpeed,
          res.tangentialSpeed,
          res.perfect,
          res.serveSpinLabel,
          packet.spinKey || this.remoteGuestServeSpinKey,
        );
        this.sendLanEvent({
          type: 'lan_event',
          ev: 'serve_launch',
          point: serializeVec3(this.ball.pos),
          owner: 'ai',
          impactSpeed: res.impactSpeed,
          tangentialSpeed: res.tangentialSpeed,
          isPerfect: res.perfect,
          spinLabel: res.serveSpinLabel,
        });
      }
    }
  }

  private sendLanStatePacket(playerPaddle: PaddleState): void {
    const packet: LanStatePacket = {
      type: 'lan_state',
      t: performance.now(),
      ball: serializeBall(this.ball),
      hostPaddle: serializePaddle(playerPaddle),
      match: {
        ph: this.matchMode.phase,
        ps: this.matchMode.playerScore,
        as: this.matchMode.aiScore,
        tp: this.matchMode.targetPoints,
        bo: this.matchMode.bestOfGames,
        pg: this.matchMode.playerGames,
        ag: this.matchMode.aiGames,
        gh: this.matchMode.gameHistory.map((g) => [g.player, g.ai]),
        sv: this.matchMode.server,
        de: this.matchMode.getIsDeuce(),
        mp: this.matchMode.getIsMatchPoint(),
        wn: this.matchMode.winner,
        rh: this.matchMode.rallyHits,
        lr: this.matchMode.longestRally,
        ht: this.matchMode.getIsHighToss(),
        pw: this.matchMode.isPerfectTossWindow(),
        sw: this.matchMode.isTossStrikeWindowOpen(),
      },
      tele: { ...this.telemetry },
      p1Fever: Math.round(this.feverEnergy),
      p2Fever: Math.round(this.p2FeverEnergy),
    };
    this.lanClient.send(packet);
  }

  private applyLanStatePacket(packet: LanStatePacket): void {
    const wb = packet.ball;
    const prevVz = this.ball.vel.z;
    const newVz = wb.v[2];
    const snapHard =
      !this.ball.active ||
      !wb.a ||
      Math.sign(prevVz) !== Math.sign(newVz) ||
      Math.hypot(wb.p[0] - this.ball.pos.x, wb.p[1] - this.ball.pos.y, wb.p[2] - this.ball.pos.z) > 0.35;

    if (snapHard) {
      this.ball.pos = { x: wb.p[0], y: wb.p[1], z: wb.p[2] };
    } else {
      this.ball.pos.x += (wb.p[0] - this.ball.pos.x) * 0.65;
      this.ball.pos.y += (wb.p[1] - this.ball.pos.y) * 0.65;
      this.ball.pos.z += (wb.p[2] - this.ball.pos.z) * 0.65;
    }
    this.ball.vel = { x: wb.v[0], y: wb.v[1], z: wb.v[2] };
    this.ball.spin = { x: wb.s[0], y: wb.s[1], z: wb.s[2] };
    this.ball.active = wb.a;
    this.ball.resting = wb.r;
    this.ball.fadeOut = wb.f;
    this.ball.lastHitBy = wb.lb;
    this.ball.bouncesOnPlayer = wb.bp;
    this.ball.bouncesOnAI = wb.ba;
    this.ball.hitNet = wb.hn;
    this.ball.isServeBall = wb.sv;
    this.ball.isFeverShot = wb.fv;
    this.ball.isPerfectServe = wb.ps;
    this.ball.isDropShot = wb.ds;
    this.ball.skillColor = wb.sc;

    this.remoteHostTargetPos = {
      x: packet.hostPaddle.p[0],
      y: packet.hostPaddle.p[1],
      z: packet.hostPaddle.p[2],
    };
    this.remoteHostTargetVel = {
      x: packet.hostPaddle.v[0],
      y: packet.hostPaddle.v[1],
      z: packet.hostPaddle.v[2],
    };
    this.remoteHostTargetNormal = {
      x: packet.hostPaddle.n[0],
      y: packet.hostPaddle.n[1],
      z: packet.hostPaddle.n[2],
    };
    this.remoteHostPaddle.isForehand = packet.hostPaddle.fh;

    const wm = packet.match;
    let servePrompt: string | null = null;
    if (wm.ph === 'SERVE_READY' && wm.sv === 'ai') {
      servePrompt = this.paddleController.isTouchMode()
        ? '轻点画面 / 右下「发球」抛球'
        : '单击左键 / 空格 抛球（长按高抛）';
    } else if (wm.ph === 'SERVE_TOSS' && wm.sv === 'ai') {
      servePrompt = wm.pw
        ? '⚡ 完美时机！点击/挥拍击球！'
        : '球已抛起！点击或挥拍发球';
    }
    this.guestMatchSnapshot = {
      phase: wm.ph,
      playerScore: wm.ps,
      aiScore: wm.as,
      targetPoints: wm.tp,
      bestOfGames: wm.bo,
      playerGames: wm.pg,
      aiGames: wm.ag,
      currentGameNumber: wm.ph === 'MATCH_OVER' ? wm.gh.length : wm.gh.length + 1,
      gameHistory: wm.gh.map(([player, ai]) => ({ player, ai })),
      server: wm.sv,
      isDeuce: wm.de,
      isMatchPoint: wm.mp,
      winner: wm.wn,
      rallyHits: wm.rh,
      longestRally: wm.lr,
      servePrompt,
      rivalLabel: this.lanHostName,
    };
    this.guestStrikeWindowOpen = wm.sw;
    this.guestPerfectWindowOpen = wm.pw;

    this.telemetry = { ...packet.tele };
    this.feverEnergy = packet.p2Fever;
    this.p2FeverEnergy = packet.p1Fever;
  }

  private guestStrikeWindowOpen = false;
  private guestPerfectWindowOpen = false;

  private applyLanEventPacket(packet: LanEventPacket): void {
    const pt = packet.point
      ? { x: packet.point[0], y: packet.point[1], z: packet.point[2] }
      : { x: this.ball.pos.x, y: this.ball.pos.y, z: this.ball.pos.z };
    switch (packet.ev) {
      case 'paddle': {
        const isMe = packet.owner === 'ai';
        (isMe ? this.aiPaddleVis : this.playerPaddleVis).triggerImpactFlash();
        (isMe ? this.aiPaddleVis : this.playerPaddleVis).triggerAction(
          packet.isFever ? 'ultimate' : packet.isDrop ? 'drop_shot' : 'drive',
          pt.x >= 0 ? 1 : -1,
        );
        if (packet.isFever) {
          this.sound.playFeverSmash();
          this.sceneManager.addCameraShake(0.04);
          this.effects.spawnImpactBurst(pt, '#fbbf24', 24, 4.4);
        } else {
          this.sound.playPaddleHit(packet.impactSpeed ?? 6, packet.tangentialSpeed ?? 3, {
            panX: Math.max(-0.75, Math.min(0.75, -pt.x / 0.85)),
            isFarSide: !isMe,
          });
          this.effects.spawnImpactBurst(pt, packet.isDrop ? '#38bdf8' : '#fde68a', 10, 2.4);
        }
        break;
      }
      case 'table':
      case 'table_edge':
        this.sound.playTableBounce(packet.impactSpeed ?? 3, packet.ev === 'table_edge', {
          panX: Math.max(-0.75, Math.min(0.75, -pt.x / 0.85)),
          isFarSide: pt.z > 0,
        });
        this.effects.spawnTableRipple(pt, packet.ev === 'table_edge' ? '#f59e0b' : '#93c5fd');
        this.recentLandings.push({ x: pt.x, z: pt.z, by: this.ball.lastHitBy });
        if (this.recentLandings.length > 10) this.recentLandings.shift();
        break;
      case 'net':
      case 'net_cord':
        this.sound.playNetHit(packet.ev === 'net_cord');
        this.effects.spawnImpactBurst(pt, '#e2e8f0', 6, 1.2);
        break;
      case 'serve_toss':
        this.ballVisuals.clearTrail();
        this.sound.playBallToss();
        this.effects.spawnImpactBurst(pt, packet.highToss ? '#fbbf24' : '#38bdf8', 10, 2.0);
        break;
      case 'serve_launch':
        this.sound.playPaddleHit(packet.impactSpeed ?? 6.5, packet.tangentialSpeed ?? 4, {
          panX: Math.max(-0.75, Math.min(0.75, -pt.x / 0.85)),
          isFarSide: packet.owner !== 'ai',
        });
        if (packet.isPerfect) {
          this.sound.playTargetHit(true, 4);
          this.effects.spawnImpactBurst(pt, '#38bdf8', 22, 3.8);
          this.callbacks.onCallout({
            text: packet.spinLabel ? `⚡ 完美 · ${packet.spinLabel}` : '⚡ PERFECT SERVE!',
            tone: 'gold',
            durationMs: 1000,
          });
        }
        break;
      case 'point': {
        const iWon = packet.winner === 'ai';
        this.sound.playPointEvent(iWon);
        this.refereeVis.signalPoint(packet.winner ?? 'player');
        if ((packet.rallyHits ?? 0) >= 5) this.sceneManager.triggerCrowdCheer();
        break;
      }
      case 'game_over':
        this.sound.playCrowdCheer(false);
        break;
      case 'match_over': {
        const iWon = packet.winner === 'ai';
        this.sound.playCrowdCheer(true);
        this.lanWaitingRematch = false;
        this.lanOpponentRematch = false;
        const gh = packet.gameHistory ?? [];
        const scoreText =
          (this.lanConfig?.bestOfGames ?? 3) > 1
            ? `大比分 ${packet.aiGames ?? 0}:${packet.playerGames ?? 0}（${gh.map((g) => `${g.ai}-${g.player}`).join(' / ')}）`
            : `${packet.aiScore ?? 0} : ${packet.playerScore ?? 0}`;
        this.callbacks.onResultSummary({
          mode: 'lan',
          won: iWon,
          headline: iWon ? '🏆 对战获胜!' : `惜败 ${this.lanHostName}`,
          subtitle: `局域网联机 · ${this.lanConfig?.bestOfGames ?? 3}局${Math.ceil((this.lanConfig?.bestOfGames ?? 3) / 2)}胜制`,
          scoreText,
          coinsEarned: 0,
          xpEarned: 0,
          maxSpeedKmh: Math.round(packet.maxSpeedKmh ?? this.telemetry.speedKmh),
          maxSpinRev: Math.round(packet.maxSpinRev ?? this.telemetry.spinRevPerSec),
          highlightStatLabel: '最长对拉',
          highlightStatValue: `${packet.longestRally ?? 0} 拍`,
          newAchievements: [],
          nextTourStage: null,
        });
        break;
      }
      case 'callout':
        if (packet.calloutText) {
          this.callbacks.onCallout({
            text: packet.calloutText,
            subtext: packet.calloutSub,
            tone: packet.calloutTone ?? 'info',
            durationMs: 1100,
          });
        }
        break;
    }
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
      this.paddleController.consumeServeTrigger();
      this.matchOverGraceTimer = 0.65;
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
    this.lastPlayedTourStageNum = stage.stage;
    this.pendingNextTourStage = null;
    this.inLobby = false;
    this.paused = false;
    this.setMode('tour');
  }

  startRoguelikeRun(): void {
    this.rogueMode.startNewRun();
    this.mode = 'roguelike';
    this.inLobby = false;
    this.paused = true;
    this.sceneManager.setArenaScoreboardVisible(true);
    this.emitHud();
    this.callbacks.onRogueDraftOpen?.();
  }

  pickRoguePerk(id: RoguePerkId): void {
    if (!this.rogueMode.pickPerk(id)) return;
    this.paused = false;
    this.startCurrentRogueStage();
  }

  enterRogueEndless(): void {
    this.rogueMode.enterEndless();
    this.paused = true;
    this.emitHud();
    this.callbacks.onRogueDraftOpen?.();
  }

  cashOutRogueRun(): void {
    this.rogueMode.mainRunClearedPendingChoice = false;
    this.rogueMode.runActive = false;
    const reward = this.profile.recordRoguelikeComplete({
      stageReached: 5,
      clearedMainRun: true,
      perksCollected: this.rogueMode.getTotalPerksCount(),
    });
    this.callbacks.onResultSummary({
      mode: 'roguelike',
      won: true,
      headline: '👑 狂想大满贯通关!',
      subtitle: `击破狂想魔王 · 收集 ${this.rogueMode.getTotalPerksCount()} 层词条`,
      scoreText: '5/5 通关',
      coinsEarned: reward.coinsEarned,
      xpEarned: reward.xpEarned,
      maxSpeedKmh: Math.round(this.sessionMaxSpeedKmh),
      maxSpinRev: Math.round(this.sessionMaxSpinRev),
      highlightStatLabel: '收集词条',
      highlightStatValue: `${this.rogueMode.getTotalPerksCount()} 层`,
      newAchievements: reward.newAchievements,
      nextTourStage: null,
    });
  }

  private applyPerGameStartBuffs(): void {
    if (this.mode !== 'roguelike') return;
    const shieldStacks = this.rogueMode.getPerkStacks('start_shield');
    if (shieldStacks > 0) {
      this.shieldCharges = Math.max(this.shieldCharges, shieldStacks);
      this.shieldPermanent = true;
      this.shieldTimer = 0;
    }
    const turboStacks = this.rogueMode.getPerkStacks('energy_turbo');
    if (turboStacks > 0) {
      this.feverEnergy = Math.max(this.feverEnergy, Math.min(100, turboStacks * 35));
    }
  }

  private syncPlayerEquipmentVisuals(prof = this.profile.getData()): void {
    const blade = getPaddleSkin(prof.equippedPaddle);
    const fh = getRubberSheet(prof.forehandRubber ?? 'h3_neo');
    const bh = getRubberSheet(prof.backhandRubber ?? 't05');
    this.playerPaddleVis.applyEquipment(blade, fh, bh);
    this.playerPaddleVis.setTwiddled(this.isTwiddled);
  }

  private getActiveRubbers(prof = this.profile.getData()) {
    const fh = getRubberSheet(prof.forehandRubber ?? 'h3_neo');
    const bh = getRubberSheet(prof.backhandRubber ?? 't05');
    return this.isTwiddled ? { fh: bh, bh: fh } : { fh, bh };
  }

  toggleTwiddle(): void {
    if (this.inLobby || this.mode === 'versus') return;
    this.isTwiddled = !this.isTwiddled;
    this.playerPaddleVis.setTwiddled(this.isTwiddled);
    this.sound.playTwiddle();
    const { fh, bh } = this.getActiveRubbers();
    this.callbacks.onCallout({
      text: 'R 键倒板',
      subtext: `正手 ${fh.codeLabel}  /  反手 ${bh.codeLabel}`,
      tone: 'info',
      durationMs: 750,
    });
    this.emitHud();
  }

  private startCurrentRogueStage(): void {
    const cfg = this.rogueMode.getStageConfig();
    this.mode = 'roguelike';
    this.inLobby = false;
    this.paused = false;
    this.matchOverGraceTimer = 0;
    this.feverEnergy = 0;
    this.armedSkill = 'none';
    this.armedSkillTimer = 0;
    this.bulletTimeRemaining = 0;
    this.shieldCharges = 0;
    this.shieldTimer = 0;
    this.shieldPermanent = false;
    this.powerCounterTimer = 0;
    this.lastPlayerShotWasChop = false;
    this.rogueMode.activeRings = [];
    this.ballVisuals.clearTrail();
    this.ball = createBallState();
    this.recentLandings = [];
    this.aiOpponent.reset();
    this.aiOpponent.setSpinStyle(cfg.spinStyle);
    this.aiOpponent.setSpeedMult(this.rogueMode.getAiSpeedMult());
    this.aiOpponent.setExtraReactionDelay(this.rogueMode.getPerkStacks('gravity_chaos') > 0 ? 0.065 : 0);
    this.sceneManager.applyTableTheme(getTableTheme(cfg.tableTheme));
    this.aiPaddleVis.setRivalColor(cfg.rivalPaddleColor);
    this.syncPlayerEquipmentVisuals();
    this.matchMode.setHumanP2(false);
    this.matchMode.configureMatch(cfg.targetPoints, cfg.rivalName, cfg.bestOfGames);
    this.matchMode.reset();
    this.refereeVis.setVisible(true);
    this.refereeVis.setStanding(false);
    this.applyPerGameStartBuffs();
    this.callbacks.onCallout({
      text: cfg.title,
      subtext: `${cfg.mutatorText}（${cfg.bestOfGames}局${Math.ceil(cfg.bestOfGames / 2)}胜 · ${cfg.targetPoints}分）`,
      tone: 'gold',
      durationMs: 1700,
    });
    this.emitHud();
  }

  continueAfterMatchOver(): void {
    if (this.mode === 'tour' && this.pendingNextTourStage !== null) {
      this.startTourStage(this.pendingNextTourStage);
    } else if (this.mode === 'roguelike') {
      if (this.rogueMode.awaitingDraft || this.rogueMode.mainRunClearedPendingChoice) {
        this.callbacks.onRogueDraftOpen?.();
      } else {
        this.startRoguelikeRun();
      }
    } else {
      this.replayCurrentStageExplicit();
    }
  }

  replayCurrentStageExplicit(): void {
    if (this.mode === 'tour') {
      this.startTourStage(this.lastPlayedTourStageNum);
    } else if (this.mode === 'roguelike') {
      this.startRoguelikeRun();
    } else {
      this.restartCurrentMode();
    }
  }

  setSkillLoadout(patch: Partial<SkillLoadout>): SkillLoadout {
    const next = this.profile.setSkillLoadout(patch);
    this.armedSkill = 'none';
    this.armedSkillTimer = 0;
    this.emitHud();
    return next;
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
    if (mode === 'roguelike') {
      this.startRoguelikeRun();
      return;
    }

    if (mode !== 'lan' && this.lanRole) {
      if (this.lanRole === 'host') void this.lanClient.stopHostSession();
      else this.lanClient.disconnect();
      this.lanRole = null;
      this.lanConnected = false;
      this.lanRttMs = null;
    }
    this.sceneManager.setPerspectiveSide('near', true);
    this.playerPaddleVis.setOpacity(this.settings.paddleOpacity);
    this.aiPaddleVis.setOpacity(1);
    this.mode = mode;
    this.inLobby = false;
    this.paused = false;
    this.paddleController.setServeHoldMode(false);
    this.sceneManager.setArenaScoreboardVisible(true);
    this.feverEnergy = 0;
    this.p2FeverEnergy = 0;
    this.armedSkill = 'none';
    this.armedSkillTimer = 0;
    this.bulletTimeRemaining = 0;
    this.shieldCharges = 0;
    this.shieldTimer = 0;
    this.shieldPermanent = false;
    this.powerCounterTimer = 0;
    this.matchOverGraceTimer = 0;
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
    this.aiOpponent.setSpeedMult(1.0);
    this.aiOpponent.setExtraReactionDelay(0);
    this.playerPaddleVis.setScaleMultiplier(1.0);
    this.aiPaddleVis.setScaleMultiplier(1.0);
    this.p2PaddleController.resetFilters();
    this.paddleCooldowns = { player: 0, ai: 0 };
    this.netCooldown = 0;
    this.matchMode.setHumanP2(mode === 'versus');
    this.refereeVis.setVisible(mode === 'tour' || mode === 'match' || mode === 'versus');
    this.refereeVis.setStanding(false);

    const prof = this.profile.getData();
    this.syncPlayerEquipmentVisuals(prof);

    if (mode === 'tour') {
      const stage = this.activeTourStage ?? getTournamentStage(prof.unlockedTourStage);
      this.activeTourStage = stage;
      this.lastPlayedTourStageNum = stage.stage;
      this.pendingNextTourStage = null;
      this.sceneManager.applyTableTheme(getTableTheme(stage.tableTheme));
      this.aiPaddleVis.setRivalColor(stage.rivalPaddleColor);
      this.aiOpponent.setSpinStyle(stage.spinStyle);
      this.matchMode.configureMatch(stage.targetPoints, stage.rivalName, stage.bestOfGames);
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: stage.title,
        subtext: `${stage.rivalTitle} · ${stage.rivalName}（${stage.bestOfGames}局${Math.ceil(stage.bestOfGames / 2)}胜 · ${stage.targetPoints}分制）`,
        tone: 'gold',
        durationMs: 1600,
      });
    } else if (mode === 'match') {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      this.aiPaddleVis.setRivalColor('#dc2626');
      this.aiOpponent.setSpinStyle('balanced');
      this.matchMode.configureMatch(11, 'AI', this.settings.matchBestOf);
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: `${this.settings.matchBestOf}局${Math.ceil(this.settings.matchBestOf / 2)}胜 快战`,
        subtext: '规范抛球先跳本方台 · W上旋 S削球/搓短 A/D侧旋！',
        tone: 'info',
        durationMs: 1300,
      });
    } else if (mode === 'versus') {
      this.sceneManager.applyTableTheme(getTableTheme(prof.equippedTheme));
      this.aiPaddleVis.setRivalColor('#38bdf8');
      this.matchMode.configureMatch(this.versusConfig.targetPoints, 'P2', this.versusConfig.bestOfGames ?? 3);
      this.matchMode.reset();
      this.callbacks.onCallout({
        text: '⚔️ 本地双人对战!',
        subtext: `P1 鼠标 · P2 混合体感 · ${this.versusConfig.bestOfGames ?? 3}局制/${this.versusConfig.targetPoints}分`,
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
      this.syncPlayerEquipmentVisuals();
      this.announceAchievements(res.newAchievements);
      this.emitHud();
    }
    return res;
  }

  buyOrEquipRubber(id: RubberId, side: 'fh' | 'bh'): { ok: boolean; reason?: string } {
    const res = this.profile.buyOrEquipRubber(id, side);
    if (res.ok) {
      this.syncPlayerEquipmentVisuals();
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
    this.refereeVoice.setVolume(this.settings.masterVolume);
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
    if (this.mode === 'lan' && this.lanRole === 'guest') {
      const spinKey = this.paddleController.getActiveServeSpinKey();
      if (this.guestMatchSnapshot.phase === 'SERVE_READY' && this.guestMatchSnapshot.server === 'ai') {
        this.lanClient.send({ type: 'guest_serve_action', action: 'toss', highToss: false, spinKey });
      } else if (this.guestMatchSnapshot.phase === 'SERVE_TOSS' && this.guestMatchSnapshot.server === 'ai') {
        this.lanClient.send({ type: 'guest_serve_action', action: 'strike', highToss: false, spinKey });
      }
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
      this.mode === 'roguelike' ||
      this.mode === 'versus' ||
      (this.mode === 'lan' && this.lanRole === 'host') ||
      (this.mode === 'tutorial' && !this.tutorialFeedActive);

    if (isServeMode) {
      if (this.matchMode.phase === 'MATCH_OVER') {
        if (this.matchOverGraceTimer > 0) return;
        this.callbacks.onCloseResult?.();
        this.continueAfterMatchOver();
      } else if (
        this.matchMode.phase === 'SERVE_READY' &&
        (this.matchMode.server === 'player' || this.mode === 'versus')
      ) {
        if (this.matchMode.triggerPlayerToss(this.ball, pad.pos.x, pad.pos.z)) {
          this.paddleController.setServeHoldMode(false);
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
            spinKey,
          );
        }
      }
    } else if (this.mode === 'practice' || this.mode === 'tutorial') {
      this.practiceMode.fireNow(this.ball, this.getEffectiveRealisticSpin());
    }
  }

  private handleServeTossVisuals(highToss = false): void {
    const isP2 = this.mode === 'versus' && this.matchMode.server === 'ai';
    const handSign = this.settings.handedness === 'left' ? -1 : 1;
    (isP2 ? this.aiPaddleVis : this.playerPaddleVis).triggerAction('serve_toss', handSign);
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

  private getEffectivePaddleTrait(): PaddleTrait {
    if (this.mode === 'versus') {
      return getPaddleSkin('classic').trait;
    }
    const base = getPaddleSkin(this.profile.getData().equippedPaddle).trait;
    const loadout = this.profile.getSkillLoadout();
    if (loadout.slotUlt === 'auto_paddle') return base;
    const ultDef = getUltimateSkill(loadout.slotUlt);
    if (ultDef.style === 'auto') return base;
    return {
      ...base,
      ultimateStyle: ultDef.style,
      ultimateName: ultDef.name,
      ultimateDesc: ultDef.description,
    };
  }

  private isServeInputPhase(): boolean {
    const isMatchLike =
      this.mode === 'match' || this.mode === 'tour' || this.mode === 'versus' || this.mode === 'roguelike';
    const isTutorialServe = this.mode === 'tutorial' && !this.tutorialFeedActive;
    if (!isMatchLike && !isTutorialServe) return false;
    return (
      this.matchMode.phase === 'SERVE_READY' ||
      this.matchMode.phase === 'SERVE_TOSS' ||
      this.matchMode.phase === 'MATCH_OVER'
    );
  }

  private shouldAutoFireFever(): boolean {
    return this.settings.autoFeverSmash || this.settings.controlMode === 'camera';
  }

  private getEffectiveSkillCost(def: TacticalSkillDef): number {
    return this.mode === 'roguelike' ? this.rogueMode.getSkillCost(def.cost) : def.cost;
  }

  triggerSkill(skill: 'trick' | 'bullet' | 'ultimate'): boolean {
    if (
      this.inLobby ||
      this.paused ||
      this.replayManager.isPlaying() ||
      !this.settings.feverEnabled ||
      this.mode === 'versus'
    ) {
      return false;
    }
    const trait = this.getEffectivePaddleTrait();
    const loadout = this.profile.getSkillLoadout();

    if (skill === 'ultimate') {
      if (this.armedSkill === 'ultimate') {
        this.armedSkill = 'none';
        this.armedSkillTimer = 0;
        this.emitHud();
        return false;
      }
      if (this.feverEnergy < 100) {
        this.callbacks.onCallout({
          text: '终极必杀未满 (需 100)',
          subtext: `当前能量 ${Math.round(this.feverEnergy)}%`,
          tone: 'warn',
          durationMs: 750,
        });
        return false;
      }
      this.armedSkill = 'ultimate';
      this.armedSkillTimer = 8.0;
      this.sound.playAchievementUnlock();
      this.callbacks.onCallout({
        text: `🔥 ${trait.ultimateName} 已蓄势!`,
        subtext: '下一拍轰出专属必杀球!',
        tone: 'gold',
        durationMs: 1000,
      });
      this.emitHud();
      return true;
    }

    const def = getTacticalSkill(skill === 'trick' ? loadout.slotQ : loadout.slotE);
    const cost = this.getEffectiveSkillCost(def);
    const mapArmed: ArmedSkillId =
      def.id === 'trick_shot'
        ? 'trick'
        : def.id === 'frost_chop'
          ? 'frost_chop'
          : def.id === 'gravity_well'
            ? 'gravity_well'
            : def.id === 'net_cord_magic'
              ? 'net_cord_magic'
              : def.id === 'banana_flick'
                ? 'banana_flick'
                : 'none';

    if (def.kind === 'armed_shot' && mapArmed !== 'none') {
      if (this.armedSkill === mapArmed) {
        this.armedSkill = 'none';
        this.armedSkillTimer = 0;
        this.emitHud();
        return false;
      }
      if (this.feverEnergy < cost) {
        this.callbacks.onCallout({
          text: `能量不足 (需 ${cost})`,
          subtext: `当前能量 ${Math.round(this.feverEnergy)}%`,
          tone: 'warn',
          durationMs: 750,
        });
        return false;
      }
      this.armedSkill = mapArmed;
      this.armedSkillCost = cost;
      this.armedSkillTimer = 5.0;
      this.sound.playTrickShot();
      this.callbacks.onCallout({
        text: `${def.icon} ${def.name} 就绪!`,
        subtext: def.description,
        tone: 'info',
        durationMs: 950,
      });
      this.emitHud();
      return true;
    }

    // Instant skills
    if (this.feverEnergy < cost) {
      this.callbacks.onCallout({
        text: `能量不足 (需 ${cost})`,
        subtext: `当前能量 ${Math.round(this.feverEnergy)}%`,
        tone: 'warn',
        durationMs: 750,
      });
      return false;
    }

    if (def.id === 'bullet_time') {
      if (this.bulletTimeRemaining > 0.05) return false;
      const dur =
        trait.bulletTimeSec + (this.mode === 'roguelike' ? this.rogueMode.getBulletTimeBonusSec() : 0);
      this.feverEnergy = Math.max(0, this.feverEnergy - cost);
      this.bulletTimeDuration = dur;
      this.bulletTimeRemaining = dur;
      this.sound.playBulletTime(true);
      this.callbacks.onCallout({
        text: '⏱️ 子弹时间!',
        subtext: `时缓 ${dur.toFixed(1)}s · 挥拍速度不受影响`,
        tone: 'info',
        durationMs: 950,
      });
    } else if (def.id === 'guard_shield') {
      this.feverEnergy = Math.max(0, this.feverEnergy - cost);
      this.shieldCharges = Math.min(2, this.shieldCharges + 1);
      if (!this.shieldPermanent) this.shieldTimer = 12.0;
      this.sound.playShieldSave();
      this.callbacks.onCallout({
        text: '🛡️ 能量护盾展开!',
        subtext: `可抵挡失分 (${this.shieldCharges} 层)`,
        tone: 'good',
        durationMs: 950,
      });
    } else if (def.id === 'power_counter') {
      this.feverEnergy = Math.max(0, this.feverEnergy - cost);
      this.powerCounterTimer = 3.5;
      this.sound.playSpinCounter();
      this.callbacks.onCallout({
        text: '⚡ 雷霆反击就绪!',
        subtext: '3.5s 内击球无视旋转并轰出破防爆抽！',
        tone: 'gold',
        durationMs: 950,
      });
    }
    this.emitHud();
    return true;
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
    const mult =
      this.getEffectivePaddleTrait().energyGainMult *
      (this.mode === 'roguelike' ? this.rogueMode.getEnergyGainMult() : 1);
    const wasReady = this.feverEnergy >= 100;
    this.feverEnergy = Math.max(0, Math.min(100, this.feverEnergy + amount * mult));
    if (!wasReady && this.feverEnergy >= 100) {
      const ultName = this.getEffectivePaddleTrait().ultimateName;
      this.callbacks.onCallout({
        text: `🔥 ${ultName} 就绪!`,
        subtext: this.shouldAutoFireFever()
          ? '下一拍自动释放专属必杀球'
          : '按 Space 主动蓄势必杀，或用 Q / E 战术技能',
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
    spinKey: import('../types').ServeSpinKey = 'none',
  ): void {
    const isP2 = this.mode === 'versus' && this.matchMode.server === 'ai';
    // Prevent same-frame secondary paddle collision from hijacking the legal serve trajectory!
    this.paddleCooldowns[isP2 ? 'ai' : 'player'] = 0.18;
    const serverVis = isP2 ? this.aiPaddleVis : this.playerPaddleVis;
    serverVis.triggerImpactFlash();
    const handSign = this.settings.handedness === 'left' ? -1 : 1;
    const serveAction = isPerfect
      ? 'serve_perfect'
      : spinKey === 'backspin' || spinKey === 'side_backspin'
        ? 'serve_backspin'
        : spinKey === 'left_sidespin' || spinKey === 'right_sidespin'
          ? 'serve_sidespin'
          : 'serve_topspin';
    const serveDir = spinKey === 'right_sidespin' ? -handSign : handSign;
    serverVis.triggerAction(serveAction, serveDir);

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
      this.sound.playPaddleHit(impactSpeed, tangentialSpeed, {
        panX: Math.max(-0.75, Math.min(0.75, this.ball.pos.x / 0.85)),
        isFarSide: isP2,
      });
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
    if (this.mode === 'roguelike') {
      return this.rogueMode.getStageConfig().difficulty;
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

    if (this.mode === 'lan' && this.lanRole === 'guest') {
      this.frameLanGuest(nowSec, dt);
      return;
    }

    const isLanHost = this.mode === 'lan' && this.lanRole === 'host';
    const isVersus = this.mode === 'versus';
    const isRogue = this.mode === 'roguelike';
    const isTutorial = this.mode === 'tutorial';
    const isTutorialServe = isTutorial && !this.tutorialFeedActive;
    const isMatchLike = this.mode === 'match' || this.mode === 'tour' || isVersus || isRogue || isLanHost;
    const effectiveRealSpin = isLanHost
      ? Boolean(this.lanConfig?.realisticSpin)
      : this.getEffectiveRealisticSpin();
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
    const p1ServeReadyHold =
      (isMatchLike || isTutorialServe) &&
      !this.paddleController.calibration.isCalibrating() &&
      this.matchMode.phase === 'SERVE_READY' &&
      (this.matchMode.server === 'player' || isVersus);
    this.paddleController.setServeHoldMode(p1ServeReadyHold);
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
    // 2b. Player 2 paddle (in versus mode, ALWAYS hybrid camera; in LAN host, interpolate remote guest!)
    if (isLanHost) {
      const rp = this.remoteGuestPaddle;
      rp.prevPos.x = rp.pos.x;
      rp.prevPos.y = rp.pos.y;
      rp.prevPos.z = rp.pos.z;
      rp.prevNormal.x = rp.normal.x;
      rp.prevNormal.y = rp.normal.y;
      rp.prevNormal.z = rp.normal.z;
      const alpha = Math.min(1, dt * 28);
      rp.pos.x += (this.remoteGuestTargetPos.x - rp.pos.x) * alpha;
      rp.pos.y += (this.remoteGuestTargetPos.y - rp.pos.y) * alpha;
      rp.pos.z += (this.remoteGuestTargetPos.z - rp.pos.z) * alpha;
      rp.vel.x = this.remoteGuestTargetVel.x;
      rp.vel.y = this.remoteGuestTargetVel.y;
      rp.vel.z = this.remoteGuestTargetVel.z;
      rp.normal.x = this.remoteGuestTargetNormal.x;
      rp.normal.y = this.remoteGuestTargetNormal.y;
      rp.normal.z = this.remoteGuestTargetNormal.z;
    }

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

    // Bullet Time, Shield, Power Counter & Armed Skill timers (real dt so UI & input stay crisp!)
    if (this.matchOverGraceTimer > 0) {
      this.matchOverGraceTimer = Math.max(0, this.matchOverGraceTimer - dt);
    }
    if (this.bulletTimeRemaining > 0) {
      this.bulletTimeRemaining = Math.max(0, this.bulletTimeRemaining - dt);
      if (this.bulletTimeRemaining === 0) {
        this.sound.playBulletTime(false);
      }
    }
    if (this.shieldTimer > 0 && !this.shieldPermanent) {
      this.shieldTimer = Math.max(0, this.shieldTimer - dt);
      if (this.shieldTimer === 0) {
        this.shieldCharges = 0;
      }
    }
    if (this.powerCounterTimer > 0) {
      this.powerCounterTimer = Math.max(0, this.powerCounterTimer - dt);
    }
    if (this.armedSkill !== 'none') {
      this.armedSkillTimer = Math.max(0, this.armedSkillTimer - dt);
      if (this.armedSkillTimer === 0) {
        this.armedSkill = 'none';
      }
    }
    const bulletTimeActive = this.bulletTimeRemaining > 0 && !isVersus;
    const simDt = bulletTimeActive ? dt * 0.42 : dt;

    if (isRogue) {
      this.rogueMode.tickRings(
        simDt,
        this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT',
      );
      this.playerPaddleVis.setScaleMultiplier(this.rogueMode.getPlayerPaddleScale());
      this.aiPaddleVis.setScaleMultiplier(this.rogueMode.getAiPaddleScale());
    }

    // 3. Mode timers, 2-step Toss -> Hit serve & AI update
    if ((isMatchLike || isTutorialServe) && !this.paddleController.calibration.isCalibrating()) {
      if (
        this.ball.active &&
        (this.matchMode.phase === 'MATCH_OVER' ||
          this.matchMode.phase === 'POINT_END' ||
          this.matchMode.phase === 'GAME_END')
      ) {
        const nextFade = Math.max(0, (this.ball.fadeOut ?? 1) - dt * 2.8);
        this.ball.fadeOut = nextFade;
        if (nextFade <= 0.02) {
          this.ball.active = false;
          this.ballVisuals.clearTrail();
        }
      }

      if (isMatchLike && this.matchMode.phase === 'MATCH_OVER' && tossTriggered) {
        if (this.matchOverGraceTimer <= 0) {
          this.callbacks.onCloseResult?.();
          this.continueAfterMatchOver();
        }
        return;
      }

      if (isTutorialServe) {
        this.matchMode.server = 'player';
        if (this.matchMode.phase === 'POINT_END') {
          this.matchMode.phase = 'SERVE_READY';
          this.ball.active = false;
        }
      }

      const activeServerPad = isLanHost && this.matchMode.server === 'ai'
        ? this.remoteGuestPaddle
        : isVersus && this.matchMode.server === 'ai' && p2Update
          ? p2Update.paddle
          : playerPaddle;
      const { requestAIServe } = this.matchMode.tick(simDt, this.ball, activeServerPad.pos.x);
      if (
        !isVersus &&
        !isLanHost &&
        !isTutorialServe &&
        requestAIServe &&
        this.aiOpponent.performServe(this.ball, aiDiff, effectiveRealSpin)
      ) {
        this.replayManager.resetPointMeta();
        this.ballVisuals.clearTrail();
        this.matchMode.markAIServeLaunched();
        this.aiPaddleVis.triggerImpactFlash();
        this.aiPaddleVis.triggerAction('serve_topspin', 1);
        this.sound.playPaddleHit(6.5, 4, {
          panX: Math.max(-0.75, Math.min(0.75, this.ball.pos.x / 0.85)),
          isFarSide: true,
        });
      }

      const serverIsP2 = (isVersus || isLanHost) && this.matchMode.server === 'ai';
      const serverTossTriggered = serverIsP2
        ? isLanHost
          ? false
          : Boolean(p2Update?.tossTriggered || tossTriggered)
        : tossTriggered;
      const spinKey = serverIsP2 && isLanHost
        ? this.remoteGuestServeSpinKey
        : this.paddleController.getActiveServeSpinKey();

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
            this.paddleController.setServeHoldMode(false);
            this.replayManager.resetPointMeta();
            this.ballVisuals.clearTrail();
            this.handleServeTossVisuals(serverIsP2 ? Boolean(p2Update?.highToss) : highToss);
            if (isLanHost) {
              this.sendLanEvent({
                type: 'lan_event',
                ev: 'serve_toss',
                point: serializeVec3(this.ball.pos),
                highToss: serverIsP2 ? Boolean(p2Update?.highToss) : highToss,
              });
            }
          }
        }
      } else if (
        this.matchMode.phase === 'SERVE_TOSS' &&
        (this.matchMode.server === 'player' || isVersus || isLanHost)
      ) {
        if (this.matchMode.isTossStrikeWindowOpen()) {
          const ctrlMode = serverIsP2 ? (isLanHost ? 'mouse' : 'camera') : this.settings.controlMode;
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
              spinKey,
            );
            if (isLanHost) {
              this.sendLanEvent({
                type: 'lan_event',
                ev: 'serve_launch',
                point: serializeVec3(this.ball.pos),
                owner: this.matchMode.server,
                impactSpeed: hit.impactSpeed,
                tangentialSpeed: hit.tangentialSpeed,
                isPerfect: hit.perfect,
                spinLabel: hit.serveSpinLabel,
              });
            }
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
                spinKey,
              );
              if (isLanHost) {
                this.sendLanEvent({
                  type: 'lan_event',
                  ev: 'serve_launch',
                  point: serializeVec3(this.ball.pos),
                  owner: this.matchMode.server,
                  impactSpeed: clickHit.impactSpeed,
                  tangentialSpeed: clickHit.tangentialSpeed,
                  isPerfect: clickHit.perfect,
                  spinLabel: clickHit.serveSpinLabel,
                });
              }
            }
          }
        }
      }

      if (!isVersus && !isLanHost && !isTutorialServe) {
        this.aiOpponent.update(
          simDt,
          this.ball,
          aiDiff,
          this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT',
          effectiveRealSpin,
        );
      }
    } else if (this.mode === 'arcade') {
      this.arcadeMode.tick(simDt, this.ball, effectiveRealSpin);
    } else if (this.mode === 'practice') {
      this.practiceMode.tick(simDt, this.ball, effectiveRealSpin);
      if (this.practiceMode.stats.streak >= 10) {
        const unlocked = this.profile.recordPracticeStreak(this.practiceMode.stats.streak);
        this.announceAchievements(unlocked);
      }
    } else if (isTutorial && this.tutorialFeedActive) {
      if (this.tutorialMode.lessonIndex === 3 && !this.ball.active) {
        const presets: SpinPreset[] = ['backspin', 'leftspin', 'rightspin', 'topspin'];
        this.practiceMode.applyPreset(presets[this.tutorialSpinIdx % presets.length]);
      }
      this.practiceMode.tick(simDt, this.ball, effectiveRealSpin);
    }

    // 4. Fixed physics loop
    const farPaddle = isLanHost
      ? this.remoteGuestPaddle
      : isVersus && p2Update
        ? p2Update.paddle
        : this.aiOpponent.getState();
    const useTwoPaddles = isMatchLike && !isTutorialServe;
    const isHumanP2 = isVersus || isLanHost;

    if (this.hitStopTimer > 0) {
      this.hitStopTimer = Math.max(0, this.hitStopTimer - dt);
    } else {
      this.physicsAccumulator += simDt;
      const paddles = useTwoPaddles ? [playerPaddle, farPaddle] : [playerPaddle];
      const activeTrait = this.getEffectivePaddleTrait();
      const playerDropShot =
        !isVersus &&
        !this.isServeInputPhase() &&
        this.paddleController.isDropShotRequested();
      const playerSpinCmd =
        !isVersus && !this.isServeInputPhase()
          ? this.paddleController.getRallySpinCommand()
          : 'none';
      const activeSkillShot:
        | 'none'
        | 'trick'
        | 'frost_chop'
        | 'gravity_well'
        | 'power_counter'
        | 'net_cord_magic'
        | 'banana_flick' =
        !isVersus && this.powerCounterTimer > 0
          ? 'power_counter'
          : !isVersus && this.armedSkill === 'trick'
            ? 'trick'
            : !isVersus && this.armedSkill === 'frost_chop'
              ? 'frost_chop'
              : !isVersus && this.armedSkill === 'gravity_well'
                ? 'gravity_well'
                : !isVersus && this.armedSkill === 'net_cord_magic'
                  ? 'net_cord_magic'
                  : !isVersus && this.armedSkill === 'banana_flick'
                    ? 'banana_flick'
                    : 'none';
      const activeRubbers = !isVersus ? this.getActiveRubbers() : undefined;
      const playerUltArmed =
        !isVersus &&
        !isLanHost &&
        this.isFeverReady('player') &&
        (this.armedSkill === 'ultimate' || this.shouldAutoFireFever());
      const hostFeverReady =
        isLanHost && Boolean(this.lanConfig?.feverEnabled) && this.feverEnergy >= 100;
      const guestFeverReady =
        isLanHost && Boolean(this.lanConfig?.feverEnabled) && this.p2FeverEnergy >= 100;
      const spinBoostMult = isRogue ? this.rogueMode.getSpinBoostMult() : 1.0;
      const rallyAccelBoost =
        isRogue && this.rogueMode.getPerkStacks('accelerate_rally') > 0
          ? Math.min(1.36, 1 + this.matchMode.rallyHits * 0.04)
          : 1.0;
      const gravityChaosBoost =
        isRogue && this.rogueMode.getPerkStacks('gravity_chaos') > 0 ? 1.1 : 1.0;
      const speedBoostMult = rallyAccelBoost * gravityChaosBoost;
      const p1Scale = isRogue ? this.rogueMode.getPlayerPaddleScale() : 1.0;
      const aiScale = isRogue ? this.rogueMode.getAiPaddleScale() : 1.0;
      const baseP1Radius = playerPaddle.radius;
      const baseAiRadius = farPaddle.radius;
      playerPaddle.radius = baseP1Radius * p1Scale;
      if (!isVersus) farPaddle.radius = baseAiRadius * aiScale;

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
        applyAirWobble(this.ball, FIXED_DT);

        const isDeadPhase =
          isMatchLike &&
          (this.matchMode.phase === 'POINT_END' ||
            this.matchMode.phase === 'GAME_END' ||
            this.matchMode.phase === 'MATCH_OVER');
        const colRes = stepCollisions({
          ball: this.ball,
          prevBallPos: prevPos,
          paddles,
          paddleCooldowns: this.paddleCooldowns,
          netCooldown: this.netCooldown,
          assistLevel: this.settings.assistLevel,
          targets: this.mode === 'arcade' ? this.arcadeMode.targets : undefined,
          feverReady: isLanHost ? hostFeverReady : playerUltArmed,
          dropShot: playerDropShot,
          rallySpinCommand: playerSpinCmd,
          activeSkillShot: isLanHost ? 'none' : activeSkillShot,
          spinBoostMult,
          speedBoostMult,
          paddleTrait: isLanHost ? undefined : activeTrait,
          forehandRubber: isLanHost ? undefined : activeRubbers?.fh,
          backhandRubber: isLanHost ? undefined : activeRubbers?.bh,
          rallyHits: this.matchMode.rallyHits,
          lastPlayerShotWasChop: this.lastPlayerShotWasChop,
          bulletTimeActive,
          aiPaddlePosX: isMatchLike && !isHumanP2 ? farPaddle.pos.x : undefined,
          aiPaddlePosZ: isMatchLike && !isHumanP2 ? farPaddle.pos.z : undefined,
          isP2Human: isHumanP2,
          p2FeverReady: isLanHost ? guestFeverReady : isVersus && this.isFeverReady('ai'),
          p2DropShot: isLanHost ? this.remoteGuestDropShot : undefined,
          p2RallySpinCommand: isLanHost ? this.remoteGuestSpinCmd : undefined,
          ignorePlayerPaddle:
            isDeadPhase ||
            ((isMatchLike || isTutorialServe) &&
              (this.matchMode.phase === 'SERVE_TOSS' || this.matchMode.phase === 'SERVE_READY')),
          ignoreAIPaddle: isDeadPhase
            ? true
            : isHumanP2
              ? this.matchMode.phase === 'SERVE_TOSS' || this.matchMode.phase === 'SERVE_READY'
              : this.ball.bouncesOnAI < 1 || this.ball.lastHitBy === 'ai',
          realisticSpin: effectiveRealSpin,
          isDeadBall: isDeadPhase,
          subDt: FIXED_DT,
        });
        this.netCooldown = colRes.netCooldown;

        for (const ev of colRes.events) {
          this.handleCollisionVisualsAndAudio(ev, aiDiff, isMatchLike, isHumanP2);
          if (isLanHost) {
            if (ev.type === 'paddle' || ev.type === 'table' || ev.type === 'table_edge' || ev.type === 'net' || ev.type === 'net_cord') {
              this.sendLanEvent({
                type: 'lan_event',
                ev: ev.type,
                point: serializeVec3(ev.point),
                owner: ev.owner,
                impactSpeed: ev.impactSpeed,
                tangentialSpeed: ev.tangentialSpeed,
                isFever: ev.isFeverSmash,
                isDrop: ev.isDropShot,
              });
            }
          }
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
                  subtext: '抛球后按住 W/S/A/D/Q/E 或长按左键/空格高抛再击球',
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
      playerPaddle.radius = baseP1Radius;
      farPaddle.radius = baseAiRadius;
    }

    // Record highlight replay frames
    if (isMatchLike && !isVersus && (this.matchMode.phase === 'RALLY' || this.matchMode.phase === 'SERVE_IN_FLIGHT')) {
      this.replayManager.record(dt, this.ball, playerPaddle, farPaddle);
    }

    // 4b. Skill ball trail particles
    if (
      this.ball.active &&
      (this.ball.isFeverShot ||
        this.ball.isPerfectServe ||
        this.ball.isChanceBall ||
        this.ball.isTrickShot ||
        this.ball.isPerfectTiming)
    ) {
      this.trailSparkTimer += dt;
      const emitInterval =
        this.ball.isFeverShot || this.ball.isChanceBall ? 0.014 : 0.022;
      if (this.trailSparkTimer >= emitInterval) {
        this.trailSparkTimer = 0;
        if (this.ball.isFeverShot) {
          this.effects.spawnTrailSpark(
            this.ball.pos,
            this.ball.skillColor ?? '#ff7b00',
            '#fde047',
            3,
          );
        } else if (this.ball.isChanceBall) {
          this.effects.spawnTrailSpark(this.ball.pos, '#fbbf24', '#34d399', 2);
        } else if (this.ball.isTrickShot) {
          this.effects.spawnTrailSpark(this.ball.pos, '#c084fc', '#e879f9', 2);
        } else if (this.ball.isPerfectTiming) {
          this.effects.spawnTrailSpark(this.ball.pos, '#34d399', '#fef08a', 2);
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
      simDt,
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
    this.playerPaddleVis.setStance({
      phase:
        !isVersus && this.matchMode.phase === 'SERVE_READY' && this.matchMode.server === 'player'
          ? 'serve_ready'
          : !isVersus && this.matchMode.phase === 'SERVE_TOSS' && this.matchMode.server === 'player'
            ? 'serve_toss'
            : !isVersus && this.armedSkill !== 'none'
              ? 'armed'
              : 'idle',
      spinKey: this.paddleController.getActiveServeSpinKey(),
      armedSkill: this.armedSkill,
      handedness: this.settings.handedness,
    });
    this.playerPaddleVis.setStrikeZoneGlow(inStrikeWindow);
    this.playerPaddleVis.setFeverGlow(
      this.isFeverReady('player') ||
        this.armedSkill !== 'none' ||
        bulletTimeActive ||
        this.powerCounterTimer > 0,
    );
    this.playerPaddleVis.update(dt, playerPaddle, true, nowSec);
    this.aiPaddleVis.setFeverGlow(isVersus && this.isFeverReady('ai'));
    this.aiPaddleVis.update(simDt, farPaddle, useTwoPaddles, nowSec);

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
      const arenaTag =
        this.matchMode.bestOfGames > 1
          ? `GAMES ${this.matchMode.playerGames}:${this.matchMode.aiGames} · G${this.matchMode.gameHistory.length + (this.matchMode.phase === 'MATCH_OVER' ? 0 : 1)}/${this.matchMode.bestOfGames}`
          : isVersus
            ? 'LOCAL 2P VERSUS'
            : isRogue
              ? `ROGUE STAGE ${this.rogueMode.stage}`
              : this.mode === 'tour'
                ? 'WORLD TOUR'
                : 'SPINLAB ARENA';
      this.sceneManager.updateArenaScoreboard(
        isVersus ? 'P1' : 'YOU',
        this.matchMode.playerScore,
        isVersus ? 'P2' : this.matchMode.rivalLabel,
        this.matchMode.aiScore,
        arenaTag,
      );
    }

    this.effects.updateShield(this.shieldCharges > 0 && !isVersus, nowSec);
    this.effects.syncTargets(this.arcadeMode.targets, this.mode === 'arcade');
    this.effects.update(simDt);
    this.sceneManager.updateCamera(dt, this.ball.pos.x);

    if (isVersus) {
      this.sceneManager.renderSplitScreen(this.versusConfig.leftSideControl === 'mouse');
    } else {
      this.sceneManager.render();
    }

    if (isLanHost) {
      this.lanSendAccum += dt;
      if (this.lanSendAccum >= 1 / 60) {
        this.lanSendAccum = 0;
        this.sendLanStatePacket(playerPaddle);
      }
    }

    this.hudTimer += dt;
    if (this.hudTimer >= 0.05) {
      this.hudTimer = 0;
      this.emitHud();
    }
  }

  private frameLanGuest(nowSec: number, dt: number): void {
    const effReal = Boolean(this.lanConfig?.realisticSpin);
    const incomingIntercept =
      this.ball.active && this.ball.vel.z < -0.35
        ? predictInterceptAtZ(
            this.ball.pos,
            this.ball.vel,
            this.ball.spin,
            -1.42,
            1.4,
            1 / 120,
            effReal,
          )
        : null;

    this.paddleController.setServeHoldMode(
      this.guestMatchSnapshot.phase === 'SERVE_READY' &&
        this.guestMatchSnapshot.server === 'ai',
    );
    const { paddle: myPad, tossTriggered, highToss } = this.paddleController.update(
      nowSec,
      dt,
      'mouse',
      this.settings.handedness,
      this.settings.sensitivity,
      null,
      {
        assistLevel: this.settings.assistLevel,
        verticalMagnet: this.settings.verticalMagnet,
        ball: this.ball,
        intercept: incomingIntercept,
        invertHorizontal: true,
        planeZ: -1.42,
        projectPointerToZ: (nx, ny, z) => this.sceneManager.screenToWorldOnPlaneZ(nx, ny, z),
      },
    );

    // Dead-reckon ball smoothly between authoritative host packets
    if (this.ball.active && !this.ball.resting) {
      integrateBallRK4(this.ball.pos, this.ball.vel, this.ball.spin, Math.min(dt, 0.032), effReal);
    }

    // Smooth remote Host paddle
    const hp = this.remoteHostPaddle;
    hp.prevPos.x = hp.pos.x;
    hp.prevPos.y = hp.pos.y;
    hp.prevPos.z = hp.pos.z;
    const alpha = Math.min(1, dt * 28);
    hp.pos.x += (this.remoteHostTargetPos.x - hp.pos.x) * alpha;
    hp.pos.y += (this.remoteHostTargetPos.y - hp.pos.y) * alpha;
    hp.pos.z += (this.remoteHostTargetPos.z - hp.pos.z) * alpha;
    hp.vel.x = this.remoteHostTargetVel.x;
    hp.vel.y = this.remoteHostTargetVel.y;
    hp.vel.z = this.remoteHostTargetVel.z;
    hp.normal.x = this.remoteHostTargetNormal.x;
    hp.normal.y = this.remoteHostTargetNormal.y;
    hp.normal.z = this.remoteHostTargetNormal.z;

    const spinKey = this.paddleController.getActiveServeSpinKey();
    if (tossTriggered && this.guestMatchSnapshot.server === 'ai') {
      if (this.guestMatchSnapshot.phase === 'SERVE_READY') {
        this.lanClient.send({ type: 'guest_serve_action', action: 'toss', highToss, spinKey });
      } else if (this.guestMatchSnapshot.phase === 'SERVE_TOSS' && this.guestStrikeWindowOpen) {
        this.lanClient.send({ type: 'guest_serve_action', action: 'strike', highToss, spinKey });
      }
    }

    this.lanSendAccum += dt;
    if (this.lanSendAccum >= 1 / 60) {
      this.lanSendAccum = 0;
      this.lanClient.send({
        type: 'guest_input',
        t: performance.now(),
        p: serializeVec3(myPad.pos),
        v: serializeVec3(myPad.vel),
        n: serializeVec3(myPad.normal),
        fh: myPad.isForehand,
        ds: this.paddleController.isDropShotRequested(),
        sc: this.paddleController.getRallySpinCommand(),
        sk: spinKey,
      });
    }

    const landing =
      this.ball.active && this.ball.vel.z < -0.5
        ? predictTableLanding(this.ball.pos, this.ball.vel, this.ball.spin, 1.6, 1 / 120, effReal)
        : null;
    const isServeReady =
      this.guestMatchSnapshot.phase === 'SERVE_READY' && this.guestMatchSnapshot.server === 'ai';
    const isServeToss =
      this.guestMatchSnapshot.phase === 'SERVE_TOSS' && this.guestMatchSnapshot.server === 'ai';
    const inStrikeWindow =
      this.ball.active && this.ball.vel.z < -0.3 && this.ball.pos.z < -0.85 && this.ball.pos.z > -1.65;
    const reticleAligned =
      incomingIntercept !== null &&
      Math.hypot(myPad.pos.x - incomingIntercept.pos.x, myPad.pos.y - incomingIntercept.pos.y) <= 0.24;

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
      isServeToss && this.guestStrikeWindowOpen,
      isServeToss && this.guestPerfectWindowOpen,
    );
    this.aiPaddleVis.setStrikeZoneGlow(inStrikeWindow);
    this.aiPaddleVis.setFeverGlow(Boolean(this.lanConfig?.feverEnabled) && this.feverEnergy >= 100);
    this.aiPaddleVis.update(dt, myPad, true, nowSec);
    this.playerPaddleVis.setFeverGlow(Boolean(this.lanConfig?.feverEnabled) && this.p2FeverEnergy >= 100);
    this.playerPaddleVis.update(dt, hp, true, nowSec);

    this.refereeVis.updateScore(this.guestMatchSnapshot.playerScore, this.guestMatchSnapshot.aiScore);
    this.refereeVis.update(dt, this.ball.pos.z, this.ball.active && !this.ball.resting);
    this.sceneManager.updateArenaScoreboard(
      this.lanHostName,
      this.guestMatchSnapshot.playerScore,
      'YOU',
      this.guestMatchSnapshot.aiScore,
      'LAN VERSUS',
    );
    this.effects.updateShield(false, nowSec);
    this.effects.syncTargets([], false);
    this.effects.update(dt);
    this.sceneManager.updateCamera(dt, this.ball.pos.x);
    this.sceneManager.render();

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
        const poppedChance = this.aiOpponent.applySmartReturn(
          this.ball,
          aiDiff,
          this.getEffectiveRealisticSpin(),
        );
        this.aiPaddleVis.triggerImpactFlash();
        if (poppedChance) {
          this.sound.playChanceBall();
          this.effects.spawnImpactBurst(ev.point, '#fbbf24', 22, 3.8);
          this.callbacks.onCallout({
            text: '⭐ 金色机会球!',
            subtext: '一板暴扣直接绝杀!',
            tone: 'gold',
            durationMs: 1150,
          });
        }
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
      this.replayManager.noteShot(kmh, Boolean(ev.isFeverSmash || ev.isChanceKiller));

      const hitter = ev.owner === 'ai' ? 'ai' : 'player';
      const activeTrait = this.getEffectivePaddleTrait();
      const activeRubbers = this.getActiveRubbers();
      const usedRubber =
        hitter === 'player' && !isVersus
          ? ev.usedForehand === false
            ? activeRubbers.bh
            : activeRubbers.fh
          : undefined;
      const hitPanX = Math.max(-0.75, Math.min(0.75, ev.point.x / 0.85));
      const hitAudioOpts = {
        timbre: hitter === 'player' && !isVersus ? activeTrait.timbre : ('alc' as const),
        rubberStyle: usedRubber?.acousticStyle ?? ('crisp' as const),
        panX: hitPanX,
        isFarSide: hitter === 'ai',
      };
      if (ev.owner === 'player' || isVersus) {
        const actorVis = hitter === 'ai' ? this.aiPaddleVis : this.playerPaddleVis;
        const handSign = this.settings.handedness === 'left' ? -1 : 1;
        const fhSign = ev.usedForehand === false ? -handSign : handSign;
        const strikeAction = ev.isFeverSmash
          ? 'ultimate'
          : ev.activeSkillUsed === 'power_counter'
            ? 'power_counter'
            : ev.activeSkillUsed === 'frost_chop'
              ? 'frost_chop'
              : ev.activeSkillUsed === 'gravity_well'
                ? 'gravity_well'
                : ev.activeSkillUsed === 'net_cord_magic'
                  ? 'net_cord_magic'
                  : ev.activeSkillUsed === 'banana_flick'
                    ? 'banana_flick'
                    : ev.isTrickShot
                      ? 'trick_shot'
                      : ev.isChanceKiller
                        ? 'chance_killer'
                        : ev.isDropShot || ev.isDefensiveChop
                          ? 'drop_shot'
                          : ev.isSpinCounter
                            ? 'spin_counter'
                            : ev.isPerfectTiming
                              ? 'perfect_timing'
                              : 'drive';
        actorVis.triggerAction(strikeAction, fhSign);
      } else {
        this.aiPaddleVis.triggerAction(ev.impactSpeed > 10 ? 'power_counter' : 'drive', ev.point.x >= 0 ? 1 : -1);
      }

      if (ev.owner === 'player' || isVersus) {
        if (kmh > this.sessionMaxSpeedKmh) this.sessionMaxSpeedKmh = kmh;
        if (revPerSec > this.sessionMaxSpinRev) this.sessionMaxSpinRev = revPerSec;
        if (hitter === 'player' && !isVersus) {
          this.lastPlayerShotWasChop = Boolean(ev.isDropShot || ev.isDefensiveChop);
        }

        // Always ground every shot with the realistic physical blade + rubber hit sound!
        this.sound.playPaddleHit(ev.impactSpeed, ev.tangentialSpeed, hitAudioOpts);

        let playerCalloutShown = false;
        const isRogueMode = this.mode === 'roguelike';
        if (ev.isFeverSmash) {
          if (hitter === 'ai') {
            this.p2FeverEnergy = 0;
          } else {
            this.armedSkill = 'none';
            this.armedSkillTimer = 0;
            const refund =
              (activeTrait.ultimateStyle === 'gold' ? 25 : 0) +
              (isRogueMode ? this.rogueMode.getUltimateRefundAmount() : 0);
            this.feverEnergy = Math.min(85, refund);
            if (activeTrait.ultimateStyle === 'cyber') {
              this.bulletTimeDuration = Math.max(this.bulletTimeDuration, 0.85);
              this.bulletTimeRemaining = Math.max(this.bulletTimeRemaining, 0.85);
            }
          }
          this.sound.playFeverSmash();
          this.sceneManager.addCameraShake(0.045);
          this.hitStopTimer = 0.032;
          this.effects.spawnImpactBurst(
            ev.point,
            hitter === 'ai' ? '#fbbf24' : (this.ball.skillColor ?? '#fbbf24'),
            28,
            4.6,
          );
          this.callbacks.onCallout({
            text:
              hitter === 'ai'
                ? 'P2 绝杀爆冲'
                : `${activeTrait.ultimateName}`,
            subtext:
              hitter === 'ai'
                ? `高速重炮 · ${Math.round(kmh)} km/h`
                : `${activeTrait.ultimateDesc} · ${Math.round(kmh)} km/h`,
            tone: 'gold',
            durationMs: 1150,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.activeSkillUsed === 'power_counter') {
          this.powerCounterTimer = 0;
          this.sound.playSpinCounter(ev.impactSpeed, ev.tangentialSpeed, {
            panX: hitPanX,
            isFarSide: false,
          });
          this.sceneManager.addCameraShake(0.038);
          this.hitStopTimer = 0.028;
          this.effects.spawnImpactBurst(ev.point, '#facc15', 24, 4.4);
          this.callbacks.onCallout({
            text: '借力暴反拉',
            subtext: `破旋穿越 · ${Math.round(kmh)} km/h`,
            tone: 'gold',
            durationMs: 1000,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.activeSkillUsed === 'frost_chop') {
          this.feverEnergy = Math.max(0, this.feverEnergy - this.armedSkillCost);
          this.armedSkill = 'none';
          this.armedSkillTimer = 0;
          this.aiOpponent.applyFrostSlow(2.4, 0.68);
          this.sound.playTrickShot();
          this.effects.spawnImpactBurst(ev.point, '#38bdf8', 20, 3.6);
          this.callbacks.onCallout({
            text: '鬼影回跳削',
            subtext: '落台向网回跳 · 迟滞对手',
            tone: 'info',
            durationMs: 950,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.activeSkillUsed === 'gravity_well') {
          this.feverEnergy = Math.max(0, this.feverEnergy - this.armedSkillCost);
          this.armedSkill = 'none';
          this.armedSkillTimer = 0;
          this.sound.playEdgeClip();
          this.sceneManager.addCameraShake(0.032);
          this.effects.spawnImpactBurst(ev.point, '#f59e0b', 22, 4.0);
          this.callbacks.onCallout({
            text: '神仙擦边球',
            subtext: '精准侧棱擦边弹飞',
            tone: 'gold',
            durationMs: 950,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.activeSkillUsed === 'net_cord_magic') {
          this.feverEnergy = Math.max(0, this.feverEnergy - this.armedSkillCost);
          this.armedSkill = 'none';
          this.armedSkillTimer = 0;
          this.sound.playNetHit(true);
          this.effects.spawnImpactBurst(ev.point, '#34d399', 18, 3.2);
          this.callbacks.onCallout({
            text: '幸运滚网球',
            subtext: '擦网贴台死坠',
            tone: 'good',
            durationMs: 950,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.activeSkillUsed === 'banana_flick') {
          this.feverEnergy = Math.max(0, this.feverEnergy - this.armedSkillCost);
          this.armedSkill = 'none';
          this.armedSkillTimer = 0;
          this.sound.playSpinCounter(ev.impactSpeed, ev.tangentialSpeed, {
            panX: hitPanX,
            isFarSide: false,
          });
          this.sceneManager.addCameraShake(0.026);
          this.effects.spawnImpactBurst(ev.point, '#fb7185', 20, 3.8);
          this.callbacks.onCallout({
            text: '台内霸王拧',
            subtext: `强侧拐逃逸 · ${Math.round(revPerSec)} rev/s`,
            tone: 'gold',
            durationMs: 950,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.isTrickShot) {
          this.feverEnergy = Math.max(0, this.feverEnergy - this.armedSkillCost);
          this.armedSkill = 'none';
          this.armedSkillTimer = 0;
          this.sound.playTrickShot();
          this.sceneManager.addCameraShake(0.024);
          this.hitStopTimer = 0.018;
          this.effects.spawnImpactBurst(ev.point, '#a78bfa', 20, 3.8);
          this.callbacks.onCallout({
            text: '假动作晃点',
            subtext: `反步急拐 · ${Math.round(kmh)} km/h`,
            tone: 'info',
            durationMs: 950,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.isChanceKiller) {
          this.addFeverEnergy(22, 'player');
          this.sound.playFeverSmash();
          this.sceneManager.addCameraShake(0.04);
          this.hitStopTimer = 0.03;
          this.effects.spawnImpactBurst(ev.point, '#fbbf24', 26, 4.4);
          this.callbacks.onCallout({
            text: '机会球绝杀',
            subtext: `${Math.round(kmh)} km/h`,
            tone: 'gold',
            durationMs: 1050,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.isSpinCounter) {
          this.addFeverEnergy(28, 'player');
          this.sound.playSpinCounter(ev.impactSpeed, ev.tangentialSpeed, {
            panX: hitPanX,
            isFarSide: false,
          });
          this.sceneManager.addCameraShake(0.022);
          this.effects.spawnImpactBurst(ev.point, '#38bdf8', 18, 3.6);
          this.callbacks.onCallout({
            text: ev.isDefensiveChop ? '削球卸力' : '破旋反击',
            subtext: `${usedRubber ? `${usedRubber.codeLabel} · ` : ''}${Math.round(revPerSec)} rev/s`,
            tone: 'good',
            durationMs: 850,
          });
          playerCalloutShown = true;
        } else if (hitter === 'player' && !isVersus && ev.isPerfectTiming) {
          const bonus =
            (activeTrait.ultimateStyle === 'gold' ? 28 : 10) +
            (ev.triggeredWoodStreak ? 16 : 0);
          this.addFeverEnergy(18 + bonus, 'player');
          this.sound.playPerfectTiming();
          this.sceneManager.addCameraShake(0.02);
          this.hitStopTimer = 0.016;
          this.effects.spawnImpactBurst(ev.point, '#34d399', 18, 3.4);
          this.callbacks.onCallout({
            text: ev.triggeredWoodStreak ? '纯木手感升温' : '完美甜区',
            subtext: `${Math.round(kmh)} km/h`,
            tone: 'good',
            durationMs: 850,
          });
          playerCalloutShown = true;
        } else {
          this.addFeverEnergy(22 + (revPerSec >= 10 ? 10 : 0), hitter);
          if (kmh > 64) {
            this.sceneManager.addCameraShake(0.022);
            this.hitStopTimer = 0.02;
          }
          const skin = getPaddleSkin(this.profile.getData().equippedPaddle);
          const sparkColor = ev.isDropShot
            ? '#38bdf8'
            : spinType === 'topspin'
              ? '#ff5a2a'
              : spinType === 'backspin'
                ? '#38bdf8'
                : spinType === 'sidespin'
                  ? '#a78bfa'
                  : skin.sparkColor;
          this.effects.spawnImpactBurst(ev.point, sparkColor, ev.impactSpeed > 10 ? 14 : 9, 2.6);
          if (hitter === 'player' && !isVersus && ev.triggeredChopCounter) {
            this.callbacks.onCallout({
              text: '削中反攻!',
              subtext: `桧木蓄势暴冲 · ${Math.round(kmh)} km/h`,
              tone: 'gold',
              durationMs: 800,
            });
            playerCalloutShown = true;
          } else if (hitter === 'player' && !isVersus && ev.isDropShot) {
            this.callbacks.onCallout({
              text: '近网摆短',
              tone: 'info',
              durationMs: 650,
            });
            playerCalloutShown = true;
          } else if (hitter === 'player' && !isVersus && ev.isDefensiveChop) {
            this.callbacks.onCallout({
              text: '强下旋削球',
              tone: 'info',
              durationMs: 650,
            });
            playerCalloutShown = true;
          }
        }

        // Apply AI aim error bonus from Roguelike 'second_bounce_ghost' perk
        if (hitter === 'player' && isRogueMode) {
          this.ball.rubberAiErrorBonus =
            (this.ball.rubberAiErrorBonus ?? 0) + this.rogueMode.getAiAimErrorBonus();
        }

        // Roguelike Golden Crit perk: chance to double this point's value!
        if (hitter === 'player' && isRogueMode && this.rogueMode.getPerkStacks('golden_crit') > 0) {
          const chance = this.rogueMode.getPerkStacks('golden_crit') * 0.22;
          if (Math.random() < chance) {
            this.matchMode.nextPlayerPointBonus = 1;
            this.rogueMode.doublePointArmed = true;
            this.ball.skillColor = '#facc15';
            this.callbacks.onCallout({
              text: '💰 黄金暴击球!',
              subtext: '赢得本球直接得 2 分!',
              tone: 'gold',
              durationMs: 850,
            });
          }
        }

        // Apply AI posture/weakness damage & frost slow
        if (hitter === 'player' && isMatchLike && !isVersus) {
          const rogueBreakMult = isRogueMode ? this.rogueMode.getPostureBreakMult() : 1;
          const dmg = this.aiOpponent.onPlayerShot(this.ball, aiDiff, {
            postureBreakMult: activeTrait.postureBreakMult * rogueBreakMult,
            isChanceKiller: ev.isChanceKiller,
            ultimateStyle: ev.isFeverSmash ? activeTrait.ultimateStyle : undefined,
            realisticSpin: this.getEffectiveRealisticSpin(),
          });
          if (
            (activeTrait.ultimateStyle === 'frost' && (ev.isDropShot || ev.isTrickShot)) ||
            (isRogueMode &&
              this.rogueMode.getPerkStacks('frost_touch') > 0 &&
              (ev.isDropShot || ev.isDefensiveChop))
          ) {
            this.aiOpponent.applyFrostSlow(2.0);
          }
          if (dmg.brokeGuard) {
            this.sound.playGuardBreak();
            if (isRogueMode && this.rogueMode.getPerkStacks('time_lord') > 0) {
              this.bulletTimeDuration = Math.max(this.bulletTimeDuration, 1.0);
              this.bulletTimeRemaining = Math.max(this.bulletTimeRemaining, 1.0);
            }
            this.callbacks.onCallout({
              text: '🛡️ 破防! 对手步法失衡!',
              subtext: '对手重心崩溃 · 移速下降',
              tone: 'gold',
              durationMs: 1150,
            });
          } else if (!playerCalloutShown && dmg.hitWeakness && dmg.postureDamage >= 22) {
            this.callbacks.onCallout({
              text: '🎯 命中弱点!',
              subtext: `重心 -${dmg.postureDamage}`,
              tone: 'good',
              durationMs: 750,
            });
          }
        }

        if (!isVersus && ev.owner === 'player') {
          const unlocked = this.profile.recordPlayerShot(kmh, revPerSec, Boolean(ev.isFeverSmash));
          this.announceAchievements(unlocked);
        }
      } else {
        this.effects.spawnImpactBurst(ev.point, '#fde68a', 8, 2.2);
        this.sound.playPaddleHit(ev.impactSpeed, ev.tangentialSpeed, {
          panX: hitPanX,
          isFarSide: true,
        });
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
      this.sound.playTableBounce(ev.impactSpeed, ev.type === 'table_edge', {
        panX: Math.max(-0.75, Math.min(0.75, ev.point.x / 0.85)),
        isFarSide: ev.point.z < 0,
      });
      this.effects.spawnTableRipple(ev.point, ev.type === 'table_edge' ? '#f59e0b' : '#93c5fd');
      this.recentLandings.push({
        x: ev.point.x,
        z: ev.point.z,
        by: this.ball.lastHitBy,
      });
      if (this.recentLandings.length > 10) this.recentLandings.shift();
      return;
    }

    if (ev.type === 'target' && ev.targetId && this.mode === 'roguelike') {
      const ring = this.rogueMode.activeRings.find((r) => r.id === ev.targetId);
      if (ring && ring.ringEffect) {
        this.sound.playTargetHit(true, 4);
        this.effects.spawnImpactBurst(ev.point, ring.color, 20, 3.6);
        switch (ring.ringEffect) {
          case 'freeze_ai':
            this.aiOpponent.applyFrostSlow(3.0, 0.45);
            this.callbacks.onCallout({ text: '❄️ 冰封 AI!', subtext: '步法大幅冻结 3s', tone: 'info', durationMs: 900 });
            break;
          case 'giant_pad':
            this.rogueMode.giantPadTimer = 10.0;
            this.callbacks.onCallout({ text: '🔍 巨无霸球拍!', subtext: '10s 判定暴增!', tone: 'good', durationMs: 900 });
            break;
          case 'shrink_ai':
            this.rogueMode.shrinkAiTimer = 10.0;
            this.callbacks.onCallout({ text: '🤏 迷你敌拍!', subtext: '对手球拍缩小 10s!', tone: 'gold', durationMs: 900 });
            break;
          case 'energy_burst':
            this.addFeverEnergy(50, 'player');
            this.callbacks.onCallout({ text: '⚡ 能量爆发!', subtext: '+50 战术能量', tone: 'gold', durationMs: 900 });
            break;
          case 'double_point':
            this.matchMode.nextPlayerPointBonus = 1;
            this.rogueMode.doublePointArmed = true;
            this.callbacks.onCallout({ text: '💰 双倍分金球!', subtext: '赢下本球直接 +2 分!', tone: 'gold', durationMs: 1000 });
            break;
          case 'shield_up':
            this.shieldCharges = Math.min(2, this.shieldCharges + 1);
            if (!this.shieldPermanent) this.shieldTimer = 14.0;
            this.sound.playShieldSave();
            this.callbacks.onCallout({ text: '🛡️ 护盾充能!', subtext: `当前护盾 ${this.shieldCharges} 层`, tone: 'good', durationMs: 900 });
            break;
        }
      }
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
    const posture = this.aiOpponent.getPostureState();
    const weakness = getSpinStyleWeakness(posture.spinStyle);
    const activeTrait = this.getEffectivePaddleTrait();
    const loadout = this.profile.getSkillLoadout();
    const slotQ = getTacticalSkill(loadout.slotQ);
    const slotE = getTacticalSkill(loadout.slotE);
    const bladeDef = getPaddleSkin(prof.equippedPaddle);
    const activeRubbers = this.getActiveRubbers(prof);
    this.callbacks.onHudUpdate({
      mode: this.mode,
      paused: this.paused,
      inLobby: this.inLobby,
      replayPlaying: this.replayManager.isPlaying(),
      feverEnergy: Math.round(this.feverEnergy),
      feverReady: this.isFeverReady('player'),
      combat: {
        aiPosture: posture.posture,
        aiPostureBroken: posture.broken,
        aiSlowed: posture.slowed,
        aiWeaknessLabel: weakness.label,
        armedSkill: this.armedSkill,
        bulletTimeRemaining: this.bulletTimeRemaining,
        bulletTimeDuration: this.bulletTimeDuration,
        shieldCharges: this.shieldCharges,
        powerCounterRemaining: this.powerCounterTimer,
        dropShotActive: this.paddleController.isDropShotRequested(),
        paddleArchetype: activeTrait.archetype,
        paddleUltimateName: activeTrait.ultimateName,
        slotQ,
        slotE,
        slotQCost: this.getEffectiveSkillCost(slotQ),
        slotECost: this.getEffectiveSkillCost(slotE),
        slotUltId: loadout.slotUlt,
        bladeName: bladeDef.name,
        forehandRubber: activeRubbers.fh,
        backhandRubber: activeRubbers.bh,
        isTwiddled: this.isTwiddled,
      },
      rogue: this.mode === 'roguelike' ? this.rogueMode.getSnapshot(this.shieldCharges) : undefined,
      telemetry: { ...this.telemetry, incomingSpinHint },
      match:
        this.mode === 'lan' && this.lanRole === 'guest'
          ? this.guestMatchSnapshot
          : this.matchMode.getSnapshot(
              this.settings.controlMode,
              this.paddleController.getServeHoldProgress(),
            ),
      arcade: this.arcadeMode.getSnapshot(),
      lan:
        this.mode === 'lan' && this.lanRole
          ? {
              role: this.lanRole,
              connected: this.lanConnected,
              rttMs: this.lanRttMs,
              hostName: this.lanHostName,
              guestName: this.lanGuestName,
              waitingRematch: this.lanWaitingRematch,
              opponentRematchRequested: this.lanOpponentRematch,
            }
          : undefined,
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
