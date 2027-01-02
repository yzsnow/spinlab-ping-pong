export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type GameModeId = 'tour' | 'match' | 'roguelike' | 'versus' | 'lan' | 'arcade' | 'practice' | 'tutorial';
export type LanRole = 'host' | 'guest';

export interface LanMatchConfig {
  targetPoints: 5 | 11;
  bestOfGames: 1 | 3 | 5;
  realisticSpin: boolean;
  feverEnabled: boolean;
  hostName: string;
  port?: number;
}

export interface LanSnapshot {
  role: LanRole;
  connected: boolean;
  rttMs: number | null;
  hostName: string;
  guestName: string;
  waitingRematch: boolean;
  opponentRematchRequested: boolean;
}
export type ControlMode = 'mouse' | 'camera';
export type CameraViewId = 'standard' | 'low' | 'high' | 'broadcast';
export type AssistLevel = 'casual' | 'standard' | 'pro';
export type AIDifficulty = 'rookie' | 'club' | 'pro' | 'legend';
export type AISpinStyle = 'balanced' | 'chopper' | 'sidespin' | 'fast_drive' | 'loop_king';
export type Handedness = 'right' | 'left';
export type SpinPreset = 'flat' | 'topspin' | 'backspin' | 'leftspin' | 'rightspin' | 'mixed';
export type PlacementMode = 'center' | 'alternating' | 'random';
export type SpinType = 'flat' | 'topspin' | 'backspin' | 'sidespin';

export type PaddleSkinId = 'classic' | 'cyber' | 'dragon' | 'frost' | 'phantom' | 'gold';
export type TableThemeId = 'olympic' | 'emerald' | 'cyber' | 'grandslam';
export type PaddleUltimateStyle = 'classic' | 'cyber' | 'dragon' | 'frost' | 'phantom' | 'gold';
export type BladeTimbre = 'wood' | 'alc' | 'zlc' | 'def';
export type BladeShape = 'standard' | 'cybershape' | 'oversize';
export type BladeMechanic =
  | 'wood_streak'
  | 'cybershape_punch'
  | 'w968_surge'
  | 'chop_counter'
  | 'alc_chiquita'
  | 'szlc_crit';

export type RubberId =
  | 'h3_neo'
  | 't05'
  | 'd09c'
  | 'd64'
  | 'raw_pips'
  | 'blue_h3'
  | 'long_pips'
  | 'anti_spin';
export type RubberCategory = 'tacky' | 'tension' | 'short_pips' | 'long_pips' | 'anti';
export type RubberAcousticStyle = 'tacky' | 'crisp' | 'oiled_blue' | 'pips' | 'mute';
export type BallBounceMod = 'none' | 'sink_kick' | 'dead_drop' | 'side_kick' | 'back_jump';

export interface RubberDef {
  id: RubberId;
  name: string;
  codeLabel: string;
  category: RubberCategory;
  categoryLabel: string;
  price: number;
  faceColor: string;
  spongeColor: string;
  surfaceKind: 'inverted' | 'pips' | 'mirror';
  stats: { speed: number; spin: number; control: number; deception: number };
  speedMult: number;
  spinMult: number;
  arcClearanceDelta: number;
  spinSensitivityMult: number;
  spinReversalRatio: number;
  wobbleStrength: number;
  postureDamageBonus: number;
  aiAimErrorBonus: number;
  bounceMod: BallBounceMod;
  acousticStyle: RubberAcousticStyle;
  tagline: string;
  mechanicDesc: string;
}

export type ArmedSkillId =
  | 'none'
  | 'trick'
  | 'frost_chop'
  | 'gravity_well'
  | 'net_cord_magic'
  | 'banana_flick'
  | 'ultimate';

export type RallySpinCommand =
  | 'none'
  | 'topspin'
  | 'backspin_chop'
  | 'drop_shot'
  | 'left_sidespin'
  | 'right_sidespin';

export type TacticalSkillId =
  | 'trick_shot'
  | 'bullet_time'
  | 'frost_chop'
  | 'gravity_well'
  | 'net_cord_magic'
  | 'banana_flick'
  | 'guard_shield'
  | 'power_counter';

export type UltimateSkillId =
  | 'auto_paddle'
  | 'ult_classic'
  | 'ult_cyber'
  | 'ult_dragon'
  | 'ult_frost'
  | 'ult_phantom'
  | 'ult_gold';

export interface SkillLoadout {
  slotQ: TacticalSkillId;
  slotE: TacticalSkillId;
  slotUlt: UltimateSkillId;
}

export interface TacticalSkillDef {
  id: TacticalSkillId;
  icon: string;
  name: string;
  shortName: string;
  cost: number;
  kind: 'armed_shot' | 'instant';
  description: string;
  color: string;
}

export interface UltimateSkillDef {
  id: UltimateSkillId;
  icon: string;
  name: string;
  shortName: string;
  description: string;
  style: PaddleUltimateStyle | 'auto';
}

export type RoguePerkId =
  | 'giant_paddle'
  | 'shrink_ai'
  | 'start_shield'
  | 'energy_turbo'
  | 'skill_discount'
  | 'frost_touch'
  | 'crusher_blow'
  | 'spin_vortex'
  | 'accelerate_rally'
  | 'ult_refund'
  | 'golden_crit'
  | 'time_lord'
  | 'second_bounce_ghost'
  | 'extra_heart'
  | 'gravity_chaos';

export type RogueRingEffect =
  | 'freeze_ai'
  | 'giant_pad'
  | 'shrink_ai'
  | 'energy_burst'
  | 'double_point'
  | 'shield_up';

export interface RoguePerkDef {
  id: RoguePerkId;
  icon: string;
  name: string;
  description: string;
  maxStacks: number;
  rarity: 'common' | 'rare' | 'epic';
  color: string;
}

export interface RogueSnapshot {
  stage: number;
  isEndless: boolean;
  rivalName: string;
  rivalTitle: string;
  mutatorText: string;
  hearts: number;
  maxHearts: number;
  perks: Array<{ def: RoguePerkDef; stacks: number }>;
  draftChoices: RoguePerkDef[];
  awaitingDraft: boolean;
  mainRunClearedPendingChoice: boolean;
  giantPadActive: boolean;
  shrinkAiActive: boolean;
  doublePointArmed: boolean;
  shieldCharges: number;
}

export interface PaddleTrait {
  archetype: string;
  passiveName: string;
  passiveDesc: string;
  ultimateName: string;
  ultimateDesc: string;
  timbre: BladeTimbre;
  shape: BladeShape;
  bladeMechanic: BladeMechanic;
  stats: { speed: number; spin: number; control: number; power: number };
  energyGainMult: number;
  postureBreakMult: number;
  dropShotBonus: number;
  spinCurveMult: number;
  bulletTimeSec: number;
  sweetSpotBonus: number;
  ultimateStyle: PaddleUltimateStyle;
}

export interface PaddleSkin {
  id: PaddleSkinId;
  name: string;
  tagline: string;
  price: number;
  forehandColor: string;
  backhandColor: string;
  rimColor: string;
  sparkColor: string;
  handleColor: string;
  trait: PaddleTrait;
}

export interface TableTheme {
  id: TableThemeId;
  name: string;
  tagline: string;
  price: number;
  tableTopStart: string;
  tableTopMid: string;
  tableTopEnd: string;
  lineColor: string;
  edgeColor: string;
  courtColor: string;
  floorColor: string;
  rimLightColor: string;
  stripColor: string;
}

export interface TournamentStage {
  stage: number; // 1..11
  id: string;
  title: string;
  rivalName: string;
  rivalVoiceName?: string;
  rivalTitle: string;
  description: string;
  difficulty: AIDifficulty;
  spinStyle: AISpinStyle;
  tableTheme: TableThemeId;
  rivalPaddleColor: string;
  targetPoints: number;
  bestOfGames: 1 | 3 | 5;
  rewardCoins: number;
  rewardXp: number;
}

export interface AchievementDef {
  id: string;
  icon: string;
  name: string;
  description: string;
  rewardCoins: number;
}

export type ServeSpinKey =
  | 'none'
  | 'topspin'
  | 'backspin'
  | 'left_sidespin'
  | 'right_sidespin'
  | 'side_topspin'
  | 'side_backspin';

export interface BallState {
  pos: Vec3;
  vel: Vec3;
  spin: Vec3;
  active: boolean;
  resting?: boolean;
  fadeOut?: number;
  lastHitBy: 'player' | 'ai' | 'launcher' | null;
  bouncesOnPlayer: number;
  bouncesOnAI: number;
  hitNet: boolean;
  isServeBall: boolean;
  isFeverShot?: boolean;
  isPerfectServe?: boolean;
  isChanceBall?: boolean;
  isDropShot?: boolean;
  isTrickShot?: boolean;
  isPerfectTiming?: boolean;
  skillColor?: string;
  bounceMod?: BallBounceMod;
  wobbleStrength?: number;
  wobblePhase?: number;
  rubberAiErrorBonus?: number;
  isWrongFootTrick?: boolean;
}

export interface PaddleState {
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  normal: Vec3;
  prevNormal: Vec3;
  radius: number;
  owner: 'player' | 'ai';
  isForehand: boolean;
}

export type CollisionEventType =
  | 'table'
  | 'table_edge'
  | 'net'
  | 'net_cord'
  | 'paddle'
  | 'target'
  | 'floor';

export interface CollisionEvent {
  type: CollisionEventType;
  point: Vec3;
  impactSpeed: number;
  tangentialSpeed: number;
  owner?: 'player' | 'ai';
  targetId?: string;
  bullseye?: boolean;
  spinMag?: number;
  isFeverSmash?: boolean;
  isDropShot?: boolean;
  isTrickShot?: boolean;
  isPerfectTiming?: boolean;
  isChanceKiller?: boolean;
  ultimateStyle?: PaddleUltimateStyle;
  isSpinCounter?: boolean;
  isDefensiveChop?: boolean;
  spinCommandUsed?: RallySpinCommand;
  activeSkillUsed?:
    | 'trick'
    | 'frost_chop'
    | 'gravity_well'
    | 'power_counter'
    | 'net_cord_magic'
    | 'banana_flick';
  usedForehand?: boolean;
  rubberIdUsed?: RubberId;
  triggeredWoodStreak?: boolean;
  triggeredChopCounter?: boolean;
}

export interface ArcadeTarget {
  id: string;
  kind: 'standard' | 'moving' | 'gold' | 'spin_gate';
  pos: Vec3;
  baseX: number;
  radius: number;
  phase: number;
  speed: number;
  amplitude: number;
  points: number;
  spawnTime: number;
  alive: boolean;
  color: string;
  passThrough?: boolean;
  ringEffect?: RogueRingEffect;
  label?: string;
}

export interface ShotTelemetry {
  speedKmh: number;
  spinRevPerSec: number;
  spinType: SpinType;
  incomingSpinHint?: string | null;
  landingPoint?: { x: number; z: number; owner?: 'player' | 'ai' | 'launcher' | null };
}

export interface GameSettings {
  controlMode: ControlMode;
  cameraView: CameraViewId;
  handedness: Handedness;
  assistLevel: AssistLevel;
  aiDifficulty: AIDifficulty;
  matchBestOf: 1 | 3 | 5;
  sensitivity: number;
  showLandingHint: boolean;
  showStrikeReticle: boolean;
  showMiniRadar: boolean;
  verticalMagnet: boolean;
  paddleOpacity: number;
  showWebcamPip: boolean;
  masterVolume: number;
  muted: boolean;
  feverEnabled: boolean;
  autoFeverSmash: boolean;
  crowdAudioEnabled: boolean;
  realisticSpin: boolean;
  replayEnabled: boolean;
  fullscreen: boolean;
  graphicsQuality: 'auto' | 'low' | 'medium' | 'high';
  fpsLimit: 0 | 30 | 60 | 120;
}

export function detectDefaultControlMode(): ControlMode {
  return 'mouse';
}

export const DEFAULT_SETTINGS: GameSettings = {
  controlMode: 'mouse',
  cameraView: 'standard',
  handedness: 'right',
  assistLevel: 'casual',
  aiDifficulty: 'club',
  matchBestOf: 3,
  sensitivity: 1.0,
  showLandingHint: true,
  showStrikeReticle: true,
  showMiniRadar: true,
  verticalMagnet: true,
  paddleOpacity: 0.72,
  showWebcamPip: true,
  masterVolume: 0.75,
  muted: false,
  feverEnabled: true,
  autoFeverSmash: false,
  crowdAudioEnabled: true,
  realisticSpin: false,
  replayEnabled: true,
  fullscreen: true,
  graphicsQuality: 'auto',
  fpsLimit: 0,
};

export interface PracticeConfig {
  preset: SpinPreset;
  speedKmh: number;
  spinRevPerSec: number;
  intervalSec: number;
  placement: PlacementMode;
  paused: boolean;
}

export interface PracticeStats {
  totalFed: number;
  recentAttempts: boolean[];
  streak: number;
  avgSpeedKmh: number;
  maxSpinRev: number;
}

export type MatchPhase =
  | 'SERVE_READY'
  | 'SERVE_TOSS'
  | 'SERVE_IN_FLIGHT'
  | 'RALLY'
  | 'POINT_END'
  | 'GAME_END'
  | 'MATCH_OVER';

export interface MatchSnapshot {
  phase: MatchPhase;
  playerScore: number;
  aiScore: number;
  targetPoints: number;
  bestOfGames: 1 | 3 | 5;
  playerGames: number;
  aiGames: number;
  currentGameNumber: number;
  gameHistory: Array<{ player: number; ai: number }>;
  server: 'player' | 'ai';
  isDeuce: boolean;
  isMatchPoint: boolean;
  winner: 'player' | 'ai' | null;
  rallyHits: number;
  longestRally: number;
  servePrompt: string | null;
  rivalLabel: string;
}

export interface ArcadeSnapshot {
  timeRemaining: number;
  score: number;
  highScore: number;
  combo: number;
  maxCombo: number;
  multiplier: number;
  targetsHit: number;
  maxSpeedKmh: number;
  gameOver: boolean;
  targets: ArcadeTarget[];
}

export interface TrackingStatus {
  state: 'idle' | 'loading' | 'tracking' | 'lost' | 'error' | 'mouse';
  label: string;
  error?: string;
}

export interface CareerStats {
  matchesPlayed: number;
  matchesWon: number;
  longestRally: number;
  maxSpeedKmh: number;
  maxSpinRev: number;
  totalTargetsHit: number;
  arcadeHighScore: number;
  feverSmashes: number;
  bestRogueStage?: number;
}

export interface VersusConfig {
  targetPoints: 5 | 11;
  bestOfGames?: 1 | 3 | 5;
  leftSideControl: 'mouse' | 'camera';
}

export interface VersusSnapshot {
  targetPoints: 5 | 11;
  bestOfGames?: 1 | 3 | 5;
  leftSideControl: 'mouse' | 'camera';
  p1FeverEnergy: number;
  p2FeverEnergy: number;
  p1FeverReady: boolean;
  p2FeverReady: boolean;
}

export interface TutorialSnapshot {
  lessonIndex: number;
  title: string;
  objective: string;
  hint: string;
  progress: number;
  target: number;
  completedLessons: number[];
  lessonCleared: boolean;
  requiresCamera: boolean;
}

export interface PlayerProfileData {
  coins: number;
  xp: number;
  unlockedPaddles: PaddleSkinId[];
  equippedPaddle: PaddleSkinId;
  unlockedRubbers?: RubberId[];
  forehandRubber?: RubberId;
  backhandRubber?: RubberId;
  unlockedThemes: TableThemeId[];
  equippedTheme: TableThemeId;
  unlockedTourStage: number; // 1..11
  completedTourStages: number[];
  unlockedAchievements: string[];
  completedTutorials: number[];
  tutorialPromptSeen: boolean;
  skillLoadout?: SkillLoadout;
  stats: CareerStats;
}

export interface MatchResultSummary {
  mode: 'tour' | 'match' | 'arcade' | 'roguelike' | 'lan';
  won: boolean;
  headline: string;
  subtitle: string;
  scoreText: string;
  coinsEarned: number;
  xpEarned: number;
  maxSpeedKmh: number;
  maxSpinRev: number;
  highlightStatLabel: string;
  highlightStatValue: string;
  newAchievements: AchievementDef[];
  nextTourStage: number | null;
  canContinueEndless?: boolean;
}

export interface CombatSnapshot {
  aiPosture: number; // 0..100
  aiPostureBroken: boolean;
  aiSlowed: boolean;
  aiWeaknessLabel: string;
  armedSkill: ArmedSkillId;
  bulletTimeRemaining: number; // sec
  bulletTimeDuration: number; // sec
  shieldCharges: number;
  powerCounterRemaining: number;
  dropShotActive: boolean;
  paddleArchetype: string;
  paddleUltimateName: string;
  slotQ: TacticalSkillDef;
  slotE: TacticalSkillDef;
  slotQCost: number;
  slotECost: number;
  slotUltId: UltimateSkillId;
  bladeName?: string;
  forehandRubber?: RubberDef;
  backhandRubber?: RubberDef;
  isTwiddled?: boolean;
}

export interface HudSnapshot {
  mode: GameModeId;
  paused: boolean;
  inLobby: boolean;
  replayPlaying?: boolean;
  feverEnergy: number; // 0..100
  feverReady: boolean;
  combat?: CombatSnapshot;
  rogue?: RogueSnapshot;
  telemetry: ShotTelemetry;
  match: MatchSnapshot;
  arcade: ArcadeSnapshot;
  versus?: VersusSnapshot;
  lan?: LanSnapshot;
  tutorial?: TutorialSnapshot;
  practice: {
    config: PracticeConfig;
    stats: PracticeStats;
  };
  tourStage: TournamentStage | null;
  profile: PlayerProfileData;
  level: number;
  levelProgress: number; // 0..1
  tracking: TrackingStatus;
  calibrationCountdown: number | null;
  recentLandings: Array<{ x: number; z: number; by: 'player' | 'ai' | 'launcher' | null }>;
}

export interface CalloutEvent {
  text: string;
  subtext?: string;
  tone: 'info' | 'good' | 'gold' | 'warn';
  durationMs?: number;
}
