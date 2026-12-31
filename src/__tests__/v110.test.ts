import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../types';
import { TUTORIAL_LESSONS, TutorialMode } from '../game/TutorialMode';
import { MatchMode } from '../game/MatchMode';
import { ReplayManager } from '../game/ReplayManager';
import { PlayerProfileManager } from '../progression/PlayerProfile';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import { FIXED_DT, PADDLE_RADIUS } from '../physics/constants';
import type { PaddleState } from '../types';

describe('SpinLab v1.1.0 Core Features', () => {
  it('sets expected desktop defaults (fullscreen on, auto quality, realisticSpin off, replay on)', () => {
    expect(DEFAULT_SETTINGS.fullscreen).toBe(true);
    expect(DEFAULT_SETTINGS.graphicsQuality).toBe('auto');
    expect(DEFAULT_SETTINGS.fpsLimit).toBe(0);
    expect(DEFAULT_SETTINGS.realisticSpin).toBe(false);
    expect(DEFAULT_SETTINGS.replayEnabled).toBe(true);
  });

  it('progresses through all 5 tutorial lessons and awards coins only on first clear', () => {
    const tut = new TutorialMode();
    const prof = new PlayerProfileManager();
    prof.resetForTests();
    const startCoins = prof.getData().coins;

    expect(TUTORIAL_LESSONS.length).toBe(5);
    tut.startLesson(0);
    for (let i = 0; i < 4; i++) {
      expect(tut.recordProgress(1)).toBe(false);
    }
    expect(tut.recordProgress(1)).toBe(true);
    expect(tut.lessonCleared).toBe(true);

    const first = prof.recordTutorialComplete(0, 40);
    expect(first.firstClear).toBe(true);
    expect(first.coinsEarned).toBe(40);
    expect(prof.getData().coins).toBe(startCoins + 40);

    const repeat = prof.recordTutorialComplete(0, 40);
    expect(repeat.firstClear).toBe(false);
    expect(repeat.coinsEarned).toBe(0);
    expect(prof.getData().coins).toBe(startCoins + 40);
  });

  it('allows far-side human P2 to toss and perform a legal own-side-bounce serve in versus mode', () => {
    const match = new MatchMode();
    match.setHumanP2(true);
    match.server = 'ai';
    match.phase = 'SERVE_READY';

    const ball = createBallState();
    expect(match.triggerPlayerToss(ball, 0.05, -1.44)).toBe(true);
    expect(match.phase).toBe('SERVE_TOSS');

    for (let i = 0; i < 16; i++) {
      match.tick(1 / 60, ball, 0.05);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60);
    }

    const res = match.strikeTossedBallNow(ball, 0.2, 0.6, 'casual', 'topspin', 'camera');
    expect(res.served).toBe(true);
    expect(ball.vel.z).toBeGreaterThan(0); // Heading toward P1 (+Z)

    let landedOnPlayer = false;
    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    for (let i = 0; i < 480 * 2.0; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const col = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'casual',
        subDt: FIXED_DT,
      });
      netCd = col.netCooldown;
      if (col.events.some((e) => (e.type === 'table' || e.type === 'table_edge') && e.point.z > 0)) {
        landedOnPlayer = true;
        break;
      }
    }
    expect(ball.bouncesOnAI).toBeGreaterThanOrEqual(1);
    expect(landedOnPlayer).toBe(true);
  });

  it('supports P2 human return & Fever Smash toward +Z in versus mode', () => {
    const ball = createBallState();
    ball.pos = { x: 0.05, y: 1.02, z: -1.39 };
    ball.vel = { x: 0, y: 0.2, z: -4.2 };
    ball.active = true;

    const p2Pad: PaddleState = {
      pos: { x: 0.05, y: 1.02, z: -1.42 },
      prevPos: { x: 0.05, y: 1.0, z: -1.46 },
      vel: { x: 0.4, y: 2.2, z: 5.5 },
      normal: { x: 0, y: 0.08, z: 1 },
      prevNormal: { x: 0, y: 0.08, z: 1 },
      radius: PADDLE_RADIUS,
      owner: 'ai',
      isForehand: true,
    };

    const res = stepCollisions({
      ball,
      prevBallPos: { x: 0.05, y: 1.02, z: -1.36 },
      paddles: [p2Pad],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      isP2Human: true,
      p2FeverReady: true,
      subDt: FIXED_DT,
    });

    expect(res.events.some((e) => e.type === 'paddle' && e.owner === 'ai' && e.isFeverSmash)).toBe(true);
    expect(ball.vel.z).toBeGreaterThan(0); // Blasts forward toward P1 (+Z)
  });

  it('records and plays back highlight slow-mo replays accurately', () => {
    const replay = new ReplayManager();
    const ball = createBallState();
    ball.active = true;
    const p1: PaddleState = {
      pos: { x: 0, y: 1, z: 1.42 },
      prevPos: { x: 0, y: 1, z: 1.42 },
      vel: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: -1 },
      prevNormal: { x: 0, y: 0, z: -1 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };
    const p2: PaddleState = { ...p1, pos: { x: 0, y: 1, z: -1.42 }, owner: 'ai' };

    for (let i = 0; i < 60; i++) {
      ball.pos.z = -1.0 + i * 0.03;
      replay.record(1 / 60, ball, p1, p2);
    }

    replay.noteShot(66, true);
    expect(replay.maybeStartHighlightReplay(6, false, false)).toBe(true);
    expect(replay.isPlaying()).toBe(true);
    const frame = replay.step(0.1);
    expect(frame).not.toBeNull();
    replay.skip();
    expect(replay.isPlaying()).toBe(false);
  });
});
