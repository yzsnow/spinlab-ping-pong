import type {
  ArcadeSnapshot,
  ArcadeTarget,
  BallState,
  CalloutEvent,
  CollisionEvent,
} from '../types';
import { clearBallCombatFlags } from '../physics/BallPhysics';
import { BALL_RADIUS, TABLE_HALF_WIDTH, TABLE_HEIGHT } from '../physics/constants';
import { solveShotVelocity } from '../physics/TrajectoryPredictor';

const STORAGE_HIGH_SCORE = 'spinlab_pp_arcade_high_v1';
const STORAGE_MAX_SPEED = 'spinlab_pp_max_speed_v1';
const ROUND_DURATION_SEC = 60;

export interface ArcadeCallbacks {
  onCallout?: (event: CalloutEvent) => void;
  onTargetHit?: (target: ArcadeTarget, bullseye: boolean, combo: number, gainedPoints: number) => void;
  onGameOver?: (score: number, targetsHit: number, maxCombo: number, maxSpeedKmh: number) => void;
}

export class ArcadeMode {
  public timeRemaining = ROUND_DURATION_SEC;
  public score = 0;
  public highScore = 0;
  public maxSpeedKmh = 0;
  public combo = 0;
  public maxCombo = 0;
  public targetsHit = 0;
  public gameOver = false;
  public targets: ArcadeTarget[] = [];

  private nextId = 1;
  private elapsed = 0;
  private feedTimer = 0.6;
  private stallTimer = 0;
  private ballAge = 0;
  private postTargetTimer = -1;
  private playerHitCurrentBall = false;
  private hitTargetThisBall = false;
  private callbacks: ArcadeCallbacks;

  constructor(callbacks: ArcadeCallbacks = {}) {
    this.callbacks = callbacks;
    this.loadRecords();
    this.spawnInitialTargets();
  }

  reset(): void {
    this.timeRemaining = ROUND_DURATION_SEC;
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.targetsHit = 0;
    this.gameOver = false;
    this.elapsed = 0;
    this.feedTimer = 0.55;
    this.stallTimer = 0;
    this.ballAge = 0;
    this.postTargetTimer = -1;
    this.playerHitCurrentBall = false;
    this.hitTargetThisBall = false;
    this.stallTimer = 0;
    this.ballAge = 0;
    this.postTargetTimer = -1;
    this.targets = [];
    this.spawnInitialTargets();
  }

  getMultiplier(): number {
    if (this.combo >= 10) return 5;
    if (this.combo >= 6) return 4;
    if (this.combo >= 4) return 3;
    if (this.combo >= 2) return 2;
    return 1;
  }

  getSnapshot(): ArcadeSnapshot {
    return {
      timeRemaining: Math.max(0, this.timeRemaining),
      score: this.score,
      highScore: this.highScore,
      combo: this.combo,
      maxCombo: this.maxCombo,
      multiplier: this.getMultiplier(),
      targetsHit: this.targetsHit,
      maxSpeedKmh: Math.round(this.maxSpeedKmh),
      gameOver: this.gameOver,
      targets: this.targets,
    };
  }

  private spawnInitialTargets(): void {
    this.targets = [];
    this.spawnTarget('standard');
    this.spawnTarget('standard');
    this.spawnTarget('moving');
    this.spawnTarget('gold');
  }

  private spawnTarget(preferredKind?: ArcadeTarget['kind']): void {
    const alive = this.targets.filter((t) => t.alive);
    if (alive.length >= 4) return;

    let kind: ArcadeTarget['kind'] = preferredKind ?? 'standard';
    if (!preferredKind) {
      const r = Math.random();
      if (r < 0.22) kind = 'gold';
      else if (r < 0.48) kind = 'moving';
      else if (r < 0.7) kind = 'spin_gate';
      else kind = 'standard';
    }

    // Spread horizontally & avoid overlapping existing live targets
    let baseX = 0;
    for (let attempt = 0; attempt < 16; attempt++) {
      const cand = (Math.random() * 2 - 1) * (TABLE_HALF_WIDTH - 0.12);
      const tooClose = alive.some((t) => Math.abs(t.baseX - cand) < 0.36);
      if (!tooClose || attempt === 15) {
        baseX = cand;
        break;
      }
    }

    const z = -0.58 - Math.random() * 0.60;
    const y = kind === 'gold' ? 0.96 + Math.random() * 0.20 : 0.88 + Math.random() * 0.26;
    const radius = kind === 'gold' ? 0.155 : kind === 'spin_gate' ? 0.22 : 0.19;
    const points = kind === 'gold' ? 350 : kind === 'spin_gate' ? 250 : kind === 'moving' ? 200 : 100;
    const color =
      kind === 'gold'
        ? '#f59e0b'
        : kind === 'moving'
          ? '#10b981'
          : kind === 'spin_gate'
            ? '#c084fc'
            : '#38bdf8';

    this.targets.push({
      id: `t-${this.nextId++}`,
      kind,
      pos: { x: baseX, y, z },
      baseX,
      radius,
      phase: Math.random() * Math.PI * 2,
      speed: kind === 'moving' ? 1.35 + Math.random() * 0.75 : 0,
      amplitude: kind === 'moving' ? 0.28 + Math.random() * 0.16 : 0,
      points,
      spawnTime: this.elapsed,
      alive: true,
      color,
    });
  }

  feedBall(ball: BallState, realisticSpin = false): void {
    const startX = (Math.random() * 2 - 1) * 0.25;
    const targetX = (Math.random() * 2 - 1) * 0.42;
    const targetZ = 0.58 + Math.random() * 0.26;
    const startPos = { x: startX, y: 1.08, z: -1.32 };
    // Gentle friendly topspin (toward +Z -> spin.x > 0) so ball bounces right into hitting zone
    const spin = { x: 35, y: 0, z: 0 };

    ball.pos = { ...startPos };
    ball.vel = solveShotVelocity(startPos, targetX, targetZ, spin, 0.68, 0.11, realisticSpin);
    ball.spin = spin;
    ball.active = true;
    ball.resting = false;
    ball.fadeOut = 1;
    ball.lastHitBy = 'launcher';
    ball.bouncesOnPlayer = 0;
    ball.bouncesOnAI = 0;
    ball.hitNet = false;
    ball.isServeBall = false;
    clearBallCombatFlags(ball);

    this.playerHitCurrentBall = false;
    this.hitTargetThisBall = false;
    this.stallTimer = 0;
    this.ballAge = 0;
    this.postTargetTimer = -1;
  }

  tick(dt: number, ball: BallState, realisticSpin = false): void {
    if (this.gameOver) return;

    this.elapsed += dt;
    this.timeRemaining = Math.max(0, this.timeRemaining - dt);
    if (this.timeRemaining <= 0) {
      this.gameOver = true;
      ball.active = false;
      this.saveRecords();
      this.callbacks.onCallout?.({
        text: 'TIME UP! 时间到',
        subtext: `得分 ${this.score} · 命中 ${this.targetsHit} 靶`,
        tone: 'gold',
        durationMs: 2200,
      });
      this.callbacks.onGameOver?.(this.score, this.targetsHit, this.maxCombo, this.maxSpeedKmh);
      return;
    }

    // Animate moving targets & prune dead targets
    this.targets = this.targets.filter((t) => t.alive);
    for (const t of this.targets) {
      if (t.kind === 'moving') {
        const x = t.baseX + Math.sin(this.elapsed * t.speed + t.phase) * t.amplitude;
        t.pos.x = Math.max(-TABLE_HALF_WIDTH + t.radius * 0.8, Math.min(TABLE_HALF_WIDTH - t.radius * 0.8, x));
      } else {
        t.pos.y += Math.sin(this.elapsed * 2.2 + t.phase) * 0.00035;
      }
    }

    while (this.targets.length < 4) {
      this.spawnTarget();
    }

    if (ball.active) {
      this.ballAge += dt;
      if (this.postTargetTimer >= 0) {
        this.postTargetTimer -= dt;
        if (this.postTargetTimer <= 0) {
          this.finalizeBall(ball);
          return;
        }
      }
      const outOfPlay =
        ball.resting ||
        this.ballAge >= 3.0 ||
        (ball.pos.z > 2.35 && ball.vel.z > 0) ||
        (ball.pos.z < -2.35 && ball.vel.z < 0) ||
        Math.abs(ball.pos.x) > 1.85;
      if (outOfPlay) {
        this.finalizeBall(ball);
      } else if (ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.008 && Math.abs(ball.vel.y) < 0.08) {
        this.stallTimer += dt * 2.5;
        if (this.stallTimer >= 0.28) {
          this.finalizeBall(ball);
        }
      } else if (
        ball.pos.y <= TABLE_HEIGHT + BALL_RADIUS + 0.08 &&
        Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) < 0.8
      ) {
        this.stallTimer += dt;
        if (this.stallTimer >= 0.28) {
          this.finalizeBall(ball);
        }
      } else {
        this.stallTimer = 0;
      }
    } else {
      this.stallTimer = 0;
      this.ballAge = 0;
      this.postTargetTimer = -1;
      this.feedTimer -= dt;
      if (this.feedTimer <= 0) {
        this.feedBall(ball, realisticSpin);
        this.feedTimer = 0.72;
      }
    }
  }

  handleCollisionEvent(ev: CollisionEvent, ball: BallState): void {
    if (this.gameOver) return;

    if (ev.type === 'paddle' && ev.owner === 'player') {
      this.playerHitCurrentBall = true;
      this.ballAge = 0;
      const kmh = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) * 3.6;
      if (kmh > this.maxSpeedKmh) {
        this.maxSpeedKmh = kmh;
      }
      return;
    }

    if (ev.type === 'table' || ev.type === 'table_edge') {
      if (this.hitTargetThisBall) {
        this.finalizeBall(ball);
      } else if (!this.playerHitCurrentBall && ball.bouncesOnPlayer >= 2) {
        this.finalizeBall(ball);
      } else if (this.playerHitCurrentBall && (ball.bouncesOnAI >= 2 || ev.point.z >= 0)) {
        this.finalizeBall(ball);
      }
      return;
    }

    if (ev.type === 'target' && ev.targetId) {
      const target = this.targets.find((t) => t.id === ev.targetId);
      if (!target) return;

      this.hitTargetThisBall = true;
      this.combo += 1;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.targetsHit += 1;

      const spinRev = (ev.spinMag ?? 0) / (2 * Math.PI);
      const isSpinBonus = target.kind === 'spin_gate' && spinRev >= 18;
      const mult = this.getMultiplier();
      let gained = target.points * mult;
      if (ev.bullseye) gained = Math.round(gained * 1.5);
      if (isSpinBonus) gained *= 2;

      this.score += gained;
      if (this.score > this.highScore) {
        this.highScore = this.score;
      }

      const tag = isSpinBonus
        ? 'SPIN CRIT x2!'
        : ev.bullseye
          ? 'BULLSEYE 正中红心!'
          : mult >= 5
            ? 'FEVER x5!'
            : `x${mult} 连击!`;

      this.callbacks.onCallout?.({
        text: `+${gained}`,
        subtext: tag,
        tone: isSpinBonus || ev.bullseye || mult >= 4 ? 'gold' : 'good',
        durationMs: 900,
      });

      this.callbacks.onTargetHit?.(target, Boolean(ev.bullseye), this.combo, gained);
      // Clean up scattered ball briskly after target impact
      this.postTargetTimer = 0.42;
      this.feedTimer = 0.42;
      return;
    }

    if (ev.type === 'floor') {
      this.finalizeBall(ball);
    }
  }

  private finalizeBall(ball: BallState): void {
    this.stallTimer = 0;
    this.ballAge = 0;
    this.postTargetTimer = -1;
    if (this.playerHitCurrentBall && !this.hitTargetThisBall) {
      this.combo = 0;
    }
    ball.active = false;
    this.feedTimer = 0.55;
  }

  private loadRecords(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const hs = Number(localStorage.getItem(STORAGE_HIGH_SCORE) ?? '0');
      const ms = Number(localStorage.getItem(STORAGE_MAX_SPEED) ?? '0');
      if (Number.isFinite(hs)) this.highScore = hs;
      if (Number.isFinite(ms)) this.maxSpeedKmh = ms;
    } catch {
      // ignore storage errors
    }
  }

  private saveRecords(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(STORAGE_HIGH_SCORE, String(this.highScore));
      localStorage.setItem(STORAGE_MAX_SPEED, String(Math.round(this.maxSpeedKmh)));
    } catch {
      // ignore storage errors
    }
  }
}
