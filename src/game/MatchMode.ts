import type {
  AssistLevel,
  BallState,
  CalloutEvent,
  CollisionEvent,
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

/**
 * Pure, testable ITTF table-tennis rule state machine (supports 11-point or 7-point Tour stages).
 * Handles 2-serve rotation, Deuce (1-serve rotation, win by 2), LET serves,
 * edge balls, double bounces, net faults, and match termination.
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

  getSnapshot(): MatchSnapshot {
    let servePrompt: string | null = null;
    if (this.phase === 'SERVE_READY' && this.server === 'player') {
      servePrompt = '直接挥拍击球发球 · 或点击/空格发球';
    } else if (this.phase === 'SERVE_TOSS' && this.server === 'player') {
      servePrompt = '挥拍击球发球！';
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
   * Parks the ready serve ball at a FIXED inviting spot directly in front of the player
   * (never runs away sideways with your paddle!).
   */
  parkBallForPlayerServe(ball: BallState): void {
    ball.pos = { x: 0, y: 1.0, z: 1.40 };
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
   * Effortless webcam & mouse serve: simply swing your paddle through the glowing
   * hovering serve ball and it IMMEDIATELY launches cleanly over the net with real spin!
   */
  tryDirectSwingServe(
    ball: BallState,
    paddle: PaddleState,
    assistLevel: AssistLevel,
  ): { served: boolean; impactSpeed: number; tangentialSpeed: number } {
    if (this.phase !== 'SERVE_READY' || this.server !== 'player' || this.phaseTimer < 0.35) {
      return { served: false, impactSpeed: 0, tangentialSpeed: 0 };
    }

    const dx = paddle.pos.x - ball.pos.x;
    const dy = paddle.pos.y - ball.pos.y;
    const dz = paddle.pos.z - ball.pos.z;
    const xyDist = Math.hypot(dx, dy);
    const maxXY = assistLevel === 'casual' ? 0.21 : assistLevel === 'standard' ? 0.175 : 0.125;
    const maxZ = assistLevel === 'pro' ? 0.14 : 0.26;

    if (xyDist > maxXY || Math.abs(dz) > maxZ) {
      return { served: false, impactSpeed: 0, tangentialSpeed: 0 };
    }

    const planarSpeed = Math.hypot(paddle.vel.x, paddle.vel.y);
    const hasSwing = planarSpeed > 0.55 || paddle.vel.z < -2.6;
    if (!hasSwing) {
      return { served: false, impactSpeed: 0, tangentialSpeed: 0 };
    }

    return this.executePlayerServe(ball, paddle.vel.x, paddle.vel.y, paddle.vel.z);
  }

  /**
   * One-click / Spacebar instant serve so the player is never stuck waiting to serve.
   */
  launchInstantServe(ball: BallState, paddleVelX = 0, paddleVelY = 1.2): { served: boolean; impactSpeed: number; tangentialSpeed: number } {
    if (this.phase !== 'SERVE_READY' || this.server !== 'player') {
      return { served: false, impactSpeed: 0, tangentialSpeed: 0 };
    }
    return this.executePlayerServe(ball, paddleVelX, paddleVelY, -4.5);
  }

  private executePlayerServe(
    ball: BallState,
    vxPad: number,
    vyPad: number,
    vzPad: number,
  ): { served: boolean; impactSpeed: number; tangentialSpeed: number } {
    // Derive real spin from player's brush motion
    const spinX = Math.max(-180, Math.min(140, -vyPad * 28));
    const spinY = Math.max(-150, Math.min(150, vxPad * 24));
    const spin = { x: spinX, y: spinY, z: 0 };

    const targetX = Math.max(-TABLE_HALF_WIDTH * 0.72, Math.min(TABLE_HALF_WIDTH * 0.72, vxPad * 0.12));
    const power = Math.max(0, Math.min(1, (Math.hypot(vxPad, vyPad, vzPad) - 1.5) / 6.5));
    const targetZ = -0.62 - power * 0.38;

    const startPos = { x: ball.pos.x, y: Math.max(0.96, ball.pos.y), z: ball.pos.z };
    if (this.simplifiedServe) {
      const flightTime = 0.54 - power * 0.14;
      ball.vel = solveShotVelocity(startPos, targetX, targetZ, spin, flightTime, 0.085);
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

    this.phase = 'SERVE_IN_FLIGHT';
    this.phaseTimer = 0;
    this.rallyHits = 1;

    return {
      served: true,
      impactSpeed: Math.max(4.5, Math.abs(vzPad) * 1.1 + 1.8),
      tangentialSpeed: Math.hypot(vxPad, vyPad),
    };
  }

  /**
   * Initiates the player's serve toss directly along the player paddle's Z plane
   * (kept for optional toss-and-hit play & automated tests).
   */
  triggerPlayerToss(ball: BallState, paddleX: number, paddleZ = 1.46, centerFallback = false): boolean {
    if (this.phase !== 'SERVE_READY' || this.server !== 'player') return false;
    const rawX = centerFallback ? 0 : paddleX;
    const serveX = Math.max(-TABLE_HALF_WIDTH * 0.72, Math.min(TABLE_HALF_WIDTH * 0.72, rawX));
    const serveZ = Math.max(1.32, Math.min(1.52, paddleZ - 0.04));
    ball.pos = { x: serveX, y: 0.96, z: serveZ };
    ball.vel = { x: 0, y: 2.55, z: 0.02 };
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
  tick(dt: number, ball: BallState): { requestAIServe: boolean } {
    this.phaseTimer += dt;
    let requestAIServe = false;

    if (this.phase === 'SERVE_READY') {
      if (this.server === 'player') {
        this.parkBallForPlayerServe(ball);
      } else {
        ball.active = false;
        if (this.phaseTimer >= 0.95) {
          requestAIServe = true;
        }
      }
    } else if (this.phase === 'SERVE_TOSS') {
      if (ball.pos.y > this.tossHeightPeak) this.tossHeightPeak = ball.pos.y;
      // Generous toss window so player can strike cleanly at peak or falling phase
      if (this.phaseTimer > 1.85 || ball.pos.y < 0.70) {
        this.phase = 'SERVE_READY';
        this.phaseTimer = 0;
      }
    } else if (this.phase === 'POINT_END') {
      if (this.phaseTimer >= 1.35) {
        this.phase = 'SERVE_READY';
        this.phaseTimer = 0;
      }
    } else if (this.phase === 'RALLY' || this.phase === 'SERVE_IN_FLIGHT') {
      // Safety stall timeout (in case ball stops moving somewhere weird)
      if (this.phaseTimer > 8.5) {
        this.awardPoint(ball.lastHitBy === 'player' ? 'ai' : 'player', '回合超时');
      }
    }

    return { requestAIServe };
  }

  /**
   * Processes physics collision events according to ITTF rules.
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
        // Receiver hit the serve — check whether it legally bounced on receiver's side first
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
        // Reset opponent bounce counters on clean return
        ball.bouncesOnPlayer = 0;
        ball.bouncesOnAI = 0;
        this.phaseTimer = 0;
        this.rallyHits += 1;
        if (ev.impactSpeed > 13.5) {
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
        subtext: 'EDGE BALL',
        tone: 'gold',
        durationMs: 900,
      });
    }

    if (ev.type === 'table' || ev.type === 'table_edge') {
      const side: 'player' | 'ai' = ev.point.z >= 0 ? 'player' : 'ai';

      if (this.phase === 'SERVE_IN_FLIGHT') {
        // If serve clipped the net cord and landed cleanly on receiver's side -> LET!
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
      subtext: '重新发球',
      tone: 'warn',
      durationMs: 1100,
    });
  }

  /**
   * Awards a point, rotates server per ITTF rules, and checks Deuce / match end.
   */
  awardPoint(winner: 'player' | 'ai', reason?: string): void {
    if (this.phase === 'POINT_END' || this.phase === 'MATCH_OVER') return;

    if (this.rallyHits > this.longestRally) {
      this.longestRally = this.rallyHits;
    }

    if (winner === 'player') this.playerScore += 1;
    else this.aiScore += 1;

    this.callbacks.onPointResult?.(winner, this.rallyHits);

    // Check match victory (first to targetPoints with >= 2 point lead)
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

    // Rotate serve: every 2 points normally; every 1 point in Deuce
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
