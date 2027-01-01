import type {
  ArcadeTarget,
  AssistLevel,
  BallState,
  CollisionEvent,
  PaddleState,
  Vec3,
} from '../types';
import {
  vec3Clone,
  vec3Cross,
  vec3Dot,
  vec3Len,
  vec3Lerp,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
} from './BallPhysics';
import {
  ARENA_MAX_X,
  ARENA_MAX_Z,
  BALL_INERTIA,
  BALL_MASS,
  BALL_RADIUS,
  NET_CORD_BAND,
  NET_HALF_WIDTH,
  NET_TOP_Y,
  PADDLE_FRICTION,
  PADDLE_RESTITUTION,
  PADDLE_TANGENTIAL_RESTITUTION,
  REALISTIC_TABLE_FRICTION,
  TABLE_EDGE_BEVEL,
  TABLE_FRICTION,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
  TABLE_HEIGHT,
  TABLE_RESTITUTION,
} from './constants';
import { solveShotVelocity } from './TrajectoryPredictor';

export interface SurfaceImpactResult {
  collided: boolean;
  normalSpeed: number;
  tangentialSpeed: number;
}

/**
 * Exact rigid hollow-sphere impulse solver with Coulomb friction + tangential elasticity.
 * Mutates `vel` and `spin` in-place when `v_rel · normal < 0`.
 */
export function resolveSurfaceImpact(
  vel: Vec3,
  spin: Vec3,
  surfaceVel: Vec3,
  normal: Vec3,
  eNormal: number,
  mu: number,
  eTangential: number,
): SurfaceImpactResult {
  // Vector from ball center to contact point
  const rc = {
    x: -BALL_RADIUS * normal.x,
    y: -BALL_RADIUS * normal.y,
    z: -BALL_RADIUS * normal.z,
  };

  // Relative velocity of contact point on ball surface w.r.t. colliding surface
  const rotVel = vec3Cross(spin, rc);
  const vRel = {
    x: vel.x + rotVel.x - surfaceVel.x,
    y: vel.y + rotVel.y - surfaceVel.y,
    z: vel.z + rotVel.z - surfaceVel.z,
  };

  const vn = vec3Dot(vRel, normal);
  if (vn >= 0) {
    return { collided: false, normalSpeed: 0, tangentialSpeed: 0 };
  }

  const jn = -(1 + eNormal) * BALL_MASS * vn;

  const vt = {
    x: vRel.x - vn * normal.x,
    y: vRel.y - vn * normal.y,
    z: vRel.z - vn * normal.z,
  };
  const vtMag = vec3Len(vt);

  // Effective tangential mass of a hollow thin-walled sphere: (1/m + R^2/I)^-1 = (2/5) m
  const mEffT = 0.4 * BALL_MASS;
  let jx = jn * normal.x;
  let jy = jn * normal.y;
  let jz = jn * normal.z;

  if (vtMag > 1e-6) {
    const jtIdeal = (1 + eTangential) * mEffT * vtMag;
    const jtMax = mu * jn;
    const jt = Math.min(jtIdeal, jtMax);
    const invVt = jt / vtMag;
    jx -= vt.x * invVt;
    jy -= vt.y * invVt;
    jz -= vt.z * invVt;
  }

  const invM = 1 / BALL_MASS;
  vel.x += jx * invM;
  vel.y += jy * invM;
  vel.z += jz * invM;

  // Torque impulse: rc x J / I
  const dSpin = vec3Cross(rc, { x: jx, y: jy, z: jz });
  const invI = 1 / BALL_INERTIA;
  spin.x += dSpin.x * invI;
  spin.y += dSpin.y * invI;
  spin.z += dSpin.z * invI;

  return {
    collided: true,
    normalSpeed: -vn,
    tangentialSpeed: vtMag,
  };
}

function getPlayerDepthMargin(assistLevel: AssistLevel): number {
  if (assistLevel === 'casual') return 0.175;
  return 0.13;
}

/**
 * Fun-first arcade steering:
 * Eliminates frustrating friction/angle traps while keeping crisp directional aiming,
 * swing-speed power scaling, and playful visual curve!
 */
function applyPlayerAssist(
  ball: BallState,
  paddleVel: Vec3,
  assistLevel: AssistLevel,
  targets?: ArcadeTarget[],
  isFeverSmash = false,
  realisticSpin = false,
  incomingSpin?: Vec3,
  isFarSideP2 = false,
): void {
  const dirToOpponent = isFarSideP2 ? 1 : -1; // near P1 shoots to -Z; far P2 shoots to +Z
  const blend = 1.0;

  // Compute player-generated spin from paddle brush
  const brushSpinX = Math.max(-110, Math.min(100, paddleVel.y * 14 * dirToOpponent));
  const brushSpinY = Math.max(-120, Math.min(120, -paddleVel.x * 16 * dirToOpponent));
  if (realisticSpin && incomingSpin) {
    // Carry through 25% of incoming spin reversal/continuity
    ball.spin.x = Math.max(-135, Math.min(135, brushSpinX + incomingSpin.x * 0.25));
    ball.spin.y = Math.max(-135, Math.min(135, brushSpinY + incomingSpin.y * 0.25));
    // Realistic sidespin also imparts roll axis (spin.z) so balls visibly kick sideways off the table!
    ball.spin.z = Math.max(-65, Math.min(65, ball.spin.y * 0.38));
  } else {
    ball.spin.x = Math.max(-95, Math.min(85, brushSpinX));
    ball.spin.y = Math.max(-105, Math.min(105, brushSpinY));
    ball.spin.z = 0;
  }

  const swingPower = Math.hypot(
    paddleVel.x,
    paddleVel.y,
    dirToOpponent < 0 ? Math.min(0, paddleVel.z) : Math.max(0, paddleVel.z),
  );
  const aimOffset = Math.max(-0.52, Math.min(0.52, paddleVel.x * 0.11));
  const naturalX = ball.pos.x * 0.45 + aimOffset;
  const clampedTargetX = Math.max(-TABLE_HALF_WIDTH * 0.78, Math.min(TABLE_HALF_WIDTH * 0.78, naturalX));

  // Arcade target magnetism: gently guide shots aimed near a glowing target right through its center!
  if (!isFarSideP2 && targets && targets.length > 0) {
    let bestTarget: ArcadeTarget | null = null;
    let bestDist = isFeverSmash ? 0.58 : 0.42;
    for (const t of targets) {
      if (!t.alive) continue;
      const dist = Math.abs(t.pos.x - clampedTargetX);
      if (dist < bestDist) {
        bestDist = dist;
        bestTarget = t;
      }
    }

    if (bestTarget) {
      const dx = bestTarget.pos.x - ball.pos.x;
      const dz = bestTarget.pos.z - ball.pos.z;
      const flightTime = Math.max(
        0.22,
        Math.min(0.52, Math.hypot(dx, dz) / (isFeverSmash ? 9.0 : 6.6)),
      );
      const vx = dx / flightTime;
      const vz = dz / flightTime;
      const dy = bestTarget.pos.y - ball.pos.y;
      const vy = (dy + 0.5 * 9.81 * flightTime * flightTime) / flightTime + 0.08;
      ball.vel = {
        x: vx * 1.04,
        y: vy,
        z: vz * 1.06,
      };
      return;
    }
  }

  if (isFeverSmash) {
    const cornerX =
      Math.abs(clampedTargetX) > 0.14
        ? Math.sign(clampedTargetX) * TABLE_HALF_WIDTH * 0.74
        : (paddleVel.x >= 0 ? 1 : -1) * TABLE_HALF_WIDTH * 0.68;
    const feverZ = 1.06 * dirToOpponent;
    ball.spin.x = 125 * dirToOpponent;
    const horizDist = Math.hypot(cornerX - ball.pos.x, feverZ - ball.pos.z);
    const flightTime = Math.max(0.32, Math.min(0.45, horizDist / 8.2));
    ball.vel = solveShotVelocity(
      ball.pos,
      cornerX,
      feverZ,
      ball.spin,
      flightTime,
      0.068,
      realisticSpin,
    );
    return;
  }

  // Relaxed, readable rally tempo with crisp speed & deeper placement on hard swings
  const powerRatio = Math.max(0, Math.min(1, (swingPower - 3.2) / 10.5));
  const targetSpeed = 5.2 + powerRatio * 4.0;

  let targetDepth = Math.max(0.52, Math.min(TABLE_HALF_LENGTH - 0.22, 0.66 + powerRatio * 0.44));
  let netClearance = 0.105;
  let finalTargetX = clampedTargetX;
  let targetZ = targetDepth * dirToOpponent;

  let spinVyOffset = 0;
  let solveSpin = ball.spin;
  if (realisticSpin && incomingSpin) {
    const spinPenaltyScale = assistLevel === 'casual' ? 0.34 : 0.54;
    const incomingTop = incomingSpin.x * -dirToOpponent; // >0 = topspin coming at hitter
    if (incomingTop < -20) {
      const backAmt = Math.min(1, (Math.abs(incomingTop) - 15) / 100);
      const liftCounter = Math.max(0, Math.min(1, (paddleVel.y - 0.25) / 3.2));
      const netEat = backAmt * (1 - liftCounter) * spinPenaltyScale;
      spinVyOffset -= netEat * 0.26;
      targetDepth = Math.max(0.36, targetDepth - netEat * 0.14);
      netClearance = Math.max(0.036, netClearance - netEat * 0.04);
    } else if (incomingTop > 20) {
      const topAmt = Math.min(1, (incomingTop - 15) / 100);
      const pressCounter = Math.max(0, Math.min(1, (1.5 - paddleVel.y) / 3.0));
      const netEat = topAmt * (1 - pressCounter) * spinPenaltyScale;
      netClearance += netEat * 0.06;
      spinVyOffset += netEat * 0.05;
      targetDepth = Math.min(
        TABLE_HALF_LENGTH - (assistLevel === 'casual' ? 0.14 : 0.07),
        targetDepth + netEat * 0.14,
      );
    }
    targetZ = targetDepth * dirToOpponent;

    if (Math.abs(incomingSpin.y) > 20) {
      const sideAmt = Math.max(-1.0, Math.min(1.0, incomingSpin.y / 105));
      const counter = Math.max(-1, Math.min(1, paddleVel.x / 3.4));
      const residual = sideAmt + counter * 0.75;
      const maxOutRatio = assistLevel === 'casual' ? 0.88 : 0.94;
      finalTargetX = Math.max(
        -TABLE_HALF_WIDTH * maxOutRatio,
        Math.min(TABLE_HALF_WIDTH * maxOutRatio, finalTargetX + residual * 0.18 * spinPenaltyScale),
      );
    }

    solveSpin = ball.spin;
  }

  const horizDist = Math.hypot(finalTargetX - ball.pos.x, targetZ - ball.pos.z);
  const flightTime = Math.max(0.32, Math.min(0.64, horizDist / targetSpeed));
  const idealVel = solveShotVelocity(
    ball.pos,
    finalTargetX,
    targetZ,
    solveSpin,
    flightTime,
    netClearance,
    realisticSpin,
  );
  idealVel.y += spinVyOffset;

  ball.vel.x = ball.vel.x * (1 - blend) + idealVel.x * blend;
  ball.vel.y = ball.vel.y * (1 - blend) + idealVel.y * blend;
  ball.vel.z = ball.vel.z * (1 - blend) + idealVel.z * blend;
}

export interface CollisionStepContext {
  ball: BallState;
  prevBallPos: Vec3;
  paddles: PaddleState[];
  paddleCooldowns: Record<'player' | 'ai', number>;
  netCooldown: number;
  assistLevel: AssistLevel;
  targets?: ArcadeTarget[];
  feverReady?: boolean;
  isP2Human?: boolean;
  p2FeverReady?: boolean;
  ignorePlayerPaddle?: boolean;
  ignoreAIPaddle?: boolean;
  realisticSpin?: boolean;
  isDeadBall?: boolean;
  subDt: number;
}

export interface CollisionStepResult {
  events: CollisionEvent[];
  netCooldown: number;
}

/**
 * Swept-CCD checks for moving paddles, table surface/edge bevel, net/net-cord,
 * arcade targets, and floor/arena out-of-bounds.
 */
export function stepCollisions(ctx: CollisionStepContext): CollisionStepResult {
  const { ball, prevBallPos, paddles, paddleCooldowns, assistLevel, targets, subDt } = ctx;
  let netCooldown = Math.max(0, ctx.netCooldown - subDt);
  paddleCooldowns.player = Math.max(0, paddleCooldowns.player - subDt);
  paddleCooldowns.ai = Math.max(0, paddleCooldowns.ai - subDt);

  const events: CollisionEvent[] = [];

  // 1. Moving Oriented Paddle Disks (Swept-CCD)
  for (const paddle of paddles) {
    if (paddle.owner === 'player' && ctx.ignorePlayerPaddle) continue;
    if (paddle.owner === 'ai' && ctx.ignoreAIPaddle) continue;
    if (paddleCooldowns[paddle.owner] > 0) continue;

    const isHumanPaddle = paddle.owner === 'player' || Boolean(ctx.isP2Human);
    const depthMargin = isHumanPaddle ? getPlayerDepthMargin(assistLevel) : 0.008;
    const hitDist = BALL_RADIUS + depthMargin;

    const n0 = vec3Normalize(paddle.prevNormal, { x: 0, y: 0, z: paddle.owner === 'player' ? -1 : 1 });
    const n1 = vec3Normalize(paddle.normal, n0);

    const d0 = vec3Dot(vec3Sub(prevBallPos, paddle.prevPos), n0);
    const d1 = vec3Dot(vec3Sub(ball.pos, paddle.pos), n1);

    const alreadyInside = Math.abs(d0) <= hitDist || Math.abs(d1) <= hitDist;
    const crossedPlane = d0 * d1 <= 0;

    if (!alreadyInside && !crossedPlane) continue;

    // Interpolate hit moment t in [0, 1]
    let tHit = 0.5;
    if (crossedPlane && Math.abs(d0 - d1) > 1e-6) {
      tHit = Math.max(0, Math.min(1, d0 / (d0 - d1)));
    } else if (Math.abs(d0) < Math.abs(d1)) {
      tHit = 0;
    } else {
      tHit = 1;
    }

    const ballAtHit = vec3Lerp(prevBallPos, ball.pos, tHit);
    const padAtHit = vec3Lerp(paddle.prevPos, paddle.pos, tHit);
    const normalAtHit = vec3Normalize(vec3Lerp(n0, n1, tHit), n1);

    const rel = vec3Sub(ballAtHit, padAtHit);
    const planeDist = vec3Dot(rel, normalAtHit);
    const radialVec = vec3Sub(rel, vec3Scale(normalAtHit, planeDist));
    const radialDist = vec3Len(radialVec);

    const effectiveRadius =
      paddle.radius +
      BALL_RADIUS *
        (isHumanPaddle
          ? assistLevel === 'casual'
            ? 3.1
            : 2.4
          : 1.4);
    if (radialDist > effectiveRadius) continue;

    // Choose the face normal pointing toward the incoming ball (relative to paddle)
    let faceNormal = normalAtHit;
    if (paddle.owner === 'player' && faceNormal.z > 0) {
      faceNormal = vec3Scale(faceNormal, -1);
    } else if (paddle.owner === 'ai' && faceNormal.z < 0) {
      faceNormal = vec3Scale(faceNormal, -1);
    }

    // Ensure paddle is actually approaching ball relative to face normal
    // For player blocking or serving, allow contact whenever ball is heading toward player or is a serve toss
    const relV = vec3Sub(ball.vel, paddle.vel);
    const approaching =
      vec3Dot(relV, faceNormal) < 0 ||
      (paddle.owner === 'player' && (ball.vel.z > 0.05 || ball.isServeBall));
    if (!approaching && !crossedPlane) continue;

    // Clamp paddle velocity magnitude to realistic human range to prevent physics spikes
    let effPadVel = paddle.vel;
    const padSpeed = vec3Len(effPadVel);
    if (padSpeed > 24) {
      effPadVel = vec3Scale(effPadVel, 24 / padSpeed);
    }

    const incomingSpin = vec3Clone(ball.spin);
    let result = resolveSurfaceImpact(
      ball.vel,
      ball.spin,
      effPadVel,
      faceNormal,
      PADDLE_RESTITUTION,
      PADDLE_FRICTION,
      PADDLE_TANGENTIAL_RESTITUTION,
    );

    // If ball was moving just along the face normal sign edge (e.g. casual depth margin), give crisp rebound
    if (!result.collided) {
      const fallbackRel = vec3Dot(ball.vel, faceNormal);
      if (fallbackRel < 0.8) {
        ball.vel.x += faceNormal.x * 5.2 + effPadVel.x * 0.4;
        ball.vel.y += faceNormal.y * 5.2 + effPadVel.y * 0.4;
        ball.vel.z += faceNormal.z * 5.2 + effPadVel.z * 0.4;
        result = {
          collided: true,
          normalSpeed: Math.max(2.5, Math.abs(fallbackRel)),
          tangentialSpeed: vec3Len(effPadVel),
        };
      } else {
        continue;
      }
    }

    // Push ball slightly out of paddle face so it never re-enters immediately
    const minSep = BALL_RADIUS + 0.012;
    const curSep = vec3Dot(vec3Sub(ball.pos, padAtHit), faceNormal);
    if (curSep < minSep) {
      const push = minSep - curSep;
      ball.pos.x += faceNormal.x * push;
      ball.pos.y += faceNormal.y * push;
      ball.pos.z += faceNormal.z * push;
    }

    // Fun-first arcade steering for human paddles (P1 and P2 in versus mode)
    const triggerFever =
      (paddle.owner === 'player' && Boolean(ctx.feverReady)) ||
      (paddle.owner === 'ai' && Boolean(ctx.isP2Human && ctx.p2FeverReady));
    if (paddle.owner === 'player' || ctx.isP2Human) {
      applyPlayerAssist(
        ball,
        effPadVel,
        assistLevel,
        targets,
        triggerFever,
        Boolean(ctx.realisticSpin),
        incomingSpin,
        paddle.owner === 'ai',
      );
    }

    paddleCooldowns[paddle.owner] = 0.08;
    ball.lastHitBy = paddle.owner;
    ball.hitNet = false;
    ball.isFeverShot = triggerFever;
    if (!triggerFever) {
      ball.isPerfectServe = false;
    }

    events.push({
      type: 'paddle',
      point: ballAtHit,
      impactSpeed: triggerFever ? Math.max(15, result.normalSpeed * 1.35) : result.normalSpeed,
      tangentialSpeed: result.tangentialSpeed,
      owner: paddle.owner,
      spinMag: vec3Len(ball.spin),
      isFeverSmash: triggerFever,
    });
  }

  // 2. Net & Net Cord (plane z = 0)
  if (netCooldown <= 0 && prevBallPos.z * ball.pos.z <= 0) {
    const dz = ball.pos.z - prevBallPos.z;
    const t = Math.abs(dz) > 1e-7 ? Math.max(0, Math.min(1, -prevBallPos.z / dz)) : 0.5;
    const hitPoint = vec3Lerp(prevBallPos, ball.pos, t);

    if (
      Math.abs(hitPoint.x) <= NET_HALF_WIDTH &&
      hitPoint.y >= TABLE_HEIGHT &&
      hitPoint.y <= NET_TOP_Y + BALL_RADIUS
    ) {
      netCooldown = 0.06;
      ball.hitNet = true;
      const incomingSpeed = Math.abs(ball.vel.z);

      if (hitPoint.y >= NET_TOP_Y - NET_CORD_BAND) {
        // Net cord clip: slows down, pops slightly up, cuts spin — allows lucky dribble-overs!
        ball.vel.z *= 0.48;
        ball.vel.y = Math.max(ball.vel.y * 0.52, 0.95);
        ball.vel.x *= 0.8;
        ball.spin.x *= 0.5;
        ball.spin.y *= 0.5;
        ball.spin.z *= 0.5;
        events.push({
          type: 'net_cord',
          point: hitPoint,
          impactSpeed: incomingSpeed,
          tangentialSpeed: 0,
        });
      } else {
        // Mesh impact: deadens & rebounds back gently
        ball.vel.z *= -0.22;
        ball.vel.y = Math.min(ball.vel.y * 0.35, 0.4);
        ball.vel.x *= 0.42;
        ball.spin.x *= 0.3;
        ball.spin.y *= 0.3;
        ball.spin.z *= 0.3;
        // Keep ball on the side it came from
        const sign = prevBallPos.z >= 0 ? 1 : -1;
        ball.pos.z = sign * (BALL_RADIUS + 0.005);
        events.push({
          type: 'net',
          point: hitPoint,
          impactSpeed: incomingSpeed,
          tangentialSpeed: 0,
        });
      }
    }
  }

  // 3. Table Top & Edge Bevel
  const tableTopY = TABLE_HEIGHT + BALL_RADIUS;
  const withinTableNowX = Math.abs(ball.pos.x) <= TABLE_HALF_WIDTH + BALL_RADIUS;
  const withinTableNowZ = Math.abs(ball.pos.z) <= TABLE_HALF_LENGTH + BALL_RADIUS;
  const settleVy = ctx.isDeadBall ? 0.45 : 0.26;
  const settlePlanar = ctx.isDeadBall ? 0.14 : 0.08;
  if (
    withinTableNowX &&
    withinTableNowZ &&
    ball.pos.y <= tableTopY + 0.004 &&
    ball.pos.y >= tableTopY - 0.02 &&
    Math.abs(ball.vel.y) < settleVy
  ) {
    // Emit a table touch event on initial soft touchdown so double-bounce & own-side rules always run
    const justTouchedDown = prevBallPos.y > tableTopY + 0.002 || Math.abs(ball.vel.y) > 0.04;
    if (justTouchedDown) {
      if (ball.pos.z >= 0) {
        ball.bouncesOnPlayer += 1;
      } else {
        ball.bouncesOnAI += 1;
      }
      events.push({
        type: 'table',
        point: { x: ball.pos.x, y: TABLE_HEIGHT, z: ball.pos.z },
        impactSpeed: Math.abs(ball.vel.y),
        tangentialSpeed: Math.hypot(ball.vel.x, ball.vel.z),
      });
    }

    // Rolling / settling on table: NO bounce impulse, NO upward snap
    ball.pos.y = tableTopY;
    ball.vel.y = 0;
    const damp = Math.exp((ctx.isDeadBall ? -5.5 : -3.5) * subDt);
    ball.vel.x *= damp;
    ball.vel.z *= damp;
    const spinDamp = Math.exp((ctx.isDeadBall ? -6.5 : -4.5) * subDt);
    ball.spin.x *= spinDamp;
    ball.spin.y *= spinDamp;
    ball.spin.z *= spinDamp;
    if (Math.hypot(ball.vel.x, ball.vel.z) < settlePlanar) {
      ball.vel.x = 0;
      ball.vel.y = 0;
      ball.vel.z = 0;
      ball.spin.x = 0;
      ball.spin.y = 0;
      ball.spin.z = 0;
      ball.resting = true;
    }
  } else if (prevBallPos.y >= tableTopY - 0.004 && ball.pos.y <= tableTopY && ball.vel.y <= -settleVy) {
    const dy = ball.pos.y - prevBallPos.y;
    const t = Math.abs(dy) > 1e-7 ? Math.max(0, Math.min(1, (tableTopY - prevBallPos.y) / dy)) : 0.5;
    const hitPoint = vec3Lerp(prevBallPos, ball.pos, t);

    const withinX = Math.abs(hitPoint.x) <= TABLE_HALF_WIDTH + BALL_RADIUS;
    const withinZ = Math.abs(hitPoint.z) <= TABLE_HALF_LENGTH + BALL_RADIUS;

    if (withinX && withinZ) {
      const nearSideEdge = Math.abs(hitPoint.x) > TABLE_HALF_WIDTH - TABLE_EDGE_BEVEL;
      const nearEndEdge = Math.abs(hitPoint.z) > TABLE_HALF_LENGTH - TABLE_EDGE_BEVEL;
      const isEdge = nearSideEdge || nearEndEdge;

      let normal: Vec3 = { x: 0, y: 1, z: 0 };
      if (isEdge) {
        normal = vec3Normalize({
          x: nearSideEdge ? Math.sign(hitPoint.x) * 0.32 : 0,
          y: 0.94,
          z: nearEndEdge ? Math.sign(hitPoint.z) * 0.32 : 0,
        });
      }

      const result = resolveSurfaceImpact(
        ball.vel,
        ball.spin,
        { x: 0, y: 0, z: 0 },
        normal,
        ctx.isDeadBall ? 0.34 : TABLE_RESTITUTION,
        ctx.realisticSpin ? REALISTIC_TABLE_FRICTION : TABLE_FRICTION,
        0,
      );

      if (ball.vel.y < settleVy) {
        ball.pos.y = tableTopY;
        ball.vel.y = 0;
      } else {
        ball.pos.y = tableTopY + 0.0005;
      }

      if (hitPoint.z >= 0) {
        ball.bouncesOnPlayer += 1;
      } else {
        ball.bouncesOnAI += 1;
      }

      events.push({
        type: isEdge ? 'table_edge' : 'table',
        point: { x: hitPoint.x, y: TABLE_HEIGHT, z: hitPoint.z },
        impactSpeed: result.normalSpeed,
        tangentialSpeed: result.tangentialSpeed,
      });
    }
  }

  // 4. Arcade Targets (facing +Z toward player)
  if (targets && targets.length > 0 && ball.vel.z < 0 && ball.lastHitBy === 'player') {
    for (const target of targets) {
      if (!target.alive) continue;
      const dz = ball.pos.z - prevBallPos.z;
      const crossedZ =
        (prevBallPos.z >= target.pos.z - BALL_RADIUS && ball.pos.z <= target.pos.z + BALL_RADIUS) ||
        Math.abs(ball.pos.z - target.pos.z) <= BALL_RADIUS + 0.015;
      if (!crossedZ) continue;

      const t =
        Math.abs(dz) > 1e-6 ? Math.max(0, Math.min(1, (target.pos.z - prevBallPos.z) / dz)) : 0.5;
      const hp = vec3Lerp(prevBallPos, ball.pos, t);
      const dist = Math.hypot(hp.x - target.pos.x, hp.y - target.pos.y);

      if (dist <= target.radius + BALL_RADIUS * 1.15) {
        const bullseye = dist <= target.radius * 0.38;
        target.alive = false;
        // Reflect slightly so ball visibly scatters off the target
        ball.vel.z *= -0.35;
        ball.vel.y = Math.max(ball.vel.y * 0.5, 1.1);
        events.push({
          type: 'target',
          point: hp,
          impactSpeed: vec3Len(ball.vel),
          tangentialSpeed: 0,
          targetId: target.id,
          bullseye,
          spinMag: vec3Len(ball.spin),
        });
        break;
      }
    }
  }

  // 5. Floor & Arena bounds
  if (ball.pos.y <= BALL_RADIUS + 0.004 && Math.abs(ball.vel.y) < 0.25) {
    ball.pos.y = BALL_RADIUS;
    ball.vel.y = 0;
    const floorDamp = Math.exp(-3.8 * subDt);
    ball.vel.x *= floorDamp;
    ball.vel.z *= floorDamp;
    ball.spin.x *= floorDamp;
    ball.spin.y *= floorDamp;
    ball.spin.z *= floorDamp;
    if (Math.hypot(ball.vel.x, ball.vel.z) < 0.08) {
      ball.vel.x = 0;
      ball.vel.y = 0;
      ball.vel.z = 0;
      ball.spin.x = 0;
      ball.spin.y = 0;
      ball.spin.z = 0;
      ball.resting = true;
    }
  } else if (ball.pos.y <= BALL_RADIUS && ball.vel.y < 0) {
    ball.pos.y = BALL_RADIUS;
    const impact = Math.abs(ball.vel.y);
    ball.vel.y *= -0.58;
    ball.vel.x *= 0.85;
    ball.vel.z *= 0.85;
    if (Math.abs(ball.vel.y) < 0.20) {
      ball.vel.y = 0;
    }
    events.push({
      type: 'floor',
      point: { x: ball.pos.x, y: 0, z: ball.pos.z },
      impactSpeed: impact,
      tangentialSpeed: 0,
    });
  } else if (Math.abs(ball.pos.x) > ARENA_MAX_X || Math.abs(ball.pos.z) > ARENA_MAX_Z) {
    events.push({
      type: 'floor',
      point: { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z },
      impactSpeed: 0,
      tangentialSpeed: 0,
    });
  }

  return { events, netCooldown };
}
