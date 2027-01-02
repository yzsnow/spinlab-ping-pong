/**
 * Reliable English umpire TTS announcer using the OS SpeechSynthesis API.
 * - Subscribes to `voiceschanged` and never permanently caches a missing voice.
 * - Prefers local OS English voices over flaky cloud/remote voices.
 * - Falls back to `utt.lang = 'en-US'` if voices haven't populated yet.
 * - Avoids Chromium's cancel()+speak() silent drop bug by deferring only when interrupting.
 * - Keeps a strong reference to the active utterance to prevent premature GC.
 */
export class RefereeVoice {
  private muted = false;
  private volume = 0.85;
  private cachedVoice: SpeechSynthesisVoice | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private voicesBound = false;

  unlock(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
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

  setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, vol));
    this.volume = clamped <= 0 ? 0 : Math.min(1, 0.35 + clamped * 0.65);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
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
  }

  private clearPendingTimer(): void {
    if (this.pendingTimer !== null) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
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

  private speak(text: string): void {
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
    const voice = this.resolveEnglishVoice();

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
      this.speak('Deuce');
      return;
    }
    const call = `${numberWord(serverScore)}, ${numberWord(receiverScore)}`;
    if (isMatchPoint) {
      const label = pointLabel === 'game' ? 'Game point.' : 'Match point.';
      this.speak(`${call}. ${label}`);
      return;
    }
    this.speak(call);
  }

  announceLet(): void {
    this.speak('Let');
  }

  announceGame(winnerLabel: string, isMatch = false): void {
    const trimmed = winnerLabel.trim();
    const hasNonAscii = /[^\x20-\x7E]/.test(trimmed);
    const clean = !trimmed || trimmed === 'AI' || hasNonAscii ? 'opponent' : trimmed;
    this.speak(isMatch ? `Game and match, ${clean}!` : `Game, ${clean}!`);
  }
}

function numberWord(n: number): string {
  return n === 0 ? 'Love' : String(n);
}
