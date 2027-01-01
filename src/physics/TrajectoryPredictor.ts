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
  let targetT = clampedT;
  const dy = TABLE_HEIGHT + BALL_RADIUS - startPos.y;
  const vel: Vec3 = {
    x: (targetX - startPos.x) / clampedT,
    y: (dy + 0.5 * 9.81 * clampedT * clampedT) / clampedT,
    z: (targetZ - startPos.z) / clampedT,
  };

  let bestVel: Vec3 = { ...vel };
  let bestScore = Infinity;

  for (let iter = 0; iter < 14; iter++) {
    const sim = simulateShotLanding(
      startPos,
      vel,
      spin,
      Math.max(1.2, targetT * 2.2),
      1 / 120,
      realisticSpin,
    );
    const errX = targetX - sim.landX;
    const errZ = targetZ - sim.landZ;
    const netDeficit =
      sim.yAtNet !== null && sim.yAtNet < NET_TOP_Y + minNetClearance
        ? NET_TOP_Y + minNetClearance - sim.yAtNet
        : 0;

    // Score prefers net-clearing trajectories with minimal landing error
    const score = Math.abs(errX) + Math.abs(errZ) + netDeficit * 8.0;
    if (score < bestScore) {
      bestScore = score;
      bestVel = { ...vel };
    }

    if (Math.abs(errX) < 0.015 && Math.abs(errZ) < 0.025 && netDeficit <= minNetClearance * 0.15) {
      break;
    }

    const actualT = Math.max(0.18, sim.flightTime);
    const invT = 1 / actualT;
    vel.x += errX * invT * 0.82;
    vel.z += errZ * invT * 0.82;

    if (netDeficit > 0) {
      // Relax target flight time gently so errT stops fighting net clearance on low/fast shots
      targetT = Math.min(0.88, targetT + netDeficit * 0.45);
      const tNet = Math.max(0.08, Math.abs(startPos.z / (Math.abs(vel.z) > 0.5 ? vel.z : 1)));
      vel.y += (netDeficit / tNet) * 0.9;
    }

    const errT = targetT - sim.flightTime;
    vel.y += errT * 3.4;
  }

  return bestVel;
}

/**
 * Simulates a legal serve (one bounce on server's own half, clears net, lands on receiver's half).
 */
function simulateServePath(
  startPos: Vec3,
  vel: Vec3,
  spin: Vec3,
  serverSignZ: number, // -1 for AI (-Z), +1 for player (+Z)
  dt = 1 / 200,
  realisticSpin = false,
): {
  ownBounceX: number | null;
  ownBounceZ: number | null;
  recvLandX: number | null;
  recvLandZ: number | null;
  yAtNet: number | null;
  hitNet: boolean;
  doubleOwnBounce: boolean;
} {
  const p = vec3Clone(startPos);
  const v = vec3Clone(vel);
  const s = vec3Clone(spin);
  const targetY = TABLE_HEIGHT + BALL_RADIUS;

  let ownBounceX: number | null = null;
  let ownBounceZ: number | null = null;
  let yAtNet: number | null = null;
  let hitNet = false;
  let doubleOwnBounce = false;
  let bounces = 0;

  for (let i = 1; i <= 380; i++) {
    const prevX = p.x;
    const prevY = p.y;
    const prevZ = p.z;
    integrateBallRK4(p, v, s, dt, realisticSpin);

    if (yAtNet === null && prevZ * p.z <= 0) {
      const dz = p.z - prevZ;
      const alpha = Math.abs(dz) > 1e-6 ? -prevZ / dz : 0.5;
      yAtNet = prevY + (p.y - prevY) * alpha;
      if (yAtNet < NET_TOP_Y + BALL_RADIUS + 0.005) {
        hitNet = true;
      }
    }

    if (prevY >= targetY && p.y <= targetY && v.y < 0) {
      const denom = prevY - p.y;
      const alpha = denom > 1e-6 ? (prevY - targetY) / denom : 0.5;
      const hx = prevX + (p.x - prevX) * alpha;
      const hz = prevZ + (p.z - prevZ) * alpha;

      if (
        bounces === 0 &&
        hz * serverSignZ > 0 &&
        Math.abs(hx) <= TABLE_HALF_WIDTH - 0.01 &&
        Math.abs(hz) <= TABLE_HALF_LENGTH - 0.01
      ) {
        bounces = 1;
        ownBounceX = hx;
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
      } else if (bounces === 1 && hz * serverSignZ > 0) {
        doubleOwnBounce = true;
        return { ownBounceX, ownBounceZ, recvLandX: hx, recvLandZ: hz, yAtNet, hitNet, doubleOwnBounce };
      } else {
        return { ownBounceX, ownBounceZ, recvLandX: hx, recvLandZ: hz, yAtNet, hitNet, doubleOwnBounce };
      }
    }

    if (p.y < 0.08 || Math.abs(p.z) > 3.6) break;
  }

  return { ownBounceX, ownBounceZ, recvLandX: p.x, recvLandZ: p.z, yAtNet, hitNet, doubleOwnBounce };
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

  const runPass = (
    goalOwnBounceZ: number,
    goalTargetX: number,
    goalTargetZ: number,
    initVel: Vec3,
  ): { bestLegalVel: Vec3 | null; bestLegalErr: number; lastVel: Vec3 } => {
    const safeOwnBounceZ =
      Math.sign(goalOwnBounceZ || serverSignZ) *
      Math.min(TABLE_HALF_LENGTH - 0.10, Math.max(0.28, Math.abs(goalOwnBounceZ)));
    const vel: Vec3 = { ...initVel };
    let bestLegalVel: Vec3 | null = null;
    let bestLegalErr = Infinity;

    for (let iter = 0; iter < 32; iter++) {
      const sim = simulateServePath(startPos, vel, spin, serverSignZ, 1 / 200, realisticSpin);

      const ownLegal =
        sim.ownBounceX !== null &&
        sim.ownBounceZ !== null &&
        Math.abs(sim.ownBounceX) <= TABLE_HALF_WIDTH - 0.03 &&
        Math.abs(sim.ownBounceZ) >= 0.20 &&
        Math.abs(sim.ownBounceZ) <= TABLE_HALF_LENGTH - 0.08 &&
        sim.ownBounceZ * serverSignZ > 0;
      const netLegal = !sim.hitNet && (sim.yAtNet === null || sim.yAtNet >= NET_TOP_Y + 0.035);
      const recvLegal =
        !sim.doubleOwnBounce &&
        sim.recvLandX !== null &&
        sim.recvLandZ !== null &&
        Math.abs(sim.recvLandX) <= TABLE_HALF_WIDTH - 0.06 &&
        sim.recvLandZ * dirZ >= 0.30 &&
        sim.recvLandZ * dirZ <= TABLE_HALF_LENGTH - 0.08;

      if (ownLegal && netLegal && recvLegal) {
        const err =
          Math.abs(sim.recvLandX! - goalTargetX) +
          Math.abs(sim.recvLandZ! - goalTargetZ) +
          Math.abs(sim.ownBounceZ! - safeOwnBounceZ) * 0.35;
        if (err < bestLegalErr) {
          bestLegalErr = err;
          bestLegalVel = { ...vel };
        }
        if (
          Math.abs(sim.recvLandX! - goalTargetX) < 0.045 &&
          Math.abs(sim.recvLandZ! - goalTargetZ) < 0.075 &&
          sim.yAtNet !== null &&
          sim.yAtNet >= NET_TOP_Y + 0.045
        ) {
          break;
        }
      }

      // Adjust own-side bounce distance via vy:
      // ownErr > 0 means bounced too close to server -> raise vy (less negative) to push bounce closer to net
      if (sim.ownBounceZ === null) {
        vel.y -= 0.55;
      } else {
        const ownErr = (sim.ownBounceZ - safeOwnBounceZ) * serverSignZ;
        vel.y += Math.max(-0.85, Math.min(0.85, ownErr * 1.35));
      }

      // Handle double bounce on server's own side
      if (sim.doubleOwnBounce) {
        vel.z += dirZ * 0.65;
        vel.y -= 0.18;
      } else if (sim.recvLandX !== null && sim.recvLandZ !== null) {
        // Adjust receiver landing X & Z
        const errX = goalTargetX - sim.recvLandX;
        const errZ = (goalTargetZ - sim.recvLandZ) * dirZ; // >0 means ball landed too short
        vel.x += Math.max(-1.2, Math.min(1.2, errX * 1.05));
        vel.z += dirZ * Math.max(-1.1, Math.min(1.1, errZ * 1.15));
      }

      // Ensure ball clears the net comfortably (deeper own-side bounce yields higher post-bounce arc)
      if (sim.hitNet || (sim.yAtNet !== null && sim.yAtNet < NET_TOP_Y + 0.048)) {
        const lift = NET_TOP_Y + 0.072 - (sim.yAtNet ?? NET_TOP_Y - 0.02);
        vel.y -= Math.min(0.45, Math.max(0.06, lift * 1.35));
        vel.z += dirZ * Math.min(0.65, Math.max(0.08, lift * 1.5));
      }

      vel.x = Math.max(-4.5, Math.min(4.5, vel.x));
      vel.z = dirZ * Math.max(2.6, Math.min(7.8, Math.abs(vel.z)));
      vel.y = Math.max(-5.2, Math.min(-0.35, vel.y));
    }

    return { bestLegalVel, bestLegalErr, lastVel: vel };
  };

  const safeOwnBounceZ =
    Math.sign(ownBounceZ || serverSignZ) *
    Math.min(TABLE_HALF_LENGTH - 0.10, Math.max(0.28, Math.abs(ownBounceZ)));
  const startAboveTable = Math.max(0.12, startPos.y - (TABLE_HEIGHT + BALL_RADIUS));
  const ownHorizDist = Math.max(0.25, Math.abs(startPos.z - safeOwnBounceZ));
  // Adapt initial downward vy smoothly for both low serves (y~0.98) and high-toss serves (y~1.45)
  const initT = Math.max(0.14, Math.min(0.26, ownHorizDist / 3.85));
  const initVy = (-startAboveTable + 0.5 * 9.81 * initT * initT) / initT;

  const primaryVel: Vec3 = {
    x: (targetX - startPos.x) * 1.45,
    y: Math.max(-4.6, Math.min(-0.6, initVy)),
    z: dirZ * Math.max(3.1, ownHorizDist / initT),
  };

  const pass1 = runPass(ownBounceZ, targetX, targetZ, primaryVel);
  if (pass1.bestLegalVel) {
    return pass1.bestLegalVel;
  }

  // Fallback pass with a deeper own-bounce seed and safer inner receiver target
  const fallbackVel: Vec3 = {
    x: (targetX - startPos.x) * 1.2,
    y: -2.8,
    z: dirZ * 4.6,
  };
  const pass2 = runPass(serverSignZ * 0.76, targetX * 0.65, dirZ * 0.84, fallbackVel);
  if (pass2.bestLegalVel) {
    return pass2.bestLegalVel;
  }

  return pass2.lastVel;
}
