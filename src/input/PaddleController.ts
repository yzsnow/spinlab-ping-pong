import type {
  AssistLevel,
  BallState,
  ControlMode,
  Handedness,
  PaddleState,
  RallySpinCommand,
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

const HIGH_TOSS_HOLD_SEC = 0.24;
const HIGH_TOSS_AUTO_SEC = 0.55;

/**
 * Unifies Desktop Mouse & Hybrid Camera tracking into a crisp PaddleState:
 *  - `mouse`: Responsive mouse (absolute OR Pointer Lock relative mode; NO vertical magnet!)
 *  - `camera`: Web-Worker hybrid anchor tracking (adaptive 1€ filter, auto-recenter anti-drift,
 *              duplicate-frame protection, smooth 280ms coasting, optional vertical magnet!)
 */
export class PaddleController {
  // Adaptive 1€ filter tuned for rock-solid idle & snappy fast swings
  private posFilter = new OneEuroFilter3D({ minCutoff: 2.2, beta: 0.75, dCutoff: 1.2 });
  private normFilter = new OneEuroFilter3D({ minCutoff: 2.8, beta: 0.25, dCutoff: 1.0 });
  private sampleBuffer: VelocitySample[] = [];
  private paddle: PaddleState;
  private lastHandDetectedSec = -10;
  private coastVel: Vec3 = { x: 0, y: 0, z: 0 };
  private autoOffsetX = 0;
  private autoOffsetY = 0;
  private isCoasting = false;

  // Mouse / Touch state
  private pointerX = 0;
  private pointerY = 0;
  private pointerActive = false;
  private mouseLeftDown = false;
  private mouseRightDown = false;
  private activeTouchPointerId: number | null = null;
  private touchStartX = 0;
  private touchStartY = 0;
  private touchDragged = false;
  private lastPointerType: 'mouse' | 'touch' | 'pen' = 'mouse';
  private touchDropShot = false;
  private touchServeSpinKey: ServeSpinKey = 'none';
  private swingTimer = 0;
  private pendingServe = false;
  private pendingHighToss = false;
  private serveHoldMode = false;
  private leftDownAtSec: number | null = null;
  private leftHoldElapsed: number | null = null;
  private spaceDownAtSec: number | null = null;
  private spaceHoldElapsed: number | null = null;
  private heldKeys = new Set<string>();
  private domElement: HTMLElement | null = null;
  private cleanupListeners: Array<() => void> = [];

  public readonly calibration = new CalibrationManager();

  constructor(owner: 'player' | 'ai' = 'player', initialZ = 1.42) {
    this.paddle = {
      pos: { x: 0.12, y: 0.96, z: initialZ },
      prevPos: { x: 0.12, y: 0.96, z: initialZ },
      vel: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0.08, z: owner === 'player' ? -0.99 : 0.99 },
      prevNormal: { x: 0, y: 0.08, z: owner === 'player' ? -0.99 : 0.99 },
      radius: PADDLE_RADIUS,
      owner,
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

      // Support Pointer Lock relative movement (used in split-screen 2P!)
      if (e.pointerType !== 'touch' && document.pointerLockElement === el) {
        this.pointerX = clamp(this.pointerX + (e.movementX / Math.max(240, rect.width * 0.5)) * 2.0, -1, 1);
        this.pointerY = clamp(this.pointerY + (e.movementY / Math.max(240, rect.height)) * 2.0, -1, 1);
        this.pointerActive = true;
        return;
      }

      const rawX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const rawY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      this.pointerX = clamp(rawX, -1, 1);
      // Upward thumb visibility offset on touch screens so finger never hides paddle
      this.pointerY = clamp(e.pointerType === 'touch' ? rawY - 0.16 : rawY, -1, 1);
      this.pointerActive = true;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId !== this.activeTouchPointerId) return;
        if (
          !this.touchDragged &&
          Math.hypot(e.clientX - this.touchStartX, e.clientY - this.touchStartY) > 14
        ) {
          this.touchDragged = true;
          this.leftDownAtSec = null;
          this.leftHoldElapsed = null;
        }
      }
      updateCoords(e);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (this.activeTouchPointerId !== null) return;
        this.activeTouchPointerId = e.pointerId;
        this.lastPointerType = 'touch';
        this.touchStartX = e.clientX;
        this.touchStartY = e.clientY;
        this.touchDragged = false;
        try {
          el.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore if browser rejects capture
        }
        if (this.serveHoldMode) {
          this.leftDownAtSec = performance.now() / 1000;
          this.leftHoldElapsed = 0;
        }
        updateCoords(e);
        return;
      }

      this.lastPointerType = e.pointerType === 'pen' ? 'pen' : 'mouse';
      if (e.button === 0) {
        this.mouseLeftDown = true;
        if (this.serveHoldMode) {
          this.leftDownAtSec = performance.now() / 1000;
          this.leftHoldElapsed = 0;
        } else {
          this.swingTimer = 0.16;
          this.pendingServe = true;
          this.pendingHighToss = false;
        }
      } else if (e.button === 2) {
        this.mouseRightDown = true;
      }
      updateCoords(e);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId !== this.activeTouchPointerId) return;
        this.activeTouchPointerId = null;
        if (e.type === 'pointercancel') {
          this.leftDownAtSec = null;
          this.leftHoldElapsed = null;
          return;
        }
        if (!this.touchDragged) {
          if (this.leftDownAtSec !== null || this.leftHoldElapsed !== null) {
            const wallHold =
              this.leftDownAtSec !== null
                ? Math.max(0, performance.now() / 1000 - this.leftDownAtSec)
                : 0;
            const holdSec = Math.max(this.leftHoldElapsed ?? 0, wallHold);
            this.leftDownAtSec = null;
            this.leftHoldElapsed = null;
            this.pendingServe = true;
            this.pendingHighToss = holdSec >= HIGH_TOSS_HOLD_SEC;
          } else {
            this.swingTimer = 0.16;
            this.pendingServe = true;
            this.pendingHighToss = false;
          }
        } else {
          this.leftDownAtSec = null;
          this.leftHoldElapsed = null;
        }
        return;
      }

      if (e.button === 0) {
        this.mouseLeftDown = false;
        if (this.leftDownAtSec !== null || this.leftHoldElapsed !== null) {
          const wallHold =
            this.leftDownAtSec !== null
              ? Math.max(0, performance.now() / 1000 - this.leftDownAtSec)
              : 0;
          const holdSec = Math.max(this.leftHoldElapsed ?? 0, wallHold);
          this.leftDownAtSec = null;
          this.leftHoldElapsed = null;
          this.pendingServe = true;
          this.pendingHighToss = holdSec >= HIGH_TOSS_HOLD_SEC;
        }
      } else if (e.button === 2) {
        this.mouseRightDown = false;
      }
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
        if (!this.serveHoldMode) {
          if (!e.repeat) {
            this.pendingServe = true;
            this.pendingHighToss = false;
          }
        } else if (!e.repeat && this.spaceDownAtSec === null) {
          this.spaceDownAtSec = performance.now() / 1000;
          this.spaceHoldElapsed = 0;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.heldKeys.delete(e.code);
      if (e.code === 'Space' && (this.spaceDownAtSec !== null || this.spaceHoldElapsed !== null)) {
        const wallHold =
          this.spaceDownAtSec !== null
            ? Math.max(0, performance.now() / 1000 - this.spaceDownAtSec)
            : 0;
        const holdSec = Math.max(this.spaceHoldElapsed ?? 0, wallHold);
        this.spaceDownAtSec = null;
        this.spaceHoldElapsed = null;
        this.pendingServe = true;
        this.pendingHighToss = holdSec >= HIGH_TOSS_HOLD_SEC;
      }
    };

    const onBlur = () => {
      this.heldKeys.clear();
      this.activeTouchPointerId = null;
      this.touchDropShot = false;
      this.leftDownAtSec = null;
      this.leftHoldElapsed = null;
      this.spaceDownAtSec = null;
      this.spaceHoldElapsed = null;
      this.mouseLeftDown = false;
      this.mouseRightDown = false;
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

  setServeHoldMode(enabled: boolean): void {
    this.serveHoldMode = enabled;
    if (!enabled) {
      this.leftDownAtSec = null;
      this.leftHoldElapsed = null;
      this.spaceDownAtSec = null;
      this.spaceHoldElapsed = null;
    }
  }

  getServeHoldProgress(): number {
    if (this.leftHoldElapsed === null && this.spaceHoldElapsed === null) return 0;
    const maxElapsed = Math.max(this.leftHoldElapsed ?? 0, this.spaceHoldElapsed ?? 0);
    return clamp(maxElapsed / HIGH_TOSS_AUTO_SEC, 0, 1);
  }

  feedSyntheticMouse(ndcX: number, ndcYTopDown: number, leftDown: boolean, rightDown = false): void {
    this.pointerActive = true;
    this.pointerX = ndcX;
    this.pointerY = ndcYTopDown;
    if (this.serveHoldMode) {
      if (leftDown && !this.mouseLeftDown) {
        this.leftHoldElapsed = 0;
      } else if (!leftDown && this.mouseLeftDown && this.leftHoldElapsed !== null) {
        this.pendingServe = true;
        this.pendingHighToss = this.leftHoldElapsed >= HIGH_TOSS_HOLD_SEC;
        this.leftHoldElapsed = null;
      }
    } else if (leftDown && !this.mouseLeftDown) {
      this.pendingServe = true;
      this.pendingHighToss = false;
      this.swingTimer = 0.16;
    }
    this.mouseLeftDown = leftDown;
    this.mouseRightDown = rightDown;
  }

  setTouchDropShot(active: boolean): void {
    this.touchDropShot = active;
  }

  setTouchServeSpinKey(key: ServeSpinKey): void {
    this.touchServeSpinKey = key;
  }

  triggerTouchServe(highToss = false): void {
    this.lastPointerType = 'touch';
    this.leftDownAtSec = null;
    this.leftHoldElapsed = null;
    this.pendingServe = true;
    this.pendingHighToss = highToss;
    this.swingTimer = 0.16;
  }

  isTouchMode(): boolean {
    return this.lastPointerType === 'touch';
  }

  isPowerSwingActive(): boolean {
    const isChargingHighToss = this.serveHoldMode && this.leftHoldElapsed !== null;
    return !isChargingHighToss && (this.mouseLeftDown || this.swingTimer > 0);
  }

  isRightMouseHeld(): boolean {
    return this.mouseRightDown || this.touchDropShot;
  }

  isDropShotRequested(): boolean {
    return this.mouseRightDown || this.touchDropShot || this.heldKeys.has('KeyS');
  }

  getRallySpinCommand(): RallySpinCommand {
    if (this.mouseRightDown || this.touchDropShot) return 'drop_shot';
    if (this.heldKeys.has('KeyS')) {
      return this.mouseLeftDown || this.swingTimer > 0 ? 'backspin_chop' : 'drop_shot';
    }
    if (this.heldKeys.has('KeyA')) return 'left_sidespin';
    if (this.heldKeys.has('KeyD')) return 'right_sidespin';
    if (this.heldKeys.has('KeyW')) return 'topspin';

    // Swipe-direction spin detection from live paddle velocity
    const vx = this.paddle.vel.x;
    const vy = this.paddle.vel.y;
    if (vy >= 2.3 && vy > Math.abs(vx) * 0.85) return 'topspin';
    if (vy <= -1.9 && Math.abs(vy) > Math.abs(vx) * 0.85) return 'backspin_chop';
    if (Math.abs(vx) >= 3.6 && Math.abs(vx) > Math.abs(vy) * 1.35) {
      return vx < 0 ? 'left_sidespin' : 'right_sidespin';
    }
    return 'none';
  }

  getActiveServeSpinKey(): ServeSpinKey {
    if (this.touchServeSpinKey !== 'none') return this.touchServeSpinKey;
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
    this.autoOffsetX = 0;
    this.autoOffsetY = 0;
    this.coastVel = { x: 0, y: 0, z: 0 };
    this.isCoasting = false;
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
      invertHorizontal?: boolean; // For far-side (-Z) player in split-screen 2P
      planeZ?: number;
      skipGlobalTriggers?: boolean;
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
    const isFarSide = Boolean(options?.invertHorizontal);
    const baseZ = options?.planeZ ?? (isFarSide ? -1.42 : 1.42);
    const forwardSign = isFarSide ? 1 : -1;

    let tossTriggered = false;
    let highToss = false;
    let calibrationCompleted = false;
    let updatedVelocityFromSamples = false;

    if (controlMode === 'camera' && handFrame) {
      const isFreshSample = handFrame.isNewSample !== false;

      if (this.calibration.isCalibrating() && isFreshSample) {
        calibrationCompleted = this.calibration.update(
          nowSec,
          handFrame.mirroredX,
          handFrame.y,
          handFrame.palmScale,
          handFrame.detected,
        );
        if (calibrationCompleted) {
          this.autoOffsetX = 0;
          this.autoOffsetY = 0;
        }
      }

      if (handFrame.detected) {
        this.isCoasting = false;
        if (isFreshSample) {
          this.lastHandDetectedSec = nowSec;
          if (handFrame.tossGesture) tossTriggered = true;

          const prof = this.calibration.getProfile();
          const planarCoast = Math.hypot(this.coastVel.x, this.coastVel.y);

          // Anti-drift auto-recentering when hand hovers calmly
          if (planarCoast < 0.28 && !this.calibration.isCalibrating()) {
            const driftX = handFrame.mirroredX - prof.centerX;
            const driftY = handFrame.y - prof.centerY;
            const rate = 0.003 * Math.min(2, dt * 60);
            this.autoOffsetX = clamp(this.autoOffsetX + (driftX - this.autoOffsetX) * rate, -0.11, 0.11);
            this.autoOffsetY = clamp(this.autoOffsetY + (driftY - this.autoOffsetY) * rate, -0.11, 0.11);
          }

          const spanX = 2.45 * sensitivity;
          const spanY = 1.35 * sensitivity;
          const effX = handFrame.mirroredX - prof.centerX - this.autoOffsetX;
          const effY = handFrame.y - prof.centerY - this.autoOffsetY;

          const rawX = (isFarSide ? -effX : effX) * spanX;
          let rawY = clamp(1.02 - effY * spanY, 0.78, 1.36);

          // Vertical magnet applies ONLY in camera mode
          if (verticalMagnet) {
            rawY = this.applyVerticalMagnet(rawX, rawY, assistLevel, intercept);
          }

          const rawZ = baseZ + forwardSign * Math.min(0.08, planarCoast * 0.014);

          const filteredPos = this.posFilter.filter(
            {
              x: clamp(rawX, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX),
              y: clamp(rawY, 0.78, 1.36),
              z: isFarSide ? clamp(rawZ, -PLAYER_BOUNDS.maxZ, -PLAYER_BOUNDS.minZ) : clamp(rawZ, PLAYER_BOUNDS.minZ, PLAYER_BOUNDS.maxZ),
            },
            nowSec,
          );

          // Very gentle predictive lead ONLY during fast swings to prevent overshoot
          if (planarCoast > 0.6) {
            const leadSec = 0.008;
            filteredPos.x = clamp(filteredPos.x + this.coastVel.x * leadSec, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
            filteredPos.y = clamp(filteredPos.y + this.coastVel.y * leadSec, 0.78, 1.36);
          }

          const desiredNorm: Vec3 = isFarSide
            ? { x: -handFrame.palmNormal.x, y: handFrame.palmNormal.y, z: Math.abs(handFrame.palmNormal.z) }
            : handFrame.palmNormal;
          const filteredNorm = vec3Normalize(this.normFilter.filter(desiredNorm, nowSec), {
            x: 0,
            y: 0.08,
            z: forwardSign,
          });

          this.paddle.pos = filteredPos;
          this.paddle.normal = filteredNorm;
          this.paddle.isForehand =
            handedness === 'right' ? filteredPos.x >= -0.05 : filteredPos.x <= 0.05;

          this.sampleBuffer.push({ pos: vec3Clone(this.paddle.pos), timeSec: nowSec });
          while (this.sampleBuffer.length > 2 && nowSec - this.sampleBuffer[0].timeSec > 0.07) {
            this.sampleBuffer.shift();
          }
          updatedVelocityFromSamples = true;
        }
      } else if (nowSec - this.lastHandDetectedSec < 0.28) {
        // Smooth exponential coasting on brief tracking drops (NEVER overwritten by sampleBuffer!)
        this.isCoasting = true;
        const decay = Math.exp(-6.5 * dt);
        this.coastVel.x *= decay;
        this.coastVel.y *= decay;
        this.coastVel.z *= decay;
        this.paddle.pos.x = clamp(
          this.paddle.pos.x + this.coastVel.x * dt * 0.72,
          PLAYER_BOUNDS.minX,
          PLAYER_BOUNDS.maxX,
        );
        this.paddle.pos.y = clamp(
          this.paddle.pos.y + this.coastVel.y * dt * 0.72,
          PLAYER_BOUNDS.minY,
          PLAYER_BOUNDS.maxY,
        );
        this.paddle.vel = { x: this.coastVel.x, y: this.coastVel.y, z: this.coastVel.z };
      } else {
        this.isCoasting = true;
        const decay = Math.exp(-9.0 * dt);
        this.coastVel.x *= decay;
        this.coastVel.y *= decay;
        this.coastVel.z *= decay;
        this.paddle.vel.x *= decay;
        this.paddle.vel.y *= decay;
        this.paddle.vel.z *= decay;
        this.sampleBuffer = [];
      }
    } else {
      // Desktop Mouse (`mouse`) — supports optional vertical & short-ball depth magnet!
      this.isCoasting = false;
      const isChargingHighToss = this.serveHoldMode && this.leftHoldElapsed !== null;
      const isPowerSwing = !isChargingHighToss && (this.mouseLeftDown || this.swingTimer > 0);
      let targetZ = isPowerSwing ? baseZ + forwardSign * 0.12 : baseZ;

      let targetX: number;
      let targetY: number;
      if (projectPointerToZ && this.pointerActive) {
        const w = projectPointerToZ(this.pointerX, this.pointerY, targetZ);
        targetX = clamp(w.x, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        targetY = clamp(w.y, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
      } else {
        const sens = 1.0 + (sensitivity - 1.0) * 0.55;
        const rawX = this.pointerX * 0.98 * sens;
        targetX = clamp(isFarSide ? -rawX : rawX, PLAYER_BOUNDS.minX, PLAYER_BOUNDS.maxX);
        targetY = clamp(1.04 - this.pointerY * 0.44 * sens, PLAYER_BOUNDS.minY, PLAYER_BOUNDS.maxY);
      }

      if (verticalMagnet) {
        targetY = this.applyVerticalMagnet(targetX, targetY, assistLevel, intercept);
        const b = options?.ball;
        if (
          b &&
          b.active &&
          !isFarSide &&
          b.vel.z > 0.25 &&
          b.bouncesOnPlayer >= 1 &&
          b.pos.z > 0.65 &&
          b.pos.z < baseZ
        ) {
          targetZ = clamp(b.pos.z + 0.08, 1.12, targetZ);
        } else if (
          b &&
          b.active &&
          isFarSide &&
          b.vel.z < -0.25 &&
          b.bouncesOnAI >= 1 &&
          b.pos.z < -0.65 &&
          b.pos.z > baseZ
        ) {
          targetZ = clamp(b.pos.z - 0.08, targetZ, -1.12);
        }
      }

      const lerpAmt = this.pointerActive ? Math.min(1, dt * 42) : 0.1;
      this.paddle.pos.x += (targetX - this.paddle.pos.x) * lerpAmt;
      this.paddle.pos.y += (targetY - this.paddle.pos.y) * lerpAmt;
      this.paddle.pos.z += (targetZ - this.paddle.pos.z) * lerpAmt;

      const pitchY = isPowerSwing ? -0.18 : 0.08;
      const yawX = clamp(-this.paddle.pos.x * 0.25, -0.34, 0.34);
      this.paddle.normal = vec3Normalize({ x: yawX, y: pitchY, z: forwardSign }, {
        x: 0,
        y: 0.08,
        z: forwardSign,
      });
      this.paddle.isForehand =
        handedness === 'right' ? this.paddle.pos.x >= -0.05 : this.paddle.pos.x <= 0.05;

      this.sampleBuffer.push({ pos: vec3Clone(this.paddle.pos), timeSec: nowSec });
      while (this.sampleBuffer.length > 2 && nowSec - this.sampleBuffer[0].timeSec > 0.05) {
        this.sampleBuffer.shift();
      }
      updatedVelocityFromSamples = true;
    }

    if (!this.isCoasting && updatedVelocityFromSamples && this.sampleBuffer.length >= 2) {
      const oldest = this.sampleBuffer[0];
      const latest = this.sampleBuffer[this.sampleBuffer.length - 1];
      const span = Math.max(0.012, latest.timeSec - oldest.timeSec);
      const avgVx = (latest.pos.x - oldest.pos.x) / span;
      const avgVy = (latest.pos.y - oldest.pos.y) / span;
      const avgVz = (latest.pos.z - oldest.pos.z) / span;

      const instDt = Math.max(0.008, dt);
      const instVx = (this.paddle.pos.x - this.paddle.prevPos.x) / instDt;
      const instVy = (this.paddle.pos.y - this.paddle.prevPos.y) / instDt;
      const instVz = (this.paddle.pos.z - this.paddle.prevPos.z) / instDt;

      let vx = clamp(avgVx * 0.60 + instVx * 0.40, -14, 14);
      let vy = clamp(avgVy * 0.60 + instVy * 0.40, -14, 14);
      let vz = clamp(avgVz * 0.60 + instVz * 0.40, -16, 16);

      if (controlMode === 'mouse') {
        const isChargingHighToss = this.serveHoldMode && this.leftHoldElapsed !== null;
        const lateralSpeed = Math.hypot(vx, vy);
        const isTouchSwipePower = this.lastPointerType === 'touch' && lateralSpeed > 2.8;
        const isPowerSwing =
          !isChargingHighToss && (this.mouseLeftDown || this.swingTimer > 0 || isTouchSwipePower);
        if (isPowerSwing) {
          if (vy > -0.35) vy = Math.max(vy, 1.15);
          vz = forwardSign * Math.max(Math.abs(vz), 5.4 + Math.min(2.6, lateralSpeed * 0.25));
        } else {
          vz = forwardSign * Math.max(Math.abs(vz), 3.6 + Math.min(2.6, lateralSpeed * 0.26));
        }
      } else {
        const planarSpeed = Math.hypot(vx, vy);
        if (planarSpeed > 0.35) {
          vz = forwardSign * Math.max(Math.abs(vz), Math.max(3.8, Math.min(9.2, planarSpeed * 1.45)));
        } else {
          vz = forwardSign * Math.max(Math.abs(vz), 3.0);
        }
      }

      this.paddle.vel = { x: vx, y: vy, z: vz };
      if (controlMode === 'camera' && handFrame?.detected) {
        this.coastVel = { x: vx, y: vy, z: vz };
      }
    }

    if (this.leftHoldElapsed !== null) {
      this.leftHoldElapsed += dt;
      if (this.leftHoldElapsed >= HIGH_TOSS_AUTO_SEC) {
        this.leftHoldElapsed = null;
        this.leftDownAtSec = null;
        this.pendingServe = true;
        this.pendingHighToss = true;
      }
    }
    if (this.spaceHoldElapsed !== null) {
      this.spaceHoldElapsed += dt;
      if (this.spaceHoldElapsed >= HIGH_TOSS_AUTO_SEC) {
        this.spaceHoldElapsed = null;
        this.spaceDownAtSec = null;
        this.pendingServe = true;
        this.pendingHighToss = true;
      }
    }

    if (!options?.skipGlobalTriggers) {
      const serveTrig = this.consumeServeTrigger();
      if (serveTrig.triggered) {
        tossTriggered = true;
        highToss = serveTrig.highToss;
      }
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
      intercept.time <= 0.60 &&
      Math.abs(x - intercept.pos.x) <= 0.46
    ) {
      const vMag = assistLevel === 'casual' ? 0.78 : 0.54;
      const idealY = clamp(intercept.pos.y, 0.78, 1.38);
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
