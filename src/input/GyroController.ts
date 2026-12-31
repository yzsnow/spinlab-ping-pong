import type { Handedness, TrackingStatus, Vec3 } from '../types';
import { vec3Normalize } from '../physics/BallPhysics';

export interface GyroSample {
  /** Front-to-back phone pitch in degrees (-180..180, ~38 when held comfortably). */
  beta: number;
  /** Left-to-right phone roll/tilt in degrees (-90..90). */
  gamma: number;
  /** Linear swing acceleration magnitude (m/s^2) from wrist flick. */
  swingAccel: number;
  /** Upward vs downward wrist flick component (+ = topspin loop, - = backspin chop). */
  verticalAccel: number;
  timestampSec: number;
}

export interface GyroPose {
  active: boolean;
  /** Normalized horizontal aim in [-1, 1]. */
  normX: number;
  /** Normalized vertical aim in [-1, 1] (-1 = low, +1 = high). */
  normY: number;
  /** Paddle face normal vector facing opponent (-Z). */
  normal: Vec3;
  /** Forward & brush impulse triggered by physical phone swing! */
  swingBoostZ: number;
  brushBoostY: number;
}

/**
 * Turns a smartphone into a physical ping-pong racket using DeviceOrientation + DeviceMotion!
 * Handles iOS 13+ permission prompts and 1-tap neutral grip calibration.
 */
export class GyroController {
  private running = false;
  private hasReceivedData = false;
  private calibrated = false;
  private neutralBeta = 38;
  private neutralGamma = 0;

  private latestBeta = 38;
  private latestGamma = 0;
  private latestSwingAccel = 0;
  private latestVerticalAccel = 0;
  private swingDecayTimer = 0;

  private onStatusChange?: (status: TrackingStatus) => void;
  private cleanupFns: Array<() => void> = [];

  constructor(onStatusChange?: (status: TrackingStatus) => void) {
    this.onStatusChange = onStatusChange;
  }

  isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<boolean> {
    if (this.running) return true;
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      this.onStatusChange?.({
        state: 'error',
        label: '不支持陀螺仪',
        error: '当前设备不支持陀螺仪传感器，已切换为触屏模式',
      });
      return false;
    }

    // Request iOS 13+ motion/orientation permission if required
    try {
      const OrientCtor = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof OrientCtor.requestPermission === 'function') {
        const perm = await OrientCtor.requestPermission();
        if (perm !== 'granted') {
          this.onStatusChange?.({
            state: 'error',
            label: '未授权陀螺仪',
            error: '未获得动作与方向传感器权限，已切换为触屏模式',
          });
          return false;
        }
      }

      const MotionCtor = window.DeviceMotionEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof MotionCtor?.requestPermission === 'function') {
        await MotionCtor.requestPermission().catch(() => {});
      }
    } catch {
      this.onStatusChange?.({
        state: 'error',
        label: '需HTTPS环境',
        error: '手机浏览器需在 HTTPS 或本地 App 内启用陀螺仪，已切为触屏模式',
      });
      return false;
    }

    const onOrient = (e: DeviceOrientationEvent) => {
      if (e.beta === null || e.gamma === null) return;
      this.latestBeta = e.beta;
      this.latestGamma = e.gamma;
      if (!this.hasReceivedData) {
        this.hasReceivedData = true;
        if (!this.calibrated) {
          this.calibrateNeutral();
        }
        this.onStatusChange?.({ state: 'gyro', label: '陀螺仪握拍已激活' });
      }
    };

    const onMotion = (e: DeviceMotionEvent) => {
      const acc = e.acceleration;
      if (acc && acc.x !== null && acc.y !== null && acc.z !== null) {
        const mag = Math.hypot(acc.x, acc.y, acc.z);
        if (mag > 2.2) {
          this.latestSwingAccel = Math.min(18, mag);
          this.latestVerticalAccel = clamp(acc.y + acc.z * 0.4, -12, 12);
          this.swingDecayTimer = 0.16;
        }
      } else if (e.accelerationIncludingGravity) {
        const ag = e.accelerationIncludingGravity;
        if (ag.x !== null && ag.y !== null && ag.z !== null) {
          const net = Math.abs(Math.hypot(ag.x, ag.y, ag.z) - 9.81);
          if (net > 2.5) {
            this.latestSwingAccel = Math.min(18, net);
            this.latestVerticalAccel = clamp((ag.y - 5.5) * 0.7, -12, 12);
            this.swingDecayTimer = 0.16;
          }
        }
      }
    };

    window.addEventListener('deviceorientation', onOrient);
    window.addEventListener('devicemotion', onMotion);
    this.cleanupFns = [
      () => window.removeEventListener('deviceorientation', onOrient),
      () => window.removeEventListener('devicemotion', onMotion),
    ];

    this.running = true;
    this.onStatusChange?.({
      state: 'gyro',
      label: this.hasReceivedData ? '陀螺仪握拍已激活' : '倾斜手机控拍',
    });
    return true;
  }

  stop(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
    this.running = false;
    this.hasReceivedData = false;
  }

  calibrateNeutral(): void {
    this.neutralBeta = clamp(this.latestBeta, -20, 85);
    this.neutralGamma = clamp(this.latestGamma, -45, 45);
    this.calibrated = true;
  }

  /**
   * Deterministic entry point for automated Vitest mobile sensor tests.
   */
  feedSyntheticSample(sample: GyroSample): void {
    this.running = true;
    this.hasReceivedData = true;
    this.latestBeta = sample.beta;
    this.latestGamma = sample.gamma;
    if (sample.swingAccel > 2.0) {
      this.latestSwingAccel = Math.min(18, sample.swingAccel);
      this.latestVerticalAccel = clamp(sample.verticalAccel, -12, 12);
      this.swingDecayTimer = 0.16;
    }
  }

  samplePose(dt: number, handedness: Handedness, sensitivity: number): GyroPose {
    this.swingDecayTimer = Math.max(0, this.swingDecayTimer - dt);
    if (this.swingDecayTimer <= 0) {
      this.latestSwingAccel *= 0.75;
      this.latestVerticalAccel *= 0.75;
    }

    if (!this.running || !this.hasReceivedData) {
      return {
        active: false,
        normX: 0,
        normY: 0,
        normal: { x: 0, y: 0.08, z: -1 },
        swingBoostZ: 0,
        brushBoostY: 0,
      };
    }

    const dGamma = (this.latestGamma - this.neutralGamma) * sensitivity;
    const dBeta = (this.latestBeta - this.neutralBeta) * sensitivity;

    // Full table horizontal reach within +-28 degrees wrist roll
    const normX = clamp(dGamma / 28, -1.15, 1.15);
    // Raising phone nose (dBeta > 0) lifts paddle slightly; dipping forward closes face for topspin
    const normY = clamp(dBeta / 24, -1, 1);

    const pitchY = clamp(-dBeta * 0.014, -0.38, 0.42);
    const yawX = clamp((handedness === 'left' ? normX : -normX) * 0.32, -0.38, 0.38);

    return {
      active: true,
      normX,
      normY,
      normal: vec3Normalize({ x: yawX, y: pitchY + 0.06, z: -1 }, { x: 0, y: 0.06, z: -1 }),
      swingBoostZ: this.latestSwingAccel > 1.5 ? -Math.min(7.5, this.latestSwingAccel * 0.48) : 0,
      brushBoostY: this.latestVerticalAccel * 0.45,
    };
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
