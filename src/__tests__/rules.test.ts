import { describe, expect, it } from 'vitest';
import { MatchMode } from '../game/MatchMode';
import { createBallState } from '../physics/BallPhysics';

describe('MatchMode ITTF 11-point rules', () => {
  it('rotates server every 2 points in standard play and ends at 11', () => {
    const match = new MatchMode();
    expect(match.server).toBe('player');

    // Point 1 (0-1 -> total 1, still player)
    match.phase = 'RALLY';
    match.awardPoint('player');
    expect(match.playerScore).toBe(1);
    expect(match.server).toBe('player');

    // Point 2 (2-0 -> total 2, switches to AI)
    match.phase = 'RALLY';
    match.awardPoint('player');
    expect(match.playerScore).toBe(2);
    expect(match.server).toBe('ai');

    // Points 3 & 4 -> switches back to player
    match.phase = 'RALLY';
    match.awardPoint('ai');
    expect(match.server).toBe('ai');
    match.phase = 'RALLY';
    match.awardPoint('ai');
    expect(match.server).toBe('player');

    // Advance player to 11-2 -> MATCH_OVER
    for (let i = 0; i < 9; i++) {
      match.phase = 'RALLY';
      match.awardPoint('player');
    }
    expect(match.playerScore).toBe(11);
    expect(match.phase).toBe('MATCH_OVER');
    expect(match.winner).toBe('player');
  });

  it('enforces Deuce (10-10): 1-serve rotation and win by 2 points', () => {
    const match = new MatchMode();
    match.playerScore = 10;
    match.aiScore = 10;
    match.server = 'player';

    expect(match.getIsDeuce()).toBe(true);
    match.phase = 'RALLY';
    match.awardPoint('player'); // 11-10 (not yet over!)
    expect(match.phase).not.toBe('MATCH_OVER');
    expect(match.winner).toBeNull();
    expect(match.server).toBe('ai'); // Rotated after 1 point in Deuce

    match.phase = 'RALLY';
    match.awardPoint('ai'); // 11-11
    expect(match.phase).not.toBe('MATCH_OVER');
    expect(match.server).toBe('player');

    match.phase = 'RALLY';
    match.awardPoint('player'); // 12-11
    expect(match.phase).not.toBe('MATCH_OVER');
    match.phase = 'RALLY';
    match.awardPoint('player'); // 13-11 -> win!
    expect(match.phase).toBe('MATCH_OVER');
    expect(match.winner).toBe('player');
  });

  it('replays LET serve without changing score or server', () => {
    const match = new MatchMode();
    const ball = createBallState();
    match.playerScore = 4;
    match.aiScore = 3;
    match.server = 'player';
    match.phase = 'SERVE_IN_FLIGHT';
    ball.bouncesOnPlayer = 1;
    ball.hitNet = true;

    match.handleCollisionEvent(
      {
        type: 'table',
        point: { x: 0, y: 0.76, z: -0.6 },
        impactSpeed: 3,
        tangentialSpeed: 0,
      },
      ball,
    );

    expect(match.playerScore).toBe(4);
    expect(match.aiScore).toBe(3);
    expect(match.server).toBe('player');
    expect(match.phase).toBe('SERVE_READY');
  });
});
