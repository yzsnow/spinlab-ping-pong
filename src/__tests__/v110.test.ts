import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../types';
import { TUTORIAL_LESSONS, TutorialMode } from '../game/TutorialMode';
import { MatchMode } from '../game/MatchMode';
import { PracticeMode } from '../game/PracticeMode';
import { ArcadeMode } from '../game/ArcadeMode';
import { AIOpponent } from '../game/AIOpponent';
import { ReplayManager } from '../game/ReplayManager';
import { PlayerProfileManager } from '../progression/PlayerProfile';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import { BALL_RADIUS, FIXED_DT, PADDLE_RADIUS, TABLE_HEIGHT } from '../physics/constants';
import type { AIDifficulty, AISpinStyle, PaddleState, ServeSpinKey } from '../types';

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

    replay.noteShot(76, true);
    expect(replay.maybeStartHighlightReplay(6, false, false)).toBe(true);
    expect(replay.isPlaying()).toBe(true);
    const frameA = replay.step(0.016);
    const frameB = replay.step(0.016);
    expect(frameA).not.toBeNull();
    expect(frameB).not.toBeNull();
    // Smooth linear interpolation moves ballPos on every slow-mo frame (no stepping!)
    expect(frameB!.ballPos.z).toBeGreaterThan(frameA!.ballPos.z);
    replay.skip();
    expect(replay.isPlaying()).toBe(false);

    // Next ordinary point right after replay must NOT re-trigger (flags reset + cooldown active)
    for (let i = 0; i < 45; i++) {
      ball.pos.z = -1.0 + i * 0.03;
      replay.record(1 / 60, ball, p1, p2);
    }
    expect(replay.maybeStartHighlightReplay(4, false, false)).toBe(false);
    // Even a highlight shot inside the 3-point cooldown window must wait
    for (let i = 0; i < 45; i++) {
      ball.pos.z = -1.0 + i * 0.03;
      replay.record(1 / 60, ball, p1, p2);
    }
    replay.noteShot(78, true);
    expect(replay.maybeStartHighlightReplay(5, false, false)).toBe(false);
  });

  it('ends point immediately when ball rests or stalls on the table', () => {
    // 1. Resting ball during RALLY
    const matchRally = new MatchMode();
    matchRally.phase = 'RALLY';
    const ball1 = createBallState();
    ball1.active = true;
    ball1.resting = true;
    ball1.lastHitBy = 'ai';
    ball1.bouncesOnPlayer = 1;
    matchRally.tick(0.016, ball1, 0);
    expect(matchRally.phase).toBe('POINT_END');
    expect(matchRally.aiScore).toBe(1);

    // 2. Slow low-speed ball rolling/stalling on table during SERVE_IN_FLIGHT (<0.5s, NOT 8.5s)
    const matchServe = new MatchMode();
    matchServe.phase = 'SERVE_IN_FLIGHT';
    matchServe.server = 'player';
    const ball2 = createBallState();
    ball2.active = true;
    ball2.resting = false;
    ball2.pos = { x: 0.05, y: TABLE_HEIGHT + BALL_RADIUS + 0.005, z: 0.3 };
    ball2.vel = { x: 0.1, y: 0.05, z: 0.12 };
    ball2.bouncesOnPlayer = 1;
    ball2.bouncesOnAI = 0;
    for (let i = 0; i < 30; i++) {
      matchServe.tick(1 / 60, ball2, 0);
    }
    expect(matchServe.phase).toBe('POINT_END');
    expect(matchServe.aiScore).toBe(1);
  });

  it('immediately awards serve fault on net drop or own-side double bounce, and rally fault on own-side hit', () => {
    // Serve hits net and drops back onto server's own side
    const m1 = new MatchMode();
    m1.phase = 'SERVE_IN_FLIGHT';
    m1.server = 'player';
    const b1 = createBallState();
    b1.hitNet = true;
    b1.bouncesOnPlayer = 1;
    m1.handleCollisionEvent(
      { type: 'table', point: { x: 0, y: TABLE_HEIGHT, z: 0.4 }, impactSpeed: 1, tangentialSpeed: 0 },
      b1,
    );
    expect(m1.phase).toBe('POINT_END');
    expect(m1.aiScore).toBe(1);

    // Serve bounces twice on server's own side
    const m2 = new MatchMode();
    m2.phase = 'SERVE_IN_FLIGHT';
    m2.server = 'player';
    const b2 = createBallState();
    b2.bouncesOnPlayer = 2;
    m2.handleCollisionEvent(
      { type: 'table', point: { x: 0, y: TABLE_HEIGHT, z: 0.5 }, impactSpeed: 1, tangentialSpeed: 0 },
      b2,
    );
    expect(m2.phase).toBe('POINT_END');
    expect(m2.aiScore).toBe(1);

    // Rally shot hits striker's OWN side of the table
    const m3 = new MatchMode();
    m3.phase = 'RALLY';
    const b3 = createBallState();
    b3.lastHitBy = 'player';
    b3.bouncesOnPlayer = 1;
    m3.handleCollisionEvent(
      { type: 'table', point: { x: 0, y: TABLE_HEIGHT, z: 0.6 }, impactSpeed: 2, tangentialSpeed: 0 },
      b3,
    );
    expect(m3.phase).toBe('POINT_END');
    expect(m3.aiScore).toBe(1);
  });

  it('prevents AI from volleying in mid-air before table bounce and ignores long out balls', () => {
    const ai = new AIOpponent();
    ai.reset();

    // Long out ball flying over AI table without bouncing
    const longBall = createBallState();
    longBall.pos = { x: 0, y: 1.15, z: 0.8 };
    longBall.vel = { x: 0, y: 1.4, z: -8.5 };
    longBall.active = true;
    longBall.lastHitBy = 'player';
    longBall.bouncesOnAI = 0;

    let hitMidAir = false;
    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    for (let i = 0; i < 480 * 0.8; i++) {
      if (i % 8 === 0) ai.update(8 * FIXED_DT, longBall, 'legend', true);
      const prev = vec3Clone(longBall.pos);
      integrateBallRK4(longBall.pos, longBall.vel, longBall.spin, FIXED_DT);
      const res = stepCollisions({
        ball: longBall,
        prevBallPos: prev,
        paddles: [ai.getState()],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'casual',
        ignoreAIPaddle: longBall.bouncesOnAI < 1,
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      if (res.events.some((e) => e.type === 'paddle' && e.owner === 'ai')) {
        hitMidAir = true;
        break;
      }
      if (longBall.pos.z < -2.4) break;
    }
    expect(hitMidAir).toBe(false);
    expect(ai.getState().pos.z).toBeLessThanOrEqual(-1.42);
  });

  it('does not auto-strike a tossed serve in mouse mode when cursor is stationary', () => {
    const match = new MatchMode();
    const ball = createBallState();
    expect(match.triggerPlayerToss(ball, 0, 1.42)).toBe(true);
    for (let i = 0; i < 15; i++) {
      match.tick(1 / 60, ball, 0);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60);
    }
    const stationaryMousePad: PaddleState = {
      pos: { x: 0, y: ball.pos.y, z: 1.42 },
      prevPos: { x: 0, y: ball.pos.y, z: 1.42 },
      vel: { x: 0, y: 0, z: -3.6 }, // idle mouse vel.z is always -3.6
      normal: { x: 0, y: 0.08, z: -1 },
      prevNormal: { x: 0, y: 0.08, z: -1 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };
    const res = match.tryHitTossedServe(ball, stationaryMousePad, 'casual', 'none', 'mouse');
    expect(res.served).toBe(false);
    expect(match.phase).toBe('SERVE_TOSS');
  });

  it('recovers PracticeMode and ArcadeMode cleanly when a ball rests on the table', () => {
    const practice = new PracticeMode();
    const pBall = createBallState();
    practice.fireNow(pBall);
    expect(pBall.active).toBe(true);
    pBall.resting = true;
    practice.tick(0.016, pBall);
    expect(pBall.active).toBe(false);

    const arcade = new ArcadeMode();
    const aBall = createBallState();
    arcade.feedBall(aBall);
    expect(aBall.active).toBe(true);
    aBall.resting = true;
    arcade.tick(0.016, aBall);
    expect(aBall.active).toBe(false);
  });

  it('guarantees every player serve bounces on own side first across all toss heights and mouse swing speeds', () => {
    const startYs = [0.96, 1.08, 1.22, 1.32, 1.42];
    const vyPads = [-2.0, 0.0, 1.2, 3.6, 5.5];
    const perfects = [false, true];
    const failures: string[] = [];

    for (const sy of startYs) {
      for (const vy of vyPads) {
        for (const isHigh of perfects) {
          const match = new MatchMode();
          const ball = createBallState();
          match.triggerPlayerToss(ball, 0, 1.42, false, isHigh);
          for (let i = 0; i < (isHigh ? 24 : 18); i++) {
            match.tick(1 / 60, ball, 0);
          }
          ball.pos = { x: 0, y: sy, z: 1.40 };
          const res = match.strikeTossedBallNow(ball, 0, vy, 'casual', 'none', 'mouse', false);
          expect(res.served).toBe(true);
          const cds = { player: 0, ai: 0 };
          let netCd = 0;
          let firstSide: string | null = null;
          for (let i = 0; i < 480 * 1.6; i++) {
            const prev = vec3Clone(ball.pos);
            integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT, false);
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
            const tbl = col.events.find((e) => e.type === 'table' || e.type === 'table_edge');
            if (tbl) {
              firstSide = tbl.point.z >= 0 ? 'player' : 'ai';
              break;
            }
            if (col.events.some((e) => e.type === 'floor')) {
              firstSide = 'floor';
              break;
            }
          }
          if (firstSide !== 'player') {
            failures.push(`sy=${sy} vy=${vy} isHigh=${isHigh} -> firstSide=${firstSide} vel=${JSON.stringify(ball.vel)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('prevents same-frame player paddle overlap from hijacking a newly launched serve trajectory', () => {
    const match = new MatchMode();
    const ball = createBallState();
    expect(match.triggerPlayerToss(ball, 0, 1.42)).toBe(true);
    for (let i = 0; i < 18; i++) {
      match.tick(1 / 60, ball, 0);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60);
    }
    const res = match.strikeTossedBallNow(ball, 0, 3.6, 'casual', 'none', 'mouse', false);
    expect(res.served).toBe(true);
    const serveVelZ = ball.vel.z;
    const serveVelY = ball.vel.y;

    // Simulate GameEngine setting paddleCooldowns.player = 0.18 right on serve launch
    const overlapPaddle: PaddleState = {
      pos: { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z },
      prevPos: { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z + 0.05 },
      vel: { x: 0, y: 3.6, z: -6.2 },
      normal: { x: 0, y: -0.18, z: -0.98 },
      prevNormal: { x: 0, y: -0.18, z: -0.98 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };
    const col = stepCollisions({
      ball,
      prevBallPos: vec3Clone(ball.pos),
      paddles: [overlapPaddle],
      paddleCooldowns: { player: 0.18, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      subDt: FIXED_DT,
    });
    expect(col.events.some((e) => e.type === 'paddle')).toBe(false);
    expect(ball.vel.z).toBe(serveVelZ);
    expect(ball.vel.y).toBe(serveVelY);
  });

  it('ends MatchMode immediately on unreturnable out-of-play ball or fast flat roll without hitting floor', () => {
    // 1. Out-of-play past baseline (still in mid-air above floor)
    const mOut = new MatchMode();
    mOut.phase = 'RALLY';
    const bOut = createBallState();
    bOut.active = true;
    bOut.lastHitBy = 'ai';
    bOut.bouncesOnPlayer = 1;
    bOut.pos = { x: 0, y: 0.65, z: 2.45 };
    bOut.vel = { x: 0, y: -0.5, z: 2.0 };
    mOut.tick(0.016, bOut, 0);
    expect(mOut.phase).toBe('POINT_END');
    expect(mOut.aiScore).toBe(1);

    // 2. Fast flat roll on table (|vy| < 0.05, planar speed 1.2 m/s) resolves within < 0.25s
    const mRoll = new MatchMode();
    mRoll.phase = 'RALLY';
    const bRoll = createBallState();
    bRoll.active = true;
    bRoll.lastHitBy = 'player';
    bRoll.bouncesOnAI = 1;
    bRoll.pos = { x: 0, y: TABLE_HEIGHT + BALL_RADIUS + 0.001, z: -0.4 };
    bRoll.vel = { x: 1.2, y: 0.0, z: 0.0 };
    for (let i = 0; i < 15; i++) {
      mRoll.tick(1 / 60, bRoll, 0);
    }
    expect(mRoll.phase).toBe('POINT_END');
    expect(mRoll.playerScore).toBe(1);
  });

  it('sets MatchMode phase to MATCH_OVER before invoking onPointResult', () => {
    let observedPhase: string | null = null;
    const match = new MatchMode({
      onPointResult: () => {
        observedPhase = match.phase;
      },
    });
    match.playerScore = 10;
    match.aiScore = 4;
    match.phase = 'RALLY';
    match.awardPoint('player');
    expect(observedPhase).toBe('MATCH_OVER');
  });

  it('finalizes PracticeMode and ArcadeMode immediately on table double-bounce', () => {
    const practice = new PracticeMode();
    const pBall = createBallState();
    practice.fireNow(pBall);
    pBall.bouncesOnPlayer = 2;
    practice.handleCollisionEvent(
      { type: 'table', point: { x: 0, y: TABLE_HEIGHT, z: 0.6 }, impactSpeed: 1, tangentialSpeed: 0 },
      pBall,
    );
    expect(pBall.active).toBe(false);

    const arcade = new ArcadeMode();
    const aBall = createBallState();
    arcade.feedBall(aBall);
    aBall.bouncesOnPlayer = 2;
    arcade.handleCollisionEvent(
      { type: 'table', point: { x: 0, y: TABLE_HEIGHT, z: 0.6 }, impactSpeed: 1, tangentialSpeed: 0 },
      aBall,
    );
    expect(aBall.active).toBe(false);
  });

  it('emits table event and increments bounce counter on soft touchdown in Collision.ts', () => {
    const ball = createBallState();
    ball.active = true;
    ball.pos = { x: 0, y: TABLE_HEIGHT + BALL_RADIUS + 0.001, z: -0.5 };
    ball.vel = { x: 0.2, y: -0.15, z: -0.1 };
    const col = stepCollisions({
      ball,
      prevBallPos: { x: 0, y: TABLE_HEIGHT + BALL_RADIUS + 0.01, z: -0.5 },
      paddles: [],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      subDt: FIXED_DT,
    });
    expect(col.events.some((e) => e.type === 'table')).toBe(true);
    expect(ball.bouncesOnAI).toBe(1);
    expect(ball.vel.y).toBe(0);
  });

  it('clears Fever/Perfect trail flags on every serve, toss, practice feed, and arcade feed', () => {
    const ai = new AIOpponent();
    ai.reset();
    const ball = createBallState();
    ball.isFeverShot = true;
    ball.isPerfectServe = true;
    // Let serve cooldown expire
    ai.update(1.0, ball, 'club', false, false);
    expect(ai.performServe(ball, 'club', false)).toBe(true);
    expect(ball.isFeverShot).toBe(false);
    expect(ball.isPerfectServe).toBe(false);

    const match = new MatchMode();
    ball.isFeverShot = true;
    ball.isPerfectServe = true;
    match.parkBallForPlayerServe(ball, 0, 'player');
    expect(ball.isFeverShot).toBe(false);
    expect(ball.isPerfectServe).toBe(false);

    ball.isFeverShot = true;
    ball.isPerfectServe = true;
    expect(match.triggerPlayerToss(ball, 0, 1.42)).toBe(true);
    expect(ball.isFeverShot).toBe(false);
    expect(ball.isPerfectServe).toBe(false);

    const practice = new PracticeMode();
    ball.isFeverShot = true;
    ball.isPerfectServe = true;
    practice.fireNow(ball, true);
    expect(ball.isFeverShot).toBe(false);
    expect(ball.isPerfectServe).toBe(false);

    const arcade = new ArcadeMode();
    ball.isFeverShot = true;
    ball.isPerfectServe = true;
    arcade.feedBall(ball, true);
    expect(ball.isFeverShot).toBe(false);
    expect(ball.isPerfectServe).toBe(false);
  });

  it('produces 100% legal AI serves across all styles and difficulties with realisticSpin enabled', () => {
    const styles: AISpinStyle[] = ['balanced', 'chopper', 'sidespin', 'loop_king', 'fast_drive'];
    const diffs: AIDifficulty[] = ['rookie', 'club', 'pro', 'legend'];
    const failures: string[] = [];

    for (const style of styles) {
      for (const diff of diffs) {
        for (let trial = 0; trial < 8; trial++) {
          const ai = new AIOpponent();
          ai.reset();
          ai.setSpinStyle(style);
          const ball = createBallState();
          ai.update(1.0, ball, diff, false, true);
          expect(ai.performServe(ball, diff, true)).toBe(true);

          const match = new MatchMode();
          match.server = 'ai';
          match.phase = 'SERVE_IN_FLIGHT';
          const cds = { player: 0, ai: 0 };
          let netCd = 0;
          let firstSide: string | null = null;
          let landedPlayerInBounds = false;

          for (let i = 0; i < 480 * 2.2; i++) {
            const prev = vec3Clone(ball.pos);
            integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT, true);
            const col = stepCollisions({
              ball,
              prevBallPos: prev,
              paddles: [],
              paddleCooldowns: cds,
              netCooldown: netCd,
              assistLevel: 'casual',
              realisticSpin: true,
              subDt: FIXED_DT,
            });
            netCd = col.netCooldown;
            for (const ev of col.events) {
              match.handleCollisionEvent(ev, ball);
              if (ev.type === 'table' || ev.type === 'table_edge') {
                if (firstSide === null) {
                  firstSide = ev.point.z < 0 ? 'ai' : 'player';
                } else if (ev.point.z > 0 && ball.bouncesOnAI === 1 && !ball.hitNet) {
                  landedPlayerInBounds = true;
                }
              }
            }
            if (landedPlayerInBounds || match.phase !== 'SERVE_IN_FLIGHT') break;
            if (ball.pos.y < 0.05 || Math.abs(ball.pos.z) > 2.5) break;
          }

          if (firstSide !== 'ai' || !landedPlayerInBounds || match.phase !== 'SERVE_IN_FLIGHT') {
            failures.push(
              `style=${style} diff=${diff} trial=${trial} first=${firstSide} landed=${landedPlayerInBounds} bouncesAI=${ball.bouncesOnAI} hitNet=${ball.hitNet} phase=${match.phase}`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('produces legal player fancy serves across all spin keys with realisticSpin enabled', () => {
    const keys: ServeSpinKey[] = [
      'none',
      'topspin',
      'backspin',
      'left_sidespin',
      'right_sidespin',
      'side_topspin',
      'side_backspin',
    ];
    const failures: string[] = [];

    for (const key of keys) {
      for (const highToss of [false, true]) {
        const match = new MatchMode();
        const ball = createBallState();
        match.triggerPlayerToss(ball, 0, 1.42, false, highToss);
        for (let i = 0; i < (highToss ? 24 : 18); i++) {
          match.tick(1 / 60, ball, 0);
          integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60, true);
        }
        const res = match.strikeTossedBallNow(ball, 0.3, 1.2, 'casual', key, 'mouse', true);
        expect(res.served).toBe(true);

        const cds = { player: 0, ai: 0 };
        let netCd = 0;
        let firstSide: string | null = null;
        let landedAI = false;

        for (let i = 0; i < 480 * 2.2; i++) {
          const prev = vec3Clone(ball.pos);
          integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT, true);
          const col = stepCollisions({
            ball,
            prevBallPos: prev,
            paddles: [],
            paddleCooldowns: cds,
            netCooldown: netCd,
            assistLevel: 'casual',
            realisticSpin: true,
            subDt: FIXED_DT,
          });
          netCd = col.netCooldown;
          for (const ev of col.events) {
            if (ev.type === 'table' || ev.type === 'table_edge') {
              if (firstSide === null) {
                firstSide = ev.point.z >= 0 ? 'player' : 'ai';
              } else if (ev.point.z < 0 && ball.bouncesOnPlayer === 1 && !ball.hitNet) {
                landedAI = true;
              }
            }
          }
          if (landedAI || ball.pos.y < 0.05 || Math.abs(ball.pos.z) > 2.5) break;
        }
        if (firstSide !== 'player' || !landedAI) {
          failures.push(
            `key=${key} high=${highToss} first=${firstSide} landedAI=${landedAI} bouncesP=${ball.bouncesOnPlayer} hitNet=${ball.hitNet}`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('keeps player rally returns reliably in-bounds under realistic mouse swings and incoming spins', () => {
    const spins = [
      { x: 0, y: 0, z: 0 },
      { x: 95, y: 0, z: 0 }, // heavy topspin toward +Z
      { x: -95, y: 0, z: 0 }, // heavy backspin toward +Z
      { x: 0, y: 95, z: 0 }, // heavy sidespin
      { x: 0, y: -95, z: 0 },
    ];
    const paddleVels = [
      { x: 0, y: 0.4, z: -3.6 }, // stationary block
      { x: 8.0, y: 0.8, z: -5.6 }, // fast horizontal mouse chase right
      { x: -8.0, y: 0.8, z: -5.6 }, // fast horizontal mouse chase left
      { x: 0, y: 3.6, z: -9.0 }, // left-click power swing
      { x: 2.0, y: -0.6, z: -6.2 }, // downward press against topspin
    ];
    const hitPositions = [
      { x: 0, y: 1.0, z: 1.41 },
      { x: 0.55, y: 0.84, z: 1.40 },
      { x: -0.55, y: 0.84, z: 1.40 },
    ];

    for (const realisticSpin of [false, true]) {
      for (const assist of ['casual', 'standard'] as const) {
        let total = 0;
        let inBounds = 0;
        for (const pos of hitPositions) {
          for (const s of spins) {
            for (const pv of paddleVels) {
              total += 1;
              const ball = createBallState();
              ball.pos = { ...pos };
              ball.vel = { x: 0, y: 0.1, z: 4.0 };
              ball.spin = { ...s };
              ball.active = true;
              const pad: PaddleState = {
                pos: { x: pos.x, y: pos.y, z: pos.z + 0.01 },
                prevPos: { x: pos.x, y: pos.y, z: pos.z + 0.04 },
                vel: { ...pv },
                normal: { x: 0, y: 0.08, z: -1 },
                prevNormal: { x: 0, y: 0.08, z: -1 },
                radius: PADDLE_RADIUS,
                owner: 'player',
                isForehand: true,
              };
              stepCollisions({
                ball,
                prevBallPos: { x: pos.x, y: pos.y, z: pos.z - 0.03 },
                paddles: [pad],
                paddleCooldowns: { player: 0, ai: 0 },
                netCooldown: 0,
                assistLevel: assist,
                realisticSpin,
                subDt: FIXED_DT,
              });
              const cds = { player: 0.1, ai: 0 };
              let netCd = 0;
              let landedAI = false;
              for (let i = 0; i < 480 * 1.6; i++) {
                const prev = vec3Clone(ball.pos);
                integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT, realisticSpin);
                const col = stepCollisions({
                  ball,
                  prevBallPos: prev,
                  paddles: [],
                  paddleCooldowns: cds,
                  netCooldown: netCd,
                  assistLevel: assist,
                  realisticSpin,
                  subDt: FIXED_DT,
                });
                netCd = col.netCooldown;
                if (col.events.some((e) => (e.type === 'table' || e.type === 'table_edge') && e.point.z < 0 && !ball.hitNet)) {
                  landedAI = true;
                  break;
                }
                if (ball.pos.y < 0.05 || Math.abs(ball.pos.z) > 2.4) break;
              }
              if (landedAI) inBounds += 1;
            }
          }
        }
        const rate = inBounds / total;
        const minRate = !realisticSpin ? 0.98 : assist === 'casual' ? 0.94 : 0.85;
        expect(rate, `realisticSpin=${realisticSpin} assist=${assist} (${inBounds}/${total})`).toBeGreaterThanOrEqual(minRate);
      }
    }
  });

  it('ends ReplayManager playback cleanly and signals completion with null', () => {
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
    for (let i = 0; i < 45; i++) {
      ball.pos.z = -0.8 + i * 0.02;
      replay.record(1 / 60, ball, p1, p2);
    }
    replay.noteShot(80, true);
    expect(replay.maybeStartHighlightReplay(8, false, false)).toBe(true);
    let sawEnd = false;
    for (let i = 0; i < 300; i++) {
      const f = replay.step(1 / 60);
      if (f === null) {
        sawEnd = true;
        break;
      }
    }
    expect(sawEnd).toBe(true);
    expect(replay.isPlaying()).toBe(false);
  });
});
