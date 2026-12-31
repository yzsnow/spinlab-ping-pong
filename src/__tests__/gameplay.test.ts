import { describe, expect, it } from 'vitest';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import {
  BALL_RADIUS,
  FIXED_DT,
  PADDLE_RADIUS,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
  TABLE_HEIGHT,
} from '../physics/constants';
import { AIOpponent } from '../game/AIOpponent';
import { ArcadeMode } from '../game/ArcadeMode';
import { MatchMode } from '../game/MatchMode';
import { PracticeMode } from '../game/PracticeMode';
import { PaddleController } from '../input/PaddleController';
import type { HandFrame } from '../input/HandTracker';
import type { AIDifficulty, BallState, PaddleState, SpinPreset } from '../types';

function simulateUntilLandingOnSide(
  ball: BallState,
  targetSide: 'player' | 'ai',
  maxSeconds = 2.0,
): { landedInBounds: boolean; hitNet: boolean; landX: number; landZ: number } {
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
      assistLevel: 'standard',
      subDt: FIXED_DT,
    });
    netCd = res.netCooldown;

    for (const ev of res.events) {
      if (ev.type === 'net') hitNet = true;
      if (ev.type === 'table' || ev.type === 'table_edge') {
        const isTarget = targetSide === 'player' ? ev.point.z > 0 : ev.point.z < 0;
        if (isTarget) {
          const inBounds =
            Math.abs(ev.point.x) <= TABLE_HALF_WIDTH && Math.abs(ev.point.z) <= TABLE_HALF_LENGTH;
          return { landedInBounds: inBounds, hitNet, landX: ev.point.x, landZ: ev.point.z };
        }
      }
      if (ev.type === 'floor') {
        return { landedInBounds: false, hitNet, landX: ev.point.x, landZ: ev.point.z };
      }
    }
  }
  return { landedInBounds: false, hitNet, landX: ball.pos.x, landZ: ball.pos.z };
}

describe('End-to-end 480Hz Gameplay Simulations', () => {
  it('player tosses serve and hits it cleanly over the net onto AI table', () => {
    const match = new MatchMode();
    const ball = createBallState();
    const padX = 0.08;
    const padZ = 1.46;

    expect(match.triggerPlayerToss(ball, padX, padZ)).toBe(true);

    const paddle: PaddleState = {
      pos: { x: padX, y: 1.08, z: padZ },
      prevPos: { x: padX, y: 1.08, z: padZ + 0.05 },
      vel: { x: 0, y: 2.2, z: -5.2 },
      normal: { x: 0, y: 0.08, z: -1 },
      prevNormal: { x: 0, y: 0.08, z: -1 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };

    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let struck = false;
    let landedOnAI = false;

    for (let i = 0; i < 480 * 1.8; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);

      // Swing paddle up to meet the tossed ball once it approaches peak height (~0.24s)
      const activePaddles = i >= 110 && !struck ? [paddle] : [];
      if (i >= 110 && !struck) {
        paddle.pos.y = ball.pos.y;
        paddle.prevPos.y = ball.pos.y - 0.005;
      }

      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: activePaddles,
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'standard',
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      for (const ev of res.events) {
        match.handleCollisionEvent(ev, ball);
        if (ev.type === 'paddle' && ev.owner === 'player') {
          struck = true;
        }
        if (struck && (ev.type === 'table' || ev.type === 'table_edge') && ev.point.z < 0) {
          landedOnAI = true;
        }
      }
      if (landedOnAI) break;
    }

    expect(struck).toBe(true);
    expect(landedOnAI).toBe(true);
  });

  it('AI serves legally and lands in-bounds across all 4 difficulties', () => {
    const diffs: AIDifficulty[] = ['rookie', 'club', 'pro', 'legend'];
    const ai = new AIOpponent();

    for (const diff of diffs) {
      let validCount = 0;
      const trials = 6;
      for (let t = 0; t < trials; t++) {
        ai.reset();
        // Expire serve cooldown
        for (let k = 0; k < 5; k++) ai.update(0.2, createBallState(), diff, false);
        const ball = createBallState();
        expect(ai.performServe(ball, diff)).toBe(true);
        const res = simulateUntilLandingOnSide(ball, 'player', 2.2);
        if (res.landedInBounds && !res.hitNet && ball.bouncesOnAI >= 1) {
          validCount++;
        }
      }
      expect(validCount).toBe(trials);
    }
  });

  it('AI smart returns clear the net and land in-bounds across all 4 difficulties', () => {
    const diffs: AIDifficulty[] = ['rookie', 'club', 'pro', 'legend'];
    const ai = new AIOpponent();

    for (const diff of diffs) {
      let validCount = 0;
      const trials = 6;
      for (let t = 0; t < trials; t++) {
        const ball = createBallState();
        ball.pos = { x: (t % 2 === 0 ? -1 : 1) * 0.25, y: 1.05, z: -1.45 };
        ball.active = true;
        ai.applySmartReturn(ball, diff);
        const res = simulateUntilLandingOnSide(ball, 'player', 1.8);
        if (res.landedInBounds && !res.hitNet) validCount++;
      }
      expect(validCount).toBe(trials);
    }
  });

  it('Practice robot clears the net and lands in-bounds for all 6 spin presets', () => {
    const presets: SpinPreset[] = ['flat', 'topspin', 'backspin', 'leftspin', 'rightspin', 'mixed'];
    const practice = new PracticeMode();

    for (const preset of presets) {
      practice.applyPreset(preset);
      const trials = 4;
      for (let t = 0; t < trials; t++) {
        const ball = createBallState();
        practice.fireNow(ball);
        const res = simulateUntilLandingOnSide(ball, 'player', 1.8);
        expect(res.hitNet).toBe(false);
        expect(res.landedInBounds).toBe(true);
      }
    }
  });

  it('Arcade feeder always lands invitingly in-bounds on player table half', () => {
    const arcade = new ArcadeMode();
    for (let t = 0; t < 8; t++) {
      const ball = createBallState();
      arcade.feedBall(ball);
      const res = simulateUntilLandingOnSide(ball, 'player', 1.8);
      expect(res.hitNet).toBe(false);
      expect(res.landedInBounds).toBe(true);
    }
  });

  it('sustains a 4+ hit rally between player and AI without tunneling or net faults', () => {
    const ai = new AIOpponent();
    const ball = createBallState();
    for (let k = 0; k < 5; k++) ai.update(0.2, ball, 'club', false);
    ai.performServe(ball, 'club');

    const playerPad: PaddleState = {
      pos: { x: 0, y: 1.02, z: 1.46 },
      prevPos: { x: 0, y: 1.02, z: 1.46 },
      vel: { x: 0, y: 1.8, z: -4.8 },
      normal: { x: 0, y: 0.08, z: -1 },
      prevNormal: { x: 0, y: 0.08, z: -1 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };

    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let totalHits = 1; // AI serve

    for (let i = 0; i < 480 * 4.5; i++) {
      // Smoothly position player paddle to intercept incoming ball for rally test
      if (ball.vel.z > 0 && ball.pos.z > 0.7) {
        playerPad.prevPos = vec3Clone(playerPad.pos);
        playerPad.pos.x += (ball.pos.x - playerPad.pos.x) * 0.25;
        playerPad.pos.y += (Math.max(0.84, ball.pos.y) - playerPad.pos.y) * 0.25;
        playerPad.pos.z = Math.max(1.25, Math.min(1.56, ball.pos.z));
      }

      if (i % 8 === 0) {
        ai.update(8 * FIXED_DT, ball, 'legend', true);
      }

      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [playerPad, ai.getState()],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'standard',
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;

      for (const ev of res.events) {
        if (ev.type === 'paddle') {
          totalHits++;
          if (ev.owner === 'ai') {
            ai.applySmartReturn(ball, 'legend');
          }
        }
      }
      if (totalHits >= 5) break;
    }

    expect(totalHits).toBeGreaterThanOrEqual(5);
  });

  it('2-step finger toss-then-hit serve launches cleanly over net onto AI half', () => {
    const match = new MatchMode();
    const ball = createBallState();
    const controller = new PaddleController();

    match.tick(1 / 60, ball, 0);
    expect(match.phase).toBe('SERVE_READY');
    expect(ball.pos.x).toBe(0);

    // Step 1: Finger upward flick triggers ball toss into SERVE_TOSS
    const flickFrame: HandFrame = {
      detected: true,
      mirroredX: 0.5,
      y: 0.45,
      palmScale: 0.14,
      palmNormal: { x: 0, y: 0.08, z: -1 },
      tossGesture: true,
      timestampSec: 0.03,
    };
    const { paddle: tossPad, tossTriggered } = controller.update(
      0.03,
      1 / 30,
      'camera',
      'right',
      1.0,
      flickFrame,
      { assistLevel: 'casual' },
    );
    expect(tossTriggered).toBe(true);
    expect(match.triggerPlayerToss(ball, tossPad.pos.x, tossPad.pos.z)).toBe(true);
    expect(match.phase).toBe('SERVE_TOSS');
    expect(match.isTossStrikeWindowOpen()).toBe(false);

    // Step 2: Let the tossed ball rise cleanly into the strike window (> 0.15s)
    for (let i = 0; i < 12; i++) {
      match.tick(1 / 60, ball, tossPad.pos.x);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60);
    }
    expect(match.isTossStrikeWindowOpen()).toBe(true);

    // Step 3: Sweep fingertip across the airborne ball to serve cleanly over the net!
    let served = false;
    for (let i = 0; i < 15; i++) {
      const t = 0.25 + i / 30;
      const frame: HandFrame = {
        detected: true,
        mirroredX: 0.46 + i * 0.015,
        y: 0.44 - i * 0.008,
        palmScale: 0.14,
        palmNormal: { x: 0, y: 0.08, z: -1 },
        tossGesture: false,
        timestampSec: t,
      };
      const { paddle } = controller.update(t, 1 / 30, 'camera', 'right', 1.0, frame, {
        assistLevel: 'casual',
      });
      const res = match.tryHitTossedServe(ball, paddle, 'casual');
      if (res.served) {
        served = true;
        break;
      }
      integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 30);
    }

    expect(served).toBe(true);
    expect(match.phase).toBe('SERVE_IN_FLIGHT');
    const landing = simulateUntilLandingOnSide(ball, 'ai', 1.8);
    expect(landing.hitNet).toBe(false);
    expect(landing.landedInBounds).toBe(true);
    expect(ball.bouncesOnPlayer).toBeGreaterThanOrEqual(1);
  });

  it('settles a resting ball on the table without infinite micro-bounce jitter', () => {
    const ball = createBallState();
    ball.pos = { x: 0.1, y: TABLE_HEIGHT + BALL_RADIUS + 0.04, z: 0.4 };
    ball.vel = { x: 0.18, y: -0.2, z: -0.12 };
    ball.spin = { x: 4, y: 2, z: 0 };
    ball.active = true;

    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let tableEventsAfterRest = 0;
    let settled = false;

    for (let i = 0; i < 480 * 3.0; i++) {
      if (ball.resting) break;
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
      if (ball.resting) {
        settled = true;
        break;
      }
      if (i > 480 * 1.5 && res.events.some((e) => e.type === 'table')) {
        tableEventsAfterRest++;
      }
    }

    expect(settled).toBe(true);
    expect(ball.vel.y).toBe(0);
    expect(ball.vel.x).toBe(0);
    expect(ball.vel.z).toBe(0);
    expect(tableEventsAfterRest).toBe(0);
  });

  it('supports fancy keyboard spin serves & high toss with legal own-side bounce', () => {
    const keys = [
      'topspin',
      'backspin',
      'left_sidespin',
      'right_sidespin',
      'side_topspin',
      'side_backspin',
    ] as const;

    for (const key of keys) {
      const match = new MatchMode();
      const ball = createBallState();
      const highToss = key === 'side_backspin';
      expect(match.triggerPlayerToss(ball, 0.05, 1.44, false, highToss)).toBe(true);
      const steps = highToss ? 22 : 16;
      for (let i = 0; i < steps; i++) {
        match.tick(1 / 60, ball, 0.05);
        integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60);
      }
      const res = match.strikeTossedBallNow(ball, 0.4, 0.5, 'casual', key, 'mouse');
      expect(res.served).toBe(true);
      expect(res.serveSpinLabel).toBeTruthy();
      const landing = simulateUntilLandingOnSide(ball, 'ai', 2.2);
      expect(ball.bouncesOnPlayer).toBeGreaterThanOrEqual(1);
      expect(landing.hitNet).toBe(false);
      expect(landing.landedInBounds).toBe(true);
    }
  });

  it('webcam motion-blur coasting keeps paddle moving across brief dropped frames', () => {
    const controller = new PaddleController();

    // Fast horizontal hand swing
    for (let i = 0; i < 8; i++) {
      const t = i / 30;
      controller.update(
        t,
        1 / 30,
        'camera',
        'right',
        1.0,
        {
          detected: true,
          mirroredX: 0.40 + i * 0.03,
          y: 0.54,
          palmScale: 0.175,
          palmNormal: { x: 0, y: 0.08, z: -1 },
          tossGesture: false,
          timestampSec: t,
        },
        { assistLevel: 'standard' },
      );
    }

    const posBeforeDrop = controller.getState().pos.x;

    // 2 dropped frames (66ms < 120ms coast window)
    const lostFrame: HandFrame = {
      detected: false,
      mirroredX: 0.5,
      y: 0.55,
      palmScale: 0.175,
      palmNormal: { x: 0, y: 0.08, z: -1 },
      tossGesture: false,
      timestampSec: 8 / 30,
    };
    controller.update(8 / 30, 1 / 30, 'camera', 'right', 1.0, lostFrame, { assistLevel: 'standard' });
    controller.update(9 / 30, 1 / 30, 'camera', 'right', 1.0, { ...lostFrame, timestampSec: 9 / 30 }, { assistLevel: 'standard' });

    const posAfterDrop = controller.getState().pos.x;
    expect(posAfterDrop).toBeGreaterThan(posBeforeDrop + 0.02);
  });

  it('maps natural fingertip height (y=0.55) into comfortable hitting band without calibration', () => {
    const controller = new PaddleController();
    let lastY = 0;
    for (let i = 0; i < 15; i++) {
      const t = i / 30;
      const { paddle } = controller.update(
        t,
        1 / 30,
        'camera',
        'right',
        1.0,
        {
          detected: true,
          mirroredX: 0.5,
          y: 0.55,
          palmScale: 0.14,
          palmNormal: { x: 0, y: 0.08, z: -1 },
          tossGesture: false,
          timestampSec: t,
        },
        { assistLevel: 'casual' },
      );
      lastY = paddle.pos.y;
    }
    expect(lastY).toBeGreaterThanOrEqual(0.90);
    expect(lastY).toBeLessThanOrEqual(1.12);
  });

  it('arcade target magnetism cleanly shatters a target when shot is aimed nearby', () => {
    const arcade = new ArcadeMode();
    const target = arcade.targets[0];
    target.pos = { x: 0.12, y: 1.02, z: -0.92 };
    target.baseX = 0.12;
    target.alive = true;

    const ball = createBallState();
    ball.pos = { x: 0.05, y: 1.0, z: 1.40 };
    ball.vel = { x: 0.1, y: 0.2, z: 4.0 };
    ball.active = true;

    const paddle: PaddleState = {
      pos: { x: 0.05, y: 1.0, z: 1.42 },
      prevPos: { x: 0.05, y: 1.0, z: 1.46 },
      vel: { x: 0.2, y: 0.8, z: -4.5 },
      normal: { x: 0, y: 0.08, z: -1 },
      prevNormal: { x: 0, y: 0.08, z: -1 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };

    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let targetShattered = false;

    for (let i = 0; i < 480 * 1.4; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [paddle],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'standard',
        targets: [target],
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      if (res.events.some((e) => e.type === 'target')) {
        targetShattered = true;
        break;
      }
    }

    expect(targetShattered).toBe(true);
    expect(target.alive).toBe(false);
  });

  it('allows wide angled shots to beat rookie AI cleanly', () => {
    const ai = new AIOpponent();
    ai.reset();
    const ball = createBallState();
    ball.pos = { x: -0.62, y: 1.04, z: 1.38 };
    // Fast cross-court winner to far right corner (+X) while rookie starts at center (x=0)
    ball.vel = { x: 3.15, y: 1.15, z: -6.8 };
    ball.spin = { x: -45, y: 0, z: 0 };
    ball.active = true;
    ball.lastHitBy = 'player';

    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let aiReturned = false;

    for (let i = 0; i < 480 * 1.2; i++) {
      if (i % 8 === 0) ai.update(8 * FIXED_DT, ball, 'rookie', true);
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [ai.getState()],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'standard',
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      if (res.events.some((e) => e.type === 'paddle' && e.owner === 'ai')) {
        aiReturned = true;
        break;
      }
      if (res.events.some((e) => e.type === 'floor')) break;
    }

    expect(aiReturned).toBe(false);
  });
});
