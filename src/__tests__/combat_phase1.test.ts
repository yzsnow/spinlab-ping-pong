import { describe, expect, it } from 'vitest';
import { AIOpponent } from '../game/AIOpponent';
import { PADDLE_SKINS, getSpinStyleWeakness } from '../progression/catalog';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import {
  FIXED_DT,
  PADDLE_RADIUS,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
} from '../physics/constants';
import type { BallState, PaddleState } from '../types';

function makePlayerPaddle(pos = { x: 0.1, y: 1.02, z: 1.42 }, vel = { x: 0.4, y: 2.2, z: -5.4 }): PaddleState {
  return {
    pos: { ...pos },
    prevPos: { x: pos.x, y: pos.y - 0.02, z: pos.z + 0.04 },
    vel: { ...vel },
    normal: { x: 0, y: -0.1, z: -0.99 },
    prevNormal: { x: 0, y: -0.1, z: -0.99 },
    radius: PADDLE_RADIUS,
    owner: 'player',
    isForehand: true,
  };
}

function simulateToTableSide(
  ball: BallState,
  targetSide: 'player' | 'ai',
  maxSeconds = 2.0,
): { landed: boolean; inBounds: boolean; hitNet: boolean; x: number; z: number } {
  const cds = { player: 0, ai: 0 };
  let netCd = 0;
  let hitNet = false;
  const steps = Math.ceil(maxSeconds / FIXED_DT);
  for (let i = 0; i < steps; i++) {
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
    for (const ev of res.events) {
      if (ev.type === 'net') hitNet = true;
      if (ev.type === 'table' || ev.type === 'table_edge') {
        const rightSide = targetSide === 'player' ? ev.point.z > 0 : ev.point.z < 0;
        if (rightSide) {
          const inBounds =
            Math.abs(ev.point.x) <= TABLE_HALF_WIDTH + 0.02 &&
            Math.abs(ev.point.z) <= TABLE_HALF_LENGTH + 0.02;
          return { landed: true, inBounds, hitNet, x: ev.point.x, z: ev.point.z };
        }
      }
      if (ev.type === 'floor') {
        return { landed: false, inBounds: false, hitNet, x: ev.point.x, z: ev.point.z };
      }
    }
  }
  return { landed: false, inBounds: false, hitNet, x: ball.pos.x, z: ball.pos.z };
}

describe('Phase 1 Combat: Posture Break, Chance Balls, Skills & Paddle Archetypes', () => {
  it('defines distinct valid traits on all 6 paddles and weakness hints for all AI styles', () => {
    expect(PADDLE_SKINS.length).toBe(6);
    const ultStyles = new Set<string>();
    const archetypes = new Set<string>();
    for (const skin of PADDLE_SKINS) {
      expect(skin.trait).toBeDefined();
      expect(skin.trait.ultimateName.length).toBeGreaterThan(0);
      expect(skin.trait.passiveName.length).toBeGreaterThan(0);
      expect(skin.trait.energyGainMult).toBeGreaterThan(0.9);
      expect(skin.trait.bulletTimeSec).toBeGreaterThanOrEqual(2.0);
      ultStyles.add(skin.trait.ultimateStyle);
      archetypes.add(skin.trait.archetype);
    }
    expect(ultStyles.size).toBe(6);
    expect(archetypes.size).toBe(6);

    for (const style of ['balanced', 'chopper', 'sidespin', 'fast_drive', 'loop_king'] as const) {
      const w = getSpinStyleWeakness(style);
      expect(w.label.length).toBeGreaterThan(0);
      expect(w.tip.length).toBeGreaterThan(0);
    }
  });

  it('drains AI posture faster on rival weaknesses and triggers guard break', () => {
    // Chopper takes bonus posture damage from drop-shots
    const chopper = new AIOpponent();
    chopper.setSpinStyle('chopper');
    const dropBall = createBallState();
    dropBall.pos = { x: 0, y: 1.02, z: 1.2 };
    dropBall.vel = { x: 0, y: 1.8, z: -3.2 };
    dropBall.spin = { x: 70, y: 0, z: 0 };
    dropBall.isDropShot = true;
    dropBall.active = true;
    const chopRes = chopper.onPlayerShot(dropBall, 'club');
    expect(chopRes.hitWeakness).toBe(true);
    expect(chopRes.postureDamage).toBeGreaterThan(30);

    // Sidespin takes bonus damage on backhand (+X) fast drives
    const sideAI = new AIOpponent();
    sideAI.setSpinStyle('sidespin');
    const backhandBall = createBallState();
    backhandBall.pos = { x: 0.45, y: 1.04, z: 1.2 };
    backhandBall.vel = { x: 0.2, y: 0.8, z: -8.6 };
    backhandBall.active = true;
    const sideRes = sideAI.onPlayerShot(backhandBall, 'club');
    expect(sideRes.hitWeakness).toBe(true);

    // Dragon paddle Fever Smash breaks guard even on Legend AI
    const legend = new AIOpponent();
    legend.setSpinStyle('loop_king');
    const feverBall = createBallState();
    feverBall.pos = { x: -0.45, y: 1.05, z: 1.2 };
    feverBall.vel = { x: 2.2, y: 0.6, z: -9.0 };
    feverBall.isFeverShot = true;
    feverBall.active = true;
    const dragonRes = legend.onPlayerShot(feverBall, 'legend', {
      postureBreakMult: 1.38,
      ultimateStyle: 'dragon',
    });
    expect(dragonRes.brokeGuard).toBe(true);
    expect(legend.getPostureState().broken).toBe(true);
  });

  it('returns a normal low/medium in-bounds shot (never an auto high lob) when AI posture is broken', () => {
    const ai = new AIOpponent();
    ai.setSpinStyle('loop_king');
    const dmgBall = createBallState();
    dmgBall.pos = { x: 0, y: 1.02, z: 1.2 };
    dmgBall.vel = { x: 1.8, y: 0.5, z: -9.0 };
    dmgBall.isFeverShot = true;
    dmgBall.active = true;
    ai.onPlayerShot(dmgBall, 'legend', { postureBreakMult: 1.38, ultimateStyle: 'dragon' });
    expect(ai.getPostureState().broken).toBe(true);

    const returnBall = createBallState();
    returnBall.pos = { x: 0.1, y: 1.02, z: -1.42 };
    returnBall.active = true;
    const popped = ai.applySmartReturn(returnBall, 'legend');
    expect(popped).toBe(false);
    expect(returnBall.isChanceBall).toBe(false);
    expect(ai.getPostureState().broken).toBe(false);

    // Track trajectory height to verify it is NOT a towering high lob
    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let hitNet = false;
    let maxY = returnBall.pos.y;
    let landed = false;
    let inBounds = false;
    const steps = Math.ceil(2.0 / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      const prev = vec3Clone(returnBall.pos);
      integrateBallRK4(returnBall.pos, returnBall.vel, returnBall.spin, FIXED_DT);
      if (returnBall.pos.y > maxY) maxY = returnBall.pos.y;
      const step = stepCollisions({
        ball: returnBall,
        prevBallPos: prev,
        paddles: [],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'casual',
        subDt: FIXED_DT,
      });
      netCd = step.netCooldown;
      for (const ev of step.events) {
        if (ev.type === 'net') hitNet = true;
        if ((ev.type === 'table' || ev.type === 'table_edge') && ev.point.z > 0) {
          landed = true;
          inBounds =
            Math.abs(ev.point.x) <= TABLE_HALF_WIDTH + 0.02 &&
            Math.abs(ev.point.z) <= TABLE_HALF_LENGTH + 0.02;
          break;
        }
        if (ev.type === 'floor') break;
      }
      if (landed) break;
    }
    expect(landed).toBe(true);
    expect(inBounds).toBe(true);
    expect(hitNet).toBe(false);
    expect(maxY).toBeLessThan(1.32);
  });

  it('allows a Golden Chance Ball killer smash to genuinely beat Legend AI', () => {
    const ai = new AIOpponent();
    ai.reset();
    ai.setSpinStyle('loop_king');

    const ball = createBallState();
    ball.pos = { x: 0.1, y: 1.24, z: 1.39 };
    ball.vel = { x: 0, y: -0.2, z: 3.2 };
    ball.active = true;
    ball.isChanceBall = true;

    const pad = makePlayerPaddle({ x: 0.1, y: 1.24, z: 1.42 }, { x: -3.2, y: 1.5, z: -6.5 });
    const cds = { player: 0, ai: 0 };
    let netCd = 0;

    // Trigger player killer smash
    const hit = stepCollisions({
      ball,
      prevBallPos: { x: 0.1, y: 1.24, z: 1.35 },
      paddles: [pad],
      paddleCooldowns: cds,
      netCooldown: netCd,
      assistLevel: 'casual',
      aiPaddlePosX: 0.38,
      aiPaddlePosZ: -1.52,
      subDt: FIXED_DT,
    });
    netCd = hit.netCooldown;
    expect(hit.events.some((e) => e.type === 'paddle' && e.isChanceKiller)).toBe(true);

    ai.onPlayerShot(ball, 'legend', { isChanceKiller: true });

    let aiSaved = false;
    for (let i = 0; i < 480 * 1.4; i++) {
      if (i % 8 === 0) ai.update(8 * FIXED_DT, ball, 'legend', true);
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [ai.getState()],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'casual',
        ignoreAIPaddle: ball.bouncesOnAI < 1,
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      if (res.events.some((e) => e.type === 'paddle' && e.owner === 'ai')) {
        aiSaved = true;
        break;
      }
      if (res.events.some((e) => e.type === 'floor')) break;
    }
    expect(aiSaved).toBe(false);
  });

  it('launches legal short in-bounds drop shots and curving Q trick shots', () => {
    // Drop shot lands short on AI side
    const dropBall = createBallState();
    dropBall.pos = { x: 0.05, y: 1.0, z: 1.39 };
    dropBall.vel = { x: 0, y: 0.2, z: 4.0 };
    dropBall.active = true;
    const dropHit = stepCollisions({
      ball: dropBall,
      prevBallPos: { x: 0.05, y: 1.0, z: 1.35 },
      paddles: [makePlayerPaddle({ x: 0.05, y: 1.0, z: 1.42 }, { x: 0.1, y: 0.6, z: -3.2 })],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      dropShot: true,
      subDt: FIXED_DT,
    });
    expect(dropHit.events.some((e) => e.type === 'paddle' && e.isDropShot)).toBe(true);
    const dropLand = simulateToTableSide(dropBall, 'ai', 1.8);
    expect(dropLand.landed).toBe(true);
    expect(dropLand.inBounds).toBe(true);
    expect(dropLand.hitNet).toBe(false);
    expect(dropLand.z).toBeGreaterThan(-0.78);

    // Trick shot lands in-bounds with high spin
    const trickBall = createBallState();
    trickBall.pos = { x: 0.0, y: 1.02, z: 1.39 };
    trickBall.vel = { x: 0, y: 0.2, z: 4.2 };
    trickBall.active = true;
    const trickHit = stepCollisions({
      ball: trickBall,
      prevBallPos: { x: 0.0, y: 1.02, z: 1.35 },
      paddles: [makePlayerPaddle({ x: 0.0, y: 1.02, z: 1.42 }, { x: 3.0, y: 1.2, z: -5.0 })],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      trickShot: true,
      aiPaddlePosX: 0.35,
      aiPaddlePosZ: -1.48,
      subDt: FIXED_DT,
    });
    expect(trickHit.events.some((e) => e.type === 'paddle' && e.isTrickShot)).toBe(true);
    expect(Math.hypot(trickBall.spin.x, trickBall.spin.y)).toBeGreaterThan(80);
    const trickLand = simulateToTableSide(trickBall, 'ai', 1.8);
    expect(trickLand.landed).toBe(true);
    expect(trickLand.inBounds).toBe(true);
    expect(trickLand.hitNet).toBe(false);
  });

  it('launches all 6 paddle signature ultimates cleanly in-bounds and deep (z <= -0.75)', () => {
    for (const skin of PADDLE_SKINS) {
      const ball = createBallState();
      ball.pos = { x: 0.1, y: 1.04, z: 1.39 };
      ball.vel = { x: 0, y: 0.2, z: 4.4 };
      ball.active = true;
      const res = stepCollisions({
        ball,
        prevBallPos: { x: 0.1, y: 1.04, z: 1.35 },
        paddles: [makePlayerPaddle({ x: 0.1, y: 1.04, z: 1.42 })],
        paddleCooldowns: { player: 0, ai: 0 },
        netCooldown: 0,
        assistLevel: 'casual',
        feverReady: true,
        paddleTrait: skin.trait,
        aiPaddlePosX: 0.2,
        subDt: FIXED_DT,
      });
      expect(res.events.some((e) => e.type === 'paddle' && e.isFeverSmash)).toBe(true);
      expect(ball.isFeverShot).toBe(true);
      const land = simulateToTableSide(ball, 'ai', 1.6);
      expect(land.landed, `paddle=${skin.id}`).toBe(true);
      expect(land.inBounds, `paddle=${skin.id}`).toBe(true);
      expect(land.hitNet, `paddle=${skin.id}`).toBe(false);
      expect(land.z, `paddle=${skin.id}`).toBeLessThanOrEqual(-0.75);
    }
  });
});
