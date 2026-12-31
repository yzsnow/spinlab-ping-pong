/// <reference lib="webworker" />
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

export interface WorkerInitMessage {
  type: 'init';
  wasmUrl: string;
  modelUrl: string;
  cdnWasmUrl: string;
  cdnModelUrl: string;
}

export interface WorkerFrameMessage {
  type: 'frame';
  bitmap: ImageBitmap;
  timestampMs: number;
}

export type WorkerInMessage = WorkerInitMessage | WorkerFrameMessage;

export interface WorkerReadyResponse {
  type: 'ready';
  delegate: 'GPU' | 'CPU';
}

export interface WorkerErrorResponse {
  type: 'error';
  message: string;
}

export interface WorkerResultResponse {
  type: 'result';
  landmarks: Array<{ x: number; y: number; z: number }> | null;
  timestampMs: number;
}

export type WorkerOutMessage = WorkerReadyResponse | WorkerErrorResponse | WorkerResultResponse;

let landmarker: HandLandmarker | null = null;

async function initLandmarker(msg: WorkerInitMessage): Promise<void> {
  const attempts: Array<{ wasm: string; model: string; delegate: 'GPU' | 'CPU' }> = [
    { wasm: msg.wasmUrl, model: msg.modelUrl, delegate: 'GPU' },
    { wasm: msg.wasmUrl, model: msg.modelUrl, delegate: 'CPU' },
    { wasm: msg.cdnWasmUrl, model: msg.cdnModelUrl, delegate: 'CPU' },
  ];

  let lastErr: unknown = null;
  for (const cfg of attempts) {
    try {
      const vision = await FilesetResolver.forVisionTasks(cfg.wasm);
      landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: cfg.model,
          delegate: cfg.delegate,
        },
        runningMode: 'VIDEO',
        numHands: 1,
        // Balanced thresholds prevent false jumps while staying reliable during swings
        minHandDetectionConfidence: 0.42,
        minHandPresenceConfidence: 0.42,
        minTrackingConfidence: 0.38,
      });
      const okMsg: WorkerReadyResponse = { type: 'ready', delegate: cfg.delegate };
      self.postMessage(okMsg);
      return;
    } catch (err) {
      lastErr = err;
    }
  }

  const errMsg: WorkerErrorResponse = {
    type: 'error',
    message: lastErr instanceof Error ? lastErr.message : 'Worker HandLandmarker init failed',
  };
  self.postMessage(errMsg);
}

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const data = event.data;
  if (data.type === 'init') {
    await initLandmarker(data);
    return;
  }

  if (data.type === 'frame') {
    const { bitmap, timestampMs } = data;
    if (!landmarker) {
      bitmap.close();
      return;
    }
    try {
      const results = landmarker.detectForVideo(bitmap, timestampMs);
      const lm = results.landmarks?.[0] ?? null;
      const resp: WorkerResultResponse = {
        type: 'result',
        landmarks: lm ? lm.map((p) => ({ x: p.x, y: p.y, z: p.z })) : null,
        timestampMs,
      };
      self.postMessage(resp);
    } catch {
      const resp: WorkerResultResponse = {
        type: 'result',
        landmarks: null,
        timestampMs,
      };
      self.postMessage(resp);
    } finally {
      bitmap.close();
    }
  }
};
