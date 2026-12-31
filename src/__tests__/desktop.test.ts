import { describe, expect, it } from 'vitest';
import { MatchMode } from '../game/MatchMode';
import { PaddleController } from '../input/PaddleController';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import {
  FIXED_DT,
  PADDLE_RADIUS,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
} from '../physics/constants';
import { CAMERA_VIEW_PRESETS, computeResponsiveCameraRig } from '../render/SceneManager';
import type { CameraViewId, PaddleState } from '../types';

describe('Windows Desktop Camera Views, Perfect Serve & Fever Smash', () => {
  it('provides 4 distinct playable camera view presets with valid framing on desktop 1280x800', () => {
    const views: CameraViewId[] = ['standard', 'low', 'high', 'broadcast'];
    const signatures = new Set<string>();

    for (const view of views) {
      const rig = computeResponsiveCameraRig(1280, 800, view);
      expect(CAMERA_VIEW_PRESETS[view].label.length).toBeGreaterThan(0);
      expect(rig.fov).toBeGreaterThanOrEqual(40);
      expect(rig.fov).toBeLessThanOrEqual(60);
      signatures.add(`${rig.camX.toFixed(2)},${rig.camY.toFixed(2)},${rig.camZ.toFixed(2)}`);
    }

    expect(signatures.size).toBe(4);
  });

  it('mouse left-click tosses ball and hitting at apex triggers a PERFECT SERVE', () => {
    const ctrl = new PaddleController();
    const match = new MatchMode();
    const ball = createBallState();

    match.tick(1 / 60, ball, 0);
    expect(match.phase).toBe('SERVE_READY');

    // Step 1: Left-click triggers toss
    ctrl.feedSyntheticMouse(0, 0, true);
    const { paddle, tossTriggered } = ctrl.update(0.02, 0.016, 'mouse', 'right', 1.0, null);
    expect(tossTriggered).toBe(true);
    expect(match.triggerPlayerToss(ball, paddle.pos.x, paddle.pos.z)).toBe(true);
    expect(match.phase).toBe('SERVE_TOSS');
    expect(match.isPerfectTossWindow()).toBe(false);

    // Step 2: Advance ball to apex (~0.30s -> inside perfect window [0.21, 0.46])
    for (let i = 0; i < 18; i++) {
      match.tick(1 / 60, ball, paddle.pos.x);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, 1 / 60);
    }
    expect(match.isPerfectTossWindow()).toBe(true);

    // Step 3: Second click launches PERFECT SERVE with blazing speed & skill flag
    const res = match.strikeTossedBallNow(ball, 1.2, 2.5);
    expect(res.served).toBe(true);
    expect(res.perfect).toBe(true);
    expect(ball.isPerfectServe).toBe(true);
    expect(match.phase).toBe('SERVE_IN_FLIGHT');
  });

  it('unleashes a blazing in-bounds Fever Smash when feverReady is active', () => {
    const ball = createBallState();
    ball.pos = { x: 0.1, y: 1.04, z: 1.39 };
    ball.vel = { x: 0, y: 0.2, z: 4.5 };
    ball.active = true;

    const paddle: PaddleState = {
      pos: { x: 0.1, y: 1.04, z: 1.42 },
      prevPos: { x: 0.1, y: 1.02, z: 1.46 },
      vel: { x: 0.6, y: 3.5, z: -5.5 },
      normal: { x: 0, y: -0.15, z: -0.98 },
      prevNormal: { x: 0, y: -0.15, z: -0.98 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };

    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    let feverTriggered = false;
    let landedInBoundsDeep = false;

    for (let i = 0; i < 480 * 1.4; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: feverTriggered ? [] : [paddle],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'casual',
        feverReady: !feverTriggered,
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;

      for (const ev of res.events) {
        if (ev.type === 'paddle' && ev.isFeverSmash) {
          feverTriggered = true;
          expect(ball.isFeverShot).toBe(true);
        }
        if (feverTriggered && (ev.type === 'table' || ev.type === 'table_edge') && ev.point.z < 0) {
          if (
            Math.abs(ev.point.x) <= TABLE_HALF_WIDTH &&
            ev.point.z >= -TABLE_HALF_LENGTH &&
            ev.point.z <= -0.75
          ) {
            landedInBoundsDeep = true;
          }
        }
      }
      if (landedInBoundsDeep) break;
    }

    expect(feverTriggered).toBe(true);
    expect(landedInBoundsDeep).toBe(true);
  });
});
