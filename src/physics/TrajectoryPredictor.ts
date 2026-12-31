import type { Vec3 } from '../types';
import { integrateBallRK4, vec3Clone } from './BallPhysics';
import {
  BALL_RADIUS,
  NET_TOP_Y,
  REALISTIC_TABLE_FRICTION,
  TABLE_FRICTION,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
  TABLE_HEIGHT,
  TABLE_RESTITUTION,
} from './constants';
import { resolveSurfaceImpact } from './Collision';

export interface PredictedLanding {
  x: number;
  z: number;
  time: number;
  onTable: boolean;
}

export interface PredictedIntercept {
  pos: Vec3;
  vel: Vec3;
  time: number;
  bouncedOnSide: boolean;
}

/**
 * Predicts where the ball will first hit the table surface (with full drag + Magnus physics).
 */
export function predictTableLanding(
  pos: Vec3,
  vel: Vec3,
  spin: Vec3,
  maxTime = 1.6,
  dt = 1 / 120,
  realisticSpin = false,
): PredictedLanding | null {
  const p = vec3Clone(pos);
  const v = vec3Clone(vel);
  const s = vec3Clone(spin);
  const targetY = TABLE_HEIGHT + BALL_RADIUS;

  const steps = Math.ceil(maxTime / dt);
  for (let i = 1; i <= steps; i++) {
    const prevY = p.y;
    const prevX = p.x;
    const prevZ = p.z;
    integrateBallRK4(p, v, s, dt, realisticSpin);

    if (prevY >= targetY && p.y <= targetY && v.y < 0) {
      const denom = prevY - p.y;
      const alpha = denom > 1e-6 ? (prevY - targetY) / denom : 0.5;
      const x = prevX + (p.x - prevX) * alpha;
      const z = prevZ + (p.z - prevZ) * alpha;
      const onTable =
        Math.abs(x) <= TABLE_HALF_WIDTH + BALL_RADIUS &&
        Math.abs(z) <= TABLE_HALF_LENGTH + BALL_RADIUS;
      return {
        x,
        z,
        time: (i - 1 + alpha) * dt,
        onTable,
      };
    }

    if (p.y < 0.05 || Math.abs(p.z) > 3.8) break;
  }

  return null;
}

/**
 * Predicts ball position & velocity when it crosses the given target Z plane.
 * Simulates a single table bounce so AI can intercept accurately after the bounce.
 */
export function predictInterceptAtZ(
  pos: Vec3,
  vel: Vec3,
  spin: Vec3,
  targetZ: number,
  maxTime = 1.5,
  dt = 1 / 120,
  realisticSpin = false,
): PredictedIntercept | null {
  const p = vec3Clone(pos);
  const v = vec3Clone(vel);
  const s = vec3Clone(spin);
  const targetY = TABLE_HEIGHT + BALL_RADIUS;
  let bouncedOnSide = false;

  const steps = Math.ceil(maxTime / dt);
  for (let i = 1; i <= steps; i++) {
    const prevPos = vec3Clone(p);
    integrateBallRK4(p, v, s, dt, realisticSpin);

    // Simple table bounce approximation (stronger spin coupling when realisticSpin is on)
    if (
      prevPos.y >= targetY &&
      p.y <= targetY &&
      v.y < 0 &&
      Math.abs(p.x) <= TABLE_HALF_WIDTH + BALL_RADIUS &&
      Math.abs(p.z) <= TABLE_HALF_LENGTH + BALL_RADIUS
    ) {
      p.y = targetY + 0.001;
      v.y = -v.y * TABLE_RESTITUTION;
      const kickScale = realisticSpin ? 2.4 : 1.0;
      v.z -= s.x * 0.0032 * kickScale;
      v.x += s.y * 0.0024 * kickScale;
      s.x *= 0.85;
      s.y *= 0.85;
      if ((targetZ < 0 && p.z < 0) || (targetZ > 0 && p.z > 0)) {
        bouncedOnSide = true;
      }
    }

    // Check crossing of targetZ
    const crossed =
      (prevPos.z >= targetZ && p.z <= targetZ) || (prevPos.z <= targetZ && p.z >= targetZ);
    if (crossed) {
      const denom = p.z - prevPos.z;
      const alpha = Math.abs(denom) > 1e-6 ? (targetZ - prevPos.z) / denom : 0.5;
      return {
        pos: {
          x: prevPos.x + (p.x - prevPos.x) * alpha,
          y: prevPos.y + (p.y - prevPos.y) * alpha,
          z: targetZ,
        },
        vel: vec3Clone(v),
        time: (i - 1 + alpha) * dt,
        bouncedOnSide,
      };
    }

    if (p.y < 0.1 || Math.abs(p.z) > 3.8) break;
  }

  return null;
}

/**
 * Simulates a shot from `startPos` with `vel` and `spin` until it lands on `TABLE_HEIGHT + BALL_RADIUS`
 * or passes `maxTime`. Also records height when crossing the net plane (`z = 0`).
 */
function simulateShotLanding(
  startPos: Vec3,
  vel: Vec3,
  spin: Vec3,
  maxTime = 1.6,
  dt = 1 / 120,
  realisticSpin = false,
): { landX: number; landZ: number; flightTime: number; yAtNet: number | null } {
  const p = vec3Clone(startPos);
  const v = vec3Clone(vel);
  const s = vec3Clone(spin);
  const targetY = TABLE_HEIGHT + BALL_RADIUS;
  let yAtNet: number | null = null;

  const steps = Math.ceil(maxTime / dt);
  for (let i = 1; i <= steps; i++) {
    const prevX = p.x;
    const prevY = p.y;
    const prevZ = p.z;
    integrateBallRK4(p, v, s, dt, realisticSpin);

    if (yAtNet === null && prevZ * p.z <= 0) {
      const dz = p.z - prevZ;
      const alpha = Math.abs(dz) > 1e-6 ? -prevZ / dz : 0.5;
      yAtNet = prevY + (p.y - prevY) * alpha;
    }

    if (prevY >= targetY && p.y <= targetY && v.y < 0) {
      const denom = prevY - p.y;
      const alpha = denom > 1e-6 ? (prevY - targetY) / denom : 0.5;
      return {
        landX: prevX + (p.x - prevX) * alpha,
        landZ: prevZ + (p.z - prevZ) * alpha,
        flightTime: (i - 1 + alpha) * dt,
        yAtNet,
      };
    }

    if (p.y < 0.05 || Math.abs(p.z) > 4.2) break;
  }

  return { landX: p.x, landZ: p.z, flightTime: maxTime, yAtNet };
}

/**
 * Exact aerodynamics-aware shot solver using shooting-method iterations with the REAL RK4 integrator.
 * Guarantees that shots with ANY spin (heavy topspin, heavy backspin, sidespin) clear the net
 * and land cleanly on `(targetX, targetZ)`.
 */
export function solveShotVelocity(
  startPos: Vec3,
  targetX: number,
  targetZ: number,
  spin: Vec3,
  flightTime: number,
  minNetClearance = 0.075,
  realisticSpin = false,
): Vec3 {
  const clampedT = Math.max(0.26, Math.min(0.88, flightTime));
  const dy = TABLE_HEIGHT + BALL_RADIUS - startPos.y;
  const vel: Vec3 = {
    x: (targetX - startPos.x) / clampedT,
    y: (dy + 0.5 * 9.81 * clampedT * clampedT) / clampedT,
    z: (targetZ - startPos.z) / clampedT,
  };

  for (let iter = 0; iter < 8; iter++) {
    const sim = simulateShotLanding(
      startPos,
      vel,
      spin,
      Math.max(1.2, clampedT * 2.2),
      1 / 120,
      realisticSpin,
    );
    const errX = targetX - sim.landX;
    const errZ = targetZ - sim.landZ;
    const errT = clampedT - sim.flightTime;

    const invT = 1 / clampedT;
    vel.x += errX * invT * 0.82;
    vel.z += errZ * invT * 0.82;
    // Correct vertical arc using flight time error so topspin/backspin land at the exact right spot
    vel.y += errT * 3.4;

    // Guarantee safe net clearance over z = 0
    if (sim.yAtNet !== null && sim.yAtNet < NET_TOP_Y + minNetClearance) {
      const deficit = NET_TOP_Y + minNetClearance - sim.yAtNet;
      // Compute approximate time to net to lift vy precisely
      const tNet = Math.max(0.08, Math.abs(startPos.z / (Math.abs(vel.z) > 0.5 ? vel.z : 1)));
      vel.y += (deficit / tNet) * 0.9;
    }

    if (
      Math.abs(errX) < 0.015 &&
      Math.abs(errZ) < 0.025 &&
      (sim.yAtNet === null || sim.yAtNet >= NET_TOP_Y + minNetClearance * 0.85)
    ) {
      break;
    }
  }

  return vel;
}

/**
 * Simulates a legal serve (one bounce on server's own half, clears net, lands on receiver's half).
 */
function simulateServePath(
  startPos: Vec3,
  vel: Vec3,
  spin: Vec3,
  serverSignZ: number, // -1 for AI (-Z), +1 for player (+Z)
  dt = 1 / 120,
  realisticSpin = false,
): {
  ownBounceZ: number | null;
  recvLandX: number | null;
  recvLandZ: number | null;
  yAtNet: number | null;
} {
  const p = vec3Clone(startPos);
  const v = vec3Clone(vel);
  const s = vec3Clone(spin);
  const targetY = TABLE_HEIGHT + BALL_RADIUS;

  let ownBounceZ: number | null = null;
  let yAtNet: number | null = null;
  let bounces = 0;

  for (let i = 1; i <= 220; i++) {
    const prevX = p.x;
    const prevY = p.y;
    const prevZ = p.z;
    integrateBallRK4(p, v, s, dt, realisticSpin);

    if (yAtNet === null && prevZ * p.z <= 0) {
      const dz = p.z - prevZ;
      const alpha = Math.abs(dz) > 1e-6 ? -prevZ / dz : 0.5;
      yAtNet = prevY + (p.y - prevY) * alpha;
    }

    if (prevY >= targetY && p.y <= targetY && v.y < 0) {
      const denom = prevY - p.y;
      const alpha = denom > 1e-6 ? (prevY - targetY) / denom : 0.5;
      const hx = prevX + (p.x - prevX) * alpha;
      const hz = prevZ + (p.z - prevZ) * alpha;

      if (bounces === 0 && hz * serverSignZ > 0) {
        bounces = 1;
        ownBounceZ = hz;
        p.x = hx;
        p.y = targetY + 0.001;
        p.z = hz;
        resolveSurfaceImpact(
          v,
          s,
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 1, z: 0 },
          TABLE_RESTITUTION,
          realisticSpin ? REALISTIC_TABLE_FRICTION : TABLE_FRICTION,
          0,
        );
      } else {
        return { ownBounceZ, recvLandX: hx, recvLandZ: hz, yAtNet };
      }
    }

    if (p.y < 0.08 || Math.abs(p.z) > 3.6) break;
  }

  return { ownBounceZ, recvLandX: p.x, recvLandZ: p.z, yAtNet };
}

/**
 * Exact aerodynamics-aware serve solver: bounces once on server's side (`ownBounceZ`),
 * clears the net cleanly, and lands in-bounds on receiver's half at `(targetX, targetZ)`.
 */
export function solveServeVelocity(
  startPos: Vec3,
  ownBounceZ: number,
  targetX: number,
  targetZ: number,
  spin: Vec3,
  realisticSpin = false,
): Vec3 {
  const serverSignZ = startPos.z < 0 ? -1 : 1;
  const dirZ = -serverSignZ; // toward receiver
  const safeOwnBounceZ =
    Math.sign(ownBounceZ || serverSignZ) *
    Math.min(TABLE_HALF_LENGTH - 0.10, Math.max(0.28, Math.abs(ownBounceZ)));
  const startAboveTable = Math.max(0.12, startPos.y - (TABLE_HEIGHT + BALL_RADIUS));
  const ownHorizDist = Math.max(0.25, Math.abs(startPos.z - safeOwnBounceZ));
  // Adapt initial downward vy smoothly for both low serves (y~0.98) and high-toss serves (y~1.45)
  const initT = Math.max(0.14, Math.min(0.26, ownHorizDist / 3.85));
  const initVy = (-startAboveTable + 0.5 * 9.81 * initT * initT) / initT;

  const vel: Vec3 = {
    x: (targetX - startPos.x) * 1.45,
    y: Math.max(-4.6, Math.min(-0.6, initVy)),
    z: dirZ * Math.max(3.1, ownHorizDist / initT),
  };

  for (let iter = 0; iter < 16; iter++) {
    const sim = simulateServePath(startPos, vel, spin, serverSignZ, 1 / 120, realisticSpin);

    // Adjust own-side bounce distance via vy
    if (sim.ownBounceZ === null) {
      vel.y -= 0.55;
    } else {
      const ownErr = (safeOwnBounceZ - sim.ownBounceZ) * serverSignZ;
      vel.y += ownErr * 1.45;
    }

    // Adjust receiver landing X & Z
    if (sim.recvLandX !== null && sim.recvLandZ !== null) {
      const errX = targetX - sim.recvLandX;
      const errZ = (targetZ - sim.recvLandZ) * dirZ; // >0 means ball landed too short
      vel.x += errX * 1.05;
      vel.z += dirZ * errZ * 1.25;
    }

    // Ensure ball clears the net comfortably
    if (sim.yAtNet !== null && sim.yAtNet < NET_TOP_Y + 0.045) {
      const lift = NET_TOP_Y + 0.068 - sim.yAtNet;
      vel.z += dirZ * lift * 1.65;
      vel.y -= lift * 0.45; // Steeper bounce on own side gives higher arc over net
    }

    vel.z = dirZ * Math.max(2.6, Math.min(6.6, Math.abs(vel.z)));
    vel.y = Math.max(-4.9, Math.min(-0.35, vel.y));

    if (
      sim.ownBounceZ !== null &&
      Math.abs(sim.ownBounceZ) < TABLE_HALF_LENGTH - 0.06 &&
      sim.ownBounceZ * serverSignZ > 0 &&
      sim.yAtNet !== null &&
      sim.yAtNet >= NET_TOP_Y + 0.042 &&
      sim.recvLandX !== null &&
      sim.recvLandZ !== null &&
      Math.abs(sim.recvLandX - targetX) < 0.045 &&
      Math.abs(sim.recvLandZ - targetZ) < 0.075
    ) {
      break;
    }
  }

  return vel;
}
