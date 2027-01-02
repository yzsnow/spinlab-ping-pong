import type { ArmedSkillId, ServeSpinKey, Vec3 } from '../types';

export type PaddleActionType =
  | 'serve_toss'
  | 'serve_topspin'
  | 'serve_backspin'
  | 'serve_sidespin'
  | 'serve_perfect'
  | 'ultimate'
  | 'chance_killer'
  | 'banana_flick'
  | 'frost_chop'
  | 'trick_shot'
  | 'gravity_well'
  | 'net_cord_magic'
  | 'power_counter'
  | 'drop_shot'
  | 'spin_counter'
  | 'perfect_timing'
  | 'drive';

export interface PaddleStanceState {
  phase: 'idle' | 'serve_ready' | 'serve_toss' | 'armed';
  spinKey?: ServeSpinKey;
  armedSkill?: ArmedSkillId;
  handedness?: 'left' | 'right';
}

export interface MotionOffset {
  pos: Vec3;
  rot: Vec3;
}

const ACTION_DURATIONS: Record<PaddleActionType, number> = {
  serve_toss: 0.28,
  serve_topspin: 0.34,
  serve_backspin: 0.36,
  serve_sidespin: 0.38,
  serve_perfect: 0.4,
  ultimate: 0.44,
  chance_killer: 0.42,
  banana_flick: 0.36,
  frost_chop: 0.38,
  trick_shot: 0.38,
  gravity_well: 0.34,
  net_cord_magic: 0.3,
  power_counter: 0.32,
  drop_shot: 0.3,
  spin_counter: 0.32,
  perfect_timing: 0.28,
  drive: 0.24,
};

export function getActionDuration(type: PaddleActionType): number {
  return ACTION_DURATIONS[type] ?? 0.28;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Fast attack, smooth elastic-free follow-through returning to 0 at t=1. */
function punchBell(t: number, peakT = 0.26): number {
  const c = clamp01(t);
  if (c <= peakT) {
    const u = c / Math.max(0.001, peakT);
    return Math.sin(u * Math.PI * 0.5);
  }
  const u = (c - peakT) / Math.max(0.001, 1 - peakT);
  return Math.cos(u * Math.PI * 0.5) * (1 - u * 0.22);
}

/** Asymmetric impulse curve with quick wind-up before peak follow-through. */
function whipCurve(t: number): number {
  const c = clamp01(t);
  if (c < 0.22) {
    return -0.28 * Math.sin((c / 0.22) * Math.PI);
  }
  const u = (c - 0.22) / 0.78;
  return Math.sin(Math.min(1, u * 1.15) * Math.PI) * (1 - u * 0.15);
}

export function evaluateActionMotion(
  type: PaddleActionType,
  t01: number,
  dirSign = 1,
): MotionOffset {
  const t = clamp01(t01);
  if (t >= 1) {
    return { pos: { x: 0, y: 0, z: 0 }, rot: { x: 0, y: 0, z: 0 } };
  }
  const d = dirSign >= 0 ? 1 : -1;
  const bell = punchBell(t, 0.25);
  const late = punchBell(t, 0.34);
  const whip = whipCurve(t);

  switch (type) {
    case 'serve_toss':
      return {
        pos: { x: 0, y: 0.048 * bell, z: 0.024 * bell },
        rot: { x: -0.32 * bell, y: 0, z: -0.14 * d * bell },
      };

    case 'serve_topspin':
      return {
        pos: { x: 0.028 * d * whip, y: 0.068 * late, z: 0.088 * whip },
        rot: { x: 0.48 * whip, y: 0.22 * d * whip, z: -0.18 * d * late },
      };

    case 'serve_backspin':
      return {
        pos: { x: 0.015 * d * bell, y: -0.042 * bell, z: 0.072 * bell },
        rot: { x: -0.78 * bell, y: 0.14 * d * bell, z: 0.12 * d * bell },
      };

    case 'serve_sidespin':
      return {
        pos: { x: -0.076 * d * whip, y: 0.018 * bell, z: 0.065 * bell },
        rot: { x: -0.22 * bell, y: -0.58 * d * whip, z: 0.62 * d * late },
      };

    case 'serve_perfect':
      return {
        pos: { x: 0.042 * d * whip, y: 0.082 * late, z: 0.115 * whip },
        rot: { x: 0.62 * whip, y: 0.28 * d * whip, z: -0.24 * d * late },
      };

    case 'ultimate':
      return {
        pos: { x: 0.056 * d * whip, y: 0.095 * late, z: 0.145 * whip },
        rot: { x: 0.78 * whip, y: 0.36 * d * whip, z: -0.32 * d * late },
      };

    case 'chance_killer':
      return {
        pos: { x: 0.048 * d * whip, y: 0.065 * bell, z: 0.135 * whip },
        rot: { x: 0.72 * whip, y: 0.28 * d * whip, z: -0.22 * d * bell },
      };

    case 'banana_flick':
      return {
        pos: { x: 0.068 * d * whip, y: 0.058 * late, z: 0.092 * bell },
        rot: { x: 0.34 * late, y: 0.62 * d * whip, z: -0.78 * d * late },
      };

    case 'frost_chop':
      return {
        pos: { x: -0.022 * d * bell, y: -0.078 * late, z: 0.068 * bell },
        rot: { x: -0.92 * bell, y: -0.16 * d * bell, z: 0.22 * d * late },
      };

    case 'trick_shot': {
      // Feint one direction early, snap wrist hard the opposite way mid-swing
      const swing = Math.sin(t * Math.PI * 2) * (1 - t * 0.45);
      return {
        pos: { x: -0.062 * d * swing, y: 0.024 * bell, z: 0.078 * bell },
        rot: { x: 0.22 * bell, y: -0.72 * d * swing, z: 0.34 * d * swing },
      };
    }

    case 'gravity_well':
      return {
        pos: { x: -0.058 * d * whip, y: 0.032 * bell, z: 0.095 * whip },
        rot: { x: 0.28 * bell, y: -0.56 * d * whip, z: 0.44 * d * late },
      };

    case 'net_cord_magic':
      return {
        pos: { x: 0, y: 0.012 * bell, z: 0.038 * bell },
        rot: { x: -0.28 * bell, y: 0.1 * d * bell, z: 0.08 * d * bell },
      };

    case 'power_counter':
      return {
        pos: { x: 0.038 * d * whip, y: 0.055 * late, z: 0.118 * whip },
        rot: { x: 0.56 * whip, y: 0.24 * d * whip, z: -0.2 * d * late },
      };

    case 'drop_shot': {
      const cushion = t < 0.32 ? -Math.sin((t / 0.32) * Math.PI) : Math.sin(((t - 0.32) / 0.68) * Math.PI);
      return {
        pos: { x: 0, y: -0.024 * bell, z: 0.034 * cushion },
        rot: { x: -0.62 * bell, y: 0, z: 0.08 * d * bell },
      };
    }

    case 'spin_counter':
      return {
        pos: { x: 0.03 * d * whip, y: 0.052 * late, z: 0.096 * whip },
        rot: { x: 0.46 * whip, y: 0.22 * d * bell, z: -0.26 * d * late },
      };

    case 'perfect_timing':
      return {
        pos: { x: 0.022 * d * bell, y: 0.046 * bell, z: 0.085 * bell },
        rot: { x: 0.42 * bell, y: 0.16 * d * bell, z: -0.14 * d * bell },
      };

    case 'drive':
    default:
      return {
        pos: { x: 0.016 * d * bell, y: 0.03 * bell, z: 0.064 * bell },
        rot: { x: 0.3 * bell, y: 0.12 * d * bell, z: -0.08 * d * bell },
      };
  }
}

export function evaluateStancePose(
  stance: PaddleStanceState,
  nowSec: number,
): MotionOffset {
  const handSign = stance.handedness === 'left' ? -1 : 1;
  const breath = Math.sin(nowSec * 3.1) * 0.005;

  if (stance.phase === 'serve_ready') {
    return {
      pos: { x: 0, y: -0.012 + breath, z: -0.014 },
      rot: { x: -0.14, y: 0.06 * handSign, z: 0.08 * handSign },
    };
  }

  if (stance.phase === 'serve_toss') {
    switch (stance.spinKey) {
      case 'backspin':
      case 'side_backspin':
        return {
          pos: { x: 0.022 * handSign, y: 0.02 + breath, z: -0.032 },
          rot: { x: -0.44, y: -0.22 * handSign, z: 0.26 * handSign },
        };
      case 'left_sidespin':
        return {
          pos: { x: 0.042 * handSign, y: 0.015 + breath, z: -0.026 },
          rot: { x: -0.1, y: 0.42 * handSign, z: -0.42 * handSign },
        };
      case 'right_sidespin':
        return {
          pos: { x: -0.036 * handSign, y: 0.015 + breath, z: -0.026 },
          rot: { x: -0.1, y: -0.42 * handSign, z: 0.42 * handSign },
        };
      case 'side_topspin':
      case 'topspin':
        return {
          pos: { x: 0.018 * handSign, y: -0.014 + breath, z: -0.036 },
          rot: { x: 0.26, y: 0.16 * handSign, z: -0.2 * handSign },
        };
      default:
        return {
          pos: { x: 0.014 * handSign, y: 0.01 + breath, z: -0.028 },
          rot: { x: -0.08, y: 0.1 * handSign, z: -0.12 * handSign },
        };
    }
  }

  if (stance.phase === 'armed') {
    if (stance.armedSkill === 'frost_chop') {
      return {
        pos: { x: 0, y: 0.014 + breath, z: -0.024 },
        rot: { x: -0.34, y: 0, z: 0.12 * handSign },
      };
    }
    if (stance.armedSkill === 'banana_flick') {
      return {
        pos: { x: -0.022 * handSign, y: 0.008 + breath, z: -0.02 },
        rot: { x: 0.14, y: -0.28 * handSign, z: 0.42 * handSign },
      };
    }
    if (stance.armedSkill === 'ultimate') {
      return {
        pos: { x: 0.012 * handSign, y: 0.018 + breath * 1.4, z: -0.034 },
        rot: { x: 0.28, y: 0.18 * handSign, z: -0.2 * handSign },
      };
    }
    return {
      pos: { x: 0, y: 0.01 + breath, z: -0.02 },
      rot: { x: 0.14, y: -0.16 * handSign, z: 0.16 * handSign },
    };
  }

  return {
    pos: { x: 0, y: 0, z: 0 },
    rot: { x: 0, y: 0, z: 0 },
  };
}
