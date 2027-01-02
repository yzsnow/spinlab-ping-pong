import type { AIDifficulty, AISpinStyle, BallState, PaddleState, PaddleUltimateStyle } from '../types';
import { clearBallCombatFlags, vec3Copy, vec3Normalize } from '../physics/BallPhysics';
import { PADDLE_RADIUS, TABLE_HALF_WIDTH } from '../physics/constants';
import {
  predictInterceptAtZ,
  predictTableLanding,
  solveServeVelocity,
  solveShotVelocity,
} from '../physics/TrajectoryPredictor';

interface AIProfile {
  maxSpeed: number;
  maxAccel: number;
  reactionDelaySec: number;
  aimError: number;
  baseReturnSpeed: number;
  smashChance: number;
  spinBias: number; // positive = topspin loop tendency
  reachX: number;
  postureDrainMult: number;
  postureRegen: number;
}

const AI_PROFILES: Record<AIDifficulty, AIProfile> = {
  rookie: {
    maxSpeed: 1.32,
    maxAccel: 9.5,
    reactionDelaySec: 0.34,
    aimError: 0.16,
    baseReturnSpeed: 4.2,
    smashChance: 0.02,
    spinBias: 0.15,
    reachX: 0.58,
    postureDrainMult: 1.35,
    postureRegen: 11,
  },
  club: {
    maxSpeed: 1.98,
    maxAccel: 13.0,
    reactionDelaySec: 0.22,
    aimError: 0.095,
    baseReturnSpeed: 5.3,
    smashChance: 0.12,
    spinBias: 0.45,
    reachX: 0.76,
    postureDrainMult: 1.15,
    postureRegen: 14,
  },
  pro: {
    maxSpeed: 2.72,
    maxAccel: 16.5,
    reactionDelaySec: 0.13,
    aimError: 0.055,
    baseReturnSpeed: 6.6,
    smashChance: 0.30,
    spinBias: 0.75,
    reachX: 0.90,
    postureDrainMult: 1.0,
    postureRegen: 16,
  },
  legend: {
    maxSpeed: 3.15,
    maxAccel: 19.5,
    reactionDelaySec: 0.085,
    aimError: 0.035,
    baseReturnSpeed: 8.0,
    smashChance: 0.46,
    spinBias: 1.0,
    reachX: 0.98,
    postureDrainMult: 0.88,
    postureRegen: 18,
  },
};

export interface AIShotDamageResult {
  postureDamage: number;
  brokeGuard: boolean;
  hitWeakness: boolean;
}

export class AIOpponent {
  private paddle: PaddleState;
  private targetPos = { x: 0, y: 1.02, z: -1.52 };
  private currentVel = { x: 0, y: 0, z: 0 };
  private reactionTimer = 0;
  private lockedStrikeZ = -1.50;
  private aimOffsetX = 0;
  private aimOffsetY = 0;
  private trackingBall = false;
  private swingImpulseTimer = 0;
  private serveCooldown = 0;
  private spinStyle: AISpinStyle = 'balanced';

  // Posture / Break / Weakness combat state
  private posture = 100;
  private postureBroken = false;
  private slowTimer = 0;
  private slowFactor = 0.78;
  private speedMult = 1.0;
  private extraReactionDelaySec = 0;
  private shotSpeedCapMult = 1.0;
  private lastShotX = 0;
  private consecutiveWideShots = 0;
  private incomingDropShot = false;

  setSpeedMult(mult: number): void {
    this.speedMult = Math.max(0.5, Math.min(1.5, mult));
  }

  setExtraReactionDelay(sec: number): void {
    this.extraReactionDelaySec = Math.max(0, sec);
  }

  setSpinStyle(style: AISpinStyle): void {
    this.spinStyle = style;
  }

  getSpinStyle(): AISpinStyle {
    return this.spinStyle;
  }

  getPostureState(): { posture: number; broken: boolean; slowed: boolean; spinStyle: AISpinStyle } {
    return {
      posture: Math.round(this.posture),
      broken: this.postureBroken,
      slowed: this.slowTimer > 0,
      spinStyle: this.spinStyle,
    };
  }

  resetPointPosture(): void {
    this.posture = 100;
    this.postureBroken = false;
    this.slowTimer = 0;
    this.slowFactor = 0.78;
    this.shotSpeedCapMult = 1.0;
    this.consecutiveWideShots = 0;
    this.incomingDropShot = false;
    this.lastShotX = 0;
  }

  applyFrostSlow(durationSec = 1.8, factor = 0.78): void {
    this.slowTimer = Math.max(this.slowTimer, durationSec);
    this.slowFactor = Math.min(this.slowFactor, factor);
  }

  onPlayerShot(
    ball: BallState,
    difficulty: AIDifficulty,
    opts?: {
      postureBreakMult?: number;
      isChanceKiller?: boolean;
      ultimateStyle?: PaddleUltimateStyle;
      realisticSpin?: boolean;
    },
  ): AIShotDamageResult {
    const profile = AI_PROFILES[difficulty];
    const realisticSpin = opts?.realisticSpin ?? false;
    const landing = predictTableLanding(ball.pos, ball.vel, ball.spin, 1.6, 1 / 120, realisticSpin);
    const targetX = landing ? landing.x : ball.pos.x + ball.vel.x * 0.35;
    const landingZ = landing ? landing.z : -0.95;
    const speed = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);

    const lateralTravel = Math.abs(targetX - this.paddle.pos.x);
    const switchedSides =
      Math.abs(targetX) > 0.25 &&
      Math.abs(this.lastShotX) > 0.25 &&
      Math.sign(targetX) !== Math.sign(this.lastShotX);
    if (Math.abs(targetX) > 0.32) {
      this.consecutiveWideShots = Math.min(5, this.consecutiveWideShots + 1);
    } else {
      this.consecutiveWideShots = 0;
    }
    this.lastShotX = targetX;

    this.incomingDropShot = Boolean(ball.isDropShot || landingZ > -0.72);

    let dmg = 0;
    // Footwork strain from lateral movement & cross-court switches
    if (lateralTravel > 0.26) {
      dmg += Math.min(34, (lateralTravel - 0.22) * 32);
    }
    if (switchedSides) {
      dmg += 10;
    }
    if (this.incomingDropShot) {
      dmg += 24;
      this.lockedStrikeZ = clamp(landingZ - 0.16, -1.34, -0.96);
    }
    if (ball.isTrickShot) {
      dmg += 22;
      this.reactionTimer += 0.055;
      this.aimOffsetX += (Math.random() > 0.5 ? 1 : -1) * (0.08 + profile.aimError * 0.6);
    }
    if (ball.isWrongFootTrick) {
      // Wrong-foot feint: AI lunges briefly in the WRONG direction!
      const feintDir = targetX >= 0 ? -1 : 1;
      this.currentVel.x = feintDir * 1.85;
      this.reactionTimer += 0.08;
      dmg += 14;
    }
    if (ball.rubberAiErrorBonus && ball.rubberAiErrorBonus > 0) {
      this.aimOffsetX += (Math.random() > 0.5 ? 1 : -1) * ball.rubberAiErrorBonus;
      dmg += Math.round(ball.rubberAiErrorBonus * 140);
    }
    if (ball.isPerfectTiming) {
      dmg += 15;
    }
    if (ball.isFeverShot) {
      dmg += opts?.ultimateStyle === 'dragon' ? 75 : 52;
      this.shotSpeedCapMult = 0.68;
      this.reactionTimer += 0.07;
      if (opts?.ultimateStyle === 'frost') {
        this.applyFrostSlow(2.6, 0.68);
      } else if (opts?.ultimateStyle === 'phantom') {
        this.aimOffsetX += (Math.random() > 0.5 ? 1 : -1) * 0.14;
      }
    }
    if (opts?.isChanceKiller) {
      dmg += 40;
      this.shotSpeedCapMult = 0.56;
      this.reactionTimer += 0.09;
    }

    // Rival weakness multiplier
    let hitWeakness = false;
    let weaknessMult = 1.0;
    switch (this.spinStyle) {
      case 'balanced':
        if (lateralTravel > 0.45) {
          hitWeakness = true;
          weaknessMult = 1.35;
        }
        break;
      case 'chopper':
        if (this.incomingDropShot) {
          hitWeakness = true;
          weaknessMult = 1.65;
        }
        break;
      case 'sidespin':
        if (targetX > 0.20 || speed > 8.0) {
          hitWeakness = true;
          weaknessMult = 1.5;
        }
        break;
      case 'fast_drive':
        if (this.incomingDropShot || ball.isTrickShot || Math.abs(ball.spin.y) > 45) {
          hitWeakness = true;
          weaknessMult = 1.55;
        }
        break;
      case 'loop_king':
        if (
          this.consecutiveWideShots >= 2 ||
          this.incomingDropShot ||
          ball.isPerfectTiming ||
          ball.isFeverShot
        ) {
          hitWeakness = true;
          weaknessMult = 1.45;
        }
        break;
    }

    const totalDamage = dmg * weaknessMult * profile.postureDrainMult * (opts?.postureBreakMult ?? 1.0);
    const wasBroken = this.postureBroken || this.posture <= 15;
    this.posture = clamp(this.posture - totalDamage, 0, 100);
    const brokeGuard = !wasBroken && this.posture <= 15;
    if (brokeGuard) {
      this.postureBroken = true;
    }

    return {
      postureDamage: Math.round(totalDamage),
      brokeGuard,
      hitWeakness,
    };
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
    this.currentVel = { x: 0, y: 0, z: 0 };
    this.trackingBall = false;
    this.swingImpulseTimer = 0;
    this.reactionTimer = 0;
    this.serveCooldown = 0.6;
    this.resetPointPosture();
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
    clearBallCombatFlags(ball);

    this.paddle.pos = { x: startX, y: 1.04, z: -1.36 };
    this.paddle.vel = { x: 0, y: 0, z: 4.5 };
    this.serveCooldown = 1.2;
    return true;
  }

  /**
   * Direct realistic return velocity applied when AI makes clean paddle contact,
   * using the aerodynamics-aware RK4 solver so returns NEVER slam into the net.
   * Returns true if the AI's posture broke and it popped up a Golden Chance Ball.
   */
  applySmartReturn(ball: BallState, difficulty: AIDifficulty, realisticSpin = false): boolean {
    const emitChanceBall = this.postureBroken || this.posture <= 15;
    if (emitChanceBall) {
      const targetX = (Math.random() * 2 - 1) * TABLE_HALF_WIDTH * 0.36;
      const targetZ = 0.72 + Math.random() * 0.24;
      const spin = { x: 8, y: 0, z: 0 };
      clearBallCombatFlags(ball);
      ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, spin, 0.90, 0.28, realisticSpin);
      ball.spin = spin;
      ball.isChanceBall = true;
      ball.skillColor = '#fbbf24';
      this.posture = 58;
      this.postureBroken = false;
      this.shotSpeedCapMult = 0.72;
      this.incomingDropShot = false;
      this.swingImpulseTimer = 0.14;
      return true;
    }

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
    clearBallCombatFlags(ball);
    ball.spin = spin;
    this.incomingDropShot = false;
    this.shotSpeedCapMult = 1.0;
    this.swingImpulseTimer = 0.14;
    return false;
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
    this.slowTimer = Math.max(0, this.slowTimer - dt);
    if (this.slowTimer === 0) this.slowFactor = 0.78;

    const profile = AI_PROFILES[difficulty];
    const incoming = active && ball.active && ball.vel.z < -0.5 && ball.lastHitBy !== 'ai';

    if (incoming) {
      if (!this.trackingBall) {
        this.trackingBall = true;
        this.reactionTimer = Math.max(this.reactionTimer, profile.reactionDelaySec + this.extraReactionDelaySec);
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
          } else if (ball.isDropShot || landing.z > -0.75) {
            this.incomingDropShot = true;
            this.lockedStrikeZ = clamp(landing.z - 0.18, -1.36, -0.96);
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
            const maxZ = this.incomingDropShot ? -0.94 : -1.38;
            this.targetPos.z =
              ball.bouncesOnAI >= 1 && intercept.time < 0.09
                ? Math.min(maxZ, this.lockedStrikeZ + 0.10)
                : this.lockedStrikeZ;
          }
        }
      }
    } else {
      this.trackingBall = false;
      this.incomingDropShot = false;
      this.shotSpeedCapMult = 1.0;
      if (!this.postureBroken) {
        this.posture = clamp(this.posture + profile.postureRegen * dt * 0.45, 0, 100);
      }
      // Ready stance in center of AI half
      this.targetPos.x = 0;
      this.targetPos.y = 1.02;
      this.targetPos.z = -1.52;
    }

    const dx = this.targetPos.x - this.paddle.pos.x;
    const dy = this.targetPos.y - this.paddle.pos.y;
    const dz = this.targetPos.z - this.paddle.pos.z;
    const dist = Math.hypot(dx, dy, dz);

    const effMaxSpeed =
      profile.maxSpeed *
      this.speedMult *
      this.shotSpeedCapMult *
      (this.slowTimer > 0 ? this.slowFactor : 1.0) *
      (this.postureBroken ? 0.76 : 1.0);

    if (dist > 1e-4) {
      const desiredSpeed = Math.min(effMaxSpeed, dist / Math.max(0.008, dt));
      const desiredVx = (dx / dist) * desiredSpeed;
      const desiredVy = (dy / dist) * desiredSpeed;
      const desiredVz = (dz / dist) * desiredSpeed;

      const dvx = desiredVx - this.currentVel.x;
      const dvy = desiredVy - this.currentVel.y;
      const dvz = desiredVz - this.currentVel.z;
      const dvMag = Math.hypot(dvx, dvy, dvz);
      const maxDv = profile.maxAccel * dt;
      if (dvMag > maxDv && dvMag > 1e-5) {
        const s = maxDv / dvMag;
        this.currentVel.x += dvx * s;
        this.currentVel.y += dvy * s;
        this.currentVel.z += dvz * s;
      } else {
        this.currentVel.x = desiredVx;
        this.currentVel.y = desiredVy;
        this.currentVel.z = desiredVz;
      }

      const moveDist = Math.hypot(this.currentVel.x, this.currentVel.y, this.currentVel.z) * dt;
      if (moveDist >= dist) {
        this.paddle.pos.x = this.targetPos.x;
        this.paddle.pos.y = this.targetPos.y;
        this.paddle.pos.z = this.targetPos.z;
        this.currentVel.x = 0;
        this.currentVel.y = 0;
        this.currentVel.z = 0;
      } else {
        this.paddle.pos.x += this.currentVel.x * dt;
        this.paddle.pos.y += this.currentVel.y * dt;
        this.paddle.pos.z += this.currentVel.z * dt;
      }
    } else {
      this.currentVel.x *= 0.6;
      this.currentVel.y *= 0.6;
      this.currentVel.z *= 0.6;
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
