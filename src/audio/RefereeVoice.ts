/**
 * Reliable offline English umpire announcer.
 * - Primary path: plays bundled English MP3 voice clips (`public/audio/referee/*.mp3`)
 *   via the Web Audio API with sample-accurate sequential scheduling, decoding cache,
 *   background preloading, and instant cancellation on new calls or mute.
 * - Fallback path: OS SpeechSynthesis API strictly restricted to English voices and
 *   English word text (never speaks through a non-English OS voice such as zh-CN
 *   when voices have populated).
 */

export const REFEREE_AUDIO_CLIP_IDS = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
  '13',
  '14',
  '15',
  '16',
  '17',
  '18',
  '19',
  '20',
  '30',
  '40',
  '50',
  'deuce',
  'let',
  'game_point',
  'match_point',
  'game',
  'game_and_match',
  'player',
  'player_one',
  'player_two',
  'opponent',
  'silent_lin',
  'mima',
  'iron_chopper',
  'hex_wizard',
  'french_flash',
  'silver_fox',
  'moto_kid',
  'the_python',
  'the_mastiff',
  'power_panda',
  'captain_dragon',
] as const;

const CORE_PRELOAD_CLIPS: readonly string[] = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  'deuce',
  'let',
  'game_point',
  'match_point',
  'game',
  'game_and_match',
  'player',
  'opponent',
];

const WINNER_CLIP_MAP: Readonly<Record<string, string>> = {
  player: 'player',
  'player one': 'player_one',
  'player two': 'player_two',
  opponent: 'opponent',
  'silent lin': 'silent_lin',
  mima: 'mima',
  'iron chopper': 'iron_chopper',
  'hex wizard': 'hex_wizard',
  'french flash': 'french_flash',
  'silver fox': 'silver_fox',
  'moto kid': 'moto_kid',
  'the python': 'the_python',
  'the mastiff': 'the_mastiff',
  'power panda': 'power_panda',
  'captain dragon': 'captain_dragon',
};

const ONES_WORDS: readonly string[] = [
  'Love',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS_WORDS: Readonly<Record<number, string>> = {
  20: 'Twenty',
  30: 'Thirty',
  40: 'Forty',
  50: 'Fifty',
  60: 'Sixty',
  70: 'Seventy',
  80: 'Eighty',
  90: 'Ninety',
};

export function scoreNumberToWords(n: number): string {
  const v = Math.floor(n);
  if (v < 0 || !Number.isFinite(v)) return String(n);
  if (v < 20) return ONES_WORDS[v];
  if (v < 100) {
    const tens = Math.floor(v / 10) * 10;
    const ones = v % 10;
    return ones === 0 ? TENS_WORDS[tens] : `${TENS_WORDS[tens]}-${ONES_WORDS[ones].toLowerCase()}`;
  }
  return String(v);
}

export function numberToClipIds(n: number): string[] | null {
  if (!Number.isInteger(n) || n < 0) return null;
  if (n <= 20) return [String(n)];
  if (n <= 59) {
    const tens = Math.floor(n / 10) * 10;
    const ones = n % 10;
    return ones > 0 ? [String(tens), String(ones)] : [String(tens)];
  }
  return null;
}

function resolveRefereeAudioUrl(clipId: string): string {
  const rel = `audio/referee/${clipId}.mp3`;
  if (typeof window !== 'undefined' && window.location) {
    return new URL(rel, window.location.href).href;
  }
  return `/${rel}`;
}

interface ClipStep {
  id: string;
  gapAfterSec: number;
}

export class RefereeVoice {
  private muted = false;
  private volume = 0.85;
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private bufferCache = new Map<string, Promise<AudioBuffer | null>>();
  private activeSources: AudioBufferSourceNode[] = [];
  private playToken = 0;
  private preloadedCore = false;

  private cachedVoice: SpeechSynthesisVoice | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private voicesBound = false;

  unlock(): void {
    if (typeof window === 'undefined') return;

    if (this.canUseAudioClips()) {
      const ctx = this.ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      if (!this.preloadedCore) {
        this.preloadedCore = true;
        for (const id of CORE_PRELOAD_CLIPS) {
          void this.loadClipBuffer(id);
        }
      }
    }

    if ('speechSynthesis' in window) {
      this.bindVoicesListener();
      try {
        const synth = window.speechSynthesis;
        synth.getVoices();
        if (synth.paused) {
          synth.resume();
        }
        this.resolveEnglishVoice();
      } catch {
        // Ignore restricted hosts
      }
    }
  }

  setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, vol));
    this.volume = clamped <= 0 ? 0 : Math.min(1, 0.35 + clamped * 0.65);
    if (this.gainNode) {
      this.gainNode.gain.value = this.volume;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.playToken += 1;
      this.stopActivePlayback();
    }
  }

  private getAudioContextCtor(): (new () => AudioContext) | null {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as {
      AudioContext?: new () => AudioContext;
      webkitAudioContext?: new () => AudioContext;
    };
    return win.AudioContext ?? win.webkitAudioContext ?? null;
  }

  private canUseAudioClips(): boolean {
    return this.getAudioContextCtor() !== null && typeof fetch === 'function';
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.audioCtx) return this.audioCtx;
    const Ctor = this.getAudioContextCtor();
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      const gain = ctx.createGain();
      gain.gain.value = this.volume;
      gain.connect(ctx.destination);
      this.audioCtx = ctx;
      this.gainNode = gain;
      return ctx;
    } catch {
      return null;
    }
  }

  private loadClipBuffer(clipId: string): Promise<AudioBuffer | null> {
    const existing = this.bufferCache.get(clipId);
    if (existing) return existing;

    const ctx = this.ensureAudioContext();
    if (!ctx || typeof fetch !== 'function') {
      return Promise.resolve(null);
    }

    const promise = (async (): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(resolveRefereeAudioUrl(clipId));
        if (!res.ok) {
          this.bufferCache.delete(clipId);
          return null;
        }
        const arrayBuf = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrayBuf);
        return decoded;
      } catch {
        this.bufferCache.delete(clipId);
        return null;
      }
    })();

    this.bufferCache.set(clipId, promise);
    return promise;
  }

  private stopActiveSources(): void {
    const sources = this.activeSources.splice(0);
    for (const src of sources) {
      try {
        src.onended = null;
        src.stop();
      } catch {
        // Ignore already-stopped nodes
      }
      try {
        src.disconnect();
      } catch {
        // Ignore
      }
    }
  }

  private cancelSpeechSynthesis(): void {
    this.clearPendingTimer();
    this.activeUtterance = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  private stopActivePlayback(): void {
    this.stopActiveSources();
    this.cancelSpeechSynthesis();
  }

  private clearPendingTimer(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  private playClipSequence(steps: ClipStep[], fallbackText: string): void {
    if (this.muted || this.volume <= 0) return;

    const token = ++this.playToken;
    this.stopActiveSources();

    if (!this.canUseAudioClips()) {
      this.speakWithTts(fallbackText);
      return;
    }

    const ctx = this.ensureAudioContext();
    const gain = this.gainNode;
    if (!ctx || !gain) {
      this.speakWithTts(fallbackText);
      return;
    }

    this.cancelSpeechSynthesis();

    void (async () => {
      const buffers = await Promise.all(steps.map((step) => this.loadClipBuffer(step.id)));
      if (token !== this.playToken || this.muted || this.volume <= 0) return;

      if (buffers.some((b) => b === null)) {
        this.speakWithTts(fallbackText);
        return;
      }

      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          // Proceed and attempt playback anyway
        }
        if (token !== this.playToken || this.muted || this.volume <= 0) return;
      }

      let cursor = ctx.currentTime + 0.015;
      for (let i = 0; i < steps.length; i++) {
        const buf = buffers[i]!;
        const step = steps[i];
        try {
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(gain);
          this.activeSources.push(src);
          src.onended = () => {
            const idx = this.activeSources.indexOf(src);
            if (idx >= 0) this.activeSources.splice(idx, 1);
            try {
              src.disconnect();
            } catch {
              // Ignore
            }
          };
          src.start(cursor);
          cursor += buf.duration + step.gapAfterSec;
        } catch {
          if (token === this.playToken) {
            this.speakWithTts(fallbackText);
          }
          return;
        }
      }
    })();
  }

  private bindVoicesListener(): void {
    if (this.voicesBound || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    this.voicesBound = true;
    const synth = window.speechSynthesis;
    const onVoicesChanged = () => {
      this.cachedVoice = null;
      this.resolveEnglishVoice();
    };
    try {
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', onVoicesChanged);
      } else {
        synth.onvoiceschanged = onVoicesChanged;
      }
    } catch {
      // Ignore hosts without event binding
    }
  }

  private resolveEnglishVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    this.bindVoicesListener();
    if (this.cachedVoice !== null) return this.cachedVoice;
    try {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return null;

      const isEn = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().startsWith('en');
      const isEnGb = (v: SpeechSynthesisVoice) => v.lang.toLowerCase() === 'en-gb';
      const isEnUs = (v: SpeechSynthesisVoice) => v.lang.toLowerCase() === 'en-us';
      const isLocal = (v: SpeechSynthesisVoice) => v.localService !== false;

      const enVoice =
        voices.find((v) => isLocal(v) && isEnGb(v)) ??
        voices.find((v) => isLocal(v) && isEnUs(v)) ??
        voices.find((v) => isLocal(v) && isEn(v)) ??
        voices.find((v) => isEnGb(v)) ??
        voices.find((v) => isEnUs(v)) ??
        voices.find((v) => isEn(v)) ??
        null;

      if (enVoice) {
        this.cachedVoice = enVoice;
      }
      return enVoice;
    } catch {
      return null;
    }
  }

  private speakWithTts(text: string): void {
    if (
      this.muted ||
      this.volume <= 0 ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      return;
    }

    this.clearPendingTimer();
    const synth = window.speechSynthesis;
    let voices: SpeechSynthesisVoice[] = [];
    try {
      voices = synth.getVoices() ?? [];
    } catch {
      voices = [];
    }
    const voice = this.resolveEnglishVoice();

    // Never fall back to a non-English OS voice (e.g. zh-CN Huihui on Chinese Windows)
    if (voice === null && voices.length > 0) {
      return;
    }

    const doSpeak = () => {
      if (this.muted || this.volume <= 0) return;
      try {
        if (synth.paused) {
          synth.resume();
        }
        const utt = new SpeechSynthesisUtterance(text);
        if (voice) {
          utt.voice = voice;
          utt.lang = voice.lang || 'en-US';
        } else {
          utt.lang = 'en-US';
        }
        utt.rate = 0.96;
        utt.pitch = 1.0;
        utt.volume = this.volume;

        this.activeUtterance = utt;
        utt.onend = () => {
          if (this.activeUtterance === utt) this.activeUtterance = null;
        };
        utt.onerror = () => {
          if (this.activeUtterance === utt) this.activeUtterance = null;
        };
        synth.speak(utt);
      } catch {
        this.activeUtterance = null;
      }
    };

    try {
      if (synth.speaking || synth.pending) {
        synth.cancel();
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          doSpeak();
        }, 45);
      } else {
        doSpeak();
      }
    } catch {
      // Gracefully ignore TTS errors on restricted hosts
    }
  }

  announceScore(
    serverScore: number,
    receiverScore: number,
    isDeuce: boolean,
    isMatchPoint: boolean,
    pointLabel?: 'game' | 'match',
  ): void {
    if (isDeuce && serverScore === receiverScore) {
      this.playClipSequence([{ id: 'deuce', gapAfterSec: 0 }], 'Deuce');
      return;
    }

    const call = `${scoreNumberToWords(serverScore)}, ${scoreNumberToWords(receiverScore)}`;
    const fallbackText = isMatchPoint
      ? `${call}. ${pointLabel === 'game' ? 'Game point.' : 'Match point.'}`
      : call;

    const srvClips = numberToClipIds(serverScore);
    const rcvClips = numberToClipIds(receiverScore);
    if (!srvClips || !rcvClips) {
      if (this.muted || this.volume <= 0) return;
      this.playToken += 1;
      this.stopActivePlayback();
      this.speakWithTts(fallbackText);
      return;
    }

    const steps: ClipStep[] = [];
    for (let i = 0; i < srvClips.length; i++) {
      const isLast = i === srvClips.length - 1;
      steps.push({ id: srvClips[i], gapAfterSec: isLast ? 0.14 : 0.02 });
    }
    for (let i = 0; i < rcvClips.length; i++) {
      const isLast = i === rcvClips.length - 1;
      const gap = isLast ? (isMatchPoint ? 0.22 : 0) : 0.02;
      steps.push({ id: rcvClips[i], gapAfterSec: gap });
    }
    if (isMatchPoint) {
      steps.push({
        id: pointLabel === 'game' ? 'game_point' : 'match_point',
        gapAfterSec: 0,
      });
    }

    this.playClipSequence(steps, fallbackText);
  }

  announceLet(): void {
    this.playClipSequence([{ id: 'let', gapAfterSec: 0 }], 'Let');
  }

  announceGame(winnerLabel: string, isMatch = false): void {
    const trimmed = winnerLabel.trim();
    const hasNonAscii = /[^\x20-\x7E]/.test(trimmed);
    const clean = !trimmed || trimmed === 'AI' || hasNonAscii ? 'opponent' : trimmed;
    const fallbackText = isMatch ? `Game and match, ${clean}!` : `Game, ${clean}!`;
    const winnerClip = WINNER_CLIP_MAP[clean.toLowerCase()];

    if (!winnerClip) {
      if (this.muted || this.volume <= 0) return;
      this.playToken += 1;
      this.stopActivePlayback();
      this.speakWithTts(fallbackText);
      return;
    }

    this.playClipSequence(
      [
        { id: isMatch ? 'game_and_match' : 'game', gapAfterSec: 0.14 },
        { id: winnerClip, gapAfterSec: 0 },
      ],
      fallbackText,
    );
  }
}
