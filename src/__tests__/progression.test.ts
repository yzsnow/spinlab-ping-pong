import { describe, expect, it } from 'vitest';
import { MatchMode } from '../game/MatchMode';
import { TOURNAMENT_STAGES } from '../progression/catalog';
import { PlayerProfileManager, computeLevelFromXp } from '../progression/PlayerProfile';

describe('Progression, World Tour, Armory & Achievements', () => {
  it('computes smooth player levels and progress from XP', () => {
    expect(computeLevelFromXp(0).level).toBe(1);
    expect(computeLevelFromXp(60).progress).toBeCloseTo(0.5, 2);
    expect(computeLevelFromXp(120).level).toBe(2);
    expect(computeLevelFromXp(120 + 185).level).toBe(3);
  });

  it('guards armory purchases by coin balance and unlocks collector achievement at 4 owned items', () => {
    const profile = new PlayerProfileManager();
    profile.resetForTests();

    // Starts with 120 coins: cannot afford 260-coin cyber paddle yet
    const failRes = profile.buyOrEquipPaddle('cyber');
    expect(failRes.ok).toBe(false);

    // Earn coins via arcade & matches
    profile.recordArcadeComplete({
      score: 1800,
      targetsHit: 18,
      maxCombo: 7,
      maxSpeedKmh: 40,
    });

    const dataAfterArcade = profile.getData();
    expect(dataAfterArcade.unlockedAchievements).toContain('arcade_1500');
    expect(dataAfterArcade.unlockedAchievements).toContain('arcade_combo_6');
    expect(dataAfterArcade.coins).toBeGreaterThan(500);

    // Buy cyber paddle (260) & emerald table theme (360) -> total owned = 2 initial + 2 bought = 4 -> collector!
    profile.recordArcadeComplete({ score: 1600, targetsHit: 15, maxCombo: 6, maxSpeedKmh: 36 });
    const buy1 = profile.buyOrEquipPaddle('cyber');
    expect(buy1.ok).toBe(true);
    expect(profile.getData().equippedPaddle).toBe('cyber');

    const buy2 = profile.buyOrEquipTheme('emerald');
    expect(buy2.ok).toBe(true);
    expect(profile.getData().equippedTheme).toBe('emerald');
    expect(profile.getData().unlockedAchievements).toContain('collector');
  });

  it('progresses through all 11 World Tour stages and gifts Grand Slam Gold Paddle on Finals victory', () => {
    const profile = new PlayerProfileManager();
    profile.resetForTests();
    expect(TOURNAMENT_STAGES.length).toBe(11);

    for (let stage = 1; stage <= TOURNAMENT_STAGES.length; stage++) {
      expect(profile.getData().unlockedTourStage).toBe(stage);
      const res = profile.recordMatchComplete({
        won: true,
        playerScore: stage <= 3 ? 7 : 11,
        aiScore: stage === 1 ? 0 : 4,
        longestRally: 12,
        tourStage: stage,
      });
      if (stage < TOURNAMENT_STAGES.length) {
        expect(res.nextTourStage).toBe(stage + 1);
      } else {
        expect(res.nextTourStage).toBeNull();
      }
      if (stage === Math.ceil(TOURNAMENT_STAGES.length / 2)) {
        expect(profile.getData().unlockedAchievements).toContain('tour_semi');
      }
    }

    const finalData = profile.getData();
    expect(finalData.completedTourStages).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(finalData.unlockedAchievements).toContain('first_win');
    expect(finalData.unlockedAchievements).toContain('shutout');
    expect(finalData.unlockedAchievements).toContain('rally_10');
    expect(finalData.unlockedAchievements).toContain('tour_semi');
    expect(finalData.unlockedAchievements).toContain('tour_champion');
    expect(finalData.unlockedPaddles).toContain('gold');
  });

  it('supports 7-point World Tour match rules with 6-6 Deuce', () => {
    const match = new MatchMode();
    match.configureMatch(7, '小林');
    match.playerScore = 6;
    match.aiScore = 6;
    expect(match.getIsDeuce()).toBe(true);

    match.phase = 'RALLY';
    match.awardPoint('player'); // 7-6 -> match point, NOT over yet
    expect(match.phase).toBe('POINT_END');
    expect(match.getIsMatchPoint()).toBe(true);

    match.phase = 'RALLY';
    match.awardPoint('player'); // 8-6 -> victory!
    expect(match.phase).toBe('MATCH_OVER');
    expect(match.winner).toBe('player');
  });
});
