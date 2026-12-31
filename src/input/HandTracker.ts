import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { Handedness, TrackingStatus, Vec3 } from '../types';
import { vec3Normalize } from '../physics/BallPhysics';
import type { WorkerOutMessage } from './handTracker.worker';

export interface HandFrame {
  detected: boolean;
  /** Mirrored horizontal hybrid coordinate [0, 1] (0 = player left, 1 = player right). */
  mirroredX: number;
  /** Vertical hybrid coordinate [0, 1] (0 = top, 1 = bottom). */
  y: number;
  /** Apparent hand scale for stability & calibration checks. */
  palmScale: number;
  /** Gentle paddle normal facing forward toward opponent (-Z is forward). */
  palmNormal: Vec3;
  /** True when the player flicks their hand/finger sharply upward to toss the serve ball. */
  tossGesture: boolean;
  timestampSec: number;
  /** True ONLY on the frame when a genuinely fresh camera detection result arrives. */
  isNewSample?: boolean;
}

const INDEX_FINGER_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [5, 6],
  [6, 7],
  [7, 8],
];

const SECONDARY_CONNECTIONS: ReadonlyArray<[number, number]> = [
  [0, 5],
  [0, 9],
  [0, 13],
  [5, 9],
  [9, 13],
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

type VideoFrameCallbackHandle = number;
type VideoWithRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    cb: (now: number, metadata: { mediaTime: number }) => void,
  ) => VideoFrameCallbackHandle;
  cancelVideoFrameCallback?: (handle: VideoFrameCallbackHandle) => void;
};

export class HandTracker {
  private worker: Worker | null = null;
  private workerReady = false;
  private workerBusy = false;
  private landmarker: HandLandmarker | null = null; // Main-thread fallback only
  private video: VideoWithRVFC;
  private pipCanvas: HTMLCanvasElement | null = null;
  private pipCtx: CanvasRenderingContext2D | null = null;
  private stream: MediaStream | null = null;
  private rvfcHandle: number | null = null;
  private lastVideoTime = -1;
  private lastDetectTsMs = 0;
  private running = false;
  private initializing = false;
  private status: TrackingStatus = { state: 'idle', label: '未启动' };
  private lastDetectedFrame: HandFrame | null = null;
  private pendingNewLandmarks: Array<{ x: number; y: number; z: number }> | null | undefined = undefined;
  private pendingNewTsSec = 0;
  private lastLandmarks: Array<{ x: number; y: number; z: number }> | null = null;
  private lastHandedness: Handedness = 'right';
  private fpsFrames = 0;
  private fpsWindowStart = 0;
  private currentFps = 0;
  private tipHistory: Array<{ x: number; y: number; t: number }> = [];
  private lastTossGestureSec = -10;
  private onStatusChange?: (status: TrackingStatus) => void;

  constructor(onStatusChange?: (status: TrackingStatus) => void) {
    this.onStatusChange = onStatusChange;
    this.video = document.createElement('video') as VideoWithRVFC;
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
    this.setStatus({ state: 'loading', label: '加载混合体感引擎...' });

    try {
      // Upgraded 640x480 high-FPS stream gives far clearer hand landmarks & lower jitter
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640, min: 320 },
          height: { ideal: 480, min: 240 },
          facingMode: 'user',
          frameRate: { ideal: 60, min: 30 },
        },
        audio: false,
      });

      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();

      if (!this.workerReady && !this.landmarker) {
        const okWorker = await this.tryInitWorker();
        if (!okWorker) {
          this.landmarker = await this.createMainThreadLandmarker();
        }
      }

      this.running = true;
      this.lastVideoTime = -1;
      this.tipHistory = [];
      this.pendingNewLandmarks = undefined;
      this.setStatus({ state: 'lost', label: '请将手掌对准画面中央' });
      this.scheduleNextVideoFrame();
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

  private tryInitWorker(): Promise<boolean> {
    if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      const timeout = window.setTimeout(() => {
        finish(false);
      }, 9000);

      try {
        const worker = new Worker(new URL('./handTracker.worker.ts', import.meta.url), {
          type: 'module',
        });

        worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
          const msg = event.data;
          if (msg.type === 'ready') {
            window.clearTimeout(timeout);
            this.worker = worker;
            this.workerReady = true;
            this.workerBusy = false;
            finish(true);
            return;
          }
          if (msg.type === 'error') {
            window.clearTimeout(timeout);
            worker.terminate();
            finish(false);
            return;
          }
          if (msg.type === 'result') {
            this.workerBusy = false;
            this.pendingNewLandmarks = msg.landmarks;
            this.pendingNewTsSec = msg.timestampMs / 1000;
          }
        };

        worker.onerror = () => {
          window.clearTimeout(timeout);
          this.workerBusy = false;
          if (!this.workerReady) {
            worker.terminate();
            finish(false);
          }
        };

        worker.postMessage({
          type: 'init',
          wasmUrl: resolveLocalAsset('mediapipe/wasm'),
          modelUrl: resolveLocalAsset('mediapipe/hand_landmarker.task'),
          cdnWasmUrl: CDN_WASM_PATH,
          cdnModelUrl: CDN_MODEL_PATH,
        });
      } catch {
        window.clearTimeout(timeout);
        finish(false);
      }
    });
  }

  private async createMainThreadLandmarker(): Promise<HandLandmarker> {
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
          minHandDetectionConfidence: 0.42,
          minHandPresenceConfidence: 0.42,
          minTrackingConfidence: 0.38,
        });
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error('HandLandmarker initialization failed');
  }

  private scheduleNextVideoFrame(): void {
    if (!this.running || !this.video.requestVideoFrameCallback) return;
    this.rvfcHandle = this.video.requestVideoFrameCallback((_now, metadata) => {
      this.rvfcHandle = null;
      if (!this.running) return;
      this.dispatchVideoFrame(metadata.mediaTime);
      this.scheduleNextVideoFrame();
    });
  }

  private dispatchVideoFrame(mediaTimeSec: number): void {
    if (!this.worker || !this.workerReady || this.workerBusy || this.video.readyState < 2) {
      return;
    }
    const tsMs = Math.max(this.lastDetectTsMs + 1, Math.round(mediaTimeSec * 1000));
    this.lastDetectTsMs = tsMs;
    this.workerBusy = true;

    void createImageBitmap(this.video)
      .then((bitmap) => {
        if (!this.worker || !this.running) {
          bitmap.close();
          this.workerBusy = false;
          return;
        }
        this.worker.postMessage({ type: 'frame', bitmap, timestampMs: tsMs }, [bitmap]);
      })
      .catch(() => {
        this.workerBusy = false;
      });
  }

  stop(): void {
    this.running = false;
    if (this.rvfcHandle !== null && this.video.cancelVideoFrameCallback) {
      this.video.cancelVideoFrameCallback(this.rvfcHandle);
      this.rvfcHandle = null;
    }
    this.stopStreamOnly();
    this.lastDetectedFrame = null;
    this.pendingNewLandmarks = undefined;
    this.lastLandmarks = null;
    this.tipHistory = [];
    this.workerBusy = false;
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
   * Returns the latest tracking result. `isNewSample` is strictly true ONLY when
   * a fresh frame inference completed — preventing duplicate-sample velocity spikes!
   */
  processFrame(nowSec: number, handedness: Handedness): HandFrame | null {
    this.lastHandedness = handedness;
    if (!this.running || this.video.readyState < 2) {
      return null;
    }

    // Worker path (async, zero main-thread stutter)
    if (this.worker && this.workerReady) {
      // Fallback frame dispatch if browser lacks requestVideoFrameCallback
      if (!this.video.requestVideoFrameCallback) {
        const vTime = this.video.currentTime;
        if (vTime !== this.lastVideoTime) {
          this.lastVideoTime = vTime;
          this.dispatchVideoFrame(vTime > 0 ? vTime : nowSec);
        }
      }

      if (this.pendingNewLandmarks !== undefined) {
        const lm = this.pendingNewLandmarks;
        const tsSec = this.pendingNewTsSec || nowSec;
        this.pendingNewLandmarks = undefined;
        this.lastLandmarks = lm;
        this.drawPip(lm, handedness);
        return this.buildFrameFromLandmarks(lm, tsSec, handedness);
      }

      // Redraw PiP video smoothly without re-running detection or marking a new sample
      this.drawPip(this.lastLandmarks, handedness);
      if (this.lastDetectedFrame) {
        return {
          ...this.lastDetectedFrame,
          tossGesture: false,
          isNewSample: false,
        };
      }
      return null;
    }

    // Main-thread fallback path
    if (!this.landmarker) return null;
    const vTime = this.video.currentTime;
    if (vTime === this.lastVideoTime) {
      if (this.lastDetectedFrame) {
        return {
          ...this.lastDetectedFrame,
          tossGesture: false,
          isNewSample: false,
        };
      }
      return null;
    }
    this.lastVideoTime = vTime;

    let landmarks: Array<{ x: number; y: number; z: number }> | null = null;
    try {
      const tsMs = Math.max(this.lastDetectTsMs + 1, Math.round((vTime > 0 ? vTime : nowSec) * 1000));
      this.lastDetectTsMs = tsMs;
      const results = this.landmarker.detectForVideo(this.video, tsMs);
      landmarks = results.landmarks?.[0] ?? null;
    } catch {
      return this.lastDetectedFrame ? { ...this.lastDetectedFrame, isNewSample: false } : null;
    }

    this.lastLandmarks = landmarks;
    this.drawPip(landmarks, handedness);
    return this.buildFrameFromLandmarks(landmarks, nowSec, handedness);
  }

  private buildFrameFromLandmarks(
    landmarks: Array<{ x: number; y: number; z: number }> | null,
    sampleSec: number,
    handedness: Handedness,
  ): HandFrame {
    if (!landmarks || landmarks.length < 14) {
      if (this.status.state !== 'lost') {
        this.setStatus({ state: 'lost', label: '请将手掌对准画面中央' });
      }
      this.lastDetectedFrame = {
        detected: false,
        mirroredX: 0.5,
        y: 0.52,
        palmScale: 0.16,
        palmNormal: { x: 0, y: 0.08, z: -1 },
        tossGesture: false,
        timestampSec: sampleSec,
        isNewSample: true,
      };
      return this.lastDetectedFrame;
    }

    // Hybrid positioning:
    //   - Stable palm/knuckle anchor (65%) removes fingertip jitter & tracking dropouts
    //   - Responsive index fingertip (35%) preserves snappy directional feel
    const wrist = landmarks[0];
    const mcp5 = landmarks[5];
    const mcp9 = landmarks[9];
    const mcp13 = landmarks[13];
    const anchorX = wrist.x * 0.25 + mcp5.x * 0.30 + mcp9.x * 0.25 + mcp13.x * 0.20;
    const anchorY = wrist.y * 0.25 + mcp5.y * 0.30 + mcp9.y * 0.25 + mcp13.y * 0.20;

    const indexTip = landmarks[8];
    const indexDip = landmarks[7];
    const tipX = indexTip.x * 0.85 + indexDip.x * 0.15;
    const tipY = indexTip.y * 0.85 + indexDip.y * 0.15;

    const rawX = anchorX * 0.65 + tipX * 0.35;
    const rawY = anchorY * 0.65 + tipY * 0.35;
    const mirroredX = 1 - rawX;

    const palmLen = Math.hypot(mcp9.x - wrist.x, mcp9.y - wrist.y);
    const palmScale = Math.max(0.08, palmLen);

    // Record short trail for upward flick serve toss detection + PiP visual trail
    this.tipHistory.push({ x: rawX, y: rawY, t: sampleSec });
    while (
      this.tipHistory.length > 10 ||
      (this.tipHistory.length > 1 && sampleSec - this.tipHistory[0].t > 0.20)
    ) {
      this.tipHistory.shift();
    }

    let tossGesture = false;
    if (this.tipHistory.length >= 2 && sampleSec - this.lastTossGestureSec > 0.55) {
      const oldest = this.tipHistory[0];
      const dyUp = oldest.y - rawY;
      const dxAbs = Math.abs(rawX - oldest.x);
      const dtHist = Math.max(0.03, sampleSec - oldest.t);
      const upSpeed = dyUp / dtHist;
      if (dyUp > 0.085 && upSpeed > 0.72 && dyUp > dxAbs * 1.15) {
        tossGesture = true;
        this.lastTossGestureSec = sampleSec;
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

    if (this.fpsWindowStart === 0) this.fpsWindowStart = sampleSec;
    this.fpsFrames++;
    if (sampleSec - this.fpsWindowStart >= 1.0) {
      this.currentFps = Math.round(this.fpsFrames / (sampleSec - this.fpsWindowStart));
      this.fpsFrames = 0;
      this.fpsWindowStart = sampleSec;
      if (this.status.state === 'tracking') {
        this.setStatus({ state: 'tracking', label: `混合体感 · ${this.currentFps}fps` });
      }
    }

    if (this.status.state !== 'tracking') {
      this.setStatus({
        state: 'tracking',
        label: this.currentFps > 0 ? `混合体感 · ${this.currentFps}fps` : '混合体感追踪中',
      });
    }

    this.lastDetectedFrame = {
      detected: true,
      mirroredX,
      y: rawY,
      palmScale,
      palmNormal: normal,
      tossGesture,
      timestampSec: sampleSec,
      isNewSample: true,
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

    // Comfortable hand zone guide box
    ctx.save();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(w * 0.18, h * 0.22, w * 0.64, h * 0.58);
    ctx.restore();

    // Draw hybrid motion trail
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

    if (landmarks && landmarks.length >= 14) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.52)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (const [a, b] of SECONDARY_CONNECTIONS) {
        ctx.moveTo(landmarks[a].x * w, landmarks[a].y * h);
        ctx.lineTo(landmarks[b].x * w, landmarks[b].y * h);
      }
      ctx.stroke();

      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      for (const [a, b] of INDEX_FINGER_CONNECTIONS) {
        ctx.moveTo(landmarks[a].x * w, landmarks[a].y * h);
        ctx.lineTo(landmarks[b].x * w, landmarks[b].y * h);
      }
      ctx.stroke();

      // Hybrid palm/knuckle anchor ring
      const anchorX =
        landmarks[0].x * 0.25 +
        landmarks[5].x * 0.30 +
        landmarks[9].x * 0.25 +
        landmarks[13].x * 0.20;
      const anchorY =
        landmarks[0].y * 0.25 +
        landmarks[5].y * 0.30 +
        landmarks[9].y * 0.25 +
        landmarks[13].y * 0.20;
      const hx = anchorX * 0.65 + (landmarks[8].x * 0.85 + landmarks[7].x * 0.15) * 0.35;
      const hy = anchorY * 0.65 + (landmarks[8].y * 0.85 + landmarks[7].y * 0.15) * 0.35;

      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(hx * w, hy * h, 9, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(landmarks[8].x * w, landmarks[8].y * h, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
    void this.lastHandedness;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
