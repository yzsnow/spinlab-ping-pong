export interface CalibrationProfile {
  centerX: number;
  centerY: number;
  neutralScale: number;
}

const STORAGE_KEY = 'spinlab_pp_calibration_v1';

const DEFAULT_CALIBRATION: CalibrationProfile = {
  centerX: 0.5,
  centerY: 0.62,
  neutralScale: 0.175,
};

interface Sample {
  x: number;
  y: number;
  scale: number;
}

export class CalibrationManager {
  private profile: CalibrationProfile;
  private active = false;
  private startTimeSec = 0;
  private durationSec = 1.5;
  private samples: Sample[] = [];
  private lastCountdown: number | null = null;

  constructor() {
    this.profile = this.loadProfile();
  }

  getProfile(): CalibrationProfile {
    return { ...this.profile };
  }

  isCalibrating(): boolean {
    return this.active;
  }

  getCountdown(): number | null {
    return this.active ? this.lastCountdown : null;
  }

  start(nowSec: number, durationSec = 1.5): void {
    this.active = true;
    this.startTimeSec = nowSec;
    this.durationSec = durationSec;
    this.samples = [];
    this.lastCountdown = 3;
  }

  cancel(): void {
    this.active = false;
    this.samples = [];
    this.lastCountdown = null;
  }

  /**
   * Feeds a raw mirrored palm sample during calibration.
   * Returns `true` when calibration finishes and updates the stored profile.
   */
  update(nowSec: number, mirroredX: number, y: number, palmScale: number, hasHand: boolean): boolean {
    if (!this.active) return false;

    const elapsed = nowSec - this.startTimeSec;
    const remaining = Math.max(0, this.durationSec - elapsed);
    this.lastCountdown = remaining > 0 ? Math.ceil((remaining / this.durationSec) * 3) : 0;

    if (hasHand && palmScale > 0.05 && palmScale < 0.65) {
      this.samples.push({ x: mirroredX, y, scale: palmScale });
    }

    if (elapsed >= this.durationSec) {
      this.active = false;
      this.lastCountdown = null;

      if (this.samples.length >= 6) {
        // Trim extreme 15% outliers using median-ish sorting
        const xs = this.samples.map((s) => s.x).sort((a, b) => a - b);
        const ys = this.samples.map((s) => s.y).sort((a, b) => a - b);
        const ss = this.samples.map((s) => s.scale).sort((a, b) => a - b);
        const mid = Math.floor(this.samples.length / 2);

        this.profile = {
          centerX: clamp(xs[mid], 0.2, 0.8),
          centerY: clamp(ys[mid], 0.25, 0.82),
          neutralScale: clamp(ss[mid], 0.08, 0.42),
        };
        this.saveProfile();
        return true;
      }
      return false;
    }

    return false;
  }

  resetDefault(): void {
    this.profile = { ...DEFAULT_CALIBRATION };
    this.saveProfile();
  }

  private loadProfile(): CalibrationProfile {
    try {
      if (typeof localStorage === 'undefined') return { ...DEFAULT_CALIBRATION };
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_CALIBRATION };
      const parsed = JSON.parse(raw) as Partial<CalibrationProfile>;
      if (
        typeof parsed.centerX === 'number' &&
        typeof parsed.centerY === 'number' &&
        typeof parsed.neutralScale === 'number'
      ) {
        return {
          centerX: clamp(parsed.centerX, 0.2, 0.8),
          centerY: clamp(parsed.centerY, 0.25, 0.82),
          neutralScale: clamp(parsed.neutralScale, 0.08, 0.42),
        };
      }
    } catch {
      // Ignore storage access errors
    }
    return { ...DEFAULT_CALIBRATION };
  }

  private saveProfile(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.profile));
      }
    } catch {
      // Ignore storage errors
    }
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
