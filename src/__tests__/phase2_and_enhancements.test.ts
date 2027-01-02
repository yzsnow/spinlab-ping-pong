import { describe, expect, it } from 'vitest';
import { MatchMode } from '../game/MatchMode';
import { RoguelikeMode } from '../game/RoguelikeMode';
import { PlayerProfileManager } from '../progression/PlayerProfile';
import { TACTICAL_SKILLS, ULTIMATE_SKILLS } from '../progression/catalog';
import { createBallState, integrateBallRK4, vec3Clone } from '../physics/BallPhysics';
import { stepCollisions } from '../physics/Collision';
import {
  FIXED_DT,
  PADDLE_RADIUS,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
} from '../physics/constants';
import type { BallState, PaddleState, RallySpinCommand } from '../types';

function makePaddle(pos = { x: 0.05, y: 1.02, z: 1.42 }, vel = { x: 0.3, y: 1.8, z: -5.2 }): PaddleState {
  return {
    pos: { ...pos },
    prevPos: { x: pos.x, y: pos.y - 0.02, z: pos.z + 0.04 },
    vel: { ...vel },
    normal: { x: 0, y: -0.08, z: -0.99 },
    prevNormal: { x: 0, y: -0.08, z: -0.99 },
    radius: PADDLE_RADIUS,
    owner: 'player',
    isForehand: true,
  };
}

function landOnAI(ball: BallState): { landed: boolean; inBounds: boolean; hitNet: boolean; z: number } {
  const cds = { player: 0, ai: 0 };
  let netCd = 0;
  let hitNet = false;
  for (let i = 0; i < 480 * 2.0; i++) {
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
        if (ev.point.z < 0) {
          return {
            landed: true,
            inBounds: Math.abs(ev.point.x) <= TABLE_HALF_WIDTH + 0.02 && Math.abs(ev.point.z) <= TABLE_HALF_LENGTH + 0.02,
            hitNet,
            z: ev.point.z,
          };
        }
      }
      if (ev.type === 'floor') return { landed: false, inBounds: false, hitNet, z: ev.point.z };
    }
  }
  return { landed: false, inBounds: false, hitNet, z: ball.pos.z };
}

describe('Phase 2 & Enhancements: BO3/BO5, Spin Counter, Skill Loadout & Roguelike Mode', () => {
  it('manages BO3 major/minor games score, server alternation, history, and MATCH_OVER', () => {
    const match = new MatchMode();
    match.configureMatch(5, '测试对手', 3); // BO3, 5 points per game
    match.reset();

    // Game 1: player wins 5-0
    for (let i = 0; i < 5; i++) {
      match.phase = 'RALLY';
      match.awardPoint('player');
    }
    expect(match.phase).toBe('GAME_END');
    expect(match.playerGames).toBe(1);
    expect(match.aiGames).toBe(0);
    expect(match.gameHistory).toEqual([{ player: 5, ai: 0 }]);

    // Advance to Game 2: server flips to AI, minor scores reset
    match.advanceToNextGame();
    expect(match.phase).toBe('SERVE_READY');
    expect(match.server).toBe('ai');
    expect(match.playerScore).toBe(0);
    expect(match.aiScore).toBe(0);

    // Game 2: AI wins 5-2
    for (let i = 0; i < 2; i++) {
      match.phase = 'RALLY';
      match.awardPoint('player');
    }
    for (let i = 0; i < 5; i++) {
      match.phase = 'RALLY';
      match.awardPoint('ai');
    }
    expect(match.phase).toBe('GAME_END');
    expect(match.playerGames).toBe(1);
    expect(match.aiGames).toBe(1);

    // Game 3: player wins 5-3 -> MATCH_OVER
    match.advanceToNextGame();
    expect(match.server).toBe('player');
    for (let i = 0; i < 3; i++) {
      match.phase = 'RALLY';
      match.awardPoint('ai');
    }
    for (let i = 0; i < 5; i++) {
      match.phase = 'RALLY';
      match.awardPoint('player');
    }
    expect(match.phase).toBe('MATCH_OVER');
    expect(match.winner).toBe('player');
    expect(match.playerGames).toBe(2);
    expect(match.gameHistory.length).toBe(3);
  });

  it('intercepts loss with Guard Shield and awards +2 on Double-Point Golden Ball', () => {
    let shieldActive = true;
    const match = new MatchMode({
      onTryPlayerShieldSave: () => {
        if (!shieldActive) return false;
        shieldActive = false;
        return true;
      },
    });
    match.phase = 'RALLY';
    match.awardPoint('ai'); // Saved by shield!
    expect(match.aiScore).toBe(0);
    expect(match.phase).toBe('RALLY');

    match.nextPlayerPointBonus = 1; // Double point!
    match.awardPoint('player');
    expect(match.playerScore).toBe(2);
    expect(match.nextPlayerPointBonus).toBe(0);
  });

  it('executes active spin shots in-bounds and triggers spin counter against heavy incoming spin', () => {
    const cmds: RallySpinCommand[] = ['topspin', 'backspin_chop', 'left_sidespin', 'right_sidespin'];
    for (const cmd of cmds) {
      const ball = createBallState();
      ball.pos = { x: 0.05, y: 1.02, z: 1.39 };
      ball.vel = { x: 0, y: 0.2, z: 4.2 };
      ball.spin = { x: -85, y: 0, z: 0 }; // heavy incoming backspin
      ball.active = true;

      const res = stepCollisions({
        ball,
        prevBallPos: { x: 0.05, y: 1.02, z: 1.35 },
        paddles: [makePaddle()],
        paddleCooldowns: { player: 0, ai: 0 },
        netCooldown: 0,
        assistLevel: 'casual',
        rallySpinCommand: cmd,
        subDt: FIXED_DT,
      });
      const hit = res.events.find((e) => e.type === 'paddle');
      expect(hit, cmd).toBeDefined();
      if (cmd === 'topspin' || cmd === 'backspin_chop') {
        expect(hit!.isSpinCounter, cmd).toBe(true);
      }
      const land = landOnAI(ball);
      expect(land.landed, cmd).toBe(true);
      expect(land.inBounds, cmd).toBe(true);
      expect(land.hitNet, cmd).toBe(false);
    }
  });

  it('supports expanded tactical skills (including net_cord_magic and banana_flick) and loadout auto-swap', () => {
    expect(TACTICAL_SKILLS.length).toBe(8);
    expect(ULTIMATE_SKILLS.length).toBe(7);

    const prof = new PlayerProfileManager();
    prof.resetForTests();
    const initial = prof.getSkillLoadout();
    expect(initial.slotQ).toBe('trick_shot');
    expect(initial.slotE).toBe('bullet_time');

    // Picking slotE's skill for slotQ auto-swaps to avoid duplicates!
    const swapped = prof.setSkillLoadout({ slotQ: 'bullet_time' });
    expect(swapped.slotQ).toBe('bullet_time');
    expect(swapped.slotE).toBe('trick_shot');

    for (const sk of ['frost_chop', 'gravity_well', 'power_counter', 'net_cord_magic', 'banana_flick'] as const) {
      const ball = createBallState();
      ball.pos = { x: 0.05, y: 1.02, z: 1.39 };
      ball.vel = { x: 0, y: 0.2, z: 4.2 };
      ball.active = true;
      const res = stepCollisions({
        ball,
        prevBallPos: { x: 0.05, y: 1.02, z: 1.35 },
        paddles: [makePaddle()],
        paddleCooldowns: { player: 0, ai: 0 },
        netCooldown: 0,
        assistLevel: 'casual',
        activeSkillShot: sk,
        subDt: FIXED_DT,
      });
      expect(res.events.some((e) => e.type === 'paddle' && e.activeSkillUsed === sk)).toBe(true);
      const land = landOnAI(ball);
      expect(land.landed, sk).toBe(true);
      expect(land.inBounds, sk).toBe(true);
      expect(land.hitNet, sk).toBe(false);
    }
  });

  it('runs full Roguelike lifecycle with clean sightlines (no floating target rings)', () => {
    const rogue = new RoguelikeMode();
    rogue.startNewRun();
    expect(rogue.stage).toBe(1);
    expect(rogue.hearts).toBe(2);
    expect(rogue.draftChoices.length).toBe(3);

    const uniqueIds = new Set(rogue.draftChoices.map((p) => p.id));
    expect(uniqueIds.size).toBe(3);
    expect(rogue.pickPerk(rogue.draftChoices[0].id)).toBe(true);
    expect(rogue.awaitingDraft).toBe(false);

    // Defeat loses 1 heart, run continues
    const loss1 = rogue.onStageLost();
    expect(loss1.runOver).toBe(false);
    expect(loss1.heartsLeft).toBe(1);

    // Advance to stage 5 win -> offers endless choice
    rogue.stage = 5;
    const win5 = rogue.onStageWon();
    expect(win5.offerEndlessChoice).toBe(true);
    rogue.enterEndless();
    expect(rogue.stage).toBe(6);
    expect(rogue.getStageConfig().isEndless).toBe(true);

    // Tick active rally: Roguelike MUST keep activeRings completely empty for clean vision!
    for (let i = 0; i < 600; i++) {
      rogue.tickRings(1 / 60, true);
    }
    expect(rogue.activeRings.length).toBe(0);
  });
});
