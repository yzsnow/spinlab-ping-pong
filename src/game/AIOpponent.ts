import type { AIDifficulty, AISpinStyle, BallState, PaddleState } from '../types';
import { vec3Copy, vec3Normalize } from '../physics/BallPhysics';
import { PADDLE_RADIUS, TABLE_HALF_WIDTH } from '../physics/constants';
import {
  predictInterceptAtZ,
  predictTableLanding,
  solveServeVelocity,
  solveShotVelocity,
} from '../physics/TrajectoryPredictor';

interface AIProfile {
  maxSpeed: number;
  reactionDelaySec: number;
  aimError: number;
  baseReturnSpeed: number;
  smashChance: number;
  spinBias: number; // positive = topspin loop tendency
  reachX: number;
}

const AI_PROFILES: Record<AIDifficulty, AIProfile> = {
  rookie: {
    maxSpeed: 1.32,
    reactionDelaySec: 0.34,
    aimError: 0.16,
    baseReturnSpeed: 4.2,
    smashChance: 0.02,
    spinBias: 0.15,
    reachX: 0.56,
  },
  club: {
    maxSpeed: 2.02,
    reactionDelaySec: 0.22,
    aimError: 0.09,
    baseReturnSpeed: 5.3,
    smashChance: 0.12,
    spinBias: 0.45,
    reachX: 0.76,
  },
  pro: {
    maxSpeed: 3.35,
    reactionDelaySec: 0.10,
    aimError: 0.045,
    baseReturnSpeed: 6.8,
    smashChance: 0.32,
    spinBias: 0.75,
    reachX: 1.0,
  },
  legend: {
    maxSpeed: 4.45,
    reactionDelaySec: 0.045,
    aimError: 0.02,
    baseReturnSpeed: 8.6,
    smashChance: 0.52,
    spinBias: 1.0,
    reachX: 1.18,
  },
};

export class AIOpponent {
  private paddle: PaddleState;
  private targetPos = { x: 0, y: 1.02, z: -1.52 };
  private reactionTimer = 0;
  private lockedStrikeZ = -1.50;
  private aimOffsetX = 0;
  private aimOffsetY = 0;
  private trackingBall = false;
  private swingImpulseTimer = 0;
  private serveCooldown = 0;
  private spinStyle: AISpinStyle = 'balanced';

  setSpinStyle(style: AISpinStyle): void {
    this.spinStyle = style;
  }

  constructor() {
    this.paddle = {
      pos: { x: 0, y: 1.02, z: -1.52 },
      prevPos: { x: 0, y: 1.02, z: -1.52 },
      vel: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0.08, z: 0.99 },
      prevNormal: { x: 0, y: 0.08, z: 0.99 },
      radius: PADDLE_RADIUS,
      owner: 'ai',
      isForehand: true,
    };
  }

  getState(): PaddleState {
    return this.paddle;
  }

  reset(): void {
    this.paddle.pos = { x: 0, y: 1.02, z: -1.52 };
    this.paddle.prevPos = { x: 0, y: 1.02, z: -1.52 };
    this.paddle.vel = { x: 0, y: 0, z: 0 };
    this.paddle.normal = { x: 0, y: 0.08, z: 0.99 };
    this.paddle.prevNormal = { x: 0, y: 0.08, z: 0.99 };
    this.targetPos = { x: 0, y: 1.02, z: -1.52 };
    this.trackingBall = false;
    this.swingImpulseTimer = 0;
    this.reactionTimer = 0;
    this.serveCooldown = 0.6;
  }

  /**
   * Executes a realistic physical serve by launching the ball directly from the AI side
   * with a clean bounce on the AI half first, using fancy spin based on spinStyle & difficulty.
   */
  performServe(ball: BallState, difficulty: AIDifficulty, realisticSpin = false): boolean {
    if (this.serveCooldown > 0) return false;
    const profile = AI_PROFILES[difficulty];
    const startX = (Math.random() - 0.5) * 0.48;
    const targetX = (Math.random() - 0.5) * TABLE_HALF_WIDTH * 1.1;
    let targetZ = 0.74 + Math.random() * 0.30; // Lands comfortably deep in player hitting zone

    // Fancy serves tailored to AI spinStyle & difficulty
    let spin = { x: 0, y: 0, z: 0 };
    const strength = 0.72 + profile.spinBias * 0.45;
    if (this.spinStyle === 'chopper') {
      spin = { x: -58 * strength, y: (Math.random() - 0.5) * 28, z: 0 };
      targetZ = 0.66 + Math.random() * 0.22; // Short heavy backspin serve
    } else if (this.spinStyle === 'sidespin') {
      const dir = Math.random() > 0.5 ? 1 : -1;
      spin = { x: (Math.random() - 0.3) * 32, y: dir * 78 * strength, z: 0 };
    } else if (this.spinStyle === 'loop_king') {
      const dir = Math.random() > 0.5 ? 1 : -1;
      spin = { x: 64 * strength, y: dir * 56 * strength, z: 0 };
      targetZ = 0.76 + Math.random() * 0.26;
    } else if (this.spinStyle === 'fast_drive') {
      spin = { x: 46 * strength, y: (Math.random() - 0.5) * 22, z: 0 };
      targetZ = 0.84 + Math.random() * 0.22;
    } else {
      const spinChoice = Math.random();
      if (spinChoice < 0.34) {
        spin = { x: -38 * strength, y: (Math.random() - 0.5) * 26, z: 0 };
      } else if (spinChoice < 0.68) {
        spin = { x: 36 * strength, y: (Math.random() - 0.5) * 26, z: 0 };
      } else {
        spin = { x: 10, y: (Math.random() > 0.5 ? 1 : -1) * 62 * strength, z: 0 };
      }
    }

    const startPos = { x: startX, y: 1.04, z: -1.28 };
    const ownBounceZ = -0.62;
    ball.pos = { ...startPos };
    ball.vel = solveServeVelocity(startPos, ownBounceZ, targetX, targetZ, spin, realisticSpin);
    ball.spin = spin;
    ball.active = true;
    ball.resting = false;
    ball.fadeOut = 1;
    ball.lastHitBy = 'ai';
    ball.bouncesOnAI = 0;
    ball.bouncesOnPlayer = 0;
    ball.hitNet = false;
    ball.isServeBall = true;
    ball.isFeverShot = false;
    ball.isPerfectServe = false;

    this.paddle.pos = { x: startX, y: 1.04, z: -1.36 };
    this.paddle.vel = { x: 0, y: 0, z: 4.5 };
    this.serveCooldown = 1.2;
    return true;
  }

  /**
   * Direct realistic return velocity applied when AI makes clean paddle contact,
   * using the aerodynamics-aware RK4 solver so returns NEVER slam into the net.
   */
  applySmartReturn(ball: BallState, difficulty: AIDifficulty, realisticSpin = false): void {
    const profile = AI_PROFILES[difficulty];
    const incomingSpinX = ball.spin.x;
    const incomingSpinY = ball.spin.y;
    const spread = difficulty === 'rookie' ? 0.30 : difficulty === 'club' ? 0.46 : difficulty === 'pro' ? 0.62 : 0.72;
    let targetX = (Math.random() * 2 - 1) * TABLE_HALF_WIDTH * spread;
    let targetZ = 0.76 + Math.random() * 0.38; // Inviting deep landing zone on player half

    // When realisticSpin is enabled, heavy player spin realistically deflects AI returns!
    if (realisticSpin) {
      const errorScale =
        difficulty === 'rookie'
          ? 0.9
          : difficulty === 'club'
            ? 0.55
            : difficulty === 'pro'
              ? 0.25
              : 0.1;
      targetX += clamp(incomingSpinY / 95, -1.2, 1.2) * 0.28 * errorScale;
      targetZ += clamp(-incomingSpinX / 95, -1.0, 1.0) * 0.22 * errorScale;
      const maxWidthRatio = difficulty === 'rookie' ? 1.04 : 0.98;
      targetX = clamp(targetX, -TABLE_HALF_WIDTH * maxWidthRatio, TABLE_HALF_WIDTH * maxWidthRatio);
      targetZ = clamp(targetZ, 0.42, 1.38);
    }

    const isHighBall = ball.pos.y > 1.14 && Math.random() < profile.smashChance;
    const spinStrength = (26 + profile.spinBias * 52) * (0.75 + Math.random() * 0.45);
    let spin = { x: 0, y: 0, z: 0 };
    if (this.spinStyle === 'chopper') {
      spin = { x: -48 - Math.random() * 32, y: (Math.random() - 0.5) * 25, z: 0 };
    } else if (this.spinStyle === 'sidespin') {
      const dir = Math.random() > 0.5 ? 1 : -1;
      spin = { x: 20, y: dir * (68 + Math.random() * 36), z: 0 };
    } else if (this.spinStyle === 'fast_drive') {
      spin = { x: 28 + Math.random() * 20, y: (Math.random() - 0.5) * 18, z: 0 };
    } else if (this.spinStyle === 'loop_king') {
      spin = { x: 75 + Math.random() * 36, y: (Math.random() - 0.5) * 45, z: 0 };
    } else if (isHighBall) {
      spin = { x: 24, y: 0, z: 0 };
    } else if (Math.random() < 0.75) {
      spin = { x: spinStrength, y: (Math.random() - 0.5) * 24, z: 0 };
    } else {
      spin = { x: -spinStrength * 0.5, y: (Math.random() - 0.5) * 32, z: 0 };
    }

    let baseFlight =
      difficulty === 'rookie'
        ? 0.76
        : difficulty === 'club'
          ? 0.64
          : difficulty === 'pro'
            ? 0.54
            : 0.46;
    if (this.spinStyle === 'fast_drive') baseFlight *= 0.88;
    if (this.spinStyle === 'chopper') baseFlight *= 1.12;
    const flightTime = isHighBall ? baseFlight * 0.85 : baseFlight * (0.94 + Math.random() * 0.12);
    const clearance = difficulty === 'rookie' || difficulty === 'club' ? 0.115 : isHighBall ? 0.065 : 0.095;

    ball.vel = solveShotVelocity(
      ball.pos,
      targetX,
      targetZ,
      spin,
      flightTime,
      clearance,
      realisticSpin,
    );
    ball.spin = spin;
    ball.isFeverShot = false;
    ball.isPerfectServe = false;
    this.swingImpulseTimer = 0.14;
  }

  update(
    dt: number,
    ball: BallState,
    difficulty: AIDifficulty,
    active: boolean,
    realisticSpin = false,
  ): void {
    vec3Copy(this.paddle.prevPos, this.paddle.pos);
    vec3Copy(this.paddle.prevNormal, this.paddle.normal);
    this.serveCooldown = Math.max(0, this.serveCooldown - dt);
    this.swingImpulseTimer = Math.max(0, this.swingImpulseTimer - dt);

    const profile = AI_PROFILES[difficulty];
    const incoming = active && ball.active && ball.vel.z < -0.5 && ball.lastHitBy !== 'ai';

    if (incoming) {
      if (!this.trackingBall) {
        this.trackingBall = true;
        this.reactionTimer = profile.reactionDelaySec;
        this.lockedStrikeZ = -1.42 - Math.random() * 0.16;
        this.aimOffsetX = (Math.random() * 2 - 1) * profile.aimError;
        this.aimOffsetY = (Math.random() * 2 - 1) * profile.aimError * 0.65;
      }

      this.reactionTimer = Math.max(0, this.reactionTimer - dt);
      if (this.reactionTimer <= 0) {
        let canIntercept = true;
        if (ball.bouncesOnAI < 1) {
          const landing = predictTableLanding(ball.pos, ball.vel, ball.spin, 1.5, 1 / 120, realisticSpin);
          if (!landing || !landing.onTable || landing.z >= 0) {
            // Ball is heading long/wide out of bounds or short into net: watch safely, never volley!
            canIntercept = false;
            this.targetPos.x = clamp(ball.pos.x * 0.4, -0.5, 0.5);
            this.targetPos.y = 1.02;
            this.targetPos.z = -1.72;
          } else {
            this.lockedStrikeZ = clamp(Math.min(landing.z - 0.26, -1.42), -1.92, -1.38);
          }
        }

        if (canIntercept) {
          const intercept = predictInterceptAtZ(
            ball.pos,
            ball.vel,
            ball.spin,
            this.lockedStrikeZ,
            1.3,
            1 / 120,
            realisticSpin,
          );
          if (intercept) {
            this.targetPos.x = clamp(
              intercept.pos.x + this.aimOffsetX,
              -profile.reachX,
              profile.reachX,
            );
            this.targetPos.y = clamp(intercept.pos.y + this.aimOffsetY, 0.78, 1.48);
            this.targetPos.z =
              ball.bouncesOnAI >= 1 && intercept.time < 0.09
                ? Math.min(-1.38, this.lockedStrikeZ + 0.10)
                : this.lockedStrikeZ;
          }
        }
      }
    } else {
      this.trackingBall = false;
      // Ready stance in center of AI half
      this.targetPos.x = 0;
      this.targetPos.y = 1.02;
      this.targetPos.z = -1.52;
    }

    const dx = this.targetPos.x - this.paddle.pos.x;
    const dy = this.targetPos.y - this.paddle.pos.y;
    const dz = this.targetPos.z - this.paddle.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    const maxStep = profile.maxSpeed * dt;

    if (dist > 1e-4) {
      const step = Math.min(dist, maxStep);
      const scale = step / dist;
      this.paddle.pos.x += dx * scale;
      this.paddle.pos.y += dy * scale;
      this.paddle.pos.z += dz * scale;
    }

    const invDt = 1 / Math.max(0.004, dt);
    this.paddle.vel = {
      x: clamp((this.paddle.pos.x - this.paddle.prevPos.x) * invDt, -10, 10),
      y: clamp((this.paddle.pos.y - this.paddle.prevPos.y) * invDt, -10, 10),
      z: this.swingImpulseTimer > 0
        ? 5.8
        : incoming
          ? Math.max(2.6, (this.paddle.pos.z - this.paddle.prevPos.z) * invDt)
          : 0,
    };

    // Counter incoming spin visually on paddle pitch
    const pitchY = ball.spin.x > 40 ? 0.25 : ball.spin.x < -40 ? -0.18 : 0.08;
    this.paddle.normal = vec3Normalize({
      x: clamp(-this.paddle.pos.x * 0.2, -0.35, 0.35),
      y: pitchY,
      z: 1,
    });
    this.paddle.isForehand = this.paddle.pos.x <= 0.05;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
