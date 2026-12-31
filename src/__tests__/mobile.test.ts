import { describe, expect, it } from 'vitest';
import { GyroController } from '../input/GyroController';
import { PaddleController } from '../input/PaddleController';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import {
  FIXED_DT,
  PADDLE_RADIUS,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
} from '../physics/constants';
import { computeResponsiveCameraRig } from '../render/SceneManager';
import type { PaddleState } from '../types';

describe('Mobile Controls, Portrait 3D Camera & Fever Smash', () => {
  it('frames the entire ping-pong table width without clipping on vertical portrait phones (390x844 & 360x800)', () => {
    for (const [w, h] of [
      [390, 844],
      [360, 800],
      [412, 915],
      [844, 390],
      [1280, 800],
    ]) {
      const rig = computeResponsiveCameraRig(w, h);
      const tanHalfV = Math.tan((rig.fov * Math.PI) / 360);
      const tanHalfH = tanHalfV * rig.aspect;
      const distToTableFront = rig.camZ - 1.37;
      const visibleHalfWidthAtTableFront = distToTableFront * tanHalfH;

      // Table half-width is 0.7625m; visible half-width at table front must leave >=15% margin (>=0.88m) on ALL screens!
      expect(visibleHalfWidthAtTableFront).toBeGreaterThanOrEqual(0.88);
    }
  });

  it('applies thumb-visibility Y offset and converts upward/downward touch swipes into topspin/backspin', () => {
    const ctrl = new PaddleController();
    const project = (nx: number, nyTopDown: number, z: number) => ({
      x: nx * 1.0,
      y: 1.02 - nyTopDown * 0.45,
      z,
    });

    // Stationary finger at screen center (ndcY = 0) should float paddle ABOVE center due to 52px thumb offset
    ctrl.feedSyntheticTouch(0, 0, true, 844);
    for (let i = 0; i < 10; i++) {
      ctrl.update(i * 0.016, 0.016, 'touch', 'right', 1.0, null, {
        projectPointerToZ: project,
      });
    }
    expect(ctrl.getState().pos.y).toBeGreaterThan(1.04);

    // Fast upward swipe (ndcY decreasing from 0.3 -> -0.3) -> strong positive vy (topspin brush) & closed face
    for (let i = 0; i < 6; i++) {
      const t = 0.2 + i * 0.016;
      ctrl.feedSyntheticTouch(0.1, 0.3 - i * 0.12, true, 844);
      ctrl.update(t, 0.016, 'touch', 'right', 1.0, null, { projectPointerToZ: project });
    }
    expect(ctrl.getState().vel.y).toBeGreaterThanOrEqual(4.2);
    expect(ctrl.getState().normal.y).toBeLessThan(0);

    // Fast downward chop swipe (ndcY increasing from -0.2 -> +0.4) -> negative vy (backspin chop) & open face
    for (let i = 0; i < 6; i++) {
      const t = 0.4 + i * 0.016;
      ctrl.feedSyntheticTouch(-0.1, -0.2 + i * 0.12, true, 844);
      ctrl.update(t, 0.016, 'touch', 'right', 1.0, null, { projectPointerToZ: project });
    }
    expect(ctrl.getState().vel.y).toBeLessThanOrEqual(-3.0);
    expect(ctrl.getState().normal.y).toBeGreaterThan(0.2);
  });

  it('maps smartphone gyroscope tilt and wrist-flick acceleration to 3D paddle swing', () => {
    const gyro = new GyroController();
    const ctrl = new PaddleController();

    gyro.feedSyntheticSample({
      beta: 40,
      gamma: 0,
      swingAccel: 0,
      verticalAccel: 0,
      timestampSec: 0,
    });
    gyro.calibrateNeutral();

    // Tilt phone 21 degrees right + wrist flick acceleration 9 m/s^2 upward
    gyro.feedSyntheticSample({
      beta: 45,
      gamma: 21,
      swingAccel: 9.0,
      verticalAccel: 6.5,
      timestampSec: 0.05,
    });

    let pad!: PaddleState;
    for (let i = 1; i <= 8; i++) {
      const pose = gyro.samplePose(0.016, 'right', 1.0);
      pad = ctrl.update(i * 0.016, 0.016, 'gyro', 'right', 1.0, null, { gyroPose: pose }).paddle;
    }

    expect(pad.pos.x).toBeGreaterThan(0.5);
    expect(pad.vel.z).toBeLessThan(-5.5);
    expect(pad.vel.y).toBeGreaterThan(1.5);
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

    for (let i = 0; i < 480 * 1.2; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: feverTriggered ? [] : [paddle],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'standard',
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
