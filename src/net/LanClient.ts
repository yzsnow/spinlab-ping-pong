import type {
  BallState,
  LanMatchConfig,
  MatchPhase,
  PaddleState,
  RallySpinCommand,
  ServeSpinKey,
  ShotTelemetry,
  Vec3,
} from '../types';

export interface LanAddressInfo {
  name: string;
  address: string;
  isVirtual: boolean;
}

export interface LanServerStatus {
  active: boolean;
  roomCode: string;
  hostName: string;
  config: LanMatchConfig;
  hostConnected: boolean;
  guestConnected: boolean;
  status: 'idle' | 'waiting' | 'playing';
  port?: number;
  addresses?: LanAddressInfo[];
  urls?: string[];
  primaryUrl?: string;
  wsUrl?: string;
}

export interface LanHostStartResult {
  ok: boolean;
  roomCode?: string;
  port?: number;
  addresses?: LanAddressInfo[];
  urls?: string[];
  primaryUrl?: string;
  wsUrl?: string;
  error?: string;
}

export interface LanWireBall {
  p: [number, number, number];
  v: [number, number, number];
  s: [number, number, number];
  a: boolean;
  r: boolean;
  f: number;
  lb: 'player' | 'ai' | 'launcher' | null;
  bp: number;
  ba: number;
  hn: boolean;
  sv: boolean;
  fv: boolean;
  ps: boolean;
  ds: boolean;
  sc?: string;
}

export interface LanWirePaddle {
  p: [number, number, number];
  v: [number, number, number];
  n: [number, number, number];
  fh: boolean;
}

export interface LanWireMatch {
  ph: MatchPhase;
  ps: number;
  as: number;
  tp: number;
  bo: 1 | 3 | 5;
  pg: number;
  ag: number;
  gh: Array<[number, number]>;
  sv: 'player' | 'ai';
  de: boolean;
  mp: boolean;
  wn: 'player' | 'ai' | null;
  rh: number;
  lr: number;
  ht: boolean;
  pw: boolean;
  sw: boolean;
}

export interface LanStatePacket {
  type: 'lan_state';
  t: number;
  ball: LanWireBall;
  hostPaddle: LanWirePaddle;
  match: LanWireMatch;
  tele: ShotTelemetry;
  p1Fever: number;
  p2Fever: number;
}

export interface LanGuestInputPacket {
  type: 'guest_input';
  t: number;
  p: [number, number, number];
  v: [number, number, number];
  n: [number, number, number];
  fh: boolean;
  ds: boolean;
  sc: RallySpinCommand;
  sk: ServeSpinKey;
}

export interface LanGuestServeActionPacket {
  type: 'guest_serve_action';
  action: 'toss' | 'strike';
  highToss?: boolean;
  spinKey: ServeSpinKey;
}

export interface LanEventPacket {
  type: 'lan_event';
  ev:
    | 'paddle'
    | 'table'
    | 'table_edge'
    | 'net'
    | 'net_cord'
    | 'serve_toss'
    | 'serve_launch'
    | 'point'
    | 'game_over'
    | 'match_over'
    | 'callout';
  point?: [number, number, number];
  owner?: 'player' | 'ai';
  impactSpeed?: number;
  tangentialSpeed?: number;
  isFever?: boolean;
  isPerfect?: boolean;
  isDrop?: boolean;
  highToss?: boolean;
  spinLabel?: string | null;
  winner?: 'player' | 'ai';
  rallyHits?: number;
  scoreText?: string;
  calloutText?: string;
  calloutSub?: string;
  calloutTone?: 'info' | 'good' | 'gold' | 'warn';
  playerScore?: number;
  aiScore?: number;
  playerGames?: number;
  aiGames?: number;
  longestRally?: number;
  gameHistory?: Array<{ player: number; ai: number }>;
  maxSpeedKmh?: number;
  maxSpinRev?: number;
}

export interface LanClientCallbacks {
  onPeerJoined?: (guestName?: string) => void;
  onPeerLeft?: () => void;
  onHostLeft?: () => void;
  onWelcome?: (payload: { roomCode: string; hostName: string; config: LanMatchConfig }) => void;
  onStart?: (payload: { config: LanMatchConfig; hostName: string; guestName: string }) => void;
  onState?: (packet: LanStatePacket) => void;
  onGuestInput?: (packet: LanGuestInputPacket) => void;
  onGuestServeAction?: (packet: LanGuestServeActionPacket) => void;
  onEvent?: (packet: LanEventPacket) => void;
  onRematch?: () => void;
  onError?: (message: string) => void;
  onRttUpdate?: (rttMs: number) => void;
}

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function serializeVec3(v: Vec3): [number, number, number] {
  return [round3(v.x), round3(v.y), round3(v.z)];
}

export function serializeBall(ball: BallState): LanWireBall {
  return {
    p: serializeVec3(ball.pos),
    v: serializeVec3(ball.vel),
    s: serializeVec3(ball.spin),
    a: Boolean(ball.active),
    r: Boolean(ball.resting),
    f: round3(ball.fadeOut ?? 1),
    lb: ball.lastHitBy,
    bp: ball.bouncesOnPlayer,
    ba: ball.bouncesOnAI,
    hn: Boolean(ball.hitNet),
    sv: Boolean(ball.isServeBall),
    fv: Boolean(ball.isFeverShot),
    ps: Boolean(ball.isPerfectServe),
    ds: Boolean(ball.isDropShot),
    sc: ball.skillColor,
  };
}

export function serializePaddle(pad: PaddleState): LanWirePaddle {
  return {
    p: serializeVec3(pad.pos),
    v: serializeVec3(pad.vel),
    n: serializeVec3(pad.normal),
    fh: Boolean(pad.isForehand),
  };
}

export async function fetchCurrentOriginLanStatus(): Promise<LanServerStatus | null> {
  if (typeof window === 'undefined') return null;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return null;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetch('./api/lan/status', { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as LanServerStatus;
    if (!data || typeof data.active !== 'boolean') return null;
    return data;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function buildWsUrlFromHttpOrigin(httpOriginOrHost: string, role: 'host' | 'guest', roomCode?: string): string {
  const trimmed = httpOriginOrHost.trim();
  const withProto = /^https?:\/\//i.test(trimmed) || /^wss?:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  const url = new URL(withProto);
  const wsProto = url.protocol === 'https:' || url.protocol === 'wss:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ role });
  if (roomCode) params.set('room', roomCode);
  return `${wsProto}//${url.host}/ws/lan?${params.toString()}`;
}

export function normalizeHttpUrl(input: string): string {
  const trimmed = input.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const url = new URL(withProto);
  return url.origin;
}

export class LanClient {
  private ws: WebSocket | null = null;
  private role: 'host' | 'guest' | null = null;
  private pingTimer: number | null = null;
  private callbacks: LanClientCallbacks;
  private hostingViaDesktop = false;
  private hostingViaDevHttp = false;

  constructor(callbacks: LanClientCallbacks) {
    this.callbacks = callbacks;
  }

  isOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  getRole(): 'host' | 'guest' | null {
    return this.role;
  }

  async startHostSession(config: LanMatchConfig): Promise<LanHostStartResult> {
    this.closeSocket();
    this.role = 'host';

    const bridge = typeof window !== 'undefined' ? window.spinlabDesktop : undefined;
    if (bridge?.startLanHost) {
      const res = await bridge.startLanHost(config);
      if (!res?.ok || !res.wsUrl) {
        return { ok: false, error: res?.error || '无法启动内置局域网服务' };
      }
      this.hostingViaDesktop = true;
      await this.openWebSocket(res.wsUrl);
      return res;
    }

    // Fallback: Vite dev server middleware
    if (
      typeof window !== 'undefined' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ) {
      try {
        const resp = await fetch('./api/lan/host', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(config),
        });
        const data = (await resp.json()) as LanHostStartResult;
        if (!resp.ok || !data?.ok || !data.roomCode) {
          return { ok: false, error: data?.error || '当前环境不支持创建局域网房间（请使用桌面版或 dev 服务）' };
        }
        this.hostingViaDevHttp = true;
        const wsUrl = buildWsUrlFromHttpOrigin(window.location.origin, 'host', data.roomCode);
        await this.openWebSocket(wsUrl);
        return { ...data, wsUrl };
      } catch {
        return { ok: false, error: '无法连接本地局域网服务，请使用桌面版应用或 npm/pnpm dev 启动' };
      }
    }

    return { ok: false, error: '当前环境不支持创建局域网房间' };
  }

  async stopHostSession(): Promise<void> {
    this.closeSocket();
    const bridge = typeof window !== 'undefined' ? window.spinlabDesktop : undefined;
    if (this.hostingViaDesktop && bridge?.stopLanHost) {
      this.hostingViaDesktop = false;
      try {
        await bridge.stopLanHost();
      } catch {
        // Ignore shutdown error
      }
    } else if (this.hostingViaDevHttp) {
      this.hostingViaDevHttp = false;
      try {
        await fetch('./api/lan/stop', { method: 'POST' });
      } catch {
        // Ignore shutdown error
      }
    }
    this.role = null;
  }

  async connectAsGuest(wsUrl: string, guestName: string): Promise<{ ok: boolean; error?: string }> {
    this.closeSocket();
    this.role = 'guest';
    try {
      await this.openWebSocket(wsUrl);
      this.send({ type: 'guest_join', name: guestName.trim().slice(0, 16) || '对手 P2' });
      this.startPingLoop();
      return { ok: true };
    } catch (err) {
      this.role = null;
      return { ok: false, error: err instanceof Error ? err.message : '连接主机失败' };
    }
  }

  disconnect(): void {
    this.closeSocket();
    this.role = null;
  }

  send(payload: Record<string, unknown> | LanStatePacket | LanGuestInputPacket | LanGuestServeActionPacket | LanEventPacket): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private openWebSocket(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // Ignore
          }
          reject(new Error('连接主机超时，请确认双方在同一局域网且防火墙已放行'));
        }
      }, 5000);

      ws.addEventListener('open', () => {
        window.clearTimeout(timeout);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.addEventListener('error', () => {
        window.clearTimeout(timeout);
        if (!settled) {
          settled = true;
          reject(new Error('无法连接到主机地址，请检查 IP / 端口与防火墙'));
        }
      });

      ws.addEventListener('message', (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(ev.data) as Record<string, unknown>;
        } catch {
          return;
        }
        this.handleMessage(msg);
      });

      ws.addEventListener('close', () => {
        window.clearTimeout(timeout);
        this.stopPingLoop();
        if (this.ws === ws) {
          this.ws = null;
        }
      });
    });
  }

  private handleMessage(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'lan_welcome':
        this.callbacks.onWelcome?.({
          roomCode: String(msg.roomCode ?? ''),
          hostName: String(msg.hostName ?? '主机 P1'),
          config: msg.config as LanMatchConfig,
        });
        break;
      case 'guest_join':
        this.callbacks.onPeerJoined?.(String(msg.name ?? '对手 P2'));
        break;
      case 'peer_left':
        this.callbacks.onPeerLeft?.();
        break;
      case 'host_left':
      case 'lan_room_closed':
        this.callbacks.onHostLeft?.();
        break;
      case 'lan_start':
        this.callbacks.onStart?.({
          config: msg.config as LanMatchConfig,
          hostName: String(msg.hostName ?? '主机 P1'),
          guestName: String(msg.guestName ?? '对手 P2'),
        });
        break;
      case 'lan_state':
        this.callbacks.onState?.(msg as unknown as LanStatePacket);
        break;
      case 'guest_input':
        this.callbacks.onGuestInput?.(msg as unknown as LanGuestInputPacket);
        break;
      case 'guest_serve_action':
        this.callbacks.onGuestServeAction?.(msg as unknown as LanGuestServeActionPacket);
        break;
      case 'lan_event':
        this.callbacks.onEvent?.(msg as unknown as LanEventPacket);
        break;
      case 'lan_rematch':
        this.callbacks.onRematch?.();
        break;
      case 'lan_pong': {
        const sentAt = Number(msg.t);
        if (Number.isFinite(sentAt) && sentAt > 0) {
          const rtt = Math.max(1, Math.round(performance.now() - sentAt));
          this.callbacks.onRttUpdate?.(rtt);
        }
        break;
      }
      case 'lan_error':
        this.callbacks.onError?.(String(msg.message ?? '局域网连接错误'));
        break;
      default:
        break;
    }
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = window.setInterval(() => {
      if (this.isOpen()) {
        this.send({ type: 'lan_ping', t: performance.now() });
      }
    }, 2000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private closeSocket(): void {
    this.stopPingLoop();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // Ignore
      }
    }
  }
}
