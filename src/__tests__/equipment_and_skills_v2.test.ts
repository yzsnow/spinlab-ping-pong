import { describe, expect, it } from 'vitest';
import { SoundEngine } from '../audio/SoundEngine';
import { PlayerProfileManager } from '../progression/PlayerProfile';
import { PADDLE_SKINS, RUBBER_SHEETS, getRubberSheet } from '../progression/catalog';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import { FIXED_DT, PADDLE_RADIUS } from '../physics/constants';
import type { BallState, PaddleState } from '../types';

function makePaddle(isForehand = true): PaddleState {
  return {
    pos: { x: isForehand ? 0.12 : -0.12, y: 1.02, z: 1.42 },
    prevPos: { x: isForehand ? 0.12 : -0.12, y: 1.00, z: 1.46 },
    vel: { x: 0.4, y: 1.6, z: -5.4 },
    normal: { x: 0, y: -0.08, z: -0.99 },
    prevNormal: { x: 0, y: -0.08, z: -0.99 },
    radius: PADDLE_RADIUS,
    owner: 'player',
    isForehand,
  };
}

function bounceOnAI(ball: BallState): { bounced: boolean; postVelZ: number; postVelY: number } {
  const cds = { player: 0, ai: 0 };
  let netCd = 0;
  for (let i = 0; i < 480 * 1.8; i++) {
    const prev = vec3Clone(ball.pos);
    integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
    const res = stepCollisions({
      ball,
      prevBallPos: prev,
      paddles: [],
      paddleCooldowns: cds,
      netCooldown: netCd,
      assistLevel: 'casual',
      subDt: FIXED_DT,
    });
    netCd = res.netCooldown;
    if (res.events.some((e) => (e.type === 'table' || e.type === 'table_edge') && e.point.z < 0)) {
      return { bounced: true, postVelZ: ball.vel.z, postVelY: ball.vel.y };
    }
    if (res.events.some((e) => e.type === 'floor')) break;
  }
  return { bounced: false, postVelZ: ball.vel.z, postVelY: ball.vel.y };
}

describe('Equipment v2: Iconic Blades, FH/BH Rubbers, Twiddle Physics & Realistic Audio', () => {
  it('defines 6 iconic blades and 8 distinct rubber sheets with valid stats', () => {
    expect(PADDLE_SKINS.length).toBe(6);
    expect(RUBBER_SHEETS.length).toBe(8);
    expect(PADDLE_SKINS.some((b) => b.name.includes('维斯'))).toBe(true);
    expect(PADDLE_SKINS.some((b) => b.trait.shape === 'cybershape')).toBe(true);
    expect(RUBBER_SHEETS.some((r) => r.codeLabel === 'D09C')).toBe(true);
    expect(RUBBER_SHEETS.some((r) => r.codeLabel === 'BLUE-H3')).toBe(true);
    expect(RUBBER_SHEETS.some((r) => r.codeLabel === 'C8-LP')).toBe(true);
  });

  it('supports independent FH/BH rubber purchase & equipping in PlayerProfile', () => {
    const prof = new PlayerProfileManager();
    prof.resetForTests();
    expect(prof.getData().forehandRubber).toBe('h3_neo');
    expect(prof.getData().backhandRubber).toBe('t05');

    // Insufficient coins blocks unlocking D09C (320)
    expect(prof.buyOrEquipRubber('d09c', 'fh').ok).toBe(false);

    // Earn coins and unlock D09C for FH & C8-LP for BH
    prof.recordArcadeComplete({ score: 4500, targetsHit: 35, maxCombo: 10, maxSpeedKmh: 45 });
    prof.recordArcadeComplete({ score: 4500, targetsHit: 35, maxCombo: 10, maxSpeedKmh: 45 });
    prof.recordArcadeComplete({ score: 4500, targetsHit: 35, maxCombo: 10, maxSpeedKmh: 45 });
    expect(prof.buyOrEquipRubber('d09c', 'fh').ok).toBe(true);
    expect(prof.buyOrEquipRubber('long_pips', 'bh').ok).toBe(true);
    expect(prof.getData().forehandRubber).toBe('d09c');
    expect(prof.getData().backhandRubber).toBe('long_pips');
    // Re-equipping owned rubber to the other side is free
    expect(prof.buyOrEquipRubber('long_pips', 'fh').ok).toBe(true);
    expect(prof.getData().forehandRubber).toBe('long_pips');
  });

  it('reverses heavy incoming spin >100% with C8 long-pips and adds butterfly wobble', () => {
    const ball = createBallState();
    ball.pos = { x: -0.12, y: 1.02, z: 1.39 };
    ball.vel = { x: 0, y: 0.2, z: 4.5 };
    ball.spin = { x: 90, y: 40, z: 0 };
    ball.active = true;

    const c8 = getRubberSheet('long_pips');
    stepCollisions({
      ball,
      prevBallPos: { x: -0.12, y: 1.02, z: 1.35 },
      paddles: [makePaddle(false)],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      forehandRubber: getRubberSheet('h3_neo'),
      backhandRubber: c8,
      subDt: FIXED_DT,
    });
    expect(ball.wobbleStrength).toBeGreaterThan(0.3);
    expect(ball.bounceMod).toBe('dead_drop');
    expect(ball.rubberAiErrorBonus).toBeGreaterThan(0.05);
  });

  it('makes anti-spin absorb fast incoming drives and frost_chop jump backward toward the net', () => {
    // Anti-spin dead-drop absorption
    const antiBall = createBallState();
    antiBall.pos = { x: -0.12, y: 1.02, z: 1.39 };
    antiBall.vel = { x: 0, y: 0.2, z: 7.5 };
    antiBall.spin = { x: 100, y: 0, z: 0 };
    antiBall.active = true;
    const antiHit = stepCollisions({
      ball: antiBall,
      prevBallPos: { x: -0.12, y: 1.02, z: 1.35 },
      paddles: [makePaddle(false)],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      backhandRubber: getRubberSheet('anti_spin'),
      subDt: FIXED_DT,
    });
    expect(antiHit.events.some((e) => e.type === 'paddle' && e.isDropShot)).toBe(true);
    expect(antiBall.bounceMod).toBe('dead_drop');

    // Ghost back-jump chop bounces BACK toward +Z (net)!
    const chopBall = createBallState();
    chopBall.pos = { x: 0.12, y: 1.02, z: 1.39 };
    chopBall.vel = { x: 0, y: 0.2, z: 4.0 };
    chopBall.active = true;
    stepCollisions({
      ball: chopBall,
      prevBallPos: { x: 0.12, y: 1.02, z: 1.35 },
      paddles: [makePaddle(true)],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      activeSkillShot: 'frost_chop',
      subDt: FIXED_DT,
    });
    expect(chopBall.bounceMod).toBe('back_jump');
    const b = bounceOnAI(chopBall);
    expect(b.bounced).toBe(true);
    expect(b.postVelZ).toBeGreaterThan(0); // Jumps back toward the net!
  });

  it('keeps SoundEngine safe across all new acoustic methods', () => {
    const sound = new SoundEngine();
    expect(() => {
      sound.playTableBounce(5.5, false);
      sound.playTableBounce(5.5, true);
      sound.playPaddleHit(8.5, 4.2, { timbre: 'alc', rubberStyle: 'oiled_blue' });
      sound.playPaddleHit(6.5, 2.2, { timbre: 'wood', rubberStyle: 'pips' });
      sound.playPaddleHit(7.0, 1.0, { timbre: 'def', rubberStyle: 'mute' });
      sound.playSpinCounter(10.0, 6.2);
      sound.playTwiddle();
      sound.playEdgeClip();
    }).not.toThrow();
  });
});
