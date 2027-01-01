import type { BallState, PaddleState, Vec3 } from '../types';
import { vec3Clone, vec3Lerp, vec3Normalize } from '../physics/BallPhysics';

export interface ReplayFrame {
  t: number;
  ballPos: Vec3;
  ballVel: Vec3;
  ballSpin: Vec3;
  ballActive: boolean;
  isFever: boolean;
  isPerfect: boolean;
  p1Pos: Vec3;
  p1Norm: Vec3;
  p2Pos: Vec3;
  p2Norm: Vec3;
}

export interface PointHighlightMeta {
  isFeverPoint: boolean;
  maxSpeedKmh: number;
  hadNetCord: boolean;
  hadEdge: boolean;
  rallyHits: number;
  isMatchPoint: boolean;
  isMatchOver: boolean;
}

const MAX_BUFFER_FRAMES = 135; // ~2.25s crisp highlight window
const REPLAY_COOLDOWN_POINTS = 3;

export class ReplayManager {
  private buffer: ReplayFrame[] = [];
  private activeFrames: ReplayFrame[] = [];
  private playing = false;
  private playbackTime = 0;
  private duration = 0;
  private playbackRate = 0.4;
  private recordAccum = 0;
  private pointsSinceLastReplay = 99;

  // Per-point highlight flags (ALWAYS reset between points!)
  private pointMaxSpeed = 0;
  private pointHadFever = false;
  private pointHadNetCord = false;
  private pointHadEdge = false;

  resetMatch(): void {
    this.resetPointMeta();
    this.pointsSinceLastReplay = 99;
    this.skip();
  }

  resetPointMeta(): void {
    this.buffer = [];
    this.recordAccum = 0;
    this.pointMaxSpeed = 0;
    this.pointHadFever = false;
    this.pointHadNetCord = false;
    this.pointHadEdge = false;
  }

  noteShot(speedKmh: number, isFever: boolean): void {
    if (speedKmh > this.pointMaxSpeed) this.pointMaxSpeed = speedKmh;
    if (isFever) this.pointHadFever = true;
  }

  noteNetCord(): void {
    this.pointHadNetCord = true;
  }

  noteEdge(): void {
    this.pointHadEdge = true;
  }

  record(dt: number, ball: BallState, p1: PaddleState, p2: PaddleState): void {
    if (this.playing) return;
    this.recordAccum += dt;
    // Slightly below 1/60 so 60Hz displays capture every frame instead of dropping to ~30fps
    if (this.recordAccum < 1 / 62) return;
    const step = Math.min(0.05, this.recordAccum);
    this.recordAccum = 0;

    const prevT = this.buffer.length > 0 ? this.buffer[this.buffer.length - 1].t : 0;
    this.buffer.push({
      t: prevT + step,
      ballPos: vec3Clone(ball.pos),
      ballVel: vec3Clone(ball.vel),
      ballSpin: vec3Clone(ball.spin),
      ballActive: ball.active,
      isFever: Boolean(ball.isFeverShot),
      isPerfect: Boolean(ball.isPerfectServe),
      p1Pos: vec3Clone(p1.pos),
      p1Norm: vec3Clone(p1.normal),
      p2Pos: vec3Clone(p2.pos),
      p2Norm: vec3Clone(p2.normal),
    });

    if (this.buffer.length > MAX_BUFFER_FRAMES) {
      this.buffer.shift();
    }
  }

  shouldTriggerReplay(meta: PointHighlightMeta): boolean {
    return (
      meta.isMatchOver ||
      meta.isFeverPoint ||
      meta.hadEdge ||
      meta.rallyHits >= 10 ||
      meta.maxSpeedKmh >= 72
    );
  }

  maybeStartHighlightReplay(rallyHits: number, isMatchPoint: boolean, isMatchOver: boolean): boolean {
    this.pointsSinceLastReplay += 1;
    const worthy = this.shouldTriggerReplay({
      isFeverPoint: this.pointHadFever,
      maxSpeedKmh: this.pointMaxSpeed,
      hadNetCord: this.pointHadNetCord,
      hadEdge: this.pointHadEdge,
      rallyHits,
      isMatchPoint,
      isMatchOver,
    });
    const cooldownOk = isMatchOver || this.pointsSinceLastReplay >= REPLAY_COOLDOWN_POINTS;
    const canPlay = this.buffer.length >= 30 && worthy && cooldownOk;

    if (canPlay) {
      const startT = this.buffer[0].t;
      this.activeFrames = this.buffer.map((f) => ({ ...f, t: f.t - startT }));
      this.duration = this.activeFrames[this.activeFrames.length - 1].t;
      this.playbackTime = 0;
      this.playing = this.duration > 0.4;
      if (this.playing) {
        this.pointsSinceLastReplay = 0;
      }
    }

    // Always clear per-point buffer and highlight flags so nothing leaks into the next point!
    this.resetPointMeta();
    return this.playing;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  skip(): void {
    this.playing = false;
    this.activeFrames = [];
    this.playbackTime = 0;
  }

  step(dt: number): ReplayFrame | null {
    if (!this.playing || this.activeFrames.length === 0) return null;
    this.playbackTime += dt * this.playbackRate;
    if (this.playbackTime >= this.duration) {
      this.skip();
      return null;
    }

    let idx = 0;
    while (idx < this.activeFrames.length - 2 && this.activeFrames[idx + 1].t < this.playbackTime) {
      idx++;
    }

    const f0 = this.activeFrames[idx];
    const f1 = this.activeFrames[Math.min(this.activeFrames.length - 1, idx + 1)];
    if (f0 === f1) return f0;

    const span = Math.max(1e-5, f1.t - f0.t);
    const alpha = Math.max(0, Math.min(1, (this.playbackTime - f0.t) / span));

    return {
      t: this.playbackTime,
      ballPos: vec3Lerp(f0.ballPos, f1.ballPos, alpha),
      ballVel: vec3Lerp(f0.ballVel, f1.ballVel, alpha),
      ballSpin: vec3Lerp(f0.ballSpin, f1.ballSpin, alpha),
      ballActive: alpha < 0.5 ? f0.ballActive : f1.ballActive,
      isFever: alpha < 0.5 ? f0.isFever : f1.isFever,
      isPerfect: alpha < 0.5 ? f0.isPerfect : f1.isPerfect,
      p1Pos: vec3Lerp(f0.p1Pos, f1.p1Pos, alpha),
      p1Norm: vec3Normalize(vec3Lerp(f0.p1Norm, f1.p1Norm, alpha), f0.p1Norm),
      p2Pos: vec3Lerp(f0.p2Pos, f1.p2Pos, alpha),
      p2Norm: vec3Normalize(vec3Lerp(f0.p2Norm, f1.p2Norm, alpha), f0.p2Norm),
    };
  }
}
