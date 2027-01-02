import type {
  AchievementDef,
  PaddleSkinId,
  PlayerProfileData,
  RubberId,
  SkillLoadout,
  TableThemeId,
} from '../types';
import {
  ACHIEVEMENTS,
  DEFAULT_SKILL_LOADOUT,
  PADDLE_SKINS,
  RUBBER_SHEETS,
  TABLE_THEMES,
  TOURNAMENT_STAGES,
} from './catalog';

const PROFILE_STORAGE_KEY = 'spinlab_pp_profile_v1';

function createDefaultProfile(): PlayerProfileData {
  return {
    coins: 120,
    xp: 0,
    unlockedPaddles: ['classic'],
    equippedPaddle: 'classic',
    unlockedRubbers: ['h3_neo', 't05'],
    forehandRubber: 'h3_neo',
    backhandRubber: 't05',
    unlockedThemes: ['olympic'],
    equippedTheme: 'olympic',
    unlockedTourStage: 1,
    completedTourStages: [],
    unlockedAchievements: [],
    completedTutorials: [],
    tutorialPromptSeen: false,
    skillLoadout: { ...DEFAULT_SKILL_LOADOUT },
    stats: {
      matchesPlayed: 0,
      matchesWon: 0,
      longestRally: 0,
      maxSpeedKmh: 0,
      maxSpinRev: 0,
      totalTargetsHit: 0,
      arcadeHighScore: 0,
      feverSmashes: 0,
      bestRogueStage: 0,
    },
  };
}

export function computeLevelFromXp(xp: number): { level: number; progress: number } {
  const safeXp = Math.max(0, xp);
  // Smooth curve: Lv1 at 0, Lv2 at 120, Lv3 at 300, Lv4 at 540...
  let level = 1;
  let threshold = 120;
  let remaining = safeXp;
  while (remaining >= threshold && level < 50) {
    remaining -= threshold;
    level += 1;
    threshold = 120 + (level - 1) * 65;
  }
  return {
    level,
    progress: Math.max(0, Math.min(1, remaining / threshold)),
  };
}

export class PlayerProfileManager {
  private data: PlayerProfileData;

  constructor() {
    this.data = this.load();
  }

  getData(): PlayerProfileData {
    return {
      ...this.data,
      unlockedPaddles: [...this.data.unlockedPaddles],
      unlockedRubbers: [...(this.data.unlockedRubbers ?? ['h3_neo', 't05'])],
      forehandRubber: this.data.forehandRubber ?? 'h3_neo',
      backhandRubber: this.data.backhandRubber ?? 't05',
      unlockedThemes: [...this.data.unlockedThemes],
      completedTourStages: [...this.data.completedTourStages],
      unlockedAchievements: [...this.data.unlockedAchievements],
      completedTutorials: [...this.data.completedTutorials],
      skillLoadout: { ...(this.data.skillLoadout ?? DEFAULT_SKILL_LOADOUT) },
      stats: { ...this.data.stats },
    };
  }

  getSkillLoadout(): SkillLoadout {
    return { ...(this.data.skillLoadout ?? DEFAULT_SKILL_LOADOUT) };
  }

  setSkillLoadout(patch: Partial<SkillLoadout>): SkillLoadout {
    const cur = this.getSkillLoadout();
    const next: SkillLoadout = { ...cur, ...patch };
    // Auto-swap Q and E if player picks the same tactical skill on both slots
    if (patch.slotQ && patch.slotQ === cur.slotE) {
      next.slotE = cur.slotQ;
    } else if (patch.slotE && patch.slotE === cur.slotQ) {
      next.slotQ = cur.slotE;
    }
    this.data.skillLoadout = next;
    this.save();
    return { ...next };
  }

  recordRoguelikeComplete(params: {
    stageReached: number;
    clearedMainRun: boolean;
    perksCollected: number;
  }): { coinsEarned: number; xpEarned: number; newAchievements: AchievementDef[] } {
    const { stageReached, clearedMainRun, perksCollected } = params;
    const prevBest = this.data.stats.bestRogueStage ?? 0;
    if (stageReached > prevBest) {
      this.data.stats.bestRogueStage = stageReached;
    }
    const newly: AchievementDef[] = [];
    const coinsEarned = Math.max(40, stageReached * 65 + perksCollected * 12 + (clearedMainRun ? 260 : 0));
    const xpEarned = Math.max(50, stageReached * 55 + perksCollected * 10 + (clearedMainRun ? 220 : 0));
    this.data.coins += coinsEarned;
    this.data.xp += xpEarned;
    this.save();
    return { coinsEarned, xpEarned, newAchievements: newly };
  }

  getLevelInfo(): { level: number; progress: number } {
    return computeLevelFromXp(this.data.xp);
  }

  buyOrEquipPaddle(id: PaddleSkinId): { ok: boolean; reason?: string; newAchievements: AchievementDef[] } {
    const skin = PADDLE_SKINS.find((p) => p.id === id);
    if (!skin) return { ok: false, reason: '未知球拍', newAchievements: [] };

    if (this.data.unlockedPaddles.includes(id)) {
      this.data.equippedPaddle = id;
      this.save();
      return { ok: true, newAchievements: [] };
    }

    if (this.data.coins < skin.price) {
      return { ok: false, reason: `金币不足（还差 ${skin.price - this.data.coins} 🪙）`, newAchievements: [] };
    }

    this.data.coins -= skin.price;
    this.data.unlockedPaddles.push(id);
    this.data.equippedPaddle = id;
    const newAchievements = this.checkCollectorAchievement();
    this.save();
    return { ok: true, newAchievements };
  }

  buyOrEquipRubber(
    id: RubberId,
    side: 'fh' | 'bh',
  ): { ok: boolean; bought?: boolean; reason?: string; newAchievements: AchievementDef[] } {
    const rubber = RUBBER_SHEETS.find((r) => r.id === id);
    if (!rubber) return { ok: false, reason: '未知胶皮', newAchievements: [] };

    const unlocked = this.data.unlockedRubbers ?? ['h3_neo', 't05'];
    let bought = false;
    if (!unlocked.includes(id)) {
      if (this.data.coins < rubber.price) {
        return {
          ok: false,
          reason: `金币不足（还差 ${rubber.price - this.data.coins}）`,
          newAchievements: [],
        };
      }
      this.data.coins -= rubber.price;
      this.data.unlockedRubbers = [...unlocked, id];
      bought = true;
    }

    if (side === 'fh') {
      this.data.forehandRubber = id;
    } else {
      this.data.backhandRubber = id;
    }
    const newAchievements = bought ? this.checkCollectorAchievement() : [];
    this.save();
    return { ok: true, bought, newAchievements };
  }

  buyOrEquipTheme(id: TableThemeId): { ok: boolean; reason?: string; newAchievements: AchievementDef[] } {
    const theme = TABLE_THEMES.find((t) => t.id === id);
    if (!theme) return { ok: false, reason: '未知球台', newAchievements: [] };

    if (this.data.unlockedThemes.includes(id)) {
      this.data.equippedTheme = id;
      this.save();
      return { ok: true, newAchievements: [] };
    }

    if (this.data.coins < theme.price) {
      return { ok: false, reason: `金币不足（还差 ${theme.price - this.data.coins} 🪙）`, newAchievements: [] };
    }

    this.data.coins -= theme.price;
    this.data.unlockedThemes.push(id);
    this.data.equippedTheme = id;
    const newAchievements = this.checkCollectorAchievement();
    this.save();
    return { ok: true, newAchievements };
  }

  recordPlayerShot(speedKmh: number, spinRev: number, isFeverSmash: boolean): AchievementDef[] {
    const newly: AchievementDef[] = [];
    if (speedKmh > this.data.stats.maxSpeedKmh) {
      this.data.stats.maxSpeedKmh = Math.round(speedKmh);
    }
    if (spinRev > this.data.stats.maxSpinRev) {
      this.data.stats.maxSpinRev = Math.round(spinRev);
    }
    if (isFeverSmash) {
      this.data.stats.feverSmashes += 1;
      this.tryUnlock('fever_unleashed', newly);
    }
    if (spinRev >= 20) {
      this.tryUnlock('spin_master', newly);
    }
    if (speedKmh >= 38) {
      this.tryUnlock('speed_demon', newly);
    }
    if (newly.length > 0) {
      this.save();
    }
    return newly;
  }

  recordRallyLength(hits: number): AchievementDef[] {
    const newly: AchievementDef[] = [];
    if (hits > this.data.stats.longestRally) {
      this.data.stats.longestRally = hits;
    }
    if (hits >= 10) {
      this.tryUnlock('rally_10', newly);
    }
    if (newly.length > 0) {
      this.save();
    }
    return newly;
  }

  recordPracticeStreak(streak: number): AchievementDef[] {
    const newly: AchievementDef[] = [];
    if (streak >= 10) {
      this.tryUnlock('practice_streak_10', newly);
      if (newly.length > 0) this.save();
    }
    return newly;
  }

  recordMatchComplete(params: {
    won: boolean;
    playerScore: number;
    aiScore: number;
    longestRally: number;
    tourStage: number | null;
  }): { coinsEarned: number; xpEarned: number; newAchievements: AchievementDef[]; nextTourStage: number | null } {
    const { won, playerScore, aiScore, longestRally, tourStage } = params;
    this.data.stats.matchesPlayed += 1;
    if (longestRally > this.data.stats.longestRally) {
      this.data.stats.longestRally = longestRally;
    }

    const newly: AchievementDef[] = [];
    let coinsEarned = won ? 85 + playerScore * 4 : 25 + playerScore * 3;
    let xpEarned = won ? 95 + longestRally * 3 : 35 + playerScore * 4;
    let nextTourStage: number | null = null;

    if (won) {
      this.data.stats.matchesWon += 1;
      this.tryUnlock('first_win', newly);
      if (aiScore === 0) {
        this.tryUnlock('shutout', newly);
      }

      if (tourStage !== null) {
        const stageDef = TOURNAMENT_STAGES.find((s) => s.stage === tourStage);
        if (stageDef) {
          const firstClear = !this.data.completedTourStages.includes(tourStage);
          coinsEarned = firstClear ? stageDef.rewardCoins : Math.round(stageDef.rewardCoins * 0.45);
          xpEarned = firstClear ? stageDef.rewardXp : Math.round(stageDef.rewardXp * 0.5);

          if (firstClear) {
            this.data.completedTourStages.push(tourStage);
          }
          if (tourStage < TOURNAMENT_STAGES.length) {
            this.data.unlockedTourStage = Math.max(this.data.unlockedTourStage, tourStage + 1);
            nextTourStage = tourStage + 1;
          }
          if (tourStage >= Math.ceil(TOURNAMENT_STAGES.length / 2)) {
            this.tryUnlock('tour_semi', newly);
          }
          if (tourStage >= TOURNAMENT_STAGES.length) {
            this.tryUnlock('tour_champion', newly);
            // Automatically gift the Grand Slam Gold Paddle on winning World Finals!
            if (!this.data.unlockedPaddles.includes('gold')) {
              this.data.unlockedPaddles.push('gold');
              this.checkCollectorAchievement(newly);
            }
          }
        }
      }
    }

    if (longestRally >= 10) {
      this.tryUnlock('rally_10', newly);
    }

    this.data.coins += coinsEarned;
    this.data.xp += xpEarned;
    this.save();

    return { coinsEarned, xpEarned, newAchievements: newly, nextTourStage };
  }

  recordArcadeComplete(params: {
    score: number;
    targetsHit: number;
    maxCombo: number;
    maxSpeedKmh: number;
  }): { coinsEarned: number; xpEarned: number; newAchievements: AchievementDef[] } {
    const { score, targetsHit, maxCombo, maxSpeedKmh } = params;
    this.data.stats.totalTargetsHit += targetsHit;
    if (score > this.data.stats.arcadeHighScore) {
      this.data.stats.arcadeHighScore = score;
    }
    if (maxSpeedKmh > this.data.stats.maxSpeedKmh) {
      this.data.stats.maxSpeedKmh = Math.round(maxSpeedKmh);
    }

    const newly: AchievementDef[] = [];
    if (score >= 1500) {
      this.tryUnlock('arcade_1500', newly);
    }
    if (maxCombo >= 6) {
      this.tryUnlock('arcade_combo_6', newly);
    }

    const coinsEarned = Math.max(20, Math.round(score / 18) + targetsHit * 3);
    const xpEarned = Math.max(30, Math.round(score / 14) + maxCombo * 6);
    this.data.coins += coinsEarned;
    this.data.xp += xpEarned;
    this.save();

    return { coinsEarned, xpEarned, newAchievements: newly };
  }

  recordTutorialComplete(
    lessonIdx: number,
    rewardCoins = 40,
  ): { coinsEarned: number; firstClear: boolean } {
    if (this.data.completedTutorials.includes(lessonIdx)) {
      return { coinsEarned: 0, firstClear: false };
    }
    this.data.completedTutorials.push(lessonIdx);
    this.data.coins += rewardCoins;
    this.data.tutorialPromptSeen = true;
    this.save();
    return { coinsEarned: rewardCoins, firstClear: true };
  }

  markTutorialPromptSeen(): void {
    if (!this.data.tutorialPromptSeen) {
      this.data.tutorialPromptSeen = true;
      this.save();
    }
  }

  private checkCollectorAchievement(targetList: AchievementDef[] = []): AchievementDef[] {
    const extraRubbers = Math.max(0, (this.data.unlockedRubbers?.length ?? 2) - 2);
    const totalItems =
      this.data.unlockedPaddles.length + this.data.unlockedThemes.length + extraRubbers;
    if (totalItems >= 4) {
      this.tryUnlock('collector', targetList);
    }
    return targetList;
  }

  private tryUnlock(id: string, newly: AchievementDef[]): void {
    if (this.data.unlockedAchievements.includes(id)) return;
    const def = ACHIEVEMENTS.find((a) => a.id === id);
    if (!def) return;
    this.data.unlockedAchievements.push(id);
    this.data.coins += def.rewardCoins;
    newly.push(def);
  }

  private load(): PlayerProfileData {
    const fallback = createDefaultProfile();
    try {
      if (typeof localStorage === 'undefined') return fallback;
      const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw) as Partial<PlayerProfileData>;
      return {
        ...fallback,
        ...parsed,
        unlockedPaddles: Array.isArray(parsed.unlockedPaddles) && parsed.unlockedPaddles.length > 0
          ? parsed.unlockedPaddles
          : fallback.unlockedPaddles,
        unlockedRubbers: Array.isArray(parsed.unlockedRubbers) && parsed.unlockedRubbers.length > 0
          ? parsed.unlockedRubbers
          : ['h3_neo', 't05'],
        forehandRubber: parsed.forehandRubber ?? 'h3_neo',
        backhandRubber: parsed.backhandRubber ?? 't05',
        unlockedThemes: Array.isArray(parsed.unlockedThemes) && parsed.unlockedThemes.length > 0
          ? parsed.unlockedThemes
          : fallback.unlockedThemes,
        completedTourStages: Array.isArray(parsed.completedTourStages)
          ? parsed.completedTourStages
          : [],
        unlockedAchievements: Array.isArray(parsed.unlockedAchievements)
          ? parsed.unlockedAchievements
          : [],
        completedTutorials: Array.isArray(parsed.completedTutorials)
          ? parsed.completedTutorials
          : [],
        tutorialPromptSeen: Boolean(parsed.tutorialPromptSeen),
        skillLoadout: parsed.skillLoadout
          ? {
              slotQ: parsed.skillLoadout.slotQ ?? DEFAULT_SKILL_LOADOUT.slotQ,
              slotE: parsed.skillLoadout.slotE ?? DEFAULT_SKILL_LOADOUT.slotE,
              slotUlt: parsed.skillLoadout.slotUlt ?? DEFAULT_SKILL_LOADOUT.slotUlt,
            }
          : { ...DEFAULT_SKILL_LOADOUT },
        stats: {
          ...fallback.stats,
          ...(parsed.stats ?? {}),
        },
      };
    } catch {
      return fallback;
    }
  }

  save(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(this.data));
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  resetForTests(): void {
    this.data = createDefaultProfile();
    this.save();
  }
}
