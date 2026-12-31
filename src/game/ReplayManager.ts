import type { BallState, PaddleState, Vec3 } from '../types';
import { vec3Clone } from '../physics/BallPhysics';

export interface ReplayFrame {
  t: number;
  ballPos: Vec3;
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

const MAX_BUFFER_FRAMES = 180; // ~3.0s at 60Hz

export class ReplayManager {
  private buffer: ReplayFrame[] = [];
  private activeFrames: ReplayFrame[] = [];
  private playing = false;
  private playbackTime = 0;
  private duration = 0;
  private playbackRate = 0.4;
  private recordAccum = 0;

  // Per-point highlight flags
  private pointMaxSpeed = 0;
  private pointHadFever = false;
  private pointHadNetCord = false;
  private pointHadEdge = false;

  resetPointMeta(): void {
    this.buffer = [];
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
    if (this.recordAccum < 1 / 60) return;
    const step = this.recordAccum;
    this.recordAccum = 0;

    const prevT = this.buffer.length > 0 ? this.buffer[this.buffer.length - 1].t : 0;
    this.buffer.push({
      t: prevT + step,
      ballPos: vec3Clone(ball.pos),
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
      meta.isFeverPoint ||
      meta.maxSpeedKmh >= 58 ||
      meta.hadNetCord ||
      meta.hadEdge ||
      meta.rallyHits >= 8 ||
      meta.isMatchPoint ||
      meta.isMatchOver
    );
  }

  maybeStartHighlightReplay(rallyHits: number, isMatchPoint: boolean, isMatchOver: boolean): boolean {
    if (this.buffer.length < 36) return false;
    const worthy = this.shouldTriggerReplay({
      isFeverPoint: this.pointHadFever,
      maxSpeedKmh: this.pointMaxSpeed,
      hadNetCord: this.pointHadNetCord,
      hadEdge: this.pointHadEdge,
      rallyHits,
      isMatchPoint,
      isMatchOver,
    });
    if (!worthy) return false;

    const startT = this.buffer[0].t;
    this.activeFrames = this.buffer.map((f) => ({ ...f, t: f.t - startT }));
    this.duration = this.activeFrames[this.activeFrames.length - 1].t;
    this.playbackTime = 0;
    this.playing = this.duration > 0.4;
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
    while (idx < this.activeFrames.length - 1 && this.activeFrames[idx + 1].t < this.playbackTime) {
      idx++;
    }
    return this.activeFrames[idx];
  }
}
