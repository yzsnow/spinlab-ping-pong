import type { BallState, SpinType, Vec3 } from '../types';
import {
  AIR_DENSITY,
  BALL_AREA,
  BALL_MASS,
  BALL_RADIUS,
  DRAG_COEFF,
  GRAVITY,
  MAGNUS_COEFF,
  REALISTIC_MAGNUS_COEFF,
  REALISTIC_SPIN_DECAY,
  SPIN_DECAY,
} from './constants';

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function vec3Clone(a: Vec3): Vec3 {
  return { x: a.x, y: a.y, z: a.z };
}

export function vec3Copy(dst: Vec3, src: Vec3): void {
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z;
}

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vec3Scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vec3LenSq(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function vec3Len(a: Vec3): number {
  return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
}

export function vec3Normalize(a: Vec3, fallback: Vec3 = { x: 0, y: 1, z: 0 }): Vec3 {
  const len = vec3Len(a);
  if (len < 1e-8) return { x: fallback.x, y: fallback.y, z: fallback.z };
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}

export function vec3Lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

const DRAG_FACTOR = (0.5 * AIR_DENSITY * DRAG_COEFF * BALL_AREA) / BALL_MASS;
const MAGNUS_FACTOR = (MAGNUS_COEFF * AIR_DENSITY * BALL_AREA * BALL_RADIUS) / BALL_MASS;
const REALISTIC_MAGNUS_FACTOR =
  (REALISTIC_MAGNUS_COEFF * AIR_DENSITY * BALL_AREA * BALL_RADIUS) / BALL_MASS;

/**
 * Total aerodynamic + gravitational acceleration on a spinning table-tennis ball.
 * Right-handed coordinates (Y-up, player at +Z, shots toward -Z):
 *   - Moving toward AI (v.z < 0): topspin has spin.x < 0 (Magnus downward -Y)
 *   - Moving toward AI (v.z < 0): backspin has spin.x > 0 (Magnus upward +Y)
 *   - Moving toward AI (v.z < 0): left-curving sidespin has spin.y > 0 (Magnus -X)
 */
export function computeAcceleration(vel: Vec3, spin: Vec3, realisticSpin = false): Vec3 {
  const speed = vec3Len(vel);
  const dragScale = -DRAG_FACTOR * speed;
  const magnusFactor = realisticSpin ? REALISTIC_MAGNUS_FACTOR : MAGNUS_FACTOR;

  // cross(spin, vel)
  const mx = spin.y * vel.z - spin.z * vel.y;
  const my = spin.z * vel.x - spin.x * vel.z;
  const mz = spin.x * vel.y - spin.y * vel.x;

  return {
    x: dragScale * vel.x + magnusFactor * mx,
    y: -GRAVITY + dragScale * vel.y + magnusFactor * my,
    z: dragScale * vel.z + magnusFactor * mz,
  };
}

/**
 * 4th-order Runge-Kutta integration for ball position & velocity,
 * with exponential air damping on angular spin velocity.
 */
export function integrateBallRK4(
  pos: Vec3,
  vel: Vec3,
  spin: Vec3,
  dt: number,
  realisticSpin = false,
): void {
  const halfDt = dt * 0.5;

  const k1x = vel.x;
  const k1y = vel.y;
  const k1z = vel.z;
  const a1 = computeAcceleration(vel, spin, realisticSpin);

  const v2 = {
    x: vel.x + a1.x * halfDt,
    y: vel.y + a1.y * halfDt,
    z: vel.z + a1.z * halfDt,
  };
  const a2 = computeAcceleration(v2, spin, realisticSpin);

  const v3 = {
    x: vel.x + a2.x * halfDt,
    y: vel.y + a2.y * halfDt,
    z: vel.z + a2.z * halfDt,
  };
  const a3 = computeAcceleration(v3, spin, realisticSpin);

  const v4 = {
    x: vel.x + a3.x * dt,
    y: vel.y + a3.y * dt,
    z: vel.z + a3.z * dt,
  };
  const a4 = computeAcceleration(v4, spin, realisticSpin);

  const sixthDt = dt / 6;
  pos.x += sixthDt * (k1x + 2 * v2.x + 2 * v3.x + v4.x);
  pos.y += sixthDt * (k1y + 2 * v2.y + 2 * v3.y + v4.y);
  pos.z += sixthDt * (k1z + 2 * v2.z + 2 * v3.z + v4.z);

  vel.x += sixthDt * (a1.x + 2 * a2.x + 2 * a3.x + a4.x);
  vel.y += sixthDt * (a1.y + 2 * a2.y + 2 * a3.y + a4.y);
  vel.z += sixthDt * (a1.z + 2 * a2.z + 2 * a3.z + a4.z);

  const decay = Math.exp(-(realisticSpin ? REALISTIC_SPIN_DECAY : SPIN_DECAY) * dt);
  spin.x *= decay;
  spin.y *= decay;
  spin.z *= decay;
}

export function clearBallCombatFlags(ball: BallState): void {
  ball.isFeverShot = false;
  ball.isPerfectServe = false;
  ball.isChanceBall = false;
  ball.isDropShot = false;
  ball.isTrickShot = false;
  ball.isPerfectTiming = false;
  ball.skillColor = undefined;
  ball.bounceMod = 'none';
  ball.wobbleStrength = 0;
  ball.wobblePhase = 0;
  ball.rubberAiErrorBonus = 0;
  ball.isWrongFootTrick = false;
}

/**
 * Applies a subtle zero-mean sinusoidal lateral flutter in flight for long/short-pips
 * "knuckleball" wobbles heading toward the AI half (keeps landing center accurate).
 */
export function applyAirWobble(ball: BallState, dt: number): void {
  if (!ball.wobbleStrength || ball.wobbleStrength <= 0 || ball.vel.z >= -0.25) return;
  ball.wobblePhase = (ball.wobblePhase ?? 0) + dt * 24;
  ball.pos.x += Math.sin(ball.wobblePhase) * ball.wobbleStrength * 0.14 * dt;
}

export function createBallState(): BallState {
  return {
    pos: { x: 0, y: 1.05, z: 1.25 },
    vel: { x: 0, y: 0, z: 0 },
    spin: { x: 0, y: 0, z: 0 },
    active: false,
    resting: false,
    fadeOut: 1,
    lastHitBy: null,
    bouncesOnPlayer: 0,
    bouncesOnAI: 0,
    hitNet: false,
    isServeBall: false,
    isFeverShot: false,
    isPerfectServe: false,
    isChanceBall: false,
    isDropShot: false,
    isTrickShot: false,
    isPerfectTiming: false,
  };
}

export function classifySpin(vel: Vec3, spin: Vec3): { revPerSec: number; spinType: SpinType } {
  const spinMag = vec3Len(spin);
  const revPerSec = spinMag / (2 * Math.PI);
  if (revPerSec < 4.5) {
    return { revPerSec, spinType: 'flat' };
  }

  // Relative to flight direction Z: when moving toward AI (-Z), topspin has spin.x < 0.
  const dirZ = vel.z <= 0 ? -1 : 1;
  const topComponent = spin.x * dirZ; // positive = topspin, negative = backspin
  const sideComponent = Math.abs(spin.y);

  if (sideComponent > Math.abs(topComponent) * 1.15) {
    return { revPerSec, spinType: 'sidespin' };
  }
  return {
    revPerSec,
    spinType: topComponent >= 0 ? 'topspin' : 'backspin',
  };
}
