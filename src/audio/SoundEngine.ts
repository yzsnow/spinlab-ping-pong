import type { BladeTimbre, RubberAcousticStyle } from '../types';

/**
 * Pure Web Audio API procedural ping-pong & stadium atmosphere sound synthesizer.
 * Models hollow 40+ ABS shell resonance, 25mm wooden table cavity, laminated blade timbre,
 * rubber sponge compression & brush zip — zero external audio assets.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private crispNoiseBuffer: AudioBuffer | null = null;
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
  }

  private gainScale(mult = 1): number {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return 0;
    return this.volume * mult;
  }

  playBallToss(): void {
    const g = this.gainScale(0.36);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(290, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.095);
    gain.gain.setValueAtTime(g * 0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  playTableBounce(impactSpeed: number, isEdge = false): void {
    const g = this.gainScale(Math.min(1, 0.24 + impactSpeed * 0.088));
    if (g <= 0.005 || !this.ctx) return;

    const now = this.ctx.currentTime;
    const jitter = 0.965 + Math.random() * 0.07;

    // 1. Hard 40+ ABS shell contact click (ultra-short transient)
    if (this.crispNoiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.crispNoiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime((isEdge ? 4500 : 3650) * jitter, now);
      bp.Q.setValueAtTime(2.4, now);
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(g * (isEdge ? 0.36 : 0.26), now);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.0095);
      click.connect(bp);
      bp.connect(cGain);
      cGain.connect(this.ctx.destination);
      click.start(now);
      click.stop(now + 0.012);
    }

    // 2. Hollow ABS sphere steady dual-mode ring (no cartoonish pitch drop)
    const modes: Array<[number, number, number]> = isEdge
      ? [
          [1620 * jitter, 0.28, 0.024],
          [3280 * jitter, 0.14, 0.014],
        ]
      : [
          [1190 * jitter, 0.30, 0.022],
          [2540 * jitter, 0.14, 0.013],
        ];
    for (const [freq, ampRatio, decay] of modes) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(g * ampRatio, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + decay);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + decay + 0.006);
    }

    // 3. 25mm wooden competition table cavity thud
    const body = this.ctx.createOscillator();
    const bodyFilter = this.ctx.createBiquadFilter();
    const bodyGain = this.ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime((isEdge ? 255 : 215) * jitter, now);
    body.frequency.exponentialRampToValueAtTime(175 * jitter, now + 0.026);
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(540, now);
    bodyGain.gain.setValueAtTime(g * (isEdge ? 0.14 : 0.24), now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    body.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(this.ctx.destination);
    body.start(now);
    body.stop(now + 0.032);
  }

  playPaddleHit(
    impactSpeed: number,
    tangentialSpeed: number,
    opts?: { timbre?: BladeTimbre; rubberStyle?: RubberAcousticStyle },
  ): void {
    const timbre: BladeTimbre = opts?.timbre ?? 'alc';
    const rubberStyle: RubberAcousticStyle = opts?.rubberStyle ?? 'crisp';
    const g = this.gainScale(Math.min(1, 0.30 + impactSpeed * 0.062));
    if (g <= 0.005 || !this.ctx) return;

    const now = this.ctx.currentTime;
    const jitter = 0.96 + Math.random() * 0.08;
    const hardRatio = Math.max(0, Math.min(1, (impactSpeed - 4) / 10));

    // 1. Topsheet & sponge impact transient
    if (this.crispNoiseBuffer) {
      const click = this.ctx.createBufferSource();
      click.buffer = this.crispNoiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const clickFreq =
        rubberStyle === 'pips'
          ? 3200
          : rubberStyle === 'oiled_blue'
            ? 2850
            : rubberStyle === 'mute'
              ? 1250
              : 2550;
      bp.frequency.setValueAtTime(clickFreq * jitter, now);
      bp.Q.setValueAtTime(rubberStyle === 'pips' ? 2.6 : 1.7, now);
      const nGain = this.ctx.createGain();
      const dur = rubberStyle === 'mute' ? 0.018 : rubberStyle === 'pips' ? 0.012 : 0.015;
      nGain.gain.setValueAtTime(g * (rubberStyle === 'mute' ? 0.18 : 0.34), now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      click.connect(bp);
      bp.connect(nGain);
      nGain.connect(this.ctx.destination);
      click.start(now);
      click.stop(now + dur + 0.004);
    }

    // 2. Laminated blade core resonance (wood warmth vs ALC/ZLC carbon crack)
    const coreBase =
      timbre === 'wood' ? 490 : timbre === 'zlc' ? 645 : timbre === 'def' ? 445 : 575;
    const coreDecay = timbre === 'def' ? 0.036 : timbre === 'wood' ? 0.033 : 0.027;
    const coreOsc = this.ctx.createOscillator();
    const coreGain = this.ctx.createGain();
    coreOsc.type = 'triangle';
    coreOsc.frequency.setValueAtTime(coreBase * jitter, now);
    coreOsc.frequency.exponentialRampToValueAtTime(coreBase * 0.72 * jitter, now + coreDecay);
    coreGain.gain.setValueAtTime(g * (rubberStyle === 'mute' ? 0.24 : 0.38), now);
    coreGain.gain.exponentialRampToValueAtTime(0.001, now + coreDecay + 0.004);
    coreOsc.connect(coreGain);
    coreGain.connect(this.ctx.destination);
    coreOsc.start(now);
    coreOsc.stop(now + coreDecay + 0.008);

    // Carbon/oiled-sponge crisp metallic "crack" harmonic when hitting hard
    if (rubberStyle !== 'mute' && (hardRatio > 0.2 || rubberStyle === 'oiled_blue' || rubberStyle === 'pips')) {
      const crack = this.ctx.createOscillator();
      const crackGain = this.ctx.createGain();
      crack.type = 'sine';
      const crackFreq =
        rubberStyle === 'oiled_blue' ? 1480 * jitter : coreBase * 2.28 * jitter;
      crack.frequency.setValueAtTime(crackFreq, now);
      const crackAmp =
        (rubberStyle === 'oiled_blue' ? 0.22 : rubberStyle === 'pips' ? 0.16 : 0.11 + hardRatio * 0.12) * g;
      crackGain.gain.setValueAtTime(crackAmp, now);
      crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.021);
      crack.connect(crackGain);
      crackGain.connect(this.ctx.destination);
      crack.start(now);
      crack.stop(now + 0.025);
    }

    // Sub-wood meaty punch (~165 Hz)
    const punch = this.ctx.createOscillator();
    const punchGain = this.ctx.createGain();
    punch.type = 'sine';
    punch.frequency.setValueAtTime(168 * jitter, now);
    punch.frequency.exponentialRampToValueAtTime(105, now + 0.022);
    punchGain.gain.setValueAtTime(g * (0.18 + hardRatio * 0.16), now);
    punchGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
    punch.connect(punchGain);
    punchGain.connect(this.ctx.destination);
    punch.start(now);
    punch.stop(now + 0.028);

    // 3. Tight rubber brush "zip" when actively brushing topspin / backspin
    if (this.noiseBuffer && rubberStyle !== 'mute' && tangentialSpeed > 1.8) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(3700 * jitter + Math.min(900, tangentialSpeed * 90), now);
      filter.Q.setValueAtTime(2.0, now);

      const nGain = this.ctx.createGain();
      const brushAmp = Math.min(0.24, tangentialSpeed * 0.025) * g;
      nGain.gain.setValueAtTime(brushAmp, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.ctx.destination);
      noise.start(now);
      noise.stop(now + 0.032);
    }
  }

  playFeverSmash(): void {
    const g = this.gainScale(0.75);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;

    // Sub-bass thunder punch
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(155, now);
    sub.frequency.exponentialRampToValueAtTime(42, now + 0.28);
    subGain.gain.setValueAtTime(g * 0.65, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.30);
    sub.connect(subGain);
    subGain.connect(this.ctx.destination);
    sub.start(now);
    sub.stop(now + 0.32);

    // Bright power chord shimmer
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sawtooth';
      const filter = this.ctx!.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(3200, now);
      filter.frequency.exponentialRampToValueAtTime(750, now + 0.32);

      const t0 = now + i * 0.018;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.12, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.34);
    });
  }

  playCrowdCheer(bigWin = false): void {
    if (!this.crowdEnabled) return;
    const g = this.gainScale(bigWin ? 0.55 : 0.32);
    if (g <= 0.005 || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const dur = bigWin ? 1.25 : 0.65;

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
    gain.connect(this.ctx.destination);
    src.start(now);
    src.stop(now + dur + 0.05);
  }

  playAchievementUnlock(): void {
    const g = this.gainScale(0.5);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    [587.33, 739.99, 880, 1174.66].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      const t0 = now + i * 0.06;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.22, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.34);
    });
  }

  playNetHit(isCord: boolean): void {
    const g = this.gainScale(isCord ? 0.45 : 0.32);
    if (g <= 0.005 || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(isCord ? 1200 : 520, now);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(g * 0.25, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    noise.start(now);
    noise.stop(now + 0.1);
  }

  playTargetHit(bullseye: boolean, combo: number): void {
    const g = this.gainScale(0.5);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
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
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  playPointEvent(won: boolean): void {
    const g = this.gainScale(0.4);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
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
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  playPerfectTiming(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Crisp high carbon sweet-spot shimmer layered softly over real paddle hit
    [1318.5, 1975.5].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'sine';
      const t0 = now + i * 0.014;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * (i === 0 ? 0.16 : 0.09), t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.10);
    });
  }

  playGuardBreak(): void {
    const g = this.gainScale(0.68);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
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
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  playChanceBall(): void {
    const g = this.gainScale(0.5);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    [659.25, 880, 1174.66, 1567.98].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      const t0 = now + i * 0.04;
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(g * 0.2, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(t0);
      osc.stop(t0 + 0.24);
    });
  }

  playBulletTime(enter: boolean): void {
    const g = this.gainScale(0.45);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(enter ? 620 : 180, now);
    osc.frequency.exponentialRampToValueAtTime(enter ? 140 : 540, now + 0.28);
    gain.gain.setValueAtTime(g * 0.3, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  playTrickShot(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    // Quick wrist-flick topsheet brush whip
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
    gain.connect(this.ctx.destination);
    noise.start(now);
    noise.stop(now + 0.085);
  }

  /**
   * Two-stage crisp acoustic "rubber grab -> 6ms sponge compression -> carbon crack"
   * for spin counter / power counter shots (replaces the old harsh sawtooth arpeggio).
   */
  playSpinCounter(impactSpeed = 9.5, tangentialSpeed = 5.5): void {
    const g = this.gainScale(Math.min(0.85, 0.42 + impactSpeed * 0.032));
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const jitter = 0.97 + Math.random() * 0.06;

    // Stage 1: Tight rubber bite transient (10ms)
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
      bGain.connect(this.ctx.destination);
      bite.start(now);
      bite.stop(now + 0.014);
    }

    // Stage 2 (6ms later): Solid carbon-core whip crack
    const tHit = now + 0.006;

    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(175 * jitter, tHit);
    thump.frequency.exponentialRampToValueAtTime(98, tHit + 0.028);
    thumpGain.gain.setValueAtTime(g * 0.34, tHit);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.03);
    thump.connect(thumpGain);
    thumpGain.connect(this.ctx.destination);
    thump.start(tHit);
    thump.stop(tHit + 0.034);

    const core = this.ctx.createOscillator();
    const coreGain = this.ctx.createGain();
    core.type = 'triangle';
    core.frequency.setValueAtTime(625 * jitter, tHit);
    core.frequency.exponentialRampToValueAtTime(420 * jitter, tHit + 0.03);
    coreGain.gain.setValueAtTime(g * 0.32, tHit);
    coreGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.032);
    core.connect(coreGain);
    coreGain.connect(this.ctx.destination);
    core.start(tHit);
    core.stop(tHit + 0.036);

    const alc = this.ctx.createOscillator();
    const alcGain = this.ctx.createGain();
    alc.type = 'sine';
    alc.frequency.setValueAtTime(1440 * jitter, tHit);
    alcGain.gain.setValueAtTime(g * 0.22, tHit);
    alcGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.024);
    alc.connect(alcGain);
    alcGain.connect(this.ctx.destination);
    alc.start(tHit);
    alc.stop(tHit + 0.028);

    if (this.crispNoiseBuffer) {
      const whip = this.ctx.createBufferSource();
      whip.buffer = this.crispNoiseBuffer;
      const wbp = this.ctx.createBiquadFilter();
      wbp.type = 'bandpass';
      wbp.frequency.setValueAtTime(2450 * jitter, tHit);
      wbp.Q.setValueAtTime(1.5, tHit);
      const wGain = this.ctx.createGain();
      wGain.gain.setValueAtTime(g * 0.32, tHit);
      wGain.gain.exponentialRampToValueAtTime(0.001, tHit + 0.017);
      whip.connect(wbp);
      wbp.connect(wGain);
      wGain.connect(this.ctx.destination);
      whip.start(tHit);
      whip.stop(tHit + 0.02);
    }
  }

  playTwiddle(): void {
    const g = this.gainScale(0.32);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(610, now + 0.032);
    gain.gain.setValueAtTime(g * 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.046);
  }

  playEdgeClip(): void {
    const g = this.gainScale(0.45);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(2860, now);
    gain.gain.setValueAtTime(g * 0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.038);
  }

  playShieldSave(): void {
    const g = this.gainScale(0.6);
    if (g <= 0.005 || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(780, now + 0.22);
    gain.gain.setValueAtTime(g * 0.35, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.3);
  }
}
