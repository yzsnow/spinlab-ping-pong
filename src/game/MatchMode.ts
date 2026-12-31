import type {
  AssistLevel,
  BallState,
  CalloutEvent,
  CollisionEvent,
  ControlMode,
  MatchPhase,
  MatchSnapshot,
  PaddleState,
} from '../types';
import { TABLE_HALF_WIDTH } from '../physics/constants';
import { solveServeVelocity, solveShotVelocity } from '../physics/TrajectoryPredictor';

export interface MatchCallbacks {
  onCallout?: (event: CalloutEvent) => void;
  onPointResult?: (winner: 'player' | 'ai', rallyHits: number) => void;
  onMatchOver?: (winner: 'player' | 'ai', playerScore: number, aiScore: number, longestRally: number) => void;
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
  public rivalLabel = 'AI';
  public server: 'player' | 'ai' = 'player';
  public winner: 'player' | 'ai' | null = null;
  public rallyHits = 0;
  public longestRally = 0;

  private phaseTimer = 0;
  private tossHeightPeak = 0;
  private simplifiedServe = true;
  private callbacks: MatchCallbacks;

  constructor(callbacks: MatchCallbacks = {}) {
    this.callbacks = callbacks;
  }

  setSimplifiedServe(enabled: boolean): void {
    this.simplifiedServe = enabled;
  }

  configureMatch(targetPoints = 11, rivalLabel = 'AI'): void {
    this.targetPoints = targetPoints;
    this.rivalLabel = rivalLabel;
  }

  reset(): void {
    this.playerScore = 0;
    this.aiScore = 0;
    this.server = 'player';
    this.winner = null;
    this.rallyHits = 0;
    this.longestRally = 0;
    this.phase = 'SERVE_READY';
    this.phaseTimer = 0;
    this.tossHeightPeak = 0;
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
    return this.phase === 'SERVE_TOSS' && this.server === 'player' && this.phaseTimer >= TOSS_STRIKE_DELAY_SEC;
  }

  /**
   * Apex sweet-spot window during a player toss (~0.21s..0.46s):
   * Hitting the ball while the halo glows bright emerald launches a blazing PERFECT SERVE!
   */
  isPerfectTossWindow(): boolean {
    return this.phase === 'SERVE_TOSS' && this.server === 'player' && this.phaseTimer >= 0.21 && this.phaseTimer <= 0.46;
  }

  getSnapshot(controlMode?: ControlMode): MatchSnapshot {
    let servePrompt: string | null = null;
    if (this.phase === 'SERVE_READY' && this.server === 'player') {
      if (controlMode === 'camera') {
        servePrompt = '食指向上一挑 / 空格 抛球';
      } else {
        servePrompt = '单击左键 / 空格 抛球';
      }
    } else if (this.phase === 'SERVE_TOSS' && this.server === 'player') {
      servePrompt = this.isPerfectTossWindow()
        ? '⚡ 完美时机！立刻挥拍或点击发球！'
        : '球已抛起！移动或再点左键击球！';
    } else if (this.phase === 'MATCH_OVER') {
      servePrompt = this.winner === 'player' ? '恭喜获胜！点击查看战绩' : '惜败一局，点击再战！';
    }

    return {
      phase: this.phase,
      playerScore: this.playerScore,
      aiScore: this.aiScore,
      targetPoints: this.targetPoints,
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
  parkBallForPlayerServe(ball: BallState, paddleX = 0): void {
    const clampedX = Math.max(-0.42, Math.min(0.42, paddleX));
    ball.pos = { x: clampedX, y: 0.90, z: 1.40 };
    ball.vel = { x: 0, y: 0, z: 0 };
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.active = false;
    ball.lastHitBy = null;
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
  }

  /**
   * Step 1 of player serve: tosses the ball cleanly upward into the air!
   */
  triggerPlayerToss(ball: BallState, paddleX: number, paddleZ = 1.42, centerFallback = false): boolean {
    if (this.phase !== 'SERVE_READY' || this.server !== 'player') return false;
    const rawX = centerFallback ? 0 : paddleX;
    const serveX = Math.max(-TABLE_HALF_WIDTH * 0.65, Math.min(TABLE_HALF_WIDTH * 0.65, rawX));
    const serveZ = Math.max(1.34, Math.min(1.48, paddleZ - 0.02));
    ball.pos = { x: serveX, y: 0.92, z: serveZ };
    ball.vel = { x: 0, y: 2.75, z: 0 };
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.active = true;
    ball.lastHitBy = null;
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
    this.phase = 'SERVE_TOSS';
    this.phaseTimer = 0;
    this.tossHeightPeak = ball.pos.y;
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
  ): { served: boolean; perfect: boolean; impactSpeed: number; tangentialSpeed: number } {
    if (!this.isTossStrikeWindowOpen()) {
      return { served: false, perfect: false, impactSpeed: 0, tangentialSpeed: 0 };
    }

    const dx = paddle.pos.x - ball.pos.x;
    const dy = paddle.pos.y - ball.pos.y;
    const dz = paddle.pos.z - ball.pos.z;
    const xyDist = Math.hypot(dx, dy);
    const maxXY = assistLevel === 'casual' ? 0.25 : 0.21;
    const maxZ = 0.28;

    if (xyDist > maxXY || Math.abs(dz) > maxZ) {
      return { served: false, perfect: false, impactSpeed: 0, tangentialSpeed: 0 };
    }

    const planarSpeed = Math.hypot(paddle.vel.x, paddle.vel.y);
    const hasSwing = planarSpeed > 0.35 || paddle.vel.z < -2.2 || this.phaseTimer >= 0.28;
    if (!hasSwing) {
      return { served: false, perfect: false, impactSpeed: 0, tangentialSpeed: 0 };
    }

    return this.executePlayerServe(ball, paddle.vel.x, paddle.vel.y, paddle.vel.z, this.isPerfectTossWindow());
  }

  /**
   * Strikes the currently tossed ball immediately (e.g., player clicks a second time while ball is in the air).
   */
  strikeTossedBallNow(
    ball: BallState,
    paddleVelX = 0,
    paddleVelY = 1.2,
  ): { served: boolean; perfect: boolean; impactSpeed: number; tangentialSpeed: number } {
    if (!this.isTossStrikeWindowOpen()) {
      return { served: false, perfect: false, impactSpeed: 0, tangentialSpeed: 0 };
    }
    return this.executePlayerServe(ball, paddleVelX, paddleVelY, -4.8, this.isPerfectTossWindow());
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

  private executePlayerServe(
    ball: BallState,
    vxPad: number,
    vyPad: number,
    vzPad: number,
    isPerfect = false,
  ): { served: boolean; perfect: boolean; impactSpeed: number; tangentialSpeed: number } {
    const spinX = Math.max(-75, Math.min(60, -vyPad * 12));
    const spinY = Math.max(-85, Math.min(85, vxPad * 14));
    const spin = { x: spinX, y: spinY, z: 0 };

    const targetX = Math.max(
      -TABLE_HALF_WIDTH * 0.74,
      Math.min(TABLE_HALF_WIDTH * 0.74, ball.pos.x * 0.35 + vxPad * 0.14),
    );
    const power = Math.max(0, Math.min(1, (Math.hypot(vxPad, vyPad, vzPad) - 1.5) / 6.5));
    const targetZ = isPerfect ? -0.96 - power * 0.22 : -0.66 - power * 0.32;

    const startPos = { x: ball.pos.x, y: Math.max(0.95, ball.pos.y), z: ball.pos.z };
    if (this.simplifiedServe) {
      // Relaxed readable serve speed; PERFECT timing adds an exhilarating speed burst!
      const flightTime = isPerfect ? Math.max(0.38, 0.48 - power * 0.08) : 0.62 - power * 0.12;
      ball.vel = solveShotVelocity(startPos, targetX, targetZ, spin, flightTime, isPerfect ? 0.075 : 0.105);
    } else {
      ball.vel = solveServeVelocity(startPos, 0.65, targetX, targetZ, spin);
    }

    ball.pos = startPos;
    ball.spin = spin;
    ball.active = true;
    ball.lastHitBy = 'player';
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
    ball.isPerfectServe = isPerfect;
    ball.isFeverShot = false;

    this.phase = 'SERVE_IN_FLIGHT';
    this.phaseTimer = 0;
    this.rallyHits = 1;

    return {
      served: true,
      perfect: isPerfect,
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
        this.parkBallForPlayerServe(ball, playerPaddleX);
      } else {
        ball.active = false;
        if (this.phaseTimer >= 0.85) {
          requestAIServe = true;
        }
      }
    } else if (this.phase === 'SERVE_TOSS') {
      if (ball.pos.y > this.tossHeightPeak) this.tossHeightPeak = ball.pos.y;
      // Generous toss window so player can strike cleanly at peak or falling phase
      if (this.phaseTimer > 1.85 || ball.pos.y < 0.72) {
        this.phase = 'SERVE_READY';
        this.phaseTimer = 0;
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
    } else if (this.phase === 'RALLY' || this.phase === 'SERVE_IN_FLIGHT') {
      if (this.phaseTimer > 8.5) {
        this.awardPoint(ball.lastHitBy === 'player' ? 'ai' : 'player', '回合超时');
      }
    }

    return { requestAIServe };
  }

  /**
   * Processes physics collision events according to table-tennis rules.
   */
  handleCollisionEvent(ev: CollisionEvent, ball: BallState): void {
    if (this.phase === 'POINT_END' || this.phase === 'MATCH_OVER' || this.phase === 'SERVE_READY') {
      return;
    }

    if (ev.type === 'paddle' && ev.owner) {
      if (this.phase === 'SERVE_TOSS' && ev.owner === 'player') {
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
        if (ball.hitNet && side !== this.server) {
          this.triggerLetServe(ball);
          return;
        }
        const receiverBounces = side === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
        if (side !== this.server && receiverBounces >= 2) {
          this.awardPoint(this.server, 'ACE 发球得分!');
        }
        return;
      }

      if (this.phase === 'RALLY') {
        const bouncesOnSide = side === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
        if (bouncesOnSide >= 2) {
          const winner: 'player' | 'ai' = side === 'player' ? 'ai' : 'player';
          this.awardPoint(winner, winner === 'player' ? '好球得分!' : '两跳失分');
        }
      }
      return;
    }

    if (ev.type === 'floor') {
      if (this.phase === 'SERVE_TOSS') {
        this.phase = 'SERVE_READY';
        this.phaseTimer = 0;
        ball.active = false;
        return;
      }

      if (this.phase === 'SERVE_IN_FLIGHT') {
        if (ball.hitNet) {
          this.triggerLetServe(ball);
          return;
        }
        const receiverSide: 'player' | 'ai' = this.server === 'player' ? 'ai' : 'player';
        const serverBounces = this.server === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;
        const receiverBounces = receiverSide === 'player' ? ball.bouncesOnPlayer : ball.bouncesOnAI;

        const legalOwnBounce = this.simplifiedServe || serverBounces >= 1;
        if (legalOwnBounce && receiverBounces >= 1) {
          this.awardPoint(this.server, 'ACE 发球直接得分!');
        } else {
          this.awardPoint(receiverSide, this.server === 'player' ? '发球失误' : '对方发球失误');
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
    if (this.phase === 'POINT_END' || this.phase === 'MATCH_OVER') return;

    if (this.rallyHits > this.longestRally) {
      this.longestRally = this.rallyHits;
    }

    if (winner === 'player') this.playerScore += 1;
    else this.aiScore += 1;

    this.callbacks.onPointResult?.(winner, this.rallyHits);

    const pWin = this.playerScore >= this.targetPoints && this.playerScore - this.aiScore >= 2;
    const aWin = this.aiScore >= this.targetPoints && this.aiScore - this.playerScore >= 2;

    if (pWin || aWin) {
      this.winner = pWin ? 'player' : 'ai';
      this.phase = 'MATCH_OVER';
      this.phaseTimer = 0;
      this.callbacks.onCallout?.({
        text: pWin ? 'VICTORY! 胜利!' : 'DEFEAT 惜败',
        subtext: `${this.playerScore} : ${this.aiScore}`,
        tone: pWin ? 'gold' : 'warn',
        durationMs: 2200,
      });
      this.callbacks.onMatchOver?.(this.winner, this.playerScore, this.aiScore, this.longestRally);
      return;
    }

    const total = this.playerScore + this.aiScore;
    const deucePt = this.targetPoints - 1;
    if (this.getIsDeuce()) {
      this.server = this.server === 'player' ? 'ai' : 'player';
    } else if (total % 2 === 0) {
      this.server = this.server === 'player' ? 'ai' : 'player';
    }

    this.phase = 'POINT_END';
    this.phaseTimer = 0;

    if (this.playerScore === deucePt && this.aiScore === deucePt) {
      this.callbacks.onCallout?.({
        text: 'DEUCE!',
        subtext: `${deucePt} : ${deucePt} 平分决胜`,
        tone: 'gold',
        durationMs: 1300,
      });
    } else if (this.getIsMatchPoint()) {
      this.callbacks.onCallout?.({
        text: winner === 'player' ? '赛点 MATCH POINT' : '对手赛点',
        subtext: reason,
        tone: winner === 'player' ? 'gold' : 'warn',
        durationMs: 1200,
      });
    } else {
      this.callbacks.onCallout?.({
        text: winner === 'player' ? '+1 得分!' : '对手 +1',
        subtext: reason,
        tone: winner === 'player' ? 'good' : 'info',
        durationMs: 950,
      });
    }
  }
}
