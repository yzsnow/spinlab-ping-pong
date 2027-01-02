import type {
  AIDifficulty,
  AISpinStyle,
  ArcadeTarget,
  RoguePerkDef,
  RoguePerkId,
  RogueRingEffect,
  RogueSnapshot,
  TableThemeId,
} from '../types';
import { ROGUE_PERKS, getRoguePerk } from '../progression/catalog';

export interface RogueStageConfig {
  stage: number;
  isEndless: boolean;
  title: string;
  rivalName: string;
  rivalTitle: string;
  difficulty: AIDifficulty;
  spinStyle: AISpinStyle;
  tableTheme: TableThemeId;
  rivalPaddleColor: string;
  targetPoints: number;
  bestOfGames: 1 | 3 | 5;
  mutatorText: string;
}

const RING_DEFS: ReadonlyArray<{ effect: RogueRingEffect; color: string; label: string }> = [
  { effect: 'freeze_ai', color: '#38bdf8', label: '❄️冰封' },
  { effect: 'giant_pad', color: '#34d399', label: '🔍巨拍' },
  { effect: 'shrink_ai', color: '#fb923c', label: '🤏缩敌' },
  { effect: 'energy_burst', color: '#c084fc', label: '⚡充能' },
  { effect: 'double_point', color: '#fbbf24', label: '💰×2' },
  { effect: 'shield_up', color: '#22d3ee', label: '🛡️护盾' },
];

export class RoguelikeMode {
  public stage = 1;
  public hearts = 2;
  public maxHearts = 3;
  public perks = new Map<RoguePerkId, number>();
  public activeRings: ArcadeTarget[] = [];
  public draftChoices: RoguePerkDef[] = [];
  public awaitingDraft = false;
  public mainRunClearedPendingChoice = false;
  public runActive = false;

  // Temp ring buff timers
  public giantPadTimer = 0;
  public shrinkAiTimer = 0;
  public doublePointArmed = false;

  private nextRingId = 1;
  private elapsed = 0;

  startNewRun(): void {
    this.stage = 1;
    this.hearts = 2;
    this.maxHearts = 3;
    this.perks.clear();
    this.activeRings = [];
    this.giantPadTimer = 0;
    this.shrinkAiTimer = 0;
    this.doublePointArmed = false;
    this.mainRunClearedPendingChoice = false;
    this.runActive = true;
    this.elapsed = 0;
    this.rollDraftChoices();
    this.awaitingDraft = true;
  }

  getPerkStacks(id: RoguePerkId): number {
    return this.perks.get(id) ?? 0;
  }

  getTotalPerksCount(): number {
    let total = 0;
    for (const v of this.perks.values()) total += v;
    return total;
  }

  getSkillCost(baseCost: number): number {
    const disc = this.getPerkStacks('skill_discount');
    if (disc <= 0) return baseCost;
    const mult = Math.pow(0.7, disc);
    return Math.max(15, Math.round(baseCost * mult));
  }

  getPlayerPaddleScale(): number {
    const stacks = this.getPerkStacks('giant_paddle');
    let scale = 1 + stacks * 0.28;
    if (this.giantPadTimer > 0) scale *= 1.38;
    return Math.min(1.85, scale);
  }

  getAiPaddleScale(): number {
    const stacks = this.getPerkStacks('shrink_ai');
    let scale = 1 - stacks * 0.22;
    if (this.shrinkAiTimer > 0) scale *= 0.68;
    return Math.max(0.45, scale);
  }

  getAiSpeedMult(): number {
    const stacks = this.getPerkStacks('shrink_ai');
    return Math.max(0.72, 1 - stacks * 0.07);
  }

  getAiAimErrorBonus(): number {
    return this.getPerkStacks('second_bounce_ghost') * 0.045;
  }

  getEnergyGainMult(): number {
    return 1 + this.getPerkStacks('energy_turbo') * 0.5 + this.getPerkStacks('extra_heart') * 0.15;
  }

  getPostureBreakMult(): number {
    return 1 + this.getPerkStacks('crusher_blow') * 0.45;
  }

  getSpinBoostMult(): number {
    return 1 + this.getPerkStacks('spin_vortex') * 0.40;
  }

  getBulletTimeBonusSec(): number {
    return this.getPerkStacks('time_lord') > 0 ? 1.5 : 0;
  }

  getUltimateRefundAmount(): number {
    const s = this.getPerkStacks('ult_refund');
    if (s >= 2) return 65;
    if (s === 1) return 40;
    return 0;
  }

  rollDraftChoices(): RoguePerkDef[] {
    const pool = ROGUE_PERKS.filter((p) => this.getPerkStacks(p.id) < p.maxStacks);
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    this.draftChoices = shuffled.slice(0, 3);
    return this.draftChoices;
  }

  pickPerk(id: RoguePerkId): boolean {
    const def = getRoguePerk(id);
    const cur = this.getPerkStacks(id);
    if (cur >= def.maxStacks) return false;
    this.perks.set(id, cur + 1);
    if (id === 'extra_heart') {
      this.hearts = Math.min(this.maxHearts, this.hearts + 1);
    }
    this.awaitingDraft = false;
    this.draftChoices = [];
    return true;
  }

  onStageWon(): { offerEndlessChoice: boolean; offerDraft: boolean } {
    this.activeRings = [];
    this.giantPadTimer = 0;
    this.shrinkAiTimer = 0;
    this.doublePointArmed = false;

    if (this.stage === 5) {
      this.mainRunClearedPendingChoice = true;
      this.awaitingDraft = false;
      return { offerEndlessChoice: true, offerDraft: false };
    }
    this.stage += 1;
    this.rollDraftChoices();
    this.awaitingDraft = true;
    return { offerEndlessChoice: false, offerDraft: true };
  }

  enterEndless(): void {
    this.mainRunClearedPendingChoice = false;
    this.stage = 6;
    this.rollDraftChoices();
    this.awaitingDraft = true;
  }

  onStageLost(): { runOver: boolean; heartsLeft: number } {
    this.activeRings = [];
    this.giantPadTimer = 0;
    this.shrinkAiTimer = 0;
    this.doublePointArmed = false;
    this.hearts = Math.max(0, this.hearts - 1);
    if (this.hearts <= 0) {
      this.runActive = false;
      return { runOver: true, heartsLeft: 0 };
    }
    return { runOver: false, heartsLeft: this.hearts };
  }

  resetRingsForPoint(): void {
    this.doublePointArmed = false;
  }

  tickRings(dt: number, _activeRally: boolean): void {
    this.elapsed += dt;
    this.giantPadTimer = Math.max(0, this.giantPadTimer - dt);
    this.shrinkAiTimer = Math.max(0, this.shrinkAiTimer - dt);
    // Keep Roguelike sightlines clean: no floating ring targets over the table!
    if (this.activeRings.length > 0) this.activeRings = [];
  }

  spawnRing(magnetBoost = false): ArcadeTarget {
    const def = RING_DEFS[Math.floor(Math.random() * RING_DEFS.length)];
    const x = (Math.random() * 2 - 1) * 0.46;
    const z = -0.22 - Math.random() * 0.56;
    const radius = magnetBoost ? 0.24 : 0.18;
    const ring: ArcadeTarget = {
      id: `ring-${this.nextRingId++}`,
      kind: Math.random() < 0.35 ? 'moving' : 'standard',
      pos: { x, y: 1.02, z },
      baseX: x,
      radius,
      phase: Math.random() * Math.PI * 2,
      speed: 1.2,
      amplitude: 0.14,
      points: 0,
      spawnTime: this.elapsed,
      alive: true,
      color: def.color,
      passThrough: true,
      ringEffect: def.effect,
      label: def.label,
    };
    this.activeRings.push(ring);
    return ring;
  }

  getStageConfig(stageNum = this.stage): RogueStageConfig {
    if (stageNum === 1) {
      return {
        stage: 1,
        isEndless: false,
        title: '狂想 1 · 街区幻影',
        rivalName: '小林',
        rivalTitle: '新星',
        difficulty: 'rookie',
        spinStyle: 'balanced',
        tableTheme: 'olympic',
        rivalPaddleColor: '#ef4444',
        targetPoints: 5,
        bestOfGames: 1,
        mutatorText: '纯粹街区热身 · 熟悉正反手胶皮手感',
      };
    }
    if (stageNum === 2) {
      return {
        stage: 2,
        isEndless: false,
        title: '狂想 2 · 极寒铁壁',
        rivalName: '佐藤',
        rivalTitle: '冰削师',
        difficulty: 'club',
        spinStyle: 'chopper',
        tableTheme: 'emerald',
        rivalPaddleColor: '#10b981',
        targetPoints: 5,
        bestOfGames: 1,
        mutatorText: '削球强化 · 善用短球与破旋',
      };
    }
    if (stageNum === 3) {
      return {
        stage: 3,
        isEndless: false,
        title: '狂想 3 · 霓虹诡术',
        rivalName: '卢卡斯',
        rivalTitle: '幻影师',
        difficulty: 'club',
        spinStyle: 'sidespin',
        tableTheme: 'cyber',
        rivalPaddleColor: '#c084fc',
        targetPoints: 5,
        bestOfGames: 1,
        mutatorText: '侧旋狂潮 · 倒板怪胶奇袭制胜',
      };
    }
    if (stageNum === 4) {
      return {
        stage: 4,
        isEndless: false,
        title: '狂想 4 · 暴走机甲',
        rivalName: '雷诺',
        rivalTitle: '快攻王',
        difficulty: 'pro',
        spinStyle: 'fast_drive',
        tableTheme: 'olympic',
        rivalPaddleColor: '#f97316',
        targetPoints: 5,
        bestOfGames: 1,
        mutatorText: '极速快攻 · 心流与神救克制',
      };
    }
    if (stageNum === 5) {
      return {
        stage: 5,
        isEndless: false,
        title: '狂想 5 · 魔王降临',
        rivalName: '龙',
        rivalTitle: '狂想魔王',
        difficulty: 'legend',
        spinStyle: 'loop_king',
        tableTheme: 'grandslam',
        rivalPaddleColor: '#eab308',
        targetPoints: 5,
        bestOfGames: 3,
        mutatorText: '三局两胜 Boss 巅峰战',
      };
    }

    const endlessStyles: Array<{ name: string; title: string; style: AISpinStyle; theme: TableThemeId; color: string }> = [
      { name: '幻影佐藤', title: '无尽守门', style: 'chopper', theme: 'emerald', color: '#10b981' },
      { name: '极光卢卡斯', title: '无尽魔术', style: 'sidespin', theme: 'cyber', color: '#c084fc' },
      { name: '超频雷诺', title: '无尽重炮', style: 'fast_drive', theme: 'olympic', color: '#f97316' },
      { name: '觉醒龙', title: '无尽魔王', style: 'loop_king', theme: 'grandslam', color: '#eab308' },
    ];
    const pick = endlessStyles[(stageNum - 6) % endlessStyles.length];
    return {
      stage: stageNum,
      isEndless: true,
      title: `无尽 ${stageNum} · ${pick.name}`,
      rivalName: pick.name,
      rivalTitle: pick.title,
      difficulty: stageNum >= 8 ? 'legend' : 'pro',
      spinStyle: pick.style,
      tableTheme: pick.theme,
      rivalPaddleColor: pick.color,
      targetPoints: 5,
      bestOfGames: stageNum % 5 === 0 ? 3 : 1,
      mutatorText: `♾️ 无尽狂想 · 第 ${stageNum} 层`,
    };
  }

  getSnapshot(shieldCharges: number): RogueSnapshot {
    const cfg = this.getStageConfig();
    const perkList: Array<{ def: RoguePerkDef; stacks: number }> = [];
    for (const [id, stacks] of this.perks.entries()) {
      if (stacks > 0) perkList.push({ def: getRoguePerk(id), stacks });
    }
    return {
      stage: this.stage,
      isEndless: cfg.isEndless,
      rivalName: cfg.rivalName,
      rivalTitle: cfg.rivalTitle,
      mutatorText: cfg.mutatorText,
      hearts: this.hearts,
      maxHearts: this.maxHearts,
      perks: perkList,
      draftChoices: [...this.draftChoices],
      awaitingDraft: this.awaitingDraft,
      mainRunClearedPendingChoice: this.mainRunClearedPendingChoice,
      giantPadActive: this.giantPadTimer > 0,
      shrinkAiActive: this.shrinkAiTimer > 0,
      doublePointArmed: this.doublePointArmed,
      shieldCharges,
    };
  }
}
