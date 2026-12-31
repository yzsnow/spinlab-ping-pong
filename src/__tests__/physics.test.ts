import { describe, expect, it } from 'vitest';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { resolveSurfaceImpact, stepCollisions } from '../physics/Collision';
import {
  BALL_RADIUS,
  FIXED_DT,
  PADDLE_RADIUS,
  REALISTIC_TABLE_FRICTION,
  TABLE_FRICTION,
  TABLE_HEIGHT,
  TABLE_RESTITUTION,
} from '../physics/constants';
import { predictTableLanding } from '../physics/TrajectoryPredictor';
import type { PaddleState } from '../types';

describe('SpinLab 480Hz Ping-Pong Physics', () => {
  it('rebounds from 30.5 cm drop within ITTF regulation range (22–27 cm)', () => {
    const ball = createBallState();
    ball.pos = { x: 0, y: TABLE_HEIGHT + BALL_RADIUS + 0.305, z: 0.5 };
    ball.vel = { x: 0, y: 0, z: 0 };
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.active = true;

    let bounced = false;
    let peakAboveTable = 0;
    const cds = { player: 0, ai: 0 };
    let netCd = 0;

    for (let i = 0; i < 480 * 1.2; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'pro',
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      if (res.events.some((e) => e.type === 'table')) {
        bounced = true;
      }
      if (bounced) {
        const h = ball.pos.y - (TABLE_HEIGHT + BALL_RADIUS);
        if (h > peakAboveTable) peakAboveTable = h;
      }
    }

    expect(bounced).toBe(true);
    expect(peakAboveTable).toBeGreaterThanOrEqual(0.22);
    expect(peakAboveTable).toBeLessThanOrEqual(0.27);
  });

  it('produces authentic Magnus dip (topspin) and float (backspin)', () => {
    const start = { x: 0, y: 0.95, z: 1.2 };
    const initVel = { x: 0, y: 0.5, z: -8 };

    const topLand = predictTableLanding(start, initVel, { x: -250, y: 0, z: 0 });
    const flatLand = predictTableLanding(start, initVel, { x: 0, y: 0, z: 0 });
    const backLand = predictTableLanding(start, initVel, { x: 250, y: 0, z: 0 });

    expect(topLand).not.toBeNull();
    expect(flatLand).not.toBeNull();
    expect(backLand).not.toBeNull();

    // Moving toward -Z: topspin lands closest to net (largest Z), backspin floats farthest (smallest Z)
    expect(topLand!.z).toBeGreaterThan(flatLand!.z);
    expect(flatLand!.z).toBeGreaterThan(backLand!.z);
  });

  it('curves sidespin shots horizontally via Magnus force', () => {
    const start = { x: 0, y: 0.95, z: 1.2 };
    const initVel = { x: 0, y: 0.6, z: -8 };
    const land = predictTableLanding(start, initVel, { x: 0, y: 250, z: 0 });
    expect(land).not.toBeNull();
    // omega = (0, +250, 0), v = (0, 0, -8) -> omega x v = (-2000, 0, 0) => curves toward -X
    expect(land!.x).toBeLessThan(-0.05);
  });

  it('keeps table bounces clean and predictable without harsh spin braking', () => {
    const topV = { x: 0, y: -2.0, z: -5.0 };
    const topS = { x: -120, y: 0, z: 0 };
    resolveSurfaceImpact(topV, topS, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, TABLE_RESTITUTION, TABLE_FRICTION, 0);

    const backV = { x: 0, y: -2.0, z: -5.0 };
    const backS = { x: 120, y: 0, z: 0 };
    resolveSurfaceImpact(backV, backS, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, TABLE_RESTITUTION, TABLE_FRICTION, 0);

    // Light readable spin difference, but no punishing dead-stop braking
    expect(Math.abs(topV.z)).toBeGreaterThanOrEqual(Math.abs(backV.z));
    expect(Math.abs(backV.z)).toBeGreaterThan(4.6);
  });

  it('prevents high-speed (30 m/s) tunneling through thin paddle and net via Swept-CCD', () => {
    // 1. Paddle anti-tunneling
    const ball = createBallState();
    ball.pos = { x: 0, y: 1.0, z: 1.2 };
    ball.vel = { x: 0, y: 0, z: 30 }; // 108 km/h smash toward player paddle
    ball.active = true;

    const paddle: PaddleState = {
      pos: { x: 0, y: 1.0, z: 1.5 },
      prevPos: { x: 0, y: 1.0, z: 1.5 },
      vel: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: -1 },
      prevNormal: { x: 0, y: 0, z: -1 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };

    const cds = { player: 0, ai: 0 };
    let hitPaddle = false;
    let netCd = 0;

    for (let i = 0; i < 40; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const res = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [paddle],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'pro',
        subDt: FIXED_DT,
      });
      netCd = res.netCooldown;
      if (res.events.some((e) => e.type === 'paddle')) {
        hitPaddle = true;
        break;
      }
    }
    expect(hitPaddle).toBe(true);
    expect(ball.vel.z).toBeLessThan(0); // Rebounded back toward opponent

    // 2. Net anti-tunneling
    const netBall = createBallState();
    netBall.pos = { x: 0, y: 0.84, z: 0.25 };
    netBall.vel = { x: 0, y: 0, z: -30 };
    netBall.active = true;
    let hitNet = false;
    for (let i = 0; i < 20; i++) {
      const prev = vec3Clone(netBall.pos);
      integrateBallRK4(netBall.pos, netBall.vel, netBall.spin, FIXED_DT);
      const res = stepCollisions({
        ball: netBall,
        prevBallPos: prev,
        paddles: [],
        paddleCooldowns: { player: 0, ai: 0 },
        netCooldown: 0,
        assistLevel: 'pro',
        subDt: FIXED_DT,
      });
      if (res.events.some((e) => e.type === 'net' || e.type === 'net_cord')) {
        hitNet = true;
        break;
      }
    }
    expect(hitNet).toBe(true);
    expect(netBall.pos.z).toBeGreaterThan(0); // Did not tunnel past net mesh
  });

  it('generates strong topspin when paddle brushes upward', () => {
    const vel = { x: 0, y: 0, z: 2.0 };
    const spin = { x: 0, y: 0, z: 0 };
    // Upward brushing stroke toward -Z
    const paddleVel = { x: 0, y: 6.0, z: -3.0 };
    const normal = { x: 0, y: 0, z: -1 };

    const res = resolveSurfaceImpact(vel, spin, paddleVel, normal, 0.84, 0.78, 0.22);
    expect(res.collided).toBe(true);
    expect(vel.z).toBeLessThan(0);
    // Moving toward -Z -> topspin is negative spin.x
    expect(spin.x).toBeLessThan(-40);
  });

  it('produces stronger table sidespin kick when realisticSpin is enabled', () => {
    // spin.z (roll/side-axis spin) creates lateral contact kick on horizontal table normal (0, 1, 0)
    const arcadeV = { x: 0, y: -2.2, z: -5.0 };
    const arcadeS = { x: 0, y: 0, z: 120 };
    resolveSurfaceImpact(arcadeV, arcadeS, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, TABLE_RESTITUTION, TABLE_FRICTION, 0);

    const realV = { x: 0, y: -2.2, z: -5.0 };
    const realS = { x: 0, y: 0, z: 120 };
    resolveSurfaceImpact(realV, realS, { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, TABLE_RESTITUTION, REALISTIC_TABLE_FRICTION, 0);

    expect(Math.abs(realV.x)).toBeGreaterThan(Math.abs(arcadeV.x) * 2.5);
  });

  it('applies authentic incoming spin reception (backspin drop & sidespin deflection) in realistic mode', () => {
    const runHit = (incomingSpin: { x: number; y: number; z: number }, paddleVel: { x: number; y: number; z: number }) => {
      const ball = createBallState();
      ball.pos = { x: 0, y: 1.0, z: 1.41 };
      ball.vel = { x: 0, y: 0.1, z: 4.0 };
      ball.spin = { ...incomingSpin };
      ball.active = true;
      const paddle: PaddleState = {
        pos: { x: 0, y: 1.0, z: 1.42 },
        prevPos: { x: 0, y: 1.0, z: 1.45 },
        vel: { ...paddleVel },
        normal: { x: 0, y: 0.08, z: -1 },
        prevNormal: { x: 0, y: 0.08, z: -1 },
        radius: PADDLE_RADIUS,
        owner: 'player',
        isForehand: true,
      };
      stepCollisions({
        ball,
        prevBallPos: { x: 0, y: 1.0, z: 1.38 },
        paddles: [paddle],
        paddleCooldowns: { player: 0, ai: 0 },
        netCooldown: 0,
        assistLevel: 'standard',
        realisticSpin: true,
        subDt: FIXED_DT,
      });
      return ball;
    };

    // Incoming backspin toward +Z has negative spin.x -> flat block drops lower than upward lift
    const flatOnBackspin = runHit({ x: -110, y: 0, z: 0 }, { x: 0, y: 0, z: -4.2 });
    const liftOnBackspin = runHit({ x: -110, y: 0, z: 0 }, { x: 0, y: 4.5, z: -4.2 });
    expect(liftOnBackspin.vel.y).toBeGreaterThan(flatOnBackspin.vel.y);

    // Incoming right sidespin vs left sidespin deflects laterally in opposite directions
    const leftSide = runHit({ x: 0, y: -110, z: 0 }, { x: 0, y: 0.8, z: -4.2 });
    const rightSide = runHit({ x: 0, y: 110, z: 0 }, { x: 0, y: 0.8, z: -4.2 });
    expect(rightSide.vel.x).toBeGreaterThan(leftSide.vel.x);
  });
});
