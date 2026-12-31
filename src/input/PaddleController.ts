import type { AssistLevel, BallState, ControlMode, Handedness, PaddleState, Vec3 } from '../types';
import { PADDLE_RADIUS, PLAYER_BOUNDS } from '../physics/constants';
import { vec3Clone, vec3Copy, vec3Normalize } from '../physics/BallPhysics';
import type { PredictedIntercept } from '../physics/TrajectoryPredictor';
import { CalibrationManager } from './Calibration';
import type { GyroPose } from './GyroController';
import type { HandFrame } from './HandTracker';
import { OneEuroFilter3D } from './OneEuroFilter';

interface VelocitySample {
  pos: Vec3;
  timeSec: number;
}

/** Shifts 3D paddle 52px above the user's thumb on mobile touchscreens so finger never blocks view! */
const TOUCH_THUMB_OFFSET_PX = 52;

/**
 * Unifies 4 control modes into a single crisp PaddleState for the 480Hz physics engine:
 *  - `touch`: Mobile Touch-Swipe Pro (with thumb visibility offset & swipe-vector spin!)
 *  - `gyro`: Smartphone physical racket tilt & wrist-flick acceleration
 *  - `camera`: 30fps MediaPipe webcam hand tracking (with 1€ filter & 120ms blur coasting)
 *  - `mouse`: Desktop exact 3D camera raycast pointer control
 */
export class PaddleController {
  private posFilter = new OneEuroFilter3D({ minCutoff: 2.6, beta: 0.35, dCutoff: 1.0 });
  private normFilter = new OneEuroFilter3D({ minCutoff: 2.0, beta: 0.12, dCutoff: 1.0 });
  private sampleBuffer: VelocitySample[] = [];
  private paddle: PaddleState;
  private lastHandDetectedSec = -10;
  private coastVel: Vec3 = { x: 0, y: 0, z: 0 };

  // Pointer / Touch state
  private pointerX = 0;
  private pointerY = 0;
  private viewportHeightPx = 800;
  private isTouchPointer = false;
  private pointerActive = false;
  private touchDragging = false;
  private mouseLeftDown = false;
  private mouseRightDown = false;
  private shiftDown = false;
  private wheelPitch = 0;
  private swingTimer = 0;
  private pendingServe = false;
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
      this.viewportHeightPx = rect.height;
      this.isTouchPointer = e.pointerType === 'touch';
      this.pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      this.pointerActive = true;
    };

    const onPointerMove = (e: PointerEvent) => {
      updateCoords(e);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        this.touchDragging = true;
        this.swingTimer = 0.14;
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events
        }
      } else if (e.button === 0) {
        this.mouseLeftDown = true;
        this.swingTimer = 0.14;
        this.pendingServe = true;
      } else if (e.button === 2) {
        this.mouseRightDown = true;
        this.swingTimer = 0.14;
      }
      updateCoords(e);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        this.touchDragging = false;
      }
      if (e.button === 0) this.mouseLeftDown = false;
      if (e.button === 2) this.mouseRightDown = false;
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onWheel = (e: WheelEvent) => {
      this.wheelPitch = clamp(this.wheelPitch - Math.sign(e.deltaY) * 0.08, -0.55, 0.55);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') this.shiftDown = true;
      if (e.code === 'Space') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'SELECT') {
          this.pendingServe = true;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') this.shiftDown = false;
    };

    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('contextmenu', onContextMenu);
    el.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    this.cleanupListeners = [
      () => el.removeEventListener('pointermove', onPointerMove),
      () => el.removeEventListener('pointerdown', onPointerDown),
      () => window.removeEventListener('pointerup', onPointerUp),
      () => window.removeEventListener('pointercancel', onPointerUp),
      () => el.removeEventListener('contextmenu', onContextMenu),
      () => el.removeEventListener('wheel', onWheel),
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
    ];
  }

  detachInputElement(): void {
    for (const fn of this.cleanupListeners) fn();
    this.cleanupListeners = [];
    this.domElement = null;
  }

  /**
   * Deterministic entry point for automated mobile touch-swipe tests.
   */
  feedSyntheticTouch(ndcX: number, ndcYTopDown: number, isDown: boolean, viewportHeightPx = 844): void {
    this.isTouchPointer = true;
    this.pointerActive = true;
    this.touchDragging = isDown;
    this.viewportHeightPx = viewportHeightPx;
    this.pointerX = ndcX;
    this.pointerY = ndcYTopDown;
    if (isDown) this.swingTimer = 0.12;
  }

  consumeServeTrigger(): boolean {
    const val = this.pendingServe;
    this.pendingServe = false;
    return val;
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
      ball?: BallState;
      intercept?: PredictedIntercept | null;
      gyroPose?: GyroPose | null;
      projectPointerToZ?: (ndcX: number, ndcYTopDown: number, planeZ: number) => Vec3;
    },
  ): { paddle: PaddleState; tossTriggered: boolean; calibrationCompleted: boolean } {
    vec3Copy(this.paddle.prevPos, this.paddle.pos);
    vec3Copy(this.paddle.prevNormal, this.paddle.normal);
    this.swingTimer = Math.max(0, this.swingTimer - dt);

    const assistLevel: AssistLevel = options?.assistLevel ?? 'standard';
    const intercept = options?.intercept ?? null;
    const gyroPose = options?.gyroPose ?? null;
    const projectPointerToZ = options?.projectPointerToZ;

    let tossTriggered = false;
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
        const spanX = 3.2 * sensitivity;
        const spanY = 1.15 * sensitivity;

        const rawX = (handFrame.mirroredX - prof.centerX) * spanX;
        let rawY = clamp(1.02 + (prof.centerY - handFrame.y) * spanY, 0.80, 1.32);

        rawY = this.applyVerticalMagnet(rawX, rawY, assistLevel, intercept);

        const scaleRatio = handFrame.palmScale / Math.max(0.08, prof.neutralScale);
        let rawZ = 1.42;
        if (assistLevel === 'pro') {
          rawZ = 1.42 - (scaleRatio - 1.0) * 0.45 * sensitivity;
        } else {
          const swingMag = Math.hypot(this.coastVel.x, this.coastVel.y);
          rawZ = 1.42 - Math.min(0.08, swingMag * 0.014);
        }

        const filteredPos = this.posFilter.filter(
          {
            x: clamp(rawX, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX),
            y: clamp(rawY, 0.80, 1.32),
            z: clamp(rawZ, PLAYER_BOUNDS.minZ, PLAYER_BOUNDS.maxZ),
          },
          nowSec,
        );

        const filteredNorm = vec3Normalize(this.normFilter.filter(handFrame.palmNormal, nowSec), {
          x: 0,
          y: 0.08,
          z: -1,
        });

        this.paddle.pos = filteredPos;
        this.paddle.normal = filteredNorm;
        this.paddle.isForehand =
          handedness === 'right' ? filteredPos.x >= -0.05 : filteredPos.x <= 0.05;
      } else if (nowSec - this.lastHandDetectedSec < 0.12) {
        this.paddle.pos.x = clamp(
          this.paddle.pos.x + this.coastVel.x * dt * 0.6,
          PLAYER_BOUNDS.minX,
          PLAYER_BOUNDS.maxX,
        );
        this.paddle.pos.y = clamp(
          this.paddle.pos.y + this.coastVel.y * dt * 0.6,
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
    } else if (controlMode === 'gyro' && gyroPose && gyroPose.active) {
      const rawX = clamp(gyroPose.normX * 0.92, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
      let rawY = clamp(1.01 + gyroPose.normY * 0.28, 0.80, 1.32);
      rawY = this.applyVerticalMagnet(rawX, rawY, assistLevel, intercept);

      const rawZ = 1.42 + Math.max(-0.10, gyroPose.swingBoostZ * 0.015);
      const filteredPos = this.posFilter.filter({ x: rawX, y: rawY, z: rawZ }, nowSec);
      const filteredNorm = vec3Normalize(this.normFilter.filter(gyroPose.normal, nowSec), {
        x: 0,
        y: 0.08,
        z: -1,
      });

      this.paddle.pos = filteredPos;
      this.paddle.normal = filteredNorm;
      this.paddle.isForehand =
        handedness === 'right' ? filteredPos.x >= -0.05 : filteredPos.x <= 0.05;
    } else {
      // Mobile Touch-Swipe (`touch`) OR Desktop Mouse (`mouse`)
      const isTouchMode = controlMode === 'touch' || this.isTouchPointer;
      const isTopspinHeld = !isTouchMode && this.mouseLeftDown && !this.shiftDown && !this.mouseRightDown;
      const isBackspinHeld = !isTouchMode && (this.mouseRightDown || this.shiftDown);

      const targetZ =
        isTopspinHeld || this.swingTimer > 0 || (isTouchMode && this.touchDragging)
          ? 1.35
          : isBackspinHeld
            ? 1.40
            : 1.42;

      // Apply upward thumb offset on touchscreens so finger never covers the paddle!
      const thumbNdcOffset = isTouchMode
        ? (TOUCH_THUMB_OFFSET_PX / Math.max(320, this.viewportHeightPx)) * 2
        : 0;
      const effectiveNdcY = clamp(this.pointerY - thumbNdcOffset, -0.96, 0.96);

      let targetX: number;
      let targetY: number;
      if (projectPointerToZ && this.pointerActive) {
        const w = projectPointerToZ(this.pointerX * (isTouchMode ? sensitivity : 1), effectiveNdcY, targetZ);
        targetX = clamp(w.x, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        targetY = clamp(w.y, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
      } else {
        const sens = 1.0 + (sensitivity - 1.0) * 0.55;
        targetX = clamp(this.pointerX * 0.98 * sens, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        targetY = clamp(1.04 - effectiveNdcY * 0.44 * sens, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
      }

      targetY = this.applyVerticalMagnet(targetX, targetY, assistLevel, intercept);

      const lerpAmt = this.pointerActive ? Math.min(1, dt * (isTouchMode ? 42 : 36)) : 0.1;
      this.paddle.pos.x += (targetX - this.paddle.pos.x) * lerpAmt;
      this.paddle.pos.y += (targetY - this.paddle.pos.y) * lerpAmt;
      this.paddle.pos.z += (targetZ - this.paddle.pos.z) * lerpAmt;

      let pitchY = this.wheelPitch;
      if (isTopspinHeld) {
        pitchY = -0.32;
      } else if (isBackspinHeld) {
        pitchY = 0.40;
      } else {
        pitchY += 0.08;
      }

      const yawX = clamp(-this.paddle.pos.x * 0.25, -0.34, 0.34);
      this.paddle.normal = vec3Normalize({ x: yawX, y: pitchY, z: -1 }, { x: 0, y: 0.08, z: -1 });
      this.paddle.isForehand =
        handedness === 'right' ? this.paddle.pos.x >= -0.05 : this.paddle.pos.x <= 0.05;
    }

    // Rolling 45ms window to compute responsive peak-blended 3D swing velocity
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

      vx = clamp(avgVx * 0.6 + instVx * 0.4, -14, 14);
      vy = clamp(avgVy * 0.6 + instVy * 0.4, -14, 14);
      vz = clamp(avgVz * 0.6 + instVz * 0.4, -16, 10);
    }

    if (controlMode === 'touch' || (controlMode === 'mouse' && this.isTouchPointer)) {
      // Touch Swipe Pro: upward swipe -> heavy topspin, downward chop -> heavy backspin, sideways -> sidespin!
      const swipeSpeed = Math.hypot(vx, vy);
      if (vy > 0.9) {
        vy = Math.max(vy * 1.55, 4.2);
        this.paddle.normal = vec3Normalize(
          { x: this.paddle.normal.x, y: -0.30, z: -1 },
          this.paddle.normal,
        );
      } else if (vy < -0.9) {
        vy = Math.min(vy * 1.45, -3.1);
        this.paddle.normal = vec3Normalize(
          { x: this.paddle.normal.x, y: 0.38, z: -1 },
          this.paddle.normal,
        );
      }
      if (Math.abs(vx) > 1.1) {
        vx = clamp(vx * 1.35, -14, 14);
      }
      vz = Math.min(vz, -3.4 - Math.min(5.2, swipeSpeed * 0.52));
    } else if (controlMode === 'gyro' && gyroPose) {
      const planarSpeed = Math.hypot(vx, vy);
      vy = clamp(vy + gyroPose.brushBoostY, -14, 14);
      vz = Math.min(vz, -2.8 + gyroPose.swingBoostZ - Math.min(3.5, planarSpeed * 0.5));
    } else if (controlMode === 'mouse') {
      const isTopspinHeld = this.mouseLeftDown && !this.shiftDown && !this.mouseRightDown;
      const isBackspinHeld = this.mouseRightDown || this.shiftDown;
      const lateralSpeed = Math.hypot(vx, vy);

      if (isTopspinHeld || this.swingTimer > 0) {
        vy = Math.max(vy, 4.4);
        vz = Math.min(vz, -5.4 - Math.min(4.5, lateralSpeed * 0.35));
      } else if (isBackspinHeld) {
        vy = Math.min(vy, -3.2);
        vz = Math.min(vz, -3.5);
      } else {
        vz = Math.min(vz, -3.2 - Math.min(4.5, lateralSpeed * 0.4));
      }
    } else {
      // Camera mode
      const planarSpeed = Math.hypot(vx, vy);
      if (planarSpeed > 0.45) {
        vz = Math.min(vz, -Math.max(3.2, Math.min(7.8, planarSpeed * 1.15)));
      } else {
        vz = Math.min(vz, -2.4);
      }
    }

    this.paddle.vel = { x: vx, y: vy, z: vz };
    if (controlMode === 'camera' && handFrame?.detected) {
      this.coastVel = { x: vx, y: vy, z: vz };
    }

    if (this.consumeServeTrigger()) {
      tossTriggered = true;
    }

    return { paddle: this.paddle, tossTriggered, calibrationCompleted };
  }

  private applyVerticalMagnet(
    x: number,
    y: number,
    assistLevel: AssistLevel,
    intercept: PredictedIntercept | null,
  ): number {
    if (
      assistLevel !== 'pro' &&
      intercept &&
      intercept.time > 0 &&
      intercept.time <= 0.42 &&
      Math.abs(x - intercept.pos.x) <= 0.30
    ) {
      const vMag = assistLevel === 'casual' ? 0.52 : 0.32;
      const idealY = clamp(intercept.pos.y, 0.82, 1.30);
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
