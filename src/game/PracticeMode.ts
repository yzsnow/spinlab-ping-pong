import type {
  BallState,
  CalloutEvent,
  CollisionEvent,
  PracticeConfig,
  PracticeStats,
  SpinPreset,
} from '../types';
import { clearBallCombatFlags } from '../physics/BallPhysics';
import { BALL_RADIUS, TABLE_HALF_WIDTH, TABLE_HEIGHT } from '../physics/constants';
import { solveShotVelocity } from '../physics/TrajectoryPredictor';

const DEFAULT_CONFIG: PracticeConfig = {
  preset: 'topspin',
  speedKmh: 38,
  spinRevPerSec: 28,
  intervalSec: 2.3,
  placement: 'alternating',
  paused: false,
};

export interface PracticeCallbacks {
  onCallout?: (event: CalloutEvent) => void;
}

export class PracticeMode {
  public config: PracticeConfig = { ...DEFAULT_CONFIG };
  public stats: PracticeStats = {
    totalFed: 0,
    recentAttempts: [],
    streak: 0,
    avgSpeedKmh: 0,
    maxSpinRev: 0,
  };

  private timer = 0.65;
  private stallTimer = 0;
  private ballAge = 0;
  private alternatingSign = 1;
  private playerHitCurrentBall = false;
  private ballLandedOnAISide = false;
  private recentSpeeds: number[] = [];
  private callbacks: PracticeCallbacks;

  constructor(callbacks: PracticeCallbacks = {}) {
    this.callbacks = callbacks;
  }

  resetStats(): void {
    this.stats = {
      totalFed: 0,
      recentAttempts: [],
      streak: 0,
      avgSpeedKmh: 0,
      maxSpinRev: 0,
    };
    this.recentSpeeds = [];
    this.timer = 0.4;
    this.stallTimer = 0;
    this.ballAge = 0;
  }

  applyPreset(preset: SpinPreset): void {
    this.config.preset = preset;
    if (preset === 'flat') {
      this.config.speedKmh = 48;
      this.config.spinRevPerSec = 4;
    } else if (preset === 'topspin') {
      this.config.speedKmh = 48;
      this.config.spinRevPerSec = 36;
    } else if (preset === 'backspin') {
      this.config.speedKmh = 40;
      this.config.spinRevPerSec = 42;
    } else if (preset === 'leftspin' || preset === 'rightspin') {
      this.config.speedKmh = 44;
      this.config.spinRevPerSec = 38;
    } else {
      this.config.speedKmh = 46;
      this.config.spinRevPerSec = 32;
    }
  }

  fireNow(ball: BallState, realisticSpin = false): void {
    this.launchBall(ball, realisticSpin);
    this.timer = this.config.intervalSec;
  }

  tick(dt: number, ball: BallState, realisticSpin = false): void {
    if (this.config.paused) return;
    if (ball.active) {
      this.ballAge += dt;
      const outOfPlay =
        ball.resting ||
        this.ballAge >= 3.0 ||
        (ball.pos.z > 2.35 && ball.vel.z > 0) ||
        (ball.pos.z < -2.35 && ball.vel.z < 0) ||
        Math.abs(ball.pos.x) > 1.85;
      if (outOfPlay) {
        this.finalizeBall(ball);
        return;
      }
      if (ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.008 && Math.abs(ball.vel.y) < 0.08) {
        this.stallTimer += dt * 2.5;
        if (this.stallTimer >= 0.28) {
          this.finalizeBall(ball);
          return;
        }
      } else if (
        ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.08 &&
        Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) < 0.8
      ) {
        this.stallTimer += dt;
        if (this.stallTimer >= 0.28) {
          this.finalizeBall(ball);
          return;
        }
      } else {
        this.stallTimer = 0;
      }
    } else {
      this.stallTimer = 0;
      this.ballAge = 0;
      this.timer -= dt;
      if (this.timer <= 0) {
        this.launchBall(ball, realisticSpin);
        this.timer = this.config.intervalSec;
      }
    }
  }

  private launchBall(ball: BallState, realisticSpin = false): void {
    let targetX = 0;
    if (this.config.placement === 'alternating') {
      this.alternatingSign *= -1;
      targetX = this.alternatingSign * 0.36;
    } else if (this.config.placement === 'random') {
      targetX = (Math.random() * 2 - 1) * (TABLE_HALF_WIDTH * 0.68);
    }

    const startX = -targetX * 0.25;
    const targetZ = 0.64 + Math.random() * 0.26;
    const preset: SpinPreset =
      this.config.preset === 'mixed'
        ? (['flat', 'topspin', 'backspin', 'leftspin', 'rightspin'] as const)[
            Math.floor(Math.random() * 5)
          ]
        : this.config.preset;

    const omega = this.config.spinRevPerSec * 2 * Math.PI;
    let spinX = 0;
    let spinY = 0;

    // Remember: ball launched toward player (+Z) has topspin spin.x > 0, backspin spin.x < 0
    if (preset === 'topspin') {
      spinX = omega;
    } else if (preset === 'backspin') {
      spinX = -omega;
    } else if (preset === 'leftspin') {
      spinY = omega;
    } else if (preset === 'rightspin') {
      spinY = -omega;
    }

    const startPos = { x: startX, y: 1.04, z: -1.32 };
    const spin = { x: spinX, y: spinY, z: 0 };
    const flightTime = Math.max(0.42, Math.min(0.82, 2.6 / (Math.max(20, this.config.speedKmh) * 0.095)));

    ball.pos = { ...startPos };
    ball.vel = solveShotVelocity(startPos, targetX, targetZ, spin, flightTime, 0.095, realisticSpin);
    ball.spin = spin;
    ball.active = true;
    ball.resting = false;
    ball.fadeOut = 1;
    ball.lastHitBy = 'launcher';
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = false;
    clearBallCombatFlags(ball);

    this.playerHitCurrentBall = false;
    this.ballLandedOnAISide = false;
    this.stallTimer = 0;
    this.ballAge = 0;
    this.stats.totalFed += 1;
  }

  handleCollisionEvent(ev: CollisionEvent, ball: BallState): void {
    if (ev.type === 'paddle' && ev.owner === 'player') {
      this.playerHitCurrentBall = true;
      this.ballAge = 0;
      const kmh = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) * 3.6;
      const rev = (ev.spinMag ?? 0) / (2 * Math.PI);
      this.recentSpeeds.push(kmh);
      if (this.recentSpeeds.length > 10) this.recentSpeeds.shift();
      this.stats.avgSpeedKmh = Math.round(
        this.recentSpeeds.reduce((a, b) => a + b, 0) / this.recentSpeeds.length,
      );
      if (rev > this.stats.maxSpinRev) {
        this.stats.maxSpinRev = Math.round(rev);
      }
      return;
    }

    if (ev.type === 'table' || ev.type === 'table_edge') {
      if (!this.playerHitCurrentBall) {
        if (ball.bouncesOnPlayer >= 2) {
          this.finalizeBall(ball);
        }
        return;
      }
      if (ev.point.z < 0) {
        this.ballLandedOnAISide = true;
        if (ball.bouncesOnAI >= 2) {
          this.finalizeBall(ball);
        }
      } else {
        // Player hit ball back onto own side
        this.finalizeBall(ball);
      }
      return;
    }

    if (ev.type === 'floor') {
      this.finalizeBall(ball);
    }
  }

  private finalizeBall(ball: BallState): void {
    this.stallTimer = 0;
    this.ballAge = 0;
    const success = this.playerHitCurrentBall && this.ballLandedOnAISide;
    this.stats.recentAttempts.push(success);
    if (this.stats.recentAttempts.length > 10) this.stats.recentAttempts.shift();

    if (success) {
      this.stats.streak += 1;
      if (this.stats.streak % 5 === 0) {
        this.callbacks.onCallout?.({
          text: `连回 ${this.stats.streak} 拍!`,
          subtext: '手感火热',
          tone: 'good',
          durationMs: 900,
        });
      }
    } else {
      this.stats.streak = 0;
    }

    ball.active = false;
    this.timer = Math.min(this.timer, 0.85);
  }
}
