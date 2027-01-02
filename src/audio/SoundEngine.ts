import type { BladeTimbre, RubberAcousticStyle } from '../types';

export interface SpatialAudioOptions {
  panX?: number;
  isFarSide?: boolean;
}

export interface PaddleHitAudioOptions extends SpatialAudioOptions {
  timbre?: BladeTimbre;
  rubberStyle?: RubberAcousticStyle;
}

/**
 * Pure Web Audio API procedural ping-pong & stadium atmosphere sound synthesizer.
 * Models hollow 40+ ABS shell modal ringing (steady frequencies, zero synth pitch drop),
 * 25mm MDF competition table cavity, laminated blade core dwell & bottom-out ("透板"),
 * directional rubber brush zip, stereo panning, far-side distance damping, and subtle
 * indoor-arena 3-tap early reflections — zero external audio assets.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private roomSend: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private crispNoiseBuffer: AudioBuffer | null = null;
  private impulseBuffer: AudioBuffer | null = null;
  private volume = 0.75;
  private muted = false;
  private crowdEnabled = true;

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  setCrowdEnabled(enabled: boolean): void {
    this.crowdEnabled = enabled;
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.setupMasterBus();
      this.createNoiseBuffer();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  suspendForBackground(): void {
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {});
    }
  }

  resumeFromBackground(): void {
    if (!this.muted && this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private setupMasterBus(): void {
    if (!this.ctx || this.masterGain) return;
    const ctx = this.ctx;
    try {
      const master = ctx.createGain();
      master.gain.setValueAtTime(1.0, ctx.currentTime);
      this.masterGain = master;

      if (typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-8, ctx.currentTime);
        comp.knee.setValueAtTime(12, ctx.currentTime);
        comp.ratio.setValueAtTime(4, ctx.currentTime);
        comp.attack.setValueAtTime(0.002, ctx.currentTime);
        comp.release.setValueAtTime(0.08, ctx.currentTime);
        master.connect(comp);
        comp.connect(ctx.destination);
        this.compressor = comp;
      } else {
        master.connect(ctx.destination);
      }

      // Lightweight 3-tap indoor table-tennis hall early reflections
      if (typeof ctx.createDelay === 'function') {
        const send = ctx.createGain();
        send.gain.setValueAtTime(0.11, ctx.currentTime);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(2800, ctx.currentTime);
        send.connect(lp);

        const taps: Array<[number, number]> = [
          [0.013, 0.55],
          [0.027, 0.35],
          [0.044, 0.22],
        ];
        const roomTarget = this.compressor ?? ctx.destination;
        for (const [delaySec, tapGain] of taps) {
          const d = ctx.createDelay(0.1);
          d.delayTime.setValueAtTime(delaySec, ctx.currentTime);
          const g = ctx.createGain();
          g.gain.setValueAtTime(tapGain, ctx.currentTime);
          lp.connect(d);
          d.connect(g);
          g.connect(roomTarget);
        }
        this.roomSend = send;
      }
    } catch {
      this.masterGain = null;
      this.compressor = null;
      this.roomSend = null;
    }
  }

  private getOutputNode(): AudioNode | null {
    if (!this.ctx) return null;
    return this.masterGain ?? this.ctx.destination;
  }

  private createImpactBus(panX = 0, isFarSide = false, roomAmount = 1): AudioNode {
    const ctx = this.ctx!;
    const out = this.masterGain ?? ctx.destination;
    const clampedPan = Math.max(-0.8, Math.min(0.8, panX));

    try {
      let entry: AudioNode | null = null;
      let tail: AudioNode | null = null;

      if (isFarSide) {
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(5800, ctx.currentTime);
        entry = lp;
        tail = lp;
      }

      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime(clampedPan, ctx.currentTime);
        if (tail) tail.connect(panner);
        else entry = panner;
        tail = panner;
      }

      if (tail && entry) {
        tail.connect(out);
        if (this.roomSend && roomAmount > 0) {
          const sendScale = ctx.createGain();
          sendScale.gain.setValueAtTime(roomAmount * (isFarSide ? 1.35 : 0.9), ctx.currentTime);
          tail.connect(sendScale);
          sendScale.connect(this.roomSend);
        }
        return entry;
      }
    } catch {
      // Fall back to direct master bus
    }
    return out;
  }

  private createNoiseBuffer(): void {
    if (!this.ctx) return;
    const len = Math.floor(this.ctx.sampleRate * 1.4);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    // Warm pink-tinted noise buffer for both rubber brush zip & stadium crowd applause
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.18) * 0.22));
    }
    this.noiseBuffer = buf;

    // Crisp white-noise burst buffer for ABS shell transient & sponge click
    const crispLen = Math.floor(this.ctx.sampleRate * 0.14);
    const crisp = this.ctx.createBuffer(1, crispLen, this.ctx.sampleRate);
    const cData = crisp.getChannelData(0);
    for (let i = 0; i < crispLen; i++) {
      cData[i] = Math.random() * 2 - 1;
    }
    this.crispNoiseBuffer = crisp;

    // Ultra-short 12ms exponentially decaying impulse for MDF table / blade modal excitation
    const impLen = Math.floor(this.ctx.sampleRate * 0.012);
    const imp = this.ctx.createBuffer(1, impLen, this.ctx.sampleRate);
    const iData = imp.getChannelData(0);
    for (let i = 0; i < impLen; i++) {
      const t = i / Math.max(1, impLen);
      iData[i] = (Math.random() * 2 - 1) * Math.exp(-t * 6.5);
    }
    this.impulseBuffer = imp;
  }

  private gainScale(mult = 1): number {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return 0;
    return this.volume * mult;
  }

  playBallToss(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const bus = this.createImpactBus(0, false, 0.55);

    // Subtle palm-launch air whoosh
    if (this.noiseBuffer) {
      const air = this.ctx.createBufferSource();
      air.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(600, now);
      bp.frequency.exponentialRampToValueAtTime(1400, now + 0.068);
      bp.Q.setValueAtTime(1.4, now);
      const aGain = this.ctx.createGain();
      aGain.gain.setValueAtTime(0.001, now);
      aGain.gain.linearRampToValueAtTime(g * 0.16, now + 0.018);
      aGain.gain.exponentialRampToValueAtTime(0.001, now + 0.072);
      air.connect(bp);
      bp.connect(aGain);
      aGain.connect(bus);
      air.start(now);
      air.stop(now + 0.08);
    }

    // Tiny finger-to-ABS shell tap
    const tap = this.ctx.createOscillator();
    const tGain = this.ctx.createGain();
    tap.type = 'sine';
    tap.frequency.setValueAtTime(1220, now);
    tGain.gain.setValueAtTime(g * 0.12, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.007);
    tap.connect(tGain);
    tGain.connect(bus);
    tap.start(now);
    tap.stop(now + 0.01);
  }

  playTableBounce(impactSpeed: number, isEdge = false, opts?: SpatialAudioOptions): void {
    const farScale = opts?.isFarSide ? 0.86 : 1.0;
    const g = this.gainScale(Math.min(1, 0.25 + impactSpeed * 0.088) * farScale);
    if (g <= 0.005 || !this.ctx) return;

    const now = this.ctx.currentTime;
    const jitter = 0.968 + Math.random() * 0.064;
    const bus = this.createImpactBus(opts?.panX ?? 0, opts?.isFarSide ?? false, 1.0);

    // 1. Hard ABS-on-MDF contact snap (ultra-short transient)
    if (this.crispNoiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.crispNoiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime((isEdge ? 5200 : 4200) * jitter, now);
      bp.Q.setValueAtTime(2.1, now);
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(g * (isEdge ? 0.34 : 0.27), now);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.0065);
      click.connect(bp);
      bp.connect(cGain);
      cGain.connect(bus);
      click.start(now);
      click.stop(now + 0.009);
    }

    // 2. Three steady-frequency 40+ ABS hollow sphere modes (NO pitch sweep)
    const modes: Array<[number, number, number]> = isEdge
      ? [
          [1720 * jitter, 0.30, 0.022],
          [3460 * jitter, 0.16, 0.013],
          [5150 * jitter, 0.08, 0.008],
        ]
      : [
          [1185 * jitter, 0.30, 0.020],
          [2520 * jitter, 0.16, 0.013],
          [4380 * jitter, 0.075, 0.008],
        ];
    for (const [freq, ampRatio, decay] of modes) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(g * ampRatio, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + decay);
      osc.connect(gain);
      gain.connect(bus);
      osc.start(now);
      osc.stop(now + decay + 0.005);
    }

    // 3. 25mm wooden competition table cavity resonance (dry damped modal pair)
    const body = this.ctx.createOscillator();
    const bodyGain = this.ctx.createGain();
    body.type = 'sine';
    body.frequency.setValueAtTime((isEdge ? 270 : 235) * jitter, now);
    bodyGain.gain.setValueAtTime(g * (isEdge ? 0.12 : 0.22), now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
    body.connect(bodyGain);
    bodyGain.connect(bus);
    body.start(now);
    body.stop(now + 0.028);

    if (this.impulseBuffer) {
      const imp = this.ctx.createBufferSource();
      imp.buffer = this.impulseBuffer;
      const woodBp = this.ctx.createBiquadFilter();
      woodBp.type = 'bandpass';
      woodBp.frequency.setValueAtTime((isEdge ? 580 : 465) * jitter, now);
      woodBp.Q.setValueAtTime(3.2, now);
      const wGain = this.ctx.createGain();
      wGain.gain.setValueAtTime(g * (isEdge ? 0.18 : 0.26), now);
      wGain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
      imp.connect(woodBp);
      woodBp.connect(wGain);
      wGain.connect(bus);
      imp.start(now);
      imp.stop(now + 0.02);
    }
  }

  playPaddleHit(
    impactSpeed: number,
    tangentialSpeed: number,
    opts?: PaddleHitAudioOptions,
  ): void {
    const timbre: BladeTimbre = opts?.timbre ?? 'alc';
    const rubberStyle: RubberAcousticStyle = opts?.rubberStyle ?? 'crisp';
    const farScale = opts?.isFarSide ? 0.80 : 1.0;
    const g = this.gainScale(Math.min(1, 0.30 + impactSpeed * 0.062) * farScale);
    if (g <= 0.005 || !this.ctx) return;

    const now = this.ctx.currentTime;
    const jitter = 0.965 + Math.random() * 0.07;
    const hardRatio = Math.max(0, Math.min(1, (impactSpeed - 3.5) / 10.5));
    const bus = this.createImpactBus(opts?.panX ?? 0, opts?.isFarSide ?? false, 1.05);

    // Layer 1 (t = now): Rubber topsheet & sponge contact transient
    if (this.crispNoiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.crispNoiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const clickFreq =
        rubberStyle === 'pips'
          ? 3550
          : rubberStyle === 'oiled_blue'
            ? 3000
            : rubberStyle === 'tacky'
              ? 2450
              : rubberStyle === 'mute'
                ? 1050
                : 2750;
      bp.frequency.setValueAtTime(clickFreq * jitter, now);
      bp.Q.setValueAtTime(rubberStyle === 'pips' ? 2.6 : 1.8, now);
      const nGain = this.ctx.createGain();
      const dur = rubberStyle === 'mute' ? 0.016 : rubberStyle === 'pips' ? 0.009 : 0.013;
      nGain.gain.setValueAtTime(g * (rubberStyle === 'mute' ? 0.16 : 0.34), now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      click.connect(bp);
      bp.connect(nGain);
      nGain.connect(bus);
      click.start(now);
      click.stop(now + dur + 0.004);
    }

    // Layer 2 (t = now): Authentic steady-frequency 40+ ABS hollow ball shell modes
    const absScale = rubberStyle === 'mute' ? 0.32 : rubberStyle === 'pips' ? 1.15 : 0.92;
    const shellModes: Array<[number, number, number]> = [
      [1140 * jitter, 0.24 * absScale, 0.019],
      [2460 * jitter, 0.14 * absScale, 0.012],
    ];
    if (rubberStyle !== 'mute' && (hardRatio > 0.25 || rubberStyle === 'pips')) {
      shellModes.push([4200 * jitter, (0.06 + hardRatio * 0.05) * absScale, 0.010]);
    }
    for (const [freq, amp, decay] of shellModes) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(g * amp, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + decay);
      osc.connect(gain);
      gain.connect(bus);
      osc.start(now);
      osc.stop(now + decay + 0.004);
    }

    // Layer 3 (t = now + dwell): Laminated blade core resonance ("透板")
    const dwellSec = rubberStyle === 'pips' ? 0.001 : 0.0022;
    const tCore = now + dwellSec;
    const plateSpec: Record<BladeTimbre, [number, number, number]> = {
      wood: [430, 920, 0.028],
      def: [385, 810, 0.032],
      alc: [520, 1180, 0.023],
      zlc: [590, 1380, 0.020],
    };
    const [f1, f2, coreDecay] = plateSpec[timbre];
    const plateAmpScale = rubberStyle === 'mute' ? 0.62 : 1.0;

    const p1 = this.ctx.createOscillator();
    const p1Gain = this.ctx.createGain();
    p1.type = 'triangle';
    p1.frequency.setValueAtTime(f1 * jitter, tCore);
    p1Gain.gain.setValueAtTime(g * 0.28 * plateAmpScale, tCore);
    p1Gain.gain.exponentialRampToValueAtTime(0.001, tCore + coreDecay);
    p1.connect(p1Gain);
    p1Gain.connect(bus);
    p1.start(tCore);
    p1.stop(tCore + coreDecay + 0.005);

    const p2 = this.ctx.createOscillator();
    const p2Gain = this.ctx.createGain();
    p2.type = 'sine';
    p2.frequency.setValueAtTime(f2 * jitter, tCore);
    p2Gain.gain.setValueAtTime(g * 0.16 * plateAmpScale, tCore);
    p2Gain.gain.exponentialRampToValueAtTime(0.001, tCore + coreDecay * 0.72);
    p2.connect(p2Gain);
    p2Gain.connect(bus);
    p2.start(tCore);
    p2.stop(tCore + coreDecay * 0.72 + 0.005);

    // Tight low-mid wood punch (dry, never boomy)
    const punch = this.ctx.createOscillator();
    const punchGain = this.ctx.createGain();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(155 * jitter, tCore);
    punch.frequency.exponentialRampToValueAtTime(132 * jitter, tCore + 0.016);
    punchGain.gain.setValueAtTime(g * (0.14 + hardRatio * 0.16) * plateAmpScale, tCore);
    punchGain.gain.exponentialRampToValueAtTime(0.001, tCore + 0.018);
    punch.connect(punchGain);
    punchGain.connect(bus);
    punch.start(tCore);
    punch.stop(tCore + 0.022);

    // Bottom-out crack overtone on hard hits, oiled blue sponge, or pips
    if (
      rubberStyle !== 'mute' &&
      (hardRatio > 0.22 || rubberStyle === 'oiled_blue' || rubberStyle === 'pips')
    ) {
      const crackPairs: Array<[number, number, number]> =
        rubberStyle === 'oiled_blue'
          ? [
              [1540 * jitter, 0.20, 0.020],
              [2920 * jitter, 0.10, 0.012],
            ]
          : rubberStyle === 'pips'
            ? [
                [1960 * jitter, 0.16, 0.014],
                [3480 * jitter, 0.09, 0.009],
              ]
            : [
                [(timbre === 'zlc' ? 2250 : 1850) * jitter, 0.09 + hardRatio * 0.12, 0.016],
              ];
      for (const [cf, ca, cd] of crackPairs) {
        const crack = this.ctx.createOscillator();
        const crackGain = this.ctx.createGain();
        crack.type = 'sine';
        crack.frequency.setValueAtTime(cf, tCore);
        crackGain.gain.setValueAtTime(g * ca, tCore);
        crackGain.gain.exponentialRampToValueAtTime(0.001, tCore + cd);
        crack.connect(crackGain);
        crackGain.connect(bus);
        crack.start(tCore);
        crack.stop(tCore + cd + 0.004);
      }
    }

    // Layer 4 (t = now): Directional rubber friction brush zip ("shhk / zzzip")
    if (this.noiseBuffer && rubberStyle !== 'mute' && tangentialSpeed > 1.4) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2800 * jitter, now);
      const brushDur = rubberStyle === 'pips' ? 0.022 : 0.032;
      filter.frequency.exponentialRampToValueAtTime(
        Math.min(5400, (4600 + tangentialSpeed * 55) * jitter),
        now + brushDur,
      );
      filter.Q.setValueAtTime(2.4, now);

      const styleGain =
        rubberStyle === 'tacky' || rubberStyle === 'oiled_blue'
          ? 1.25
          : rubberStyle === 'pips'
            ? 0.55
            : 1.0;
      const nGain = this.ctx.createGain();
      const brushAmp = Math.min(0.26, tangentialSpeed * 0.026) * styleGain * g;
      nGain.gain.setValueAtTime(brushAmp, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + brushDur);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(bus);
      noise.start(now);
      noise.stop(now + brushDur + 0.005);
    }
  }

  playFeverSmash(): void {
    const g = this.gainScale(0.72);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;

    // Powerful acoustic "透板爆冲" core crack layered over tight sub-impact
    this.playPaddleHit(14, 7.5, { timbre: 'zlc', rubberStyle: 'oiled_blue' });

    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(135, now);
    sub.frequency.exponentialRampToValueAtTime(58, now + 0.16);
    subGain.gain.setValueAtTime(g * 0.48, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    sub.connect(subGain);
    subGain.connect(out);
    sub.start(now);
    sub.stop(now + 0.19);

    // Restrained bright overtone shimmer (replaces harsh sawtooth chord)
    [783.99, 1174.66, 1567.98].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      const t0 = now + i * 0.015;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * (0.11 - i * 0.02), t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  playCrowdCheer(bigWin = false): void {
    if (!this.crowdEnabled) return;
    const g = this.gainScale(bigWin ? 0.55 : 0.32);
    if (g <= 0.005 || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const dur = bigWin ? 1.25 : 0.65;
    const out = this.getOutputNode()!;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.frequency.linearRampToValueAtTime(1450, now + dur * 0.35);
    bp.frequency.linearRampToValueAtTime(820, now + dur);
    bp.Q.setValueAtTime(0.85, now);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(g * 0.42, now + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(out);
    src.start(now);
    src.stop(now + dur + 0.05);
  }

  playAchievementUnlock(): void {
    const g = this.gainScale(0.5);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    [587.33, 739.99, 880, 1174.66].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      const t0 = now + i * 0.06;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.22, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.34);
    });
  }

  playNetHit(isCord: boolean): void {
    const g = this.gainScale(isCord ? 0.45 : 0.32);
    if (g <= 0.005 || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const bus = this.createImpactBus(0, true, 0.9);

    // Soft cotton mesh brush
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isCord ? 980 : 750, now);
    filter.Q.setValueAtTime(1.2, now);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(g * 0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(bus);
    noise.start(now);
    noise.stop(now + 0.095);

    // Taut nylon cord twang + ABS shell tick on net-cord graze
    if (isCord) {
      const twangModes: Array<[number, number, number]> = [
        [360, 0.20, 0.042],
        [780, 0.11, 0.036],
        [2450, 0.15, 0.009],
      ];
      for (const [freq, amp, decay] of twangModes) {
        const osc = this.ctx.createOscillator();
        const oGain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        oGain.gain.setValueAtTime(g * amp, now);
        oGain.gain.exponentialRampToValueAtTime(0.001, now + decay);
        osc.connect(oGain);
        oGain.connect(bus);
        osc.start(now);
        osc.stop(now + decay + 0.005);
      }
    }
  }

  playTargetHit(bullseye: boolean, combo: number): void {
    const g = this.gainScale(0.5);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    const pentatonic = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5];
    const base = pentatonic[Math.min(pentatonic.length - 1, Math.max(0, combo - 1))];
    const notes = bullseye ? [base, base * 1.25, base * 1.5] : [base, base * 1.25];

    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      const t0 = now + i * 0.045;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.22, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  playPointEvent(won: boolean): void {
    const g = this.gainScale(0.4);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    const seq = won ? [523.25, 659.25, 783.99] : [330, 261.63];
    seq.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      const t0 = now + i * 0.065;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.2, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  playPerfectTiming(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    [1318.5, 1975.5].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      const t0 = now + i * 0.014;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * (i === 0 ? 0.16 : 0.09), t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.10);
    });
  }

  playGuardBreak(): void {
    const g = this.gainScale(0.68);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    [320, 220, 110].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sawtooth';
      const t0 = now + i * 0.03;
      osc.frequency.setValueAtTime(freq, t0);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.48, t0 + 0.22);
      gain.gain.setValueAtTime(g * 0.22, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  playChanceBall(): void {
    const g = this.gainScale(0.5);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    [659.25, 880, 1174.66, 1567.98].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      const t0 = now + i * 0.04;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.2, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  playBulletTime(enter: boolean): void {
    const g = this.gainScale(0.45);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(enter ? 620 : 180, now);
    osc.frequency.exponentialRampToValueAtTime(enter ? 140 : 540, now + 0.28);
    gain.gain.setValueAtTime(g * 0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  playTrickShot(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1850, now);
    bp.frequency.exponentialRampToValueAtTime(4200, now + 0.065);
    bp.Q.setValueAtTime(2.6, now);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(g * 0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    noise.connect(bp);
    bp.connect(gain);
    gain.connect(out);
    noise.start(now);
    noise.stop(now + 0.085);
  }

  /**
   * Two-stage crisp acoustic "rubber grab -> ABS shell ping -> 6ms sponge compression -> carbon crack"
   * for spin counter / power counter shots.
   */
  playSpinCounter(impactSpeed = 9.5, tangentialSpeed = 5.5, opts?: SpatialAudioOptions): void {
    const farScale = opts?.isFarSide ? 0.82 : 1.0;
    const g = this.gainScale(Math.min(0.85, 0.42 + impactSpeed * 0.032) * farScale);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const jitter = 0.97 + Math.random() * 0.06;
    const bus = this.createImpactBus(opts?.panX ?? 0, opts?.isFarSide ?? false, 1.05);

    // Stage 1: Tight rubber bite transient + ABS shell ping
    if (this.crispNoiseBuffer) {
      const bite = this.ctx.createBufferSource();
      bite.buffer = this.crispNoiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3950 * jitter + Math.min(600, tangentialSpeed * 60), now);
      bp.Q.setValueAtTime(2.8, now);
      const bGain = this.ctx.createGain();
      bGain.gain.setValueAtTime(g * 0.26, now);
      bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.011);
      bite.connect(bp);
      bp.connect(bGain);
      bGain.connect(bus);
      bite.start(now);
      bite.stop(now + 0.014);
    }

    for (const [freq, amp, decay] of [
      [1180 * jitter, 0.20, 0.018],
      [2500 * jitter, 0.12, 0.011],
    ] as Array<[number, number, number]>) {
      const shell = this.ctx.createOscillator();
      const sGain = this.ctx.createGain();
      shell.type = 'sine';
      shell.frequency.setValueAtTime(freq, now);
      sGain.gain.setValueAtTime(g * amp, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + decay);
      shell.connect(sGain);
      sGain.connect(bus);
      shell.start(now);
      shell.stop(now + decay + 0.004);
    }

    // Stage 2 (6ms later): Solid carbon-core whip crack
    const tHit = now + 0.006;

    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(168 * jitter, tHit);
    thump.frequency.exponentialRampToValueAtTime(124, tHit + 0.022);
    thumpGain.gain.setValueAtTime(g * 0.30, tHit);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.024);
    thump.connect(thumpGain);
    thumpGain.connect(bus);
    thump.start(tHit);
    thump.stop(tHit + 0.028);

    const core = this.ctx.createOscillator();
    const coreGain = this.ctx.createGain();
    core.type = 'triangle';
    core.frequency.setValueAtTime(590 * jitter, tHit);
    coreGain.gain.setValueAtTime(g * 0.28, tHit);
    coreGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.026);
    core.connect(coreGain);
    coreGain.connect(bus);
    core.start(tHit);
    core.stop(tHit + 0.030);

    const alc = this.ctx.createOscillator();
    const alcGain = this.ctx.createGain();
    alc.type = 'sine';
    alc.frequency.setValueAtTime(1480 * jitter, tHit);
    alcGain.gain.setValueAtTime(g * 0.22, tHit);
    alcGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.022);
    alc.connect(alcGain);
    alcGain.connect(bus);
    alc.start(tHit);
    alc.stop(tHit + 0.026);

    if (this.crispNoiseBuffer) {
      const whip = this.ctx.createBufferSource();
      whip.buffer = this.crispNoiseBuffer;
      const wbp = this.ctx.createBiquadFilter();
      wbp.type = 'bandpass';
      wbp.frequency.setValueAtTime(2450 * jitter, tHit);
      wbp.Q.setValueAtTime(1.5, tHit);
      const wGain = this.ctx.createGain();
      wGain.gain.setValueAtTime(g * 0.30, tHit);
      wGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.017);
      whip.connect(wbp);
      wbp.connect(wGain);
      wGain.connect(bus);
      whip.start(tHit);
      whip.stop(tHit + 0.02);
    }
  }

  playTwiddle(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(610, now + 0.032);
    gain.gain.setValueAtTime(g * 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.046);
  }

  playEdgeClip(): void {
    const g = this.gainScale(0.45);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const bus = this.createImpactBus(0, false, 0.9);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2860, now);
    gain.gain.setValueAtTime(g * 0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.connect(gain);
    gain.connect(bus);
    osc.start(now);
    osc.stop(now + 0.038);
  }

  playShieldSave(): void {
    const g = this.gainScale(0.6);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const out = this.getOutputNode()!;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.22);
    gain.gain.setValueAtTime(g * 0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.3);
  }
}
