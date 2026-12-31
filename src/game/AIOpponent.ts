import type { AIDifficulty, AISpinStyle, BallState, PaddleState } from '../types';
import { vec3Copy, vec3Normalize } from '../physics/BallPhysics';
import { PADDLE_RADIUS, TABLE_HALF_WIDTH } from '../physics/constants';
import { predictInterceptAtZ, solveServeVelocity, solveShotVelocity } from '../physics/TrajectoryPredictor';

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
    maxSpeed: 1.45,
    reactionDelaySec: 0.30,
    aimError: 0.16,
    baseReturnSpeed: 4.8,
    smashChance: 0.02,
    spinBias: 0.15,
    reachX: 0.58,
  },
  club: {
    maxSpeed: 2.25,
    reactionDelaySec: 0.19,
    aimError: 0.09,
    baseReturnSpeed: 6.2,
    smashChance: 0.15,
    spinBias: 0.45,
    reachX: 0.78,
  },
  pro: {
    maxSpeed: 3.85,
    reactionDelaySec: 0.08,
    aimError: 0.045,
    baseReturnSpeed: 8.2,
    smashChance: 0.40,
    spinBias: 0.75,
    reachX: 1.05,
  },
  legend: {
    maxSpeed: 5.2,
    reactionDelaySec: 0.03,
    aimError: 0.018,
    baseReturnSpeed: 10.6,
    smashChance: 0.65,
    spinBias: 1.0,
    reachX: 1.22,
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
   * with a clean bounce on the AI half first.
   */
  performServe(ball: BallState, difficulty: AIDifficulty): boolean {
    if (this.serveCooldown > 0) return false;
    const profile = AI_PROFILES[difficulty];
    const startX = (Math.random() - 0.5) * 0.48;
    const targetX = (Math.random() - 0.5) * TABLE_HALF_WIDTH * 1.1;
    const targetZ = 0.62 + Math.random() * 0.34; // Always lands safely in-bounds on player side

    // Choose spin FIRST, then solve exact serve velocity under real aerodynamics
    const spinChoice = Math.random();
    let spin = { x: 0, y: 0, z: 0 };
    if (spinChoice < 0.45) {
      // Backspin serve (moving toward +Z -> backspin has spin.x < 0)
      spin = { x: -55 - profile.spinBias * 45, y: (Math.random() - 0.5) * 35, z: 0 };
    } else if (spinChoice < 0.8) {
      // Topspin serve
      spin = { x: 50 + profile.spinBias * 50, y: (Math.random() - 0.5) * 40, z: 0 };
    } else {
      // Sidespin serve
      spin = { x: 10, y: (Math.random() > 0.5 ? 1 : -1) * (75 + profile.spinBias * 45), z: 0 };
    }

    const startPos = { x: startX, y: 1.04, z: -1.28 };
    const ownBounceZ = -0.62;
    ball.pos = { ...startPos };
    ball.vel = solveServeVelocity(startPos, ownBounceZ, targetX, targetZ, spin);
    ball.spin = spin;
    ball.active = true;
    ball.lastHitBy = 'ai';
    ball.bouncesOnAI = 0;
    ball.bouncesOnPlayer = 0;
    ball.hitNet = false;
    ball.isServeBall = true;

    this.paddle.pos = { x: startX, y: 1.04, z: -1.36 };
    this.paddle.vel = { x: 0, y: 0, z: 4.5 };
    this.serveCooldown = 1.2;
    return true;
  }

  /**
   * Direct realistic return velocity applied when AI makes clean paddle contact,
   * using the aerodynamics-aware RK4 solver so returns NEVER slam into the net.
   */
  applySmartReturn(ball: BallState, difficulty: AIDifficulty): void {
    const profile = AI_PROFILES[difficulty];
    const spread = difficulty === 'rookie' ? 0.28 : difficulty === 'club' ? 0.46 : difficulty === 'pro' ? 0.64 : 0.74;
    const targetX = (Math.random() * 2 - 1) * TABLE_HALF_WIDTH * spread;
    const targetZ = 0.56 + Math.random() * 0.44; // Safe in-bounds landing zone on player half

    const isHighBall = ball.pos.y > 1.14 && Math.random() < profile.smashChance;
    const spinStrength = (42 + profile.spinBias * 95) * (0.75 + Math.random() * 0.45);
    let spin = { x: 0, y: 0, z: 0 };
    if (this.spinStyle === 'chopper') {
      // Heavy floating backspin slice specialist!
      spin = { x: -85 - Math.random() * 65, y: (Math.random() - 0.5) * 40, z: 0 };
    } else if (this.spinStyle === 'sidespin') {
      // Wide lateral curving sidespin magician!
      const dir = Math.random() > 0.5 ? 1 : -1;
      spin = { x: 35, y: dir * (115 + Math.random() * 60), z: 0 };
    } else if (this.spinStyle === 'fast_drive') {
      spin = { x: 45 + Math.random() * 30, y: (Math.random() - 0.5) * 25, z: 0 };
    } else if (this.spinStyle === 'loop_king') {
      spin = { x: 135 + Math.random() * 65, y: (Math.random() - 0.5) * 75, z: 0 };
    } else if (isHighBall) {
      spin = { x: 35, y: 0, z: 0 };
    } else if (Math.random() < 0.75) {
      // Toward player (+Z): topspin has spin.x > 0
      spin = { x: spinStrength, y: (Math.random() - 0.5) * 35, z: 0 };
    } else {
      spin = { x: -spinStrength * 0.6, y: (Math.random() - 0.5) * 50, z: 0 };
    }

    let baseFlight =
      difficulty === 'rookie'
        ? 0.78
        : difficulty === 'club'
          ? 0.66
          : difficulty === 'pro'
            ? 0.52
            : 0.43;
    if (this.spinStyle === 'fast_drive') baseFlight *= 0.86;
    if (this.spinStyle === 'chopper') baseFlight *= 1.12;
    const flightTime = isHighBall ? baseFlight * 0.82 : baseFlight * (0.94 + Math.random() * 0.12);
    const clearance = difficulty === 'rookie' || difficulty === 'club' ? 0.105 : isHighBall ? 0.055 : 0.085;

    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, spin, flightTime, clearance);
    ball.spin = spin;
    ball.isFeverShot = false;
    this.swingImpulseTimer = 0.14;
  }

  update(dt: number, ball: BallState, difficulty: AIDifficulty, active: boolean): void {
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
        const intercept = predictInterceptAtZ(ball.pos, ball.vel, ball.spin, this.lockedStrikeZ, 1.3);
        if (intercept) {
          this.targetPos.x = clamp(
            intercept.pos.x + this.aimOffsetX,
            -profile.reachX,
            profile.reachX,
          );
          this.targetPos.y = clamp(intercept.pos.y + this.aimOffsetY, 0.78, 1.48);
          this.targetPos.z = intercept.time < 0.09 ? this.lockedStrikeZ + 0.12 : this.lockedStrikeZ;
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
