import type { Vec3 } from '../types';

export interface OneEuroOptions {
  minCutoff?: number;
  beta?: number;
  dCutoff?: number;
}

class LowPassFilter {
  private y: number | null = null;

  filter(x: number, alpha: number): number {
    if (this.y === null) {
      this.y = x;
      return x;
    }
    this.y = alpha * x + (1 - alpha) * this.y;
    return this.y;
  }

  hasLast(): boolean {
    return this.y !== null;
  }

  lastValue(): number {
    return this.y ?? 0;
  }

  reset(): void {
    this.y = null;
  }
}

function smoothingFactor(dt: number, cutoff: number): number {
  const r = 2 * Math.PI * cutoff * dt;
  return r / (r + 1);
}

/**
 * Casiez et al. (2012) 1€ adaptive low-pass filter.
 * Suppresses jitter while stationary and opens bandwidth during fast swings.
 */
export class OneEuroFilter1D {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private xFilter = new LowPassFilter();
  private dxFilter = new LowPassFilter();
  private lastTimeSec: number | null = null;

  constructor(options: OneEuroOptions = {}) {
    this.minCutoff = options.minCutoff ?? 1.6;
    this.beta = options.beta ?? 0.08;
    this.dCutoff = options.dCutoff ?? 1.0;
  }

  filter(value: number, timeSec: number): number {
    if (this.lastTimeSec === null) {
      this.lastTimeSec = timeSec;
      this.dxFilter.reset();
      return this.xFilter.filter(value, 1.0);
    }

    const dt = Math.max(1 / 240, Math.min(0.25, timeSec - this.lastTimeSec));
    this.lastTimeSec = timeSec;

    const dx = this.xFilter.hasLast() ? (value - this.xFilter.lastValue()) / dt : 0;
    const edx = this.dxFilter.filter(dx, smoothingFactor(dt, this.dCutoff));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.xFilter.filter(value, smoothingFactor(dt, cutoff));
  }

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTimeSec = null;
  }
}

export class OneEuroFilter3D {
  private fx: OneEuroFilter1D;
  private fy: OneEuroFilter1D;
  private fz: OneEuroFilter1D;

  constructor(options: OneEuroOptions = {}) {
    this.fx = new OneEuroFilter1D(options);
    this.fy = new OneEuroFilter1D(options);
    this.fz = new OneEuroFilter1D(options);
  }

  filter(v: Vec3, timeSec: number): Vec3 {
    return {
      x: this.fx.filter(v.x, timeSec),
      y: this.fy.filter(v.y, timeSec),
      z: this.fz.filter(v.z, timeSec),
    };
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fz.reset();
  }
}
