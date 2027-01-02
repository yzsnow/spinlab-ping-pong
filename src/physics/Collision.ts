import type {
  ArcadeTarget,
  AssistLevel,
  BallState,
  CollisionEvent,
  PaddleState,
  PaddleTrait,
  PaddleUltimateStyle,
  RallySpinCommand,
  RubberDef,
  RubberId,
  Vec3,
} from '../types';
import {
  classifySpin,
  clearBallCombatFlags,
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
 * Fun-first arcade steering with tactical combat extensions:
 * - Signature Ultimate (Fever Smash) variants per paddle archetype
 * - Golden Chance Ball killer smashes
 * - Q Trick Shots (razor drop-shot or banana sidespin switch)
 * - Tactical Drop Shots (RMB hold / short net placement)
 * - Perfect Timing sweet-spot & Bullet Time bonuses
 */
interface PlayerAssistResult {
  isDropShot: boolean;
  isTrickShot: boolean;
  isPerfectTiming: boolean;
  isChanceKiller: boolean;
  isSpinCounter: boolean;
  isDefensiveChop: boolean;
  spinCommandUsed: RallySpinCommand;
  activeSkillUsed?:
    | 'trick'
    | 'frost_chop'
    | 'gravity_well'
    | 'power_counter'
    | 'net_cord_magic'
    | 'banana_flick';
  ultimateStyle?: PaddleUltimateStyle;
  usedForehand?: boolean;
  rubberIdUsed?: RubberId;
  triggeredWoodStreak?: boolean;
  triggeredChopCounter?: boolean;
}

function applyPlayerAssist(
  ball: BallState,
  paddleVel: Vec3,
  assistLevel: AssistLevel,
  targets?: ArcadeTarget[],
  isFeverSmash = false,
  realisticSpin = false,
  incomingSpin?: Vec3,
  isFarSideP2 = false,
  combat?: {
    dropShot?: boolean;
    trickShot?: boolean;
    rallySpinCommand?: RallySpinCommand;
    activeSkillShot?:
      | 'none'
      | 'trick'
      | 'frost_chop'
      | 'gravity_well'
      | 'power_counter'
      | 'net_cord_magic'
      | 'banana_flick';
    spinBoostMult?: number;
    speedBoostMult?: number;
    paddleTrait?: PaddleTrait;
    bulletTimeActive?: boolean;
    aiPaddlePosX?: number;
    aiPaddlePosZ?: number;
    hittingChanceBall?: boolean;
    activeRubber?: RubberDef;
    usedForehand?: boolean;
    rallyHits?: number;
    lastPlayerShotWasChop?: boolean;
    incomingSpeed?: number;
  },
): PlayerAssistResult {
  const dirToOpponent = isFarSideP2 ? 1 : -1; // near P1 shoots to -Z; far P2 shoots to +Z
  const blend = 1.0;
  const trait = combat?.paddleTrait;
  const activeRubber = !isFarSideP2 ? combat?.activeRubber : undefined;
  const rubberSpeedMult = activeRubber?.speedMult ?? 1.0;
  const rubberSpinMult = activeRubber?.spinMult ?? 1.0;
  const rubberArcDelta = activeRubber?.arcClearanceDelta ?? 0;
  const spinSensMult = activeRubber?.spinSensitivityMult ?? 1.0;
  const isWoodStreak =
    !isFarSideP2 &&
    trait?.bladeMechanic === 'wood_streak' &&
    ((combat?.rallyHits ?? 0) + 1) % 4 === 0;
  const isCybershapePunch =
    !isFarSideP2 && trait?.bladeMechanic === 'cybershape_punch' && ball.pos.z <= 1.38;
  const isW968Surge =
    !isFarSideP2 &&
    trait?.bladeMechanic === 'w968_surge' &&
    ((combat?.rallyHits ?? 0) >= 3 || Math.hypot(paddleVel.x, paddleVel.y, paddleVel.z) >= 6.8);
  const isAlcChiquita =
    !isFarSideP2 && trait?.bladeMechanic === 'alc_chiquita' && ball.pos.z < 1.30;

  const spinCurveMult =
    (trait?.spinCurveMult ?? 1.0) *
    (combat?.spinBoostMult ?? 1.0) *
    (isAlcChiquita ? 1.15 : 1.0);
  const spinBoost = (combat?.spinBoostMult ?? 1.0) * rubberSpinMult;
  const baseSpeedBoost =
    (combat?.speedBoostMult ?? 1.0) *
    rubberSpeedMult *
    (isCybershapePunch ? 1.08 : 1.0) *
    (isW968Surge ? 1.08 : 1.0);
  const dropShotBonus = trait?.dropShotBonus ?? 0;
  const sweetSpotBonus = trait?.sweetSpotBonus ?? 0;
  const ultStyle: PaddleUltimateStyle = trait?.ultimateStyle ?? 'classic';
  const hittingChanceBall = Boolean(combat?.hittingChanceBall && !isFarSideP2);
  const activeSkill = !isFarSideP2
    ? combat?.activeSkillShot && combat.activeSkillShot !== 'none'
      ? combat.activeSkillShot
      : combat?.trickShot
        ? 'trick'
        : 'none'
    : 'none';
  const spinCmd: RallySpinCommand =
    combat?.rallySpinCommand && combat.rallySpinCommand !== 'none'
      ? combat.rallySpinCommand
      : combat?.dropShot
        ? 'drop_shot'
        : 'none';
  const reqDropShot = spinCmd === 'drop_shot' || Boolean(combat?.dropShot);
  const reqTrickShot = activeSkill === 'trick';
  const triggeredChopCounter =
    !isFarSideP2 &&
    trait?.bladeMechanic === 'chop_counter' &&
    Boolean(combat?.lastPlayerShotWasChop) &&
    !reqDropShot &&
    spinCmd !== 'backspin_chop';
  const speedBoost = baseSpeedBoost * (triggeredChopCounter ? 1.16 : 1.0);
  const commonMeta = {
    usedForehand: combat?.usedForehand,
    rubberIdUsed: activeRubber?.id,
    triggeredWoodStreak: isWoodStreak,
    triggeredChopCounter,
  };

  // Detect Spin Counter (借旋破旋反制) against heavy incoming spin
  let isSpinCounter = false;
  if (!isFarSideP2 && incomingSpin) {
    const incInfo = classifySpin({ x: 0, y: 0, z: 4 }, incomingSpin);
    if (incInfo.revPerSec >= 7.5) {
      if (
        incInfo.spinType === 'backspin' &&
        (spinCmd === 'topspin' ||
          spinCmd === 'backspin_chop' ||
          spinCmd === 'drop_shot' ||
          paddleVel.y > 1.35 ||
          paddleVel.y < -1.35)
      ) {
        isSpinCounter = true;
      } else if (
        incInfo.spinType === 'topspin' &&
        (spinCmd === 'topspin' ||
          spinCmd === 'backspin_chop' ||
          paddleVel.y < -0.75 ||
          paddleVel.z < -5.2)
      ) {
        isSpinCounter = true;
      } else if (
        incInfo.spinType === 'sidespin' &&
        (spinCmd === 'left_sidespin' || spinCmd === 'right_sidespin' || Math.abs(paddleVel.x) > 2.2)
      ) {
        isSpinCounter = true;
      }
    }
  }
  const counterBonus = isSpinCounter ? 1.25 : 1.0;

  // Clear previous incoming flags before assigning new outgoing state
  clearBallCombatFlags(ball);
  if (activeRubber) {
    ball.wobbleStrength = activeRubber.wobbleStrength;
    ball.rubberAiErrorBonus = activeRubber.aiAimErrorBonus;
    ball.bounceMod = activeRubber.bounceMod;
  }
  if (isW968Surge && (!ball.bounceMod || ball.bounceMod === 'none')) {
    ball.bounceMod = 'sink_kick';
  }

  // Compute player-generated spin from paddle brush (with long-pips reversal!)
  const brushSpinX = Math.max(-110, Math.min(100, paddleVel.y * 14 * dirToOpponent));
  const brushSpinY = Math.max(-120, Math.min(120, -paddleVel.x * 16 * dirToOpponent));
  const borrowedSpinX = isSpinCounter && incomingSpin ? -Math.abs(incomingSpin.x) * 0.35 * dirToOpponent * -1 : 0;
  if (activeRubber && activeRubber.spinReversalRatio > 0 && incomingSpin && Math.hypot(incomingSpin.x, incomingSpin.y) > 20) {
    // Long-pips (C8): reverses incoming spin up to 115%!
    ball.spin.x = Math.max(-145, Math.min(145, -incomingSpin.x * activeRubber.spinReversalRatio));
    ball.spin.y = Math.max(-145, Math.min(145, -incomingSpin.y * activeRubber.spinReversalRatio));
    ball.spin.z = 0;
    ball.wobbleStrength = Math.max(ball.wobbleStrength ?? 0, activeRubber.wobbleStrength);
  } else if (realisticSpin && incomingSpin) {
    ball.spin.x = Math.max(-145, Math.min(145, (brushSpinX + incomingSpin.x * 0.25) * spinBoost + borrowedSpinX));
    ball.spin.y = Math.max(-145, Math.min(145, (brushSpinY + incomingSpin.y * 0.25) * spinCurveMult));
    ball.spin.z = Math.max(-70, Math.min(70, ball.spin.y * 0.38));
  } else {
    ball.spin.x = Math.max(-115, Math.min(115, brushSpinX * spinBoost));
    ball.spin.y = Math.max(-135, Math.min(135, brushSpinY * spinCurveMult));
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

  // Helper: pick open corner away from AI unless player explicitly swings strongly sideways
  const pickOpenCornerX = (widthRatio: number): number => {
    if (Math.abs(paddleVel.x) >= 2.2) {
      return Math.sign(paddleVel.x) * TABLE_HALF_WIDTH * widthRatio;
    }
    if (combat?.aiPaddlePosX !== undefined && !isFarSideP2) {
      return (combat.aiPaddlePosX >= 0 ? -1 : 1) * TABLE_HALF_WIDTH * widthRatio;
    }
    if (Math.abs(clampedTargetX) > 0.14) {
      return Math.sign(clampedTargetX) * TABLE_HALF_WIDTH * widthRatio;
    }
    return (paddleVel.x >= 0 ? 1 : -1) * TABLE_HALF_WIDTH * widthRatio;
  };

  // Arcade target magnetism ONLY for solid Arcade targets (never for passThrough Roguelike rings!)
  const solidTargets = targets ? targets.filter((t) => t.alive && !t.passThrough) : [];
  if (!isFarSideP2 && solidTargets.length > 0) {
    let bestTarget: ArcadeTarget | null = null;
    let bestDist = isFeverSmash ? 0.58 : 0.42;
    for (const t of solidTargets) {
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
      if (isFeverSmash) {
        ball.isFeverShot = true;
        ball.skillColor = '#ff7b00';
      }
      return {
        isDropShot: false,
        isTrickShot: false,
        isPerfectTiming: false,
        isChanceKiller: false,
        isSpinCounter,
        isDefensiveChop: false,
        spinCommandUsed: spinCmd,
        ultimateStyle: isFeverSmash ? ultStyle : undefined,
      };
    }
  }

  // A. Signature Ultimate / Fever Smash (all styles land deep <= -0.75 for test compatibility)
  if (isFeverSmash) {
    let cornerX = pickOpenCornerX(0.76);
    let feverZ = 1.08 * dirToOpponent;
    let speedDiv = 8.8 * speedBoost;
    let minT = 0.28;
    let maxT = 0.40;
    let clearance = 0.068;
    ball.skillColor = '#ff7b00';
    ball.spin.x = 125 * dirToOpponent;

    if (!isFarSideP2) {
      switch (ultStyle) {
        case 'cyber':
          cornerX = pickOpenCornerX(0.78);
          feverZ = -1.14;
          speedDiv = 9.8 * speedBoost;
          minT = 0.25;
          maxT = 0.35;
          clearance = 0.062;
          ball.skillColor = '#22d3ee';
          break;
        case 'dragon':
          cornerX = pickOpenCornerX(0.80);
          feverZ = -1.12;
          speedDiv = 9.2 * speedBoost;
          minT = 0.27;
          maxT = 0.38;
          clearance = 0.064;
          ball.spin.x = -140;
          ball.skillColor = '#f97316';
          break;
        case 'frost':
          cornerX = pickOpenCornerX(0.74);
          feverZ = -0.84;
          speedDiv = 7.8 * speedBoost;
          minT = 0.32;
          maxT = 0.44;
          clearance = 0.072;
          ball.spin.x = 120;
          ball.skillColor = '#38bdf8';
          break;
        case 'phantom': {
          cornerX = pickOpenCornerX(0.86);
          feverZ = -1.04;
          speedDiv = 8.6 * speedBoost;
          minT = 0.29;
          maxT = 0.42;
          clearance = 0.070;
          ball.spin.y = (cornerX >= 0 ? -1 : 1) * 130;
          ball.skillColor = '#c084fc';
          break;
        }
        case 'gold':
          cornerX = pickOpenCornerX(0.86);
          feverZ = -1.14;
          speedDiv = 9.8 * speedBoost;
          minT = 0.25;
          maxT = 0.36;
          clearance = 0.062;
          ball.spin.x = -135;
          ball.skillColor = '#fbbf24';
          break;
        default:
          break;
      }
    }

    const horizDist = Math.hypot(cornerX - ball.pos.x, feverZ - ball.pos.z);
    const flightTime = Math.max(minT, Math.min(maxT, horizDist / speedDiv));
    ball.vel = solveShotVelocity(
      ball.pos,
      cornerX,
      feverZ,
      ball.spin,
      flightTime,
      clearance,
      realisticSpin,
    );
    ball.isFeverShot = true;
    return {
      isDropShot: false,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
      ultimateStyle: ultStyle,
    };
  }

  // B. Golden Chance Ball Killer Smash!
  if (hittingChanceBall) {
    const targetX = pickOpenCornerX(0.84);
    const targetZ = -1.06;
    ball.spin = { x: -115, y: 0, z: 0 };
    const horizDist = Math.hypot(targetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.24, Math.min(0.34, horizDist / (9.6 * speedBoost)));
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, flightTime, 0.062, realisticSpin);
    ball.isPerfectTiming = true;
    ball.skillColor = '#fbbf24';
    return {
      isDropShot: false,
      isTrickShot: false,
      isPerfectTiming: true,
      isChanceKiller: true,
      isSpinCounter: true,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
    };
  }

  // C. Tactical Active Skills (Power Counter / Frost Chop Back-Jump / Edge Clip / Net Cord Magic / Banana Flick / Wrong-Foot Trick)
  if (activeSkill === 'power_counter') {
    const targetX = pickOpenCornerX(0.84);
    const targetZ = -1.10;
    const absorbBonus = Math.min(0.28, (combat?.incomingSpeed ?? 0) * 0.025);
    ball.spin = { x: -120 * spinBoost, y: 0, z: 0 };
    ball.bounceMod = 'sink_kick';
    const horizDist = Math.hypot(targetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.22, Math.min(0.34, horizDist / ((9.4 + absorbBonus * 4) * speedBoost)));
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, flightTime, 0.062, realisticSpin);
    ball.isPerfectTiming = true;
    ball.skillColor = '#facc15';
    return {
      isDropShot: false,
      isTrickShot: false,
      isPerfectTiming: true,
      isChanceKiller: false,
      isSpinCounter: true,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
      activeSkillUsed: 'power_counter',
      ...commonMeta,
    };
  }

  if (activeSkill === 'frost_chop') {
    // Ma Lin style Ghost Back-Jump Chop!
    const targetX = pickOpenCornerX(0.68);
    const targetZ = -0.46;
    ball.spin = { x: 135 * spinBoost, y: -paddleVel.x * 8, z: 0 };
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, 0.54, 0.066, realisticSpin);
    ball.isDropShot = true;
    ball.bounceMod = 'back_jump';
    ball.skillColor = '#38bdf8';
    return {
      isDropShot: true,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: true,
      spinCommandUsed: spinCmd,
      activeSkillUsed: 'frost_chop',
      ...commonMeta,
    };
  }

  if (activeSkill === 'gravity_well') {
    // Miracle Side-Edge Clip!
    const sideSign = pickOpenCornerX(0.8) >= 0 ? 1 : -1;
    const targetX = sideSign * (TABLE_HALF_WIDTH - 0.014);
    const targetZ = -0.96;
    ball.spin = { x: -125 * spinBoost, y: sideSign * -42, z: 0 };
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, 0.34, 0.068, realisticSpin);
    ball.isTrickShot = true;
    ball.bounceMod = 'side_kick';
    ball.skillColor = '#f59e0b';
    return {
      isDropShot: false,
      isTrickShot: true,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
      activeSkillUsed: 'gravity_well',
      ...commonMeta,
    };
  }

  if (activeSkill === 'net_cord_magic') {
    // Lucky Net-Cord Roller! Skims right over the white tape and dies immediately
    const targetX = pickOpenCornerX(0.58);
    const targetZ = -0.38;
    ball.spin = { x: 82 * spinBoost, y: 0, z: 0 };
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, 0.54, 0.024, realisticSpin);
    ball.isDropShot = true;
    ball.isTrickShot = true;
    ball.bounceMod = 'dead_drop';
    ball.skillColor = '#34d399';
    return {
      isDropShot: true,
      isTrickShot: true,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
      activeSkillUsed: 'net_cord_magic',
      ...commonMeta,
    };
  }

  if (activeSkill === 'banana_flick') {
    // Inside-table Chiquita Banana Flick!
    const targetX = pickOpenCornerX(0.84);
    const targetZ = -0.94;
    const sideDir = targetX >= 0 ? -1 : 1;
    ball.spin = {
      x: -72 * spinBoost,
      y: sideDir * 138 * spinCurveMult,
      z: sideDir * 44,
    };
    const horizDist = Math.hypot(targetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.28, Math.min(0.41, horizDist / (8.4 * speedBoost)));
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, flightTime, 0.078, realisticSpin);
    ball.isTrickShot = true;
    ball.bounceMod = 'side_kick';
    ball.skillColor = '#fb7185';
    return {
      isDropShot: false,
      isTrickShot: true,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
      activeSkillUsed: 'banana_flick',
      ...commonMeta,
    };
  }

  if (reqTrickShot) {
    // Wrong-Foot Feint! Tricks AI to step the opposite way
    const targetX = pickOpenCornerX(0.84);
    const targetZ = -0.92;
    ball.spin = {
      x: -48 * spinBoost,
      y: (targetX >= 0 ? -1 : 1) * 115 * spinCurveMult,
      z: 0,
    };
    const horizDist = Math.hypot(targetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.30, Math.min(0.43, horizDist / (8.0 * speedBoost)));
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, flightTime, 0.074, realisticSpin);
    ball.isTrickShot = true;
    ball.isWrongFootTrick = true;
    ball.skillColor = '#a78bfa';
    return {
      isDropShot: false,
      isTrickShot: true,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
      activeSkillUsed: 'trick',
      ...commonMeta,
    };
  }

  // Anti-spin rubber auto dead-drop absorption against fast incoming drives
  if (activeRubber?.category === 'anti' && !isFeverSmash && (combat?.incomingSpeed ?? 0) > 6.2) {
    const targetX = Math.max(
      -TABLE_HALF_WIDTH * 0.72,
      Math.min(TABLE_HALF_WIDTH * 0.72, ball.pos.x * 0.38 + paddleVel.x * 0.14),
    );
    const targetZ = -0.45;
    ball.spin = { x: 24, y: 0, z: 0 };
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, 0.56, 0.052, realisticSpin);
    ball.isDropShot = true;
    ball.bounceMod = 'dead_drop';
    ball.skillColor = '#38bdf8';
    return {
      isDropShot: true,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter: true,
      isDefensiveChop: true,
      spinCommandUsed: spinCmd,
      ...commonMeta,
    };
  }

  // D. Tactical Drop Shot (RMB hold / short net placement)
  if (reqDropShot) {
    const targetDepth = Math.max(0.42, Math.min(0.60, 0.56 - dropShotBonus * 0.12));
    const targetZ = targetDepth * dirToOpponent;
    const finalTargetX = Math.max(
      -TABLE_HALF_WIDTH * 0.72,
      Math.min(TABLE_HALF_WIDTH * 0.72, ball.pos.x * 0.4 + paddleVel.x * 0.14),
    );
    ball.spin = { x: -68 * dirToOpponent * spinBoost, y: -paddleVel.x * 8 * spinCurveMult, z: 0 };
    const horizDist = Math.hypot(finalTargetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.46, Math.min(0.64, horizDist / 4.2));
    ball.vel = solveShotVelocity(ball.pos, finalTargetX, targetZ, ball.spin, flightTime, 0.060, realisticSpin);
    ball.isDropShot = true;
    ball.skillColor = '#38bdf8';
    return {
      isDropShot: true,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: 'drop_shot',
    };
  }

  // E. Active Spin Commands: Backspin Chop / Topspin Loop / Sidespin Banana
  if (spinCmd === 'backspin_chop') {
    const targetX = Math.max(
      -TABLE_HALF_WIDTH * 0.78,
      Math.min(TABLE_HALF_WIDTH * 0.78, naturalX),
    );
    const targetZ = 0.90 * dirToOpponent;
    ball.spin = {
      x: -108 * dirToOpponent * spinBoost * counterBonus,
      y: -paddleVel.x * 6 * spinCurveMult,
      z: 0,
    };
    const horizDist = Math.hypot(targetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.42, Math.min(0.58, horizDist / 5.4));
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, flightTime, 0.068, realisticSpin);
    ball.skillColor = '#38bdf8';
    return {
      isDropShot: false,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: true,
      spinCommandUsed: 'backspin_chop',
    };
  }

  if (spinCmd === 'left_sidespin' || spinCmd === 'right_sidespin') {
    const sideDir = (spinCmd === 'left_sidespin' ? 1 : -1) * (isFarSideP2 ? -1 : 1);
    const targetX = Math.max(
      -TABLE_HALF_WIDTH * 0.82,
      Math.min(TABLE_HALF_WIDTH * 0.82, naturalX + sideDir * -0.18),
    );
    const targetZ = 0.92 * dirToOpponent;
    const sy = sideDir * 112 * spinCurveMult * counterBonus;
    ball.spin = { x: 35 * dirToOpponent * spinBoost, y: sy, z: sy * 0.35 };
    const horizDist = Math.hypot(targetX - ball.pos.x, targetZ - ball.pos.z);
    const flightTime = Math.max(0.32, Math.min(0.48, horizDist / (7.0 * speedBoost)));
    ball.vel = solveShotVelocity(ball.pos, targetX, targetZ, ball.spin, flightTime, 0.082, realisticSpin);
    ball.isTrickShot = false;
    ball.skillColor = '#c084fc';
    return {
      isDropShot: false,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter,
      isDefensiveChop: false,
      spinCommandUsed: spinCmd,
    };
  }

  // F. Normal Rally Shot / Active Topspin Loop (enhanced by Perfect Timing, Bullet Time, Wood Streak & Spin Counter)
  const isPerfectTiming =
    !isFarSideP2 &&
    !ball.isServeBall &&
    ball.bouncesOnPlayer >= 1 &&
    (Boolean(combat?.bulletTimeActive) ||
      isWoodStreak ||
      (ball.pos.z >= 1.08 - sweetSpotBonus * 0.25 &&
        ball.pos.z <= 1.58 &&
        ball.pos.y >= 0.85 &&
        Math.abs(ball.vel.y) <= 2.2 + sweetSpotBonus * 1.4 &&
        swingPower >= 4.2));

  const powerRatio = Math.max(0, Math.min(1, (swingPower - 3.2) / 10.5));
  const boosted = isPerfectTiming || Boolean(combat?.bulletTimeActive) || isSpinCounter;
  const topspinBoost = spinCmd === 'topspin' ? 1.10 : 1.0;
  const targetSpeed =
    (5.2 + powerRatio * 4.0) *
    (boosted ? 1.12 : 1.0) *
    topspinBoost *
    (isSpinCounter ? 1.08 : 1.0) *
    speedBoost;

  if (spinCmd === 'topspin') {
    const mag = Math.max(Math.abs(ball.spin.x), 115 * spinBoost * counterBonus);
    ball.spin.x = mag * dirToOpponent;
  }

  let targetDepth = Math.max(
    0.52,
    Math.min(
      TABLE_HALF_LENGTH - 0.22,
      (spinCmd === 'topspin' ? 0.86 : 0.66) + powerRatio * (spinCmd === 'topspin' ? 0.24 : 0.44),
    ),
  );
  let netClearance = Math.max(
    0.048,
    (spinCmd === 'topspin' ? 0.088 : 0.105) + rubberArcDelta,
  );
  const maxWidthX = boosted ? TABLE_HALF_WIDTH * 0.85 : TABLE_HALF_WIDTH * 0.78;
  let finalTargetX = Math.max(-maxWidthX, Math.min(maxWidthX, naturalX));
  let targetZ = targetDepth * dirToOpponent;

  let spinVyOffset = 0;
  let solveSpin = ball.spin;
  if (realisticSpin && incomingSpin && !isSpinCounter && spinSensMult > 0) {
    const spinPenaltyScale = (assistLevel === 'casual' ? 0.34 : 0.54) * spinSensMult;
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
  const flightTime = Math.max(boosted ? 0.27 : 0.32, Math.min(0.64, horizDist / targetSpeed));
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
  if (isPerfectTiming) {
    ball.isPerfectTiming = true;
    ball.skillColor = '#34d399';
  }
  return {
    isDropShot: false,
    isTrickShot: false,
    isPerfectTiming,
    isChanceKiller: false,
    isSpinCounter,
    isDefensiveChop: false,
    spinCommandUsed: spinCmd,
    ...commonMeta,
  };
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
  dropShot?: boolean;
  trickShot?: boolean;
  rallySpinCommand?: RallySpinCommand;
  activeSkillShot?:
    | 'none'
    | 'trick'
    | 'frost_chop'
    | 'gravity_well'
    | 'power_counter'
    | 'net_cord_magic'
    | 'banana_flick';
  spinBoostMult?: number;
  speedBoostMult?: number;
  paddleTrait?: PaddleTrait;
  forehandRubber?: RubberDef;
  backhandRubber?: RubberDef;
  rallyHits?: number;
  lastPlayerShotWasChop?: boolean;
  bulletTimeActive?: boolean;
  aiPaddlePosX?: number;
  aiPaddlePosZ?: number;
  isP2Human?: boolean;
  p2FeverReady?: boolean;
  p2DropShot?: boolean;
  p2RallySpinCommand?: RallySpinCommand;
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

    const shapeRadiusMult =
      paddle.owner === 'player' && !ctx.isP2Human
        ? ctx.paddleTrait?.shape === 'cybershape'
          ? 1.10
          : ctx.paddleTrait?.shape === 'oversize'
            ? 1.08
            : 1.0
        : 1.0;
    const counterRadiusMult =
      paddle.owner === 'player' && !ctx.isP2Human && ctx.activeSkillShot === 'power_counter'
        ? 1.32
        : 1.0;
    const effectiveRadius =
      (paddle.radius +
        BALL_RADIUS *
          (isHumanPaddle
            ? assistLevel === 'casual'
              ? 3.1
              : 2.4
            : 1.4)) *
      shapeRadiusMult *
      counterRadiusMult;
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
    const incomingSpeed = vec3Len(ball.vel);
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
    const hittingChanceBall = Boolean(ball.isChanceBall && paddle.owner === 'player' && !ctx.isP2Human);
    let assistRes: PlayerAssistResult = {
      isDropShot: false,
      isTrickShot: false,
      isPerfectTiming: false,
      isChanceKiller: false,
      isSpinCounter: false,
      isDefensiveChop: false,
      spinCommandUsed: 'none',
    };
    if (paddle.owner === 'player' || ctx.isP2Human) {
      const usedForehand = paddle.isForehand;
      const activeRubber =
        paddle.owner === 'player' && !ctx.isP2Human
          ? usedForehand
            ? ctx.forehandRubber
            : ctx.backhandRubber
          : undefined;
      assistRes = applyPlayerAssist(
        ball,
        effPadVel,
        assistLevel,
        targets,
        triggerFever,
        Boolean(ctx.realisticSpin),
        incomingSpin,
        paddle.owner === 'ai',
        {
          dropShot: paddle.owner === 'ai' ? ctx.p2DropShot : ctx.dropShot,
          trickShot: paddle.owner === 'player' ? ctx.trickShot : undefined,
          rallySpinCommand: paddle.owner === 'ai' ? ctx.p2RallySpinCommand : ctx.rallySpinCommand,
          activeSkillShot: paddle.owner === 'player' ? ctx.activeSkillShot : undefined,
          spinBoostMult: ctx.spinBoostMult,
          speedBoostMult: ctx.speedBoostMult,
          paddleTrait: paddle.owner === 'player' ? ctx.paddleTrait : undefined,
          bulletTimeActive: ctx.bulletTimeActive,
          aiPaddlePosX: ctx.aiPaddlePosX,
          aiPaddlePosZ: ctx.aiPaddlePosZ,
          hittingChanceBall,
          activeRubber,
          usedForehand,
          rallyHits: ctx.rallyHits,
          lastPlayerShotWasChop: ctx.lastPlayerShotWasChop,
          incomingSpeed,
        },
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
      impactSpeed:
        triggerFever || assistRes.isChanceKiller
          ? Math.max(15, result.normalSpeed * 1.35)
          : assistRes.isPerfectTiming
            ? Math.max(12.5, result.normalSpeed * 1.18)
            : result.normalSpeed,
      tangentialSpeed: result.tangentialSpeed,
      owner: paddle.owner,
      spinMag: vec3Len(ball.spin),
      isFeverSmash: triggerFever,
      isDropShot: assistRes.isDropShot,
      isTrickShot: assistRes.isTrickShot,
      isPerfectTiming: assistRes.isPerfectTiming,
      isChanceKiller: assistRes.isChanceKiller,
      isSpinCounter: assistRes.isSpinCounter,
      isDefensiveChop: assistRes.isDefensiveChop,
      spinCommandUsed: assistRes.spinCommandUsed,
      activeSkillUsed: assistRes.activeSkillUsed,
      ultimateStyle: assistRes.ultimateStyle,
      usedForehand: assistRes.usedForehand,
      rubberIdUsed: assistRes.rubberIdUsed,
      triggeredWoodStreak: assistRes.triggeredWoodStreak,
      triggeredChopCounter: assistRes.triggeredChopCounter,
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
        // Apply rubber & tactical skill second-bounce deformation on AI side!
        if (ball.bouncesOnAI === 1 && !ctx.isDeadBall) {
          switch (ball.bounceMod) {
            case 'sink_kick':
              ball.vel.y *= 0.78;
              ball.vel.z *= 1.14;
              break;
            case 'dead_drop':
              ball.vel.y *= 0.66;
              ball.vel.z *= 0.56;
              ball.vel.x *= 0.72;
              break;
            case 'side_kick':
              ball.vel.x += (hitPoint.x >= 0 ? 1 : -1) * 1.45;
              ball.vel.y *= 0.82;
              break;
            case 'back_jump':
              ball.vel.y = Math.max(1.12, ball.vel.y * 0.88);
              ball.vel.z = 0.70;
              break;
            default:
              break;
          }
          ball.bounceMod = 'none';
          ball.wobbleStrength = 0;
        }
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
        // Pass-through Roguelike power-up rings trigger effects WITHOUT deflecting the rally shot!
        if (!target.passThrough) {
          ball.vel.z *= -0.35;
          ball.vel.y = Math.max(ball.vel.y * 0.5, 1.1);
        }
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
