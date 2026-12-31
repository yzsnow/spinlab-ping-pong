import type {
  AssistLevel,
  BallState,
  ControlMode,
  Handedness,
  PaddleState,
  ServeSpinKey,
  Vec3,
} from '../types';
import { PADDLE_RADIUS, PLAYER_BOUNDS } from '../physics/constants';
import { vec3Clone, vec3Copy, vec3Normalize } from '../physics/BallPhysics';
import type { PredictedIntercept } from '../physics/TrajectoryPredictor';
import { CalibrationManager } from './Calibration';
import type { HandFrame } from './HandTracker';
import { OneEuroFilter3D } from './OneEuroFilter';

interface VelocitySample {
  pos: Vec3;
  timeSec: number;
}

/**
 * Unifies the 2 desktop control modes into a crisp, responsive PaddleState:
 *  - `mouse`: Intuitive Windows desktop mouse (move to aim, left-click to toss / power-swing)
 *  - `camera`: High-speed index fingertip tracking (low-latency 1€ filter + predictive lead + 180ms coast)
 */
export class PaddleController {
  // High-bandwidth 1€ filter: virtually zero lag on fast finger flicks while staying jitter-free
  private posFilter = new OneEuroFilter3D({ minCutoff: 4.8, beta: 1.35, dCutoff: 1.2 });
  private normFilter = new OneEuroFilter3D({ minCutoff: 3.2, beta: 0.25, dCutoff: 1.0 });
  private sampleBuffer: VelocitySample[] = [];
  private paddle: PaddleState;
  private lastHandDetectedSec = -10;
  private coastVel: Vec3 = { x: 0, y: 0, z: 0 };

  // Mouse state
  private pointerX = 0;
  private pointerY = 0;
  private pointerActive = false;
  private mouseLeftDown = false;
  private swingTimer = 0;
  private pendingServe = false;
  private pendingHighToss = false;
  private spaceDownAtSec: number | null = null;
  private heldKeys = new Set<string>();
  private domElement: HTMLElement | null = null;
  private cleanupListeners: Array<() => void> = [];

  public readonly calibration = new CalibrationManager();

  constructor() {
    this.paddle = {
      pos: { x: 0.12, y: 0.96, z: 1.42 },
      prevPos: { x: 0.12, y: 0.96, z: 1.42 },
      vel: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0.08, z: -0.99 },
      prevNormal: { x: 0, y: 0.08, z: -0.99 },
      radius: PADDLE_RADIUS,
      owner: 'player',
      isForehand: true,
    };
  }

  attachInputElement(el: HTMLElement): void {
    this.detachInputElement();
    this.domElement = el;
    el.style.touchAction = 'none';

    const updateCoords = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      this.pointerActive = true;
    };

    const onPointerMove = (e: PointerEvent) => {
      updateCoords(e);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 0) {
        this.mouseLeftDown = true;
        this.swingTimer = 0.16;
        this.pendingServe = true;
      }
      updateCoords(e);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button === 0) this.mouseLeftDown = false;
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      this.heldKeys.add(e.code);

      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat && this.spaceDownAtSec === null) {
          this.spaceDownAtSec = performance.now() / 1000;
        } else if (this.spaceDownAtSec !== null && performance.now() / 1000 - this.spaceDownAtSec >= 0.60) {
          // Auto-release high toss when held continuously >= 0.60s
          this.spaceDownAtSec = null;
          this.pendingServe = true;
          this.pendingHighToss = true;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.heldKeys.delete(e.code);
      if (e.code === 'Space' && this.spaceDownAtSec !== null) {
        const holdSec = performance.now() / 1000 - this.spaceDownAtSec;
        this.spaceDownAtSec = null;
        this.pendingServe = true;
        this.pendingHighToss = holdSec >= 0.24;
      }
    };

    const onBlur = () => {
      this.heldKeys.clear();
      this.spaceDownAtSec = null;
      this.mouseLeftDown = false;
    };

    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    this.cleanupListeners = [
      () => el.removeEventListener('pointermove', onPointerMove),
      () => el.removeEventListener('pointerdown', onPointerDown),
      () => window.removeEventListener('pointerup', onPointerUp),
      () => window.removeEventListener('pointercancel', onPointerUp),
      () => el.removeEventListener('contextmenu', onContextMenu),
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
      () => window.removeEventListener('blur', onBlur),
    ];
  }

  detachInputElement(): void {
    for (const fn of this.cleanupListeners) fn();
    this.cleanupListeners = [];
    this.domElement = null;
  }

  /**
   * Deterministic entry point for automated mouse input tests.
   */
  feedSyntheticMouse(ndcX: number, ndcYTopDown: number, leftDown: boolean): void {
    this.pointerActive = true;
    this.pointerX = ndcX;
    this.pointerY = ndcYTopDown;
    if (leftDown && !this.mouseLeftDown) {
      this.pendingServe = true;
      this.swingTimer = 0.16;
    }
    this.mouseLeftDown = leftDown;
  }

  getActiveServeSpinKey(): ServeSpinKey {
    if (this.heldKeys.has('KeyQ')) return 'side_topspin';
    if (this.heldKeys.has('KeyE')) return 'side_backspin';
    if (this.heldKeys.has('KeyW')) return 'topspin';
    if (this.heldKeys.has('KeyS')) return 'backspin';
    if (this.heldKeys.has('KeyA')) return 'left_sidespin';
    if (this.heldKeys.has('KeyD')) return 'right_sidespin';
    return 'none';
  }

  consumeServeTrigger(): { triggered: boolean; highToss: boolean } {
    const val = this.pendingServe;
    const highToss = this.pendingHighToss;
    this.pendingServe = false;
    this.pendingHighToss = false;
    return { triggered: val, highToss };
  }

  resetFilters(): void {
    this.posFilter.reset();
    this.normFilter.reset();
    this.sampleBuffer = [];
  }

  getPointerY(): number {
    return this.pointerY;
  }

  getState(): PaddleState {
    return this.paddle;
  }

  update(
    nowSec: number,
    dt: number,
    controlMode: ControlMode,
    handedness: Handedness,
    sensitivity: number,
    handFrame: HandFrame | null,
    options?: {
      assistLevel?: AssistLevel;
      verticalMagnet?: boolean;
      ball?: BallState;
      intercept?: PredictedIntercept | null;
      projectPointerToZ?: (ndcX: number, ndcYTopDown: number, planeZ: number) => Vec3;
    },
  ): {
    paddle: PaddleState;
    tossTriggered: boolean;
    highToss: boolean;
    calibrationCompleted: boolean;
  } {
    vec3Copy(this.paddle.prevPos, this.paddle.pos);
    vec3Copy(this.paddle.prevNormal, this.paddle.normal);
    this.swingTimer = Math.max(0, this.swingTimer - dt);

    const assistLevel: AssistLevel = options?.assistLevel ?? 'casual';
    const verticalMagnet = options?.verticalMagnet ?? true;
    const intercept = options?.intercept ?? null;
    const projectPointerToZ = options?.projectPointerToZ;

    let tossTriggered = false;
    let highToss = false;
    let calibrationCompleted = false;

    if (controlMode === 'camera' && handFrame) {
      if (this.calibration.isCalibrating()) {
        calibrationCompleted = this.calibration.update(
          nowSec,
          handFrame.mirroredX,
          handFrame.y,
          handFrame.palmScale,
          handFrame.detected,
        );
      }

      if (handFrame.detected) {
        this.lastHandDetectedSec = nowSec;
        if (handFrame.tossGesture) tossTriggered = true;

        const prof = this.calibration.getProfile();
        // Generous fingertip mapping so quick, small finger motions cover the entire table effortlessly
        const spanX = 3.8 * sensitivity;
        const spanY = 1.45 * sensitivity;

        const rawX = (handFrame.mirroredX - prof.centerX) * spanX;
        let rawY = clamp(1.02 + (prof.centerY - handFrame.y) * spanY, 0.78, 1.36);

        if (verticalMagnet) {
          rawY = this.applyVerticalMagnet(rawX, rawY, assistLevel, intercept);
        }

        const swingMag = Math.hypot(this.coastVel.x, this.coastVel.y);
        const rawZ = 1.42 - Math.min(0.10, swingMag * 0.016);

        const filteredPos = this.posFilter.filter(
          {
            x: clamp(rawX, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX),
            y: clamp(rawY, 0.78, 1.36),
            z: clamp(rawZ, PLAYER_BOUNDS.minZ, PLAYER_BOUNDS.maxZ),
          },
          nowSec,
        );

        // Lightweight 16ms predictive lead on fast fingertip motion to eliminate webcam latency feel
        const leadSec = 0.016;
        filteredPos.x = clamp(filteredPos.x + this.coastVel.x * leadSec, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        filteredPos.y = clamp(filteredPos.y + this.coastVel.y * leadSec, 0.78, 1.36);

        const filteredNorm = vec3Normalize(this.normFilter.filter(handFrame.palmNormal, nowSec), {
          x: 0,
          y: 0.08,
          z: -1,
        });

        this.paddle.pos = filteredPos;
        this.paddle.normal = filteredNorm;
        this.paddle.isForehand =
          handedness === 'right' ? filteredPos.x >= -0.05 : filteredPos.x <= 0.05;
      } else if (nowSec - this.lastHandDetectedSec < 0.18) {
        this.paddle.pos.x = clamp(
          this.paddle.pos.x + this.coastVel.x * dt * 0.7,
          PLAYER_BOUNDS.minX,
          PLAYER_BOUNDS.maxX,
        );
        this.paddle.pos.y = clamp(
          this.paddle.pos.y + this.coastVel.y * dt * 0.7,
          PLAYER_BOUNDS.minY,
          PLAYER_BOUNDS.maxY,
        );
        this.coastVel.x *= 0.88;
        this.coastVel.y *= 0.88;
        this.coastVel.z *= 0.88;
      } else {
        this.coastVel.x *= 0.78;
        this.coastVel.y *= 0.78;
        this.coastVel.z *= 0.78;
        this.paddle.vel.x *= 0.82;
        this.paddle.vel.y *= 0.82;
        this.paddle.vel.z *= 0.82;
      }
    } else {
      // Desktop Mouse (`mouse`)
      const isPowerSwing = this.mouseLeftDown || this.swingTimer > 0;
      const targetZ = isPowerSwing ? 1.34 : 1.42;

      let targetX: number;
      let targetY: number;
      if (projectPointerToZ && this.pointerActive) {
        const w = projectPointerToZ(this.pointerX, this.pointerY, targetZ);
        targetX = clamp(w.x, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        targetY = clamp(w.y, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
      } else {
        const sens = 1.0 + (sensitivity - 1.0) * 0.55;
        targetX = clamp(this.pointerX * 0.98 * sens, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        targetY = clamp(1.04 - this.pointerY * 0.44 * sens, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
      }

      if (verticalMagnet) {
        targetY = this.applyVerticalMagnet(targetX, targetY, assistLevel, intercept);
      }

      const lerpAmt = this.pointerActive ? Math.min(1, dt * 42) : 0.1;
      this.paddle.pos.x += (targetX - this.paddle.pos.x) * lerpAmt;
      this.paddle.pos.y += (targetY - this.paddle.pos.y) * lerpAmt;
      this.paddle.pos.z += (targetZ - this.paddle.pos.z) * lerpAmt;

      const pitchY = isPowerSwing ? -0.18 : 0.08;
      const yawX = clamp(-this.paddle.pos.x * 0.25, -0.34, 0.34);
      this.paddle.normal = vec3Normalize({ x: yawX, y: pitchY, z: -1 }, { x: 0, y: 0.08, z: -1 });
      this.paddle.isForehand =
        handedness === 'right' ? this.paddle.pos.x >= -0.05 : this.paddle.pos.x <= 0.05;
    }

    // Rolling 45ms window to compute crisp, responsive 3D swing velocity
    this.sampleBuffer.push({ pos: vec3Clone(this.paddle.pos), timeSec: nowSec });
    while (this.sampleBuffer.length > 2 && nowSec - this.sampleBuffer[0].timeSec > 0.05) {
      this.sampleBuffer.shift();
    }

    let vx = 0;
    let vy = 0;
    let vz = 0;
    if (this.sampleBuffer.length >= 2) {
      const oldest = this.sampleBuffer[0];
      const latest = this.sampleBuffer[this.sampleBuffer.length - 1];
      const span = Math.max(0.008, latest.timeSec - oldest.timeSec);
      const avgVx = (latest.pos.x - oldest.pos.x) / span;
      const avgVy = (latest.pos.y - oldest.pos.y) / span;
      const avgVz = (latest.pos.z - oldest.pos.z) / span;

      const instDt = Math.max(0.004, dt);
      const instVx = (this.paddle.pos.x - this.paddle.prevPos.x) / instDt;
      const instVy = (this.paddle.pos.y - this.paddle.prevPos.y) / instDt;
      const instVz = (this.paddle.pos.z - this.paddle.prevPos.z) / instDt;

      vx = clamp(avgVx * 0.55 + instVx * 0.45, -14, 14);
      vy = clamp(avgVy * 0.55 + instVy * 0.45, -14, 14);
      vz = clamp(avgVz * 0.55 + instVz * 0.45, -16, 10);
    }

    if (controlMode === 'mouse') {
      const isPowerSwing = this.mouseLeftDown || this.swingTimer > 0;
      const lateralSpeed = Math.hypot(vx, vy);

      if (isPowerSwing) {
        vy = Math.max(vy, 3.6);
        vz = Math.min(vz, -6.2 - Math.min(4.8, lateralSpeed * 0.4));
      } else {
        vz = Math.min(vz, -3.6 - Math.min(4.6, lateralSpeed * 0.42));
      }
    } else {
      // Camera fingertip mode: snappy speed boost so light finger flicks produce lively shots
      const planarSpeed = Math.hypot(vx, vy);
      if (planarSpeed > 0.35) {
        vz = Math.min(vz, -Math.max(3.8, Math.min(9.2, planarSpeed * 1.45)));
      } else {
        vz = Math.min(vz, -3.0);
      }
    }

    this.paddle.vel = { x: vx, y: vy, z: vz };
    if (controlMode === 'camera' && handFrame?.detected) {
      this.coastVel = { x: vx, y: vy, z: vz };
    }

    const serveTrig = this.consumeServeTrigger();
    if (serveTrig.triggered) {
      tossTriggered = true;
      highToss = serveTrig.highToss;
    }

    return { paddle: this.paddle, tossTriggered, highToss, calibrationCompleted };
  }

  private applyVerticalMagnet(
    x: number,
    y: number,
    assistLevel: AssistLevel,
    intercept: PredictedIntercept | null,
  ): number {
    if (
      intercept &&
      intercept.time > 0 &&
      intercept.time <= 0.48 &&
      Math.abs(x - intercept.pos.x) <= 0.36
    ) {
      const vMag = assistLevel === 'casual' ? 0.62 : 0.42;
      const idealY = clamp(intercept.pos.y, 0.80, 1.32);
      return y * (1 - vMag) + idealY * vMag;
    }
    return y;
  }

  getAttachedElement(): HTMLElement | null {
    return this.domElement;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
