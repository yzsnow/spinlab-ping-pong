import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { Handedness, TrackingStatus, Vec3 } from '../types';
import { vec3Normalize } from '../physics/BallPhysics';

export interface HandFrame {
  detected: boolean;
  /** Mirrored horizontal palm coordinate [0, 1] (0 = player left, 1 = player right). */
  mirroredX: number;
  /** Vertical palm coordinate [0, 1] (0 = top, 1 = bottom). */
  y: number;
  /** Apparent palm size (distance wrist 0 -> middle MCP 9) used for depth & push estimation. */
  palmScale: number;
  /** Estimated palm normal facing forward toward opponent (-Z is forward). */
  palmNormal: Vec3;
  /** True when palm shoots upward abruptly to toss a serve ball. */
  tossGesture: boolean;
  timestampSec: number;
}

const HAND_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const LOCAL_WASM_PATH = '/mediapipe/wasm';
const LOCAL_MODEL_PATH = '/mediapipe/hand_landmarker.task';
const CDN_WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const CDN_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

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
        error: '当前浏览器环境不支持摄像头采集，已切换为鼠标模式',
      });
      return false;
    }

    this.initializing = true;
    this.setStatus({ state: 'loading', label: '加载手势模型...' });

    try {
      // 1. Request fast low-latency 320x240 webcam stream (2–3x faster MediaPipe inference!)
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 320 },
          height: { ideal: 240 },
          facingMode: 'user',
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });

      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();

      // 2. Load MediaPipe HandLandmarker (local assets first, CDN fallback)
      if (!this.landmarker) {
        this.landmarker = await this.createLandmarker();
      }

      this.running = true;
      this.lastVideoTime = -1;
      this.setStatus({ state: 'lost', label: '请将手放入画面' });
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
    const attempts: Array<{ wasm: string; model: string; delegate: 'GPU' | 'CPU' }> = [
      { wasm: LOCAL_WASM_PATH, model: LOCAL_MODEL_PATH, delegate: 'GPU' },
      { wasm: LOCAL_WASM_PATH, model: LOCAL_MODEL_PATH, delegate: 'CPU' },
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
          minHandDetectionConfidence: 0.4,
          minHandPresenceConfidence: 0.4,
          minTrackingConfidence: 0.4,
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
   * Processes the latest webcam frame (if advanced) and updates PiP preview canvas.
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

    if (!landmarks || landmarks.length < 21) {
      if (this.status.state !== 'lost') {
        this.setStatus({ state: 'lost', label: '请将手放入画面' });
      }
      this.lastDetectedFrame = {
        detected: false,
        mirroredX: 0.5,
        y: 0.55,
        palmScale: 0.175,
        palmNormal: { x: 0, y: 0.08, z: -1 },
        tossGesture: false,
        timestampSec: nowSec,
      };
      return this.lastDetectedFrame;
    }

    // Palm centroid using wrist + 4 MCP knuckles (0, 5, 9, 13, 17)
    const idx = [0, 5, 9, 13, 17];
    let rawX = 0;
    let rawY = 0;
    for (const i of idx) {
      rawX += landmarks[i].x;
      rawY += landmarks[i].y;
    }
    rawX /= idx.length;
    rawY /= idx.length;

    const mirroredX = 1 - rawX;

    // Tilt-invariant apparent palm size: tilting wrist forward to loop won't shrink palm distance
    const wristToMid = Math.hypot(landmarks[9].x - landmarks[0].x, landmarks[9].y - landmarks[0].y);
    const palmWidth = Math.hypot(landmarks[17].x - landmarks[5].x, landmarks[17].y - landmarks[5].y);
    const palmScale = Math.max(wristToMid, palmWidth * 1.15);

    // Flip-proof, smooth paddle orientation estimator (never flips 180° backward!)
    const yawRaw = (landmarks[0].x - landmarks[9].x) * 1.2 + (mirroredX - 0.5) * -0.55;
    const pitchRaw = clamp((landmarks[9].z - landmarks[0].z) * 4.5, -0.45, 0.45);
    const normal = vec3Normalize(
      {
        x: clamp(handedness === 'left' ? -yawRaw : yawRaw, -0.42, 0.42),
        y: clamp(pitchRaw + 0.06, -0.38, 0.42),
        z: -1,
      },
      { x: 0, y: 0.06, z: -1 },
    );

    if (this.fpsWindowStart === 0) this.fpsWindowStart = nowSec;
    this.fpsFrames++;
    if (nowSec - this.fpsWindowStart >= 1.0) {
      this.currentFps = Math.round(this.fpsFrames / (nowSec - this.fpsWindowStart));
      this.fpsFrames = 0;
      this.fpsWindowStart = nowSec;
      if (this.status.state === 'tracking') {
        this.setStatus({ state: 'tracking', label: `稳定追踪 · ${this.currentFps}fps` });
      }
    }

    if (this.status.state !== 'tracking') {
      this.setStatus({
        state: 'tracking',
        label: this.currentFps > 0 ? `稳定追踪 · ${this.currentFps}fps` : '稳定追踪',
      });
    }

    this.lastDetectedFrame = {
      detected: true,
      mirroredX,
      y: rawY,
      palmScale,
      palmNormal: normal,
      tossGesture: false,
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

    // Subtle dashed "comfortable hand zone" guide box (22%..78% X, 35%..85% Y)
    ctx.save();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(w * 0.22, h * 0.35, w * 0.56, h * 0.50);
    ctx.restore();

    if (landmarks && landmarks.length >= 21) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = landmarks[a];
        const pb = landmarks[b];
        ctx.moveTo(pa.x * w, pa.y * h);
        ctx.lineTo(pb.x * w, pb.y * h);
      }
      ctx.stroke();

      for (let i = 0; i < landmarks.length; i++) {
        const p = landmarks[i];
        const isPalmAnchor = i === 0 || i === 5 || i === 9 || i === 13 || i === 17;
        ctx.fillStyle = isPalmAnchor ? '#ff5a2a' : '#e0f2fe';
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, isPalmAnchor ? 3.5 : 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
