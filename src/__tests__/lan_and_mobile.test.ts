import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { AIOpponent } from '../game/AIOpponent';
import { PaddleController } from '../input/PaddleController';
import { generateQrMatrix, renderQrSvg } from '../net/qrCode';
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

const require = createRequire(import.meta.url);
const { createLanServer } = require('../../electron/lanServer.cjs') as {
  createLanServer: (opts: { distDir: string }) => {
    start: (cfg: Record<string, unknown>) => Promise<{
      ok: boolean;
      port: number;
      roomCode: string;
      primaryUrl: string;
      urls: string[];
      wsUrl: string;
    }>;
    stop: () => Promise<{ ok: boolean }>;
    getInfo: () => Record<string, unknown>;
  };
};

describe('Mobile Compatibility, No Auto-Lob & LAN Multiplayer', () => {
  it('never pops an automatic high lob after repeated heavy rally shots against AI', () => {
    for (const style of ['balanced', 'chopper'] as const) {
      const ai = new AIOpponent();
      ai.reset();
      ai.setSpinStyle(style);

      for (let rally = 0; rally < 10; rally++) {
        const incoming = createBallState();
        incoming.pos = { x: rally % 2 === 0 ? -0.58 : 0.58, y: 1.0, z: 1.2 };
        incoming.vel = { x: 0, y: 1.2, z: -7.5 };
        incoming.spin = { x: -65, y: 0, z: 0 };
        incoming.isDropShot = rally % 3 === 0;
        incoming.isPerfectTiming = true;
        incoming.active = true;
        ai.onPlayerShot(incoming, 'club');

        const ret = createBallState();
        ret.pos = { x: rally % 2 === 0 ? -0.4 : 0.4, y: 1.0, z: -1.42 };
        ret.active = true;
        const popped = ai.applySmartReturn(ret, 'club');
        expect(popped).toBe(false);
        expect(ret.isChanceBall).toBe(false);
        expect(ret.skillColor).toBeUndefined();

        let maxY = ret.pos.y;
        const cds = { player: 0, ai: 0 };
        let netCd = 0;
        for (let i = 0; i < 480; i++) {
          const prev = vec3Clone(ret.pos);
          integrateBallRK4(ret.pos, ret.vel, ret.spin, FIXED_DT);
          if (ret.pos.y > maxY) maxY = ret.pos.y;
          const step = stepCollisions({
            ball: ret,
            prevBallPos: prev,
            paddles: [],
            paddleCooldowns: cds,
            netCooldown: netCd,
            assistLevel: 'casual',
            subDt: FIXED_DT,
          });
          netCd = step.netCooldown;
          if (step.events.some((e) => (e.type === 'table' || e.type === 'table_edge') && e.point.z > 0)) {
            break;
          }
        }
        expect(maxY).toBeLessThan(style === 'chopper' ? 1.58 : 1.45);
      }
    }
  });

  it('frames portrait (390x844) and landscape (844x390) phone viewports cleanly', () => {
    const portrait = computeResponsiveCameraRig(390, 844, 'standard');
    expect(portrait.fov).toBeGreaterThan(50);
    expect(portrait.camZ).toBeGreaterThan(3.2);
    expect(portrait.camY).toBeGreaterThan(1.8);

    const landscape = computeResponsiveCameraRig(844, 390, 'standard');
    expect(landscape.aspect).toBeGreaterThan(2.0);
    expect(landscape.fov).toBe(46);
  });

  it('supports touch drop-shot, touch serve spin override, and touch serve trigger on PaddleController', () => {
    const ctrl = new PaddleController('player', 1.42);
    expect(ctrl.isDropShotRequested()).toBe(false);
    ctrl.setTouchDropShot(true);
    expect(ctrl.isDropShotRequested()).toBe(true);
    expect(ctrl.getRallySpinCommand()).toBe('drop_shot');
    ctrl.setTouchDropShot(false);
    expect(ctrl.isDropShotRequested()).toBe(false);

    ctrl.setTouchServeSpinKey('left_sidespin');
    expect(ctrl.getActiveServeSpinKey()).toBe('left_sidespin');

    ctrl.triggerTouchServe(true);
    const trig = ctrl.consumeServeTrigger();
    expect(trig.triggered).toBe(true);
    expect(trig.highToss).toBe(true);
    expect(ctrl.isTouchMode()).toBe(true);
  });

  it('applies symmetric far-side P2 drop shots and topspin landing legally on +Z half', () => {
    const p2Pad: PaddleState = {
      pos: { x: 0.05, y: 1.0, z: -1.42 },
      prevPos: { x: 0.05, y: 1.0, z: -1.46 },
      vel: { x: 0.1, y: 0.5, z: 3.4 },
      normal: { x: 0, y: 0.08, z: 0.99 },
      prevNormal: { x: 0, y: 0.08, z: 0.99 },
      radius: PADDLE_RADIUS,
      owner: 'ai',
      isForehand: true,
    };

    const ball = createBallState();
    ball.pos = { x: 0.05, y: 1.0, z: -1.39 };
    ball.vel = { x: 0, y: 0.2, z: -4.0 };
    ball.active = true;

    const hit = stepCollisions({
      ball,
      prevBallPos: { x: 0.05, y: 1.0, z: -1.35 },
      paddles: [p2Pad],
      paddleCooldowns: { player: 0, ai: 0 },
      netCooldown: 0,
      assistLevel: 'casual',
      isP2Human: true,
      p2DropShot: true,
      p2RallySpinCommand: 'drop_shot',
      subDt: FIXED_DT,
    });
    expect(hit.events.some((e) => e.type === 'paddle' && e.owner === 'ai' && e.isDropShot)).toBe(true);

    let landed = false;
    let inBounds = false;
    let landZ = 0;
    const cds = { player: 0, ai: 0 };
    let netCd = 0;
    for (let i = 0; i < 480 * 1.8; i++) {
      const prev = vec3Clone(ball.pos);
      integrateBallRK4(ball.pos, ball.vel, ball.spin, FIXED_DT);
      const step = stepCollisions({
        ball,
        prevBallPos: prev,
        paddles: [],
        paddleCooldowns: cds,
        netCooldown: netCd,
        assistLevel: 'casual',
        subDt: FIXED_DT,
      });
      netCd = step.netCooldown;
      for (const ev of step.events) {
        if ((ev.type === 'table' || ev.type === 'table_edge') && ev.point.z > 0) {
          landed = true;
          landZ = ev.point.z;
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
    expect(landZ).toBeLessThan(0.75);
  });

  it('generates valid square QR code matrix and SVG for LAN URLs', () => {
    const url = 'http://192.168.100.123:8765';
    const matrix = generateQrMatrix(url);
    expect(matrix.length).toBeGreaterThanOrEqual(25);
    expect(matrix.length).toBe(matrix[0].length);
    // Top-left finder corner must be dark
    expect(matrix[0][0]).toBe(true);
    expect(matrix[6][6]).toBe(true);
    expect(matrix[3][3]).toBe(true);

    const svg = renderQrSvg(url, 172);
    expect(svg).toContain('<svg');
    expect(svg).toContain('<path');
    expect(svg).toContain('</svg>');
  });

  it('hosts LAN HTTP status API and relays RFC 6455 WebSocket messages bidirectionally', async () => {
    const srv = createLanServer({ distDir: process.cwd() });
    const started = await srv.start({
      hostName: '测试主机',
      targetPoints: 5,
      bestOfGames: 1,
      realisticSpin: false,
      feverEnabled: true,
      port: 0,
    });
    expect(started.ok).toBe(true);
    expect(started.port).toBeGreaterThan(0);
    expect(started.roomCode.length).toBe(4);

    try {
      const statusRes = await fetch(`http://127.0.0.1:${started.port}/api/lan/status`);
      expect(statusRes.ok).toBe(true);
      const status = (await statusRes.json()) as { active: boolean; hostName: string; roomCode: string };
      expect(status.active).toBe(true);
      expect(status.hostName).toBe('测试主机');
      expect(status.roomCode).toBe(started.roomCode);

      const waitMsg = (ws: WebSocket) =>
        new Promise<Record<string, unknown>>((resolve) => {
          ws.addEventListener(
            'message',
            (ev) => resolve(JSON.parse(String(ev.data)) as Record<string, unknown>),
            { once: true },
          );
        });

      const hostWs = new WebSocket(started.wsUrl);
      const hostReady = await waitMsg(hostWs);
      expect(hostReady.type).toBe('lan_host_ready');

      const hostPeerJoinedPromise = waitMsg(hostWs);
      const guestWs = new WebSocket(`ws://127.0.0.1:${started.port}/ws/lan?role=guest`);
      const guestWelcome = await waitMsg(guestWs);
      expect(guestWelcome.type).toBe('lan_welcome');
      expect(guestWelcome.roomCode).toBe(started.roomCode);
      const hostPeerJoined = await hostPeerJoinedPromise;
      expect(hostPeerJoined.type).toBe('peer_joined');

      // Relay guest -> host
      const hostGetsInput = waitMsg(hostWs);
      guestWs.send(JSON.stringify({ type: 'guest_input', p: [0.1, 1.0, -1.42] }));
      const inputMsg = await hostGetsInput;
      expect(inputMsg.type).toBe('guest_input');

      // Relay host -> guest
      const guestGetsState = waitMsg(guestWs);
      hostWs.send(JSON.stringify({ type: 'lan_state', t: 123 }));
      const stateMsg = await guestGetsState;
      expect(stateMsg.type).toBe('lan_state');

      // Reject 3rd client when room is full
      const extraWs = new WebSocket(`ws://127.0.0.1:${started.port}/ws/lan?role=guest`);
      const extraMsg = await waitMsg(extraWs);
      expect(extraMsg.type).toBe('lan_error');
      extraWs.close();

      // Disconnect guest notifies host
      const peerLeftPromise = waitMsg(hostWs);
      guestWs.close();
      const peerLeftMsg = await peerLeftPromise;
      expect(peerLeftMsg.type).toBe('peer_left');
      hostWs.close();
    } finally {
      await srv.stop();
    }
  });
});
