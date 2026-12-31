/**
 * Lightweight English umpire TTS announcer using the OS SpeechSynthesis API.
 * Gracefully no-ops if muted, unsupported, or no English voice is installed.
 */
export class RefereeVoice {
  private muted = false;
  private cachedVoice: SpeechSynthesisVoice | null | undefined = undefined;

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }

  private resolveEnglishVoice(): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    if (this.cachedVoice !== undefined) return this.cachedVoice;
    try {
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return null;
      const enVoice =
        voices.find((v) => v.lang.toLowerCase() === 'en-gb') ??
        voices.find((v) => v.lang.toLowerCase() === 'en-us') ??
        voices.find((v) => v.lang.toLowerCase().startsWith('en'));
      this.cachedVoice = enVoice ?? null;
      return this.cachedVoice;
    } catch {
      return null;
    }
  }

  private speak(text: string): void {
    if (this.muted || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const voice = this.resolveEnglishVoice();
    if (!voice) return;

    try {
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      utt.voice = voice;
      utt.lang = voice.lang || 'en-US';
      utt.rate = 0.96;
      utt.pitch = 1.0;
      utt.volume = 0.85;
      window.speechSynthesis.speak(utt);
    } catch {
      // Gracefully ignore TTS errors on restricted hosts
    }
  }

  announceScore(
    serverScore: number,
    receiverScore: number,
    isDeuce: boolean,
    isMatchPoint: boolean,
  ): void {
    if (isDeuce && serverScore === receiverScore) {
      this.speak('Deuce');
      return;
    }
    const call = `${numberWord(serverScore)}, ${numberWord(receiverScore)}`;
    this.speak(isMatchPoint ? `${call}. Match point.` : call);
  }

  announceLet(): void {
    this.speak('Let');
  }

  announceGame(winnerLabel: string): void {
    const clean = winnerLabel === 'AI' ? 'opponent' : winnerLabel;
    this.speak(`Game, ${clean}!`);
  }
}

function numberWord(n: number): string {
  return n === 0 ? 'Love' : String(n);
}
