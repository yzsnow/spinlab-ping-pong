import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { Handedness, TrackingStatus, Vec3 } from '../types';
import { vec3Normalize } from '../physics/BallPhysics';

export interface HandFrame {
  detected: boolean;
  /** Mirrored horizontal fingertip coordinate [0, 1] (0 = player left, 1 = player right). */
  mirroredX: number;
  /** Vertical fingertip coordinate [0, 1] (0 = top, 1 = bottom). */
  y: number;
  /** Apparent finger/hand scale (distance index MCP 5 -> tip 8, fallback palm size). */
  palmScale: number;
  /** Gentle paddle normal facing forward toward opponent (-Z is forward). */
  palmNormal: Vec3;
  /** True when the player flicks their finger sharply upward to toss the serve ball. */
  tossGesture: boolean;
  timestampSec: number;
}

const INDEX_FINGER_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [5, 6],
  [6, 7],
  [7, 8],
];

const SECONDARY_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [0, 5],
  [0, 9],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
];

const CDN_WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const CDN_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

function resolveLocalAsset(relativePath: string): string {
  if (typeof window !== 'undefined' && window.location) {
    return new URL(relativePath, window.location.href).href;
  }
  return `/${relativePath}`;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private video: HTMLVideoElement;
  private pipCanvas: HTMLCanvasElement | null = null;
  private pipCtx: CanvasRenderingContext2D | null = null;
  private stream: MediaStream | null = null;
  private lastVideoTime = -1;
  private lastDetectTsMs = 0;
  private running = false;
  private initializing = false;
  private status: TrackingStatus = { state: 'idle', label: '未启动' };
  private lastDetectedFrame: HandFrame | null = null;
  private fpsFrames = 0;
  private fpsWindowStart = 0;
  private currentFps = 0;
  private tipHistory: Array<{ x: number; y: number; t: number }> = [];
  private lastTossGestureSec = -10;
  private onStatusChange?: (status: TrackingStatus) => void;

  constructor(onStatusChange?: (status: TrackingStatus) => void) {
    this.onStatusChange = onStatusChange;
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
  }

  attachPipCanvas(canvas: HTMLCanvasElement | null): void {
    this.pipCanvas = canvas;
    this.pipCtx = canvas ? canvas.getContext('2d') : null;
  }

  getStatus(): TrackingStatus {
    return this.status;
  }

  isRunning(): boolean {
    return this.running;
  }

  private setStatus(status: TrackingStatus): void {
    this.status = status;
    this.onStatusChange?.(status);
  }

  async start(): Promise<boolean> {
    if (this.running) return true;
    if (this.initializing) return false;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.setStatus({
        state: 'error',
        label: '无摄像头API',
        error: '当前环境不支持摄像头采集，已切换为鼠标模式',
      });
      return false;
    }

    this.initializing = true;
    this.setStatus({ state: 'loading', label: '加载指尖追踪...' });

    try {
      // Request ultra-low-latency 320x240 high-FPS stream for snappy finger tracking
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 320, max: 640 },
          height: { ideal: 240, max: 480 },
          facingMode: 'user',
          frameRate: { ideal: 60, min: 24 },
        },
        audio: false,
      });

      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();

      if (!this.landmarker) {
        this.landmarker = await this.createLandmarker();
      }

      this.running = true;
      this.lastVideoTime = -1;
      this.tipHistory = [];
      this.setStatus({ state: 'lost', label: '请伸出食指对准画面' });
      return true;
    } catch (err) {
      this.stopStreamOnly();
      const message =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? '未获得摄像头权限，已切换为鼠标模式'
          : err instanceof DOMException && err.name === 'NotFoundError'
            ? '未检测到可用摄像头，已切换为鼠标模式'
            : '摄像头体感启动失败，已切换为鼠标模式';
      this.setStatus({ state: 'error', label: '已切鼠标模式', error: message });
      return false;
    } finally {
      this.initializing = false;
    }
  }

  private async createLandmarker(): Promise<HandLandmarker> {
    const localWasm = resolveLocalAsset('mediapipe/wasm');
    const localModel = resolveLocalAsset('mediapipe/hand_landmarker.task');

    const attempts: Array<{ wasm: string; model: string; delegate: 'GPU' | 'CPU' }> = [
      { wasm: localWasm, model: localModel, delegate: 'GPU' },
      { wasm: localWasm, model: localModel, delegate: 'CPU' },
      { wasm: CDN_WASM_PATH, model: CDN_MODEL_PATH, delegate: 'CPU' },
    ];

    let lastErr: unknown = null;
    for (const cfg of attempts) {
      try {
        const vision = await FilesetResolver.forVisionTasks(cfg.wasm);
        return await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: cfg.model,
            delegate: cfg.delegate,
          },
          runningMode: 'VIDEO',
          numHands: 1,
          // Lower thresholds significantly boost recall & keep fast finger flicks locked!
          minHandDetectionConfidence: 0.22,
          minHandPresenceConfidence: 0.22,
          minTrackingConfidence: 0.18,
        });
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error('HandLandmarker initialization failed');
  }

  stop(): void {
    this.running = false;
    this.stopStreamOnly();
    this.lastDetectedFrame = null;
    this.tipHistory = [];
    this.setStatus({ state: 'idle', label: '已暂停' });
  }

  private stopStreamOnly(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
  }

  /**
   * Processes the latest webcam frame using index fingertip (landmark 8 + 7 blend)
   * for fast, low-effort, high-recall tracking.
   */
  processFrame(nowSec: number, handedness: Handedness): HandFrame | null {
    if (!this.running || !this.landmarker || this.video.readyState < 2) {
      return null;
    }

    const vTime = this.video.currentTime;
    if (vTime === this.lastVideoTime) {
      return this.lastDetectedFrame;
    }
    this.lastVideoTime = vTime;

    let results;
    try {
      const tsMs = Math.max(this.lastDetectTsMs + 1, Math.round(nowSec * 1000));
      this.lastDetectTsMs = tsMs;
      results = this.landmarker.detectForVideo(this.video, tsMs);
    } catch {
      return this.lastDetectedFrame;
    }
    const landmarks = results.landmarks?.[0];

    this.drawPip(landmarks ?? null, handedness);

    if (!landmarks || landmarks.length < 9) {
      if (this.status.state !== 'lost') {
        this.setStatus({ state: 'lost', label: '请伸出食指对准画面' });
      }
      this.lastDetectedFrame = {
        detected: false,
        mirroredX: 0.5,
        y: 0.52,
        palmScale: 0.14,
        palmNormal: { x: 0, y: 0.08, z: -1 },
        tossGesture: false,
        timestampSec: nowSec,
      };
      return this.lastDetectedFrame;
    }

    // Track index fingertip (landmark 8) lightly stabilized with DIP joint (landmark 7)
    // Falls back gracefully to middle fingertip (12) if index is tucked
    const indexTip = landmarks[8];
    const indexDip = landmarks[7];
    const indexMcp = landmarks[5];
    const rawX = indexTip.x * 0.85 + indexDip.x * 0.15;
    const rawY = indexTip.y * 0.85 + indexDip.y * 0.15;
    const mirroredX = 1 - rawX;

    // Apparent finger length for lightweight depth scale
    const fingerLen = Math.hypot(indexTip.x - indexMcp.x, indexTip.y - indexMcp.y);
    const palmScale = Math.max(0.06, fingerLen * 1.15);

    // Record short trail for upward finger-flick serve toss detection + PiP visual trail
    this.tipHistory.push({ x: rawX, y: rawY, t: nowSec });
    while (this.tipHistory.length > 10 || (this.tipHistory.length > 1 && nowSec - this.tipHistory[0].t > 0.18)) {
      this.tipHistory.shift();
    }

    let tossGesture = false;
    if (this.tipHistory.length >= 2 && nowSec - this.lastTossGestureSec > 0.55) {
      const oldest = this.tipHistory[0];
      const dyUp = oldest.y - rawY; // positive when finger moves upward in camera frame
      const dxAbs = Math.abs(rawX - oldest.x);
      const dtHist = Math.max(0.03, nowSec - oldest.t);
      const upSpeed = dyUp / dtHist;
      // Crisp upward finger flick (primarily vertical) triggers ball toss!
      if (dyUp > 0.075 && upSpeed > 0.65 && dyUp > dxAbs * 1.1) {
        tossGesture = true;
        this.lastTossGestureSec = nowSec;
      }
    }

    // Smooth, natural paddle facing based on horizontal position (never flips!)
    const yawRaw = (mirroredX - 0.5) * -0.45;
    const normal = vec3Normalize(
      {
        x: clamp(handedness === 'left' ? -yawRaw : yawRaw, -0.34, 0.34),
        y: 0.08,
        z: -1,
      },
      { x: 0, y: 0.08, z: -1 },
    );

    if (this.fpsWindowStart === 0) this.fpsWindowStart = nowSec;
    this.fpsFrames++;
    if (nowSec - this.fpsWindowStart >= 1.0) {
      this.currentFps = Math.round(this.fpsFrames / (nowSec - this.fpsWindowStart));
      this.fpsFrames = 0;
      this.fpsWindowStart = nowSec;
      if (this.status.state === 'tracking') {
        this.setStatus({ state: 'tracking', label: `指尖追踪 · ${this.currentFps}fps` });
      }
    }

    if (this.status.state !== 'tracking') {
      this.setStatus({
        state: 'tracking',
        label: this.currentFps > 0 ? `指尖追踪 · ${this.currentFps}fps` : '指尖追踪中',
      });
    }

    this.lastDetectedFrame = {
      detected: true,
      mirroredX,
      y: rawY,
      palmScale,
      palmNormal: normal,
      tossGesture,
      timestampSec: nowSec,
    };

    return this.lastDetectedFrame;
  }

  private drawPip(
    landmarks: Array<{ x: number; y: number; z: number }> | null,
    _handedness: Handedness,
  ): void {
    const canvas = this.pipCanvas;
    const ctx = this.pipCtx;
    if (!canvas || !ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // Mirror video feed so left/right feels like looking in a mirror
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.video, 0, 0, w, h);

    // Comfortable finger zone guide box
    ctx.save();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(w * 0.18, h * 0.22, w * 0.64, h * 0.58);
    ctx.restore();

    // Draw fingertip motion trail
    if (this.tipHistory.length >= 2) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.78)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < this.tipHistory.length; i++) {
        const pt = this.tipHistory[i];
        if (i === 0) ctx.moveTo(pt.x * w, pt.y * h);
        else ctx.lineTo(pt.x * w, pt.y * h);
      }
      ctx.stroke();
    }

    if (landmarks && landmarks.length >= 13) {
      // Subtle secondary hand guide
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (const [a, b] of SECONDARY_CONNECTIONS) {
        ctx.moveTo(landmarks[a].x * w, landmarks[a].y * h);
        ctx.lineTo(landmarks[b].x * w, landmarks[b].y * h);
      }
      ctx.stroke();

      // Highlighted index finger bones
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      for (const [a, b] of INDEX_FINGER_CONNECTIONS) {
        ctx.moveTo(landmarks[a].x * w, landmarks[a].y * h);
        ctx.lineTo(landmarks[b].x * w, landmarks[b].y * h);
      }
      ctx.stroke();

      // Glowing index fingertip target ring (landmark 8)
      const tip = landmarks[8];
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(tip.x * w, tip.y * h, 8, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#ff5a2a';
      ctx.beginPath();
      ctx.arc(tip.x * w, tip.y * h, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
