import type {
  AssistLevel,
  BallState,
  CalloutEvent,
  CollisionEvent,
  ControlMode,
  MatchPhase,
  MatchSnapshot,
  PaddleState,
  ServeSpinKey,
} from '../types';
import { clearBallCombatFlags } from '../physics/BallPhysics';
import { BALL_RADIUS, TABLE_HALF_WIDTH, TABLE_HEIGHT } from '../physics/constants';
import { solveServeVelocity, solveShotVelocity } from '../physics/TrajectoryPredictor';

export interface MatchCallbacks {
  onCallout?: (event: CalloutEvent) => void;
  onPointResult?: (winner: 'player' | 'ai', rallyHits: number) => void;
  onTryPlayerShieldSave?: (reason?: string) => boolean;
  onGameOver?: (winner: 'player' | 'ai', playerGames: number, aiGames: number, gameNum: number) => void;
  onMatchOver?: (
    winner: 'player' | 'ai',
    playerScore: number,
    aiScore: number,
    longestRally: number,
    playerGames: number,
    aiGames: number,
    gameHistory: Array<{ player: number; ai: number }>,
  ) => void;
}

/** Delay after tossing before the paddle can strike the rising ball (prevents instant hit on toss click). */
export const TOSS_STRIKE_DELAY_SEC = 0.15;

/**
 * Fun-first table-tennis match state machine (supports 11-point quick match & 7-point Tour stages).
 * Features a crisp 2-step Toss -> Hit serve flow, 2-serve rotation, Deuce, LET serves, and match completion.
 */
export class MatchMode {
  public phase: MatchPhase = 'SERVE_READY';
  public playerScore = 0;
  public aiScore = 0;
  public targetPoints = 11;
  public bestOfGames: 1 | 3 | 5 = 1;
  public playerGames = 0;
  public aiGames = 0;
  public gameHistory: Array<{ player: number; ai: number }> = [];
  public nextPlayerPointBonus = 0;
  public rivalLabel = 'AI';
  public server: 'player' | 'ai' = 'player';
  public winner: 'player' | 'ai' | null = null;
  public rallyHits = 0;
  public longestRally = 0;

  private phaseTimer = 0;
  private stallTimer = 0;
  private tossHeightPeak = 0;
  private isHighToss = false;
  private simplifiedServe = false;
  private humanP2 = false;
  private initialServerOfGame: 'player' | 'ai' = 'player';
  private callbacks: MatchCallbacks;

  constructor(callbacks: MatchCallbacks = {}) {
    this.callbacks = callbacks;
  }

  setHumanP2(enabled: boolean): void {
    this.humanP2 = enabled;
  }

  setSimplifiedServe(enabled: boolean): void {
    this.simplifiedServe = enabled;
  }

  configureMatch(targetPoints = 11, rivalLabel = 'AI', bestOfGames: 1 | 3 | 5 = 1): void {
    this.targetPoints = targetPoints;
    this.rivalLabel = rivalLabel;
    this.bestOfGames = bestOfGames;
  }

  reset(): void {
    this.playerScore = 0;
    this.aiScore = 0;
    this.playerGames = 0;
    this.aiGames = 0;
    this.gameHistory = [];
    this.nextPlayerPointBonus = 0;
    this.initialServerOfGame = 'player';
    this.server = 'player';
    this.winner = null;
    this.rallyHits = 0;
    this.longestRally = 0;
    this.phase = 'SERVE_READY';
    this.phaseTimer = 0;
    this.stallTimer = 0;
    this.tossHeightPeak = 0;
    this.isHighToss = false;
  }

  advanceToNextGame(): void {
    this.playerScore = 0;
    this.aiScore = 0;
    this.nextPlayerPointBonus = 0;
    this.rallyHits = 0;
    this.initialServerOfGame = this.initialServerOfGame === 'player' ? 'ai' : 'player';
    this.server = this.initialServerOfGame;
    this.phase = 'SERVE_READY';
    this.phaseTimer = 0;
    this.stallTimer = 0;
    this.tossHeightPeak = 0;
    this.isHighToss = false;
  }

  getIsDeuce(): boolean {
    const deucePoint = this.targetPoints - 1;
    return this.playerScore >= deucePoint && this.aiScore >= deucePoint;
  }

  getIsMatchPoint(): boolean {
    if (this.winner !== null) return false;
    const mp = this.targetPoints - 1;
    const pLead = this.playerScore >= mp && this.playerScore - this.aiScore >= 1;
    const aLead = this.aiScore >= mp && this.aiScore - this.playerScore >= 1;
    return pLead || aLead;
  }

  isTossStrikeWindowOpen(): boolean {
    return (
      this.phase === 'SERVE_TOSS' &&
      (this.server === 'player' || this.humanP2) &&
      this.phaseTimer >= TOSS_STRIKE_DELAY_SEC
    );
  }

  /**
   * Apex sweet-spot window during a player toss (~0.21s..0.46s normal, 0.30s..0.64s high toss):
   * Hitting the ball while the halo glows bright emerald launches a blazing PERFECT SERVE!
   */
  isPerfectTossWindow(): boolean {
    if (this.phase !== 'SERVE_TOSS' || (this.server !== 'player' && !this.humanP2)) return false;
    if (this.isHighToss) {
      return this.phaseTimer >= 0.30 && this.phaseTimer <= 0.64;
    }
    return this.phaseTimer >= 0.21 && this.phaseTimer <= 0.46;
  }

  getIsHighToss(): boolean {
    return this.isHighToss;
  }

  getSnapshot(controlMode?: ControlMode, serveHoldProgress = 0): MatchSnapshot {
    let servePrompt: string | null = null;
    if (this.phase === 'SERVE_READY' && this.server === 'player') {
      if (controlMode === 'camera') {
        servePrompt = '食指向上一挑 / 空格 抛球';
      } else if (serveHoldProgress >= 0.44) {
        servePrompt = '高抛蓄力就绪 · 松开左键 / 空格即高抛！';
      } else if (serveHoldProgress > 0.08) {
        servePrompt = '蓄力高抛中…（继续按住或松开高抛）';
      } else {
        servePrompt = '单击左键 / 空格 抛球（长按高抛）';
      }
    } else if (this.phase === 'SERVE_READY' && this.humanP2 && this.server === 'ai') {
      servePrompt = 'P2 发球：食指向上一挑 / 空格 抛球';
    } else if (this.phase === 'SERVE_TOSS' && (this.server === 'player' || this.humanP2)) {
      servePrompt = this.isPerfectTossWindow()
        ? '⚡ 完美时机！按住 W/S/A/D/Q/E 选旋转并挥拍/点击！'
        : '球已抛起！W上旋 S下旋 A/D侧旋 Q/E侧上/下 · 移动或点击发球';
    } else if (this.phase === 'MATCH_OVER') {
      servePrompt = '点击 / 空格 继续 · Esc 返回大厅';
    }

    return {
      phase: this.phase,
      playerScore: this.playerScore,
      aiScore: this.aiScore,
      targetPoints: this.targetPoints,
      bestOfGames: this.bestOfGames,
      playerGames: this.playerGames,
      aiGames: this.aiGames,
      currentGameNumber:
        this.phase === 'MATCH_OVER' ? this.gameHistory.length : this.gameHistory.length + 1,
      gameHistory: this.gameHistory.map((g) => ({ ...g })),
      server: this.server,
      isDeuce: this.getIsDeuce(),
      isMatchPoint: this.getIsMatchPoint(),
      winner: this.winner,
      rallyHits: this.rallyHits,
      longestRally: this.longestRally,
      servePrompt,
      rivalLabel: this.rivalLabel,
    };
  }

  /**
   * Parks the ready serve ball in front of the player waiting for the toss action.
   */
  parkBallForPlayerServe(ball: BallState, paddleX = 0, server: 'player' | 'ai' = 'player'): void {
    const clampedX = Math.max(-0.42, Math.min(0.42, paddleX));
    ball.pos = { x: clampedX, y: 0.90, z: server === 'ai' ? -1.40 : 1.40 };
    ball.vel = { x: 0, y: 0, z: 0 };
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.active = false;
    ball.resting = false;
    ball.fadeOut = 1;
    ball.lastHitBy = null;
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
    clearBallCombatFlags(ball);
  }

  /**
   * Step 1 of human serve: tosses the ball cleanly upward into the air!
   * Works for both near-side P1 (+Z) and far-side P2 (-Z in versus mode).
   */
  triggerPlayerToss(
    ball: BallState,
    paddleX: number,
    paddleZ = 1.42,
    centerFallback = false,
    highToss = false,
  ): boolean {
    if (this.phase !== 'SERVE_READY' || (this.server !== 'player' && !this.humanP2)) return false;
    const isFar = this.server === 'ai';
    const rawX = centerFallback ? 0 : paddleX;
    const serveX = Math.max(-TABLE_HALF_WIDTH * 0.65, Math.min(TABLE_HALF_WIDTH * 0.65, rawX));
    const serveZ = isFar
      ? Math.min(-1.34, Math.max(-1.48, paddleZ + 0.02))
      : Math.max(1.34, Math.min(1.48, paddleZ - 0.02));
    ball.pos = { x: serveX, y: 0.92, z: serveZ };
    ball.vel = { x: 0, y: highToss ? 3.65 : 2.75, z: 0 };
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.active = true;
    ball.resting = false;
    ball.fadeOut = 1;
    ball.lastHitBy = null;
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
    clearBallCombatFlags(ball);
    this.phase = 'SERVE_TOSS';
    this.phaseTimer = 0;
    this.stallTimer = 0;
    this.tossHeightPeak = ball.pos.y;
    this.isHighToss = highToss;
    return true;
  }

  /**
   * Step 2 of player serve: strikes the tossed ball cleanly over the net when the paddle
   * sweeps near it during the airborne toss window!
   */
  tryHitTossedServe(
    ball: BallState,
    paddle: PaddleState,
    assistLevel: AssistLevel,
    spinKey: ServeSpinKey = 'none',
    controlMode: ControlMode = 'camera',
    realisticSpin = false,
  ): {
    served: boolean;
    perfect: boolean;
    highToss: boolean;
    serveSpinLabel: string | null;
    impactSpeed: number;
    tangentialSpeed: number;
  } {
    if (!this.isTossStrikeWindowOpen()) {
      return {
        served: false,
        perfect: false,
        highToss: false,
        serveSpinLabel: null,
        impactSpeed: 0,
        tangentialSpeed: 0,
      };
    }

    const dx = paddle.pos.x - ball.pos.x;
    const dy = paddle.pos.y - ball.pos.y;
    const dz = paddle.pos.z - ball.pos.z;
    const xyDist = Math.hypot(dx, dy);
    const maxXY = assistLevel === 'casual' ? 0.25 : 0.21;
    const maxZ = 0.28;

    if (xyDist > maxXY || Math.abs(dz) > maxZ) {
      return {
        served: false,
        perfect: false,
        highToss: false,
        serveSpinLabel: null,
        impactSpeed: 0,
        tangentialSpeed: 0,
      };
    }

    const planarSpeed = Math.hypot(paddle.vel.x, paddle.vel.y);
    const hasSwing =
      controlMode === 'mouse'
        ? planarSpeed > 1.9
        : planarSpeed > 0.85 || this.phaseTimer >= 0.34;
    if (!hasSwing) {
      return {
        served: false,
        perfect: false,
        highToss: false,
        serveSpinLabel: null,
        impactSpeed: 0,
        tangentialSpeed: 0,
      };
    }

    return this.executePlayerServe(
      ball,
      paddle.vel.x,
      paddle.vel.y,
      paddle.vel.z,
      this.isPerfectTossWindow(),
      assistLevel,
      spinKey,
      controlMode,
      realisticSpin,
    );
  }

  /**
   * Strikes the currently tossed ball immediately (e.g., player clicks a second time while ball is in the air).
   */
  strikeTossedBallNow(
    ball: BallState,
    paddleVelX = 0,
    paddleVelY = 1.2,
    assistLevel: AssistLevel = 'casual',
    spinKey: ServeSpinKey = 'none',
    controlMode: ControlMode = 'camera',
    realisticSpin = false,
  ): {
    served: boolean;
    perfect: boolean;
    highToss: boolean;
    serveSpinLabel: string | null;
    impactSpeed: number;
    tangentialSpeed: number;
  } {
    if (!this.isTossStrikeWindowOpen()) {
      return {
        served: false,
        perfect: false,
        highToss: false,
        serveSpinLabel: null,
        impactSpeed: 0,
        tangentialSpeed: 0,
      };
    }
    return this.executePlayerServe(
      ball,
      paddleVelX,
      paddleVelY,
      -4.8,
      this.isPerfectTossWindow(),
      assistLevel,
      spinKey,
      controlMode,
      realisticSpin,
    );
  }

  /**
   * Legacy helper kept for backward compatibility (triggers a toss if in SERVE_READY,
   * or strikes if already tossed).
   */
  launchInstantServe(
    ball: BallState,
    paddleVelX = 0,
    paddleVelY = 1.2,
  ): { served: boolean; tossed?: boolean; perfect?: boolean; impactSpeed: number; tangentialSpeed: number } {
    if (this.phase === 'SERVE_READY' && this.server === 'player') {
      const tossed = this.triggerPlayerToss(ball, ball.pos.x, ball.pos.z);
      return { served: false, tossed, impactSpeed: 0, tangentialSpeed: 0 };
    }
    if (this.isTossStrikeWindowOpen()) {
      return this.executePlayerServe(ball, paddleVelX, paddleVelY, -4.8, this.isPerfectTossWindow());
    }
    return { served: false, impactSpeed: 0, tangentialSpeed: 0 };
  }

  private resolveServeSpin(
    spinKey: ServeSpinKey,
    vxPad: number,
    vyPad: number,
    controlMode: ControlMode,
    isHighToss: boolean,
    isFar = false,
  ): { spin: { x: number; y: number; z: number }; label: string | null } {
    const highBoost = isHighToss ? 1.3 : 1.0;
    const xSign = isFar ? -1 : 1;
    let effectiveKey: ServeSpinKey = spinKey;

    if (effectiveKey === 'none' && controlMode === 'camera') {
      if (Math.abs(vxPad) > 2.2 && Math.abs(vyPad) > 1.8) {
        effectiveKey = vyPad > 0 ? 'side_topspin' : 'side_backspin';
      } else if (Math.abs(vxPad) > 2.5) {
        effectiveKey = vxPad > 0 ? 'right_sidespin' : 'left_sidespin';
      } else if (vyPad > 2.4) {
        effectiveKey = 'topspin';
      } else if (vyPad < -2.2) {
        effectiveKey = 'backspin';
      }
    }

    let spinX = Math.max(-75, Math.min(60, -vyPad * 12));
    let spinY = Math.max(-85, Math.min(85, vxPad * 14));
    let label: string | null = null;

    switch (effectiveKey) {
      case 'topspin':
        spinX -= 68;
        label = '↑ 上旋发球';
        break;
      case 'backspin':
        spinX += 72;
        label = '↓ 下旋发球';
        break;
      case 'left_sidespin':
        spinY += 86;
        label = '← 左侧旋发球';
        break;
      case 'right_sidespin':
        spinY -= 86;
        label = '→ 右侧旋发球';
        break;
      case 'side_topspin': {
        const dir = vxPad >= 0 ? -1 : 1;
        spinX -= 54;
        spinY += dir * 74;
        label = '↗ 侧上旋发球';
        break;
      }
      case 'side_backspin': {
        const dir = vxPad >= 0 ? -1 : 1;
        spinX += 58;
        spinY += dir * 74;
        label = '↘ 侧下旋发球';
        break;
      }
      default:
        break;
    }

    spinX = Math.max(-130, Math.min(130, spinX * highBoost * xSign));
    spinY = Math.max(-130, Math.min(130, spinY * highBoost * xSign));
    if (isHighToss && label) {
      label = `${label} · 高抛`;
    } else if (isHighToss) {
      label = '高抛发球';
    }
    return { spin: { x: spinX, y: spinY, z: 0 }, label };
  }

  private executePlayerServe(
    ball: BallState,
    vxPad: number,
    vyPad: number,
    vzPad: number,
    isPerfect = false,
    _assistLevel: AssistLevel = 'casual',
    spinKey: ServeSpinKey = 'none',
    controlMode: ControlMode = 'mouse',
    realisticSpin = false,
  ): {
    served: boolean;
    perfect: boolean;
    highToss: boolean;
    serveSpinLabel: string | null;
    impactSpeed: number;
    tangentialSpeed: number;
  } {
    const isFar = this.server === 'ai';
    const { spin, label: serveSpinLabel } = this.resolveServeSpin(
      spinKey,
      vxPad,
      vyPad,
      controlMode,
      this.isHighToss,
      isFar,
    );

    const dirToOpp = isFar ? 1 : -1;
    const power = Math.max(0, Math.min(1, (Math.hypot(vxPad, vyPad, vzPad) - 1.5) / 6.5));
    let targetX = Math.max(
      -TABLE_HALF_WIDTH * 0.72,
      Math.min(TABLE_HALF_WIDTH * 0.72, ball.pos.x * 0.35 + vxPad * 0.14),
    );
    const targetDepth = isPerfect ? 0.94 + power * 0.22 : 0.68 + power * 0.30;
    const targetZ = targetDepth * dirToOpp;

    const startPos = {
      x: ball.pos.x,
      y: Math.max(0.95, Math.min(1.42, ball.pos.y)),
      z: isFar
        ? Math.min(-1.22, Math.max(-1.48, ball.pos.z))
        : Math.max(1.22, Math.min(1.48, ball.pos.z)),
    };

    if (this.simplifiedServe) {
      const flightTime = isPerfect ? Math.max(0.38, 0.48 - power * 0.08) : 0.62 - power * 0.12;
      ball.vel = solveShotVelocity(
        startPos,
        targetX,
        targetZ,
        spin,
        flightTime,
        isPerfect ? 0.075 : 0.105,
        realisticSpin,
      );
    } else {
      const ownBounceZ = (isPerfect ? 0.56 : 0.66) * (isFar ? -1 : 1);
      ball.vel = solveServeVelocity(startPos, ownBounceZ, targetX, targetZ, spin, realisticSpin);
    }

    ball.pos = startPos;
    ball.spin = spin;
    ball.active = true;
    ball.resting = false;
    ball.fadeOut = 1;
    ball.lastHitBy = this.server;
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
    clearBallCombatFlags(ball);
    ball.isPerfectServe = isPerfect;

    this.phase = 'SERVE_IN_FLIGHT';
    this.phaseTimer = 0;
    this.stallTimer = 0;
    this.rallyHits = 1;
    const highToss = this.isHighToss;
    this.isHighToss = false;

    return {
      served: true,
      perfect: isPerfect,
      highToss,
      serveSpinLabel,
      impactSpeed: Math.max(isPerfect ? 9.5 : 4.8, Math.abs(vzPad) * 1.05 + 2.0),
      tangentialSpeed: Math.hypot(vxPad, vyPad),
    };
  }

  /**
   * Directly launches an AI serve transition into SERVE_IN_FLIGHT.
   */
  markAIServeLaunched(): void {
    this.phase = 'SERVE_IN_FLIGHT';
    this.phaseTimer = 0;
    this.stallTimer = 0;
    this.rallyHits = 1;
  }

  /**
   * Updates timers and returns true when AI should launch its serve.
   */
  tick(dt: number, ball: BallState, playerPaddleX = 0): { requestAIServe: boolean } {
    this.phaseTimer += dt;
    let requestAIServe = false;

    if (this.phase === 'SERVE_READY') {
      if (this.server === 'player') {
        this.parkBallForPlayerServe(ball, playerPaddleX, 'player');
      } else if (this.humanP2) {
        this.parkBallForPlayerServe(ball, playerPaddleX, 'ai');
      } else {
        ball.active = false;
        if (this.phaseTimer >= 0.85) {
          requestAIServe = true;
        }
      }
    } else if (this.phase === 'SERVE_TOSS') {
      if (ball.pos.y > this.tossHeightPeak) this.tossHeightPeak = ball.pos.y;
      const tossTimeout = this.isHighToss ? 2.35 : 1.85;
      const landedOnTable =
        this.phaseTimer > 0.35 &&
        ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.015 &&
        ball.vel.y <= 0.05;
      if (this.phaseTimer > tossTimeout || ball.pos.y < 0.72 || ball.resting || landedOnTable) {
        this.phase = 'SERVE_READY';
        this.phaseTimer = 0;
        this.isHighToss = false;
        ball.active = false;
        this.callbacks.onCallout?.({
          text: '球落地了',
          subtext: '请重新抛球发球',
          tone: 'info',
          durationMs: 850,
        });
      }
    } else if (this.phase === 'POINT_END') {
      if (this.phaseTimer >= 1.25) {
        this.phase = 'SERVE_READY';
        this.phaseTimer = 0;
      }
    } else if (this.phase === 'GAME_END') {
      ball.active = false;
      if (this.phaseTimer >= 1.75) {
        this.advanceToNextGame();
      }
    } else if (this.phase === 'RALLY' || this.phase === 'SERVE_IN_FLIGHT') {
      const outOfPlay =
        !ball.active ||
        ball.resting ||
        (ball.pos.z > 2.35 && ball.vel.z > 0) ||
        (ball.pos.z < -2.35 && ball.vel.z < 0) ||
        Math.abs(ball.pos.x) > 1.85;

      if (outOfPlay) {
        this.resolveDeadBall(ball);
      } else if (ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.008 && Math.abs(ball.vel.y) < 0.08) {
        // Flat rolling across table ends point briskly (~0.12s) regardless of planar speed
        this.stallTimer += dt * 2.5;
        if (this.stallTimer >= 0.30) {
          this.resolveDeadBall(ball);
        }
      } else if (
        ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.08 &&
        Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) < 0.85
      ) {
        this.stallTimer += dt;
        if (this.stallTimer >= 0.30) {
          this.resolveDeadBall(ball);
        }
      } else {
        this.stallTimer = 0;
      }

      if ((this.phase === 'RALLY' || this.phase === 'SERVE_IN_FLIGHT') && this.phaseTimer > 3.2) {
        this.resolveDeadBall(ball);
      }
    }

    return { requestAIServe };
  }

  /**
   * Processes physics collision events according to table-tennis rules.
   */
  handleCollisionEvent(ev: CollisionEvent, ball: BallState): void {
    if (
      this.phase === 'POINT_END' ||
      this.phase === 'GAME_END' ||
      this.phase === 'MATCH_OVER' ||
      this.phase === 'SERVE_READY'
    ) {
      return;
    }

    if (ev.type === 'paddle' && ev.owner) {
      this.stallTimer = 0;
      if (this.phase === 'SERVE_TOSS' && ev.owner === this.server) {
        this.phase = 'SERVE_IN_FLIGHT';
        this.phaseTimer = 0;
        this.rallyHits = 1;
        ball.bouncesOnPlayer = 0;
        ball.bouncesOnAI = 0;
        ball.hitNet = false;
        ball.isServeBall = true;
        return;
      }

      if (this.phase === 'SERVE_IN_FLIGHT') {
        if (ev.owner !== this.server) {
          this.phase = 'RALLY';
          this.phaseTimer = 0;
          ball.isServeBall = false;
          ball.bouncesOnPlayer = 0;
          ball.bouncesOnAI = 0;
          this.rallyHits += 1;
        }
        return;
      }

      if (this.phase === 'RALLY') {
        ball.bouncesOnPlayer = 0;
        ball.bouncesOnAI = 0;
        this.phaseTimer = 0;
        this.rallyHits += 1;
        if (ev.impactSpeed > 13.0) {
          this.callbacks.onCallout?.({
            text: 'PERFECT SMASH!',
            subtext: `${Math.round(ev.impactSpeed * 3.6)} km/h`,
            tone: 'gold',
            durationMs: 950,
          });
        }
      }
      return;
    }

    if (ev.type === 'table_edge') {
      this.callbacks.onCallout?.({
        text: '擦边球!',
        subtext: 'LUCKY EDGE!',
        tone: 'gold',
        durationMs: 900,
      });
    }

    if (ev.type === 'table' || ev.type === 'table_edge') {
      const side: 'player' | 'ai' = ev.point.z >= 0 ? 'player' : 'ai';

      if (this.phase === 'SERVE_IN_FLIGHT') {
        const receiverSide: 'player' | 'ai' = this.server === 'player' ? 'ai' : 'player';
        const serverBounces = this.server === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
        const receiverBounces = receiverSide === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;

        if (side === this.server) {
          if (ball.hitNet) {
            this.awardPoint(receiverSide, '发球下网');
            return;
          }
          if (serverBounces >= 2) {
            this.awardPoint(receiverSide, '发球两跳失误');
            return;
          }
          return;
        }

        if (!this.simplifiedServe && serverBounces < 1) {
          this.awardPoint(receiverSide, '发球未先跳本方台');
          return;
        }
        if (ball.hitNet) {
          this.triggerLetServe(ball);
          return;
        }
        if (receiverBounces >= 2) {
          this.awardPoint(this.server, 'ACE 发球得分!');
        }
        return;
      }

      if (this.phase === 'RALLY') {
        if (ball.lastHitBy && side === ball.lastHitBy) {
          const winner: 'player' | 'ai' = side === 'player' ? 'ai' : 'player';
          this.awardPoint(winner, side === 'player' ? '下网 / 未过网' : '对方下网!');
          return;
        }
        const bouncesOnSide = side === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
        if (bouncesOnSide >= 2) {
          const winner: 'player' | 'ai' = side === 'player' ? 'ai' : 'player';
          this.awardPoint(winner, winner === 'player' ? '好球得分!' : '两跳失分');
        }
      }
      return;
    }

    if (ev.type === 'floor') {
      this.resolveDeadBall(ball);
    }
  }

  private resolveDeadBall(ball: BallState): void {
    this.stallTimer = 0;

    if (this.phase === 'SERVE_TOSS') {
      this.phase = 'SERVE_READY';
      this.phaseTimer = 0;
      ball.active = false;
      return;
    }

    if (this.phase === 'SERVE_IN_FLIGHT') {
      const receiverSide: 'player' | 'ai' = this.server === 'player' ? 'ai' : 'player';
      const serverBounces = this.server === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
      const receiverBounces = receiverSide === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
      const legalOwnBounce = this.simplifiedServe || serverBounces >= 1;

      if (ball.hitNet && legalOwnBounce && receiverBounces >= 1) {
        this.triggerLetServe(ball);
        return;
      }
      if (legalOwnBounce && receiverBounces >= 1) {
        this.awardPoint(this.server, 'ACE 发球直接得分!');
      } else {
        this.awardPoint(
          receiverSide,
          ball.hitNet ? '发球下网' : this.server === 'player' ? '发球失误' : '对方发球失误',
        );
      }
      return;
    }

    if (this.phase === 'RALLY') {
      const striker = ball.lastHitBy === 'ai' ? 'ai' : 'player';
      const defender: 'player' | 'ai' = striker === 'player' ? 'ai' : 'player';
      const defenderBounces = defender === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
      if (defenderBounces >= 1) {
        this.awardPoint(striker, striker === 'player' ? '漂亮制胜分!' : '对手得分');
      } else {
        this.awardPoint(defender, striker === 'player' ? '出界 / 下网' : '对方失误!');
      }
    }
  }

  triggerLetServe(ball: BallState): void {
    ball.active = false;
    this.phase = 'SERVE_READY';
    this.phaseTimer = 0;
    this.callbacks.onCallout?.({
      text: '擦网重发 LET',
      subtext: '重新抛球发球',
      tone: 'warn',
      durationMs: 1100,
    });
  }

  /**
   * Awards a point, rotates server, and checks Deuce / match end.
   */
  awardPoint(winner: 'player' | 'ai', reason?: string): void {
    if (this.phase === 'POINT_END' || this.phase === 'GAME_END' || this.phase === 'MATCH_OVER') return;
    this.stallTimer = 0;

    // Guard Shield intercepts a player point loss during rally & keeps point alive!
    if (
      winner === 'ai' &&
      (this.phase === 'RALLY' || this.phase === 'SERVE_IN_FLIGHT') &&
      this.callbacks.onTryPlayerShieldSave?.(reason)
    ) {
      this.phaseTimer = 0;
      this.rallyHits += 1;
      return;
    }

    if (this.rallyHits > this.longestRally) {
      this.longestRally = this.rallyHits;
    }

    const bonus = winner === 'player' ? this.nextPlayerPointBonus : 0;
    this.nextPlayerPointBonus = 0;
    if (winner === 'player') this.playerScore += 1 + bonus;
    else this.aiScore += 1;

    const pGameWin = this.playerScore >= this.targetPoints && this.playerScore - this.aiScore >= 2;
    const aGameWin = this.aiScore >= this.targetPoints && this.aiScore - this.playerScore >= 2;
    const deucePt = this.targetPoints - 1;
    const gamesToWin = Math.ceil(this.bestOfGames / 2);

    let gameEnded = false;
    let gameWinner: 'player' | 'ai' | null = null;
    if (pGameWin || aGameWin) {
      gameEnded = true;
      gameWinner = pGameWin ? 'player' : 'ai';
      if (gameWinner === 'player') this.playerGames += 1;
      else this.aiGames += 1;
      this.gameHistory.push({ player: this.playerScore, ai: this.aiScore });

      if (this.playerGames >= gamesToWin || this.aiGames >= gamesToWin) {
        this.winner = this.playerGames >= gamesToWin ? 'player' : 'ai';
        this.phase = 'MATCH_OVER';
        this.phaseTimer = 0;
      } else {
        this.phase = 'GAME_END';
        this.phaseTimer = 0;
      }
    } else {
      const total = this.playerScore + this.aiScore;
      if (this.getIsDeuce()) {
        this.server = this.server === 'player' ? 'ai' : 'player';
      } else if (total % 2 === 0) {
        this.server = this.server === 'player' ? 'ai' : 'player';
      }
      this.phase = 'POINT_END';
      this.phaseTimer = 0;
    }

    // Invoke callbacks AFTER updating phase & server so listeners observe authoritative state
    this.callbacks.onPointResult?.(winner, this.rallyHits);

    if (this.phase === 'MATCH_OVER') {
      const scoreSummary =
        this.bestOfGames > 1
          ? `大比分 ${this.playerGames}:${this.aiGames} (${this.playerScore}:${this.aiScore})`
          : `${this.playerScore} : ${this.aiScore}`;
      this.callbacks.onCallout?.({
        text: this.winner === 'player' ? 'VICTORY! 胜利!' : 'DEFEAT 惜败',
        subtext: scoreSummary,
        tone: this.winner === 'player' ? 'gold' : 'warn',
        durationMs: 2200,
      });
      this.callbacks.onMatchOver?.(
        this.winner!,
        this.playerScore,
        this.aiScore,
        this.longestRally,
        this.playerGames,
        this.aiGames,
        this.gameHistory.map((g) => ({ ...g })),
      );
      return;
    }

    if (gameEnded && gameWinner) {
      this.callbacks.onGameOver?.(
        gameWinner,
        this.playerGames,
        this.aiGames,
        this.gameHistory.length,
      );
      this.callbacks.onCallout?.({
        text:
          gameWinner === 'player'
            ? `🏅 第 ${this.gameHistory.length} 局获胜!`
            : `第 ${this.gameHistory.length} 局惜败`,
        subtext: `大比分 ${this.playerGames} : ${this.aiGames} · 局分 ${this.playerScore} : ${this.aiScore}`,
        tone: gameWinner === 'player' ? 'gold' : 'warn',
        durationMs: 1650,
      });
      return;
    }

    if (this.playerScore === deucePt && this.aiScore === deucePt) {
      this.callbacks.onCallout?.({
        text: 'DEUCE!',
        subtext: `${deucePt} : ${deucePt} 平分决胜`,
        tone: 'gold',
        durationMs: 1300,
      });
    } else if (this.getIsMatchPoint()) {
      const isDecider =
        this.bestOfGames === 1 ||
        this.playerGames === gamesToWin - 1 ||
        this.aiGames === gamesToWin - 1;
      this.callbacks.onCallout?.({
        text:
          winner === 'player'
            ? isDecider
              ? '赛点 MATCH POINT'
              : '局点 GAME POINT'
            : isDecider
              ? '对手赛点'
              : '对手局点',
        subtext: reason,
        tone: winner === 'player' ? 'gold' : 'warn',
        durationMs: 1200,
      });
    } else {
      const gainLabel = bonus > 0 ? `+${1 + bonus} 双倍得分!` : '+1 得分!';
      this.callbacks.onCallout?.({
        text: winner === 'player' ? gainLabel : '对手 +1',
        subtext: reason,
        tone: bonus > 0 ? 'gold' : winner === 'player' ? 'good' : 'info',
        durationMs: 950,
      });
    }
  }
}
