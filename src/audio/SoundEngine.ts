/**
 * Pure Web Audio API procedural ping-pong & stadium atmosphere sound synthesizer.
 * Zero external audio assets; unlocks lazily on first user interaction and suspends cleanly in background.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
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
    const g = this.gainScale(Math.min(1, 0.25 + impactSpeed * 0.08));
    if (g <= 0.005 || !this.ctx) return;

    const now = this.ctx.currentTime;
    const freqs = isEdge ? [1680, 3250] : [1320, 2780];
    freqs.forEach((freq, idx) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq + (Math.random() - 0.5) * 60, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.88, now + 0.042);

      const amp = g * (idx === 0 ? 0.32 : 0.14);
      gain.gain.setValueAtTime(amp, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);

      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(now);
      osc.stop(now + 0.055);
    });
  }

  playPaddleHit(impactSpeed: number, tangentialSpeed: number): void {
    const g = this.gainScale(Math.min(1, 0.3 + impactSpeed * 0.065));
    if (g <= 0.005 || !this.ctx) return;

    const now = this.ctx.currentTime;

    // 1. Woody blade "thock"
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sine';
    const baseFreq = 420 + Math.min(240, impactSpeed * 14);
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(190, now + 0.065);
    oscGain.gain.setValueAtTime(g * 0.42, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.072);
    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.075);

    // 2. Rubber brush "zip" when hitting topspin loop / backspin chop
    if (this.noiseBuffer && tangentialSpeed > 2.2) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2400 + Math.min(1800, tangentialSpeed * 180), now);
      filter.Q.setValueAtTime(1.8, now);

      const nGain = this.ctx.createGain();
      const brushAmp = Math.min(0.28, tangentialSpeed * 0.028) * g;
      nGain.gain.setValueAtTime(brushAmp, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(this.ctx.destination);
      noise.start(now);
      noise.stop(now + 0.09);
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
}
