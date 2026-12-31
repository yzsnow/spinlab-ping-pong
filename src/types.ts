export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type GameModeId = 'tour' | 'match' | 'versus' | 'arcade' | 'practice' | 'tutorial';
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
  stage: number; // 1..5
  id: string;
  title: string;
  rivalName: string;
  rivalTitle: string;
  description: string;
  difficulty: AIDifficulty;
  spinStyle: AISpinStyle;
  tableTheme: TableThemeId;
  rivalPaddleColor: string;
  targetPoints: number;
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
  | 'MATCH_OVER';

export interface MatchSnapshot {
  phase: MatchPhase;
  playerScore: number;
  aiScore: number;
  targetPoints: number;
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
}

export interface VersusConfig {
  targetPoints: 5 | 11;
  leftSideControl: 'mouse' | 'camera';
}

export interface VersusSnapshot {
  targetPoints: 5 | 11;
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
  unlockedThemes: TableThemeId[];
  equippedTheme: TableThemeId;
  unlockedTourStage: number; // 1..5
  completedTourStages: number[];
  unlockedAchievements: string[];
  completedTutorials: number[];
  tutorialPromptSeen: boolean;
  stats: CareerStats;
}

export interface MatchResultSummary {
  mode: 'tour' | 'match' | 'arcade';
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
}

export interface HudSnapshot {
  mode: GameModeId;
  paused: boolean;
  inLobby: boolean;
  replayPlaying?: boolean;
  feverEnergy: number; // 0..100
  feverReady: boolean;
  telemetry: ShotTelemetry;
  match: MatchSnapshot;
  arcade: ArcadeSnapshot;
  versus?: VersusSnapshot;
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
