import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaddleController } from '../input/PaddleController';
import { MatchMode } from '../game/MatchMode';
import { TOURNAMENT_STAGES } from '../progression/catalog';
import {
  numberToClipIds,
  REFEREE_AUDIO_CLIP_IDS,
  RefereeVoice,
  scoreNumberToWords,
} from '../audio/RefereeVoice';
import { SoundEngine } from '../audio/SoundEngine';
import type { BladeTimbre, RubberAcousticStyle } from '../types';

class MockUtterance {
  text: string;
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

describe('v1.2.1 Improvements: High-Toss Hold, 10-Stage Tour, TTS Reliability, Acoustic Hits', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('Mouse high-toss hold in PaddleController', () => {
    it('does not toss on pointer down in serveHoldMode; quick release = normal toss', () => {
      const ctrl = new PaddleController();
      ctrl.setServeHoldMode(true);

      ctrl.feedSyntheticMouse(0, 0, true);
      const downRes = ctrl.update(0.016, 0.016, 'mouse', 'right', 1.0, null);
      expect(downRes.tossTriggered).toBe(false);
      expect(downRes.highToss).toBe(false);

      // Hold ~0.10s then release -> normal toss
      ctrl.update(0.10, 0.084, 'mouse', 'right', 1.0, null);
      expect(ctrl.getServeHoldProgress()).toBeGreaterThan(0);
      ctrl.feedSyntheticMouse(0, 0, false);
      const upRes = ctrl.update(0.116, 0.016, 'mouse', 'right', 1.0, null);
      expect(upRes.tossTriggered).toBe(true);
      expect(upRes.highToss).toBe(false);
      expect(ctrl.getServeHoldProgress()).toBe(0);
    });

    it('fires high toss when held >= 0.24s and released before 0.55s', () => {
      const ctrl = new PaddleController();
      ctrl.setServeHoldMode(true);
      const match = new MatchMode();

      ctrl.feedSyntheticMouse(0, 0, true);
      expect(ctrl.update(0.016, 0.016, 'mouse', 'right', 1.0, null).tossTriggered).toBe(false);

      // Hold to 0.30s total
      for (let i = 0; i < 18; i++) {
        const res = ctrl.update(0.032 + i * 0.016, 0.016, 'mouse', 'right', 1.0, null);
        expect(res.tossTriggered).toBe(false);
      }
      const midSnap = match.getSnapshot('mouse', ctrl.getServeHoldProgress());
      expect(midSnap.servePrompt).toContain('高抛');

      ctrl.feedSyntheticMouse(0, 0, false);
      const relRes = ctrl.update(0.4, 0.016, 'mouse', 'right', 1.0, null);
      expect(relRes.tossTriggered).toBe(true);
      expect(relRes.highToss).toBe(true);
    });

    it('auto-triggers high toss at >= 0.55s hold and does not double-fire on release', () => {
      const ctrl = new PaddleController();
      ctrl.setServeHoldMode(true);

      ctrl.feedSyntheticMouse(0, 0, true);
      let fired = false;
      let firedHigh = false;
      for (let i = 0; i < 40; i++) {
        const res = ctrl.update(i * 0.016, 0.016, 'mouse', 'right', 1.0, null);
        if (res.tossTriggered) {
          fired = true;
          firedHigh = res.highToss;
          break;
        }
      }
      expect(fired).toBe(true);
      expect(firedHigh).toBe(true);

      // Release after auto-trigger must NOT fire a second trigger
      ctrl.feedSyntheticMouse(0, 0, false);
      const afterRel = ctrl.update(0.8, 0.016, 'mouse', 'right', 1.0, null);
      expect(afterRel.tossTriggered).toBe(false);
    });

    it('keeps immediate trigger behavior when serveHoldMode is false (SERVE_TOSS strike)', () => {
      const ctrl = new PaddleController();
      ctrl.setServeHoldMode(false);
      ctrl.feedSyntheticMouse(0, 0, true);
      const res = ctrl.update(0.016, 0.016, 'mouse', 'right', 1.0, null);
      expect(res.tossTriggered).toBe(true);
      expect(res.highToss).toBe(false);
    });
  });

  describe('11-stage nickname World Tour catalog', () => {
    it('defines 11 sequential stages with unique IDs, nickname aliases, ASCII voice names, and ascending rewards', () => {
      expect(TOURNAMENT_STAGES).toHaveLength(11);
      const ids = new Set<string>();
      const names = new Set<string>();
      const validDiffs = new Set(['rookie', 'club', 'pro', 'legend']);
      const validStyles = new Set(['balanced', 'chopper', 'sidespin', 'fast_drive', 'loop_king']);
      const validThemes = new Set(['olympic', 'emerald', 'cyber', 'grandslam']);

      TOURNAMENT_STAGES.forEach((s, idx) => {
        expect(s.stage).toBe(idx + 1);
        expect(ids.has(s.id)).toBe(false);
        expect(names.has(s.rivalName)).toBe(false);
        ids.add(s.id);
        names.add(s.rivalName);

        expect(s.rivalVoiceName).toBeTruthy();
        expect(/^[\x20-\x7E]+$/.test(s.rivalVoiceName!)).toBe(true);
        expect(validDiffs.has(s.difficulty)).toBe(true);
        expect(validStyles.has(s.spinStyle)).toBe(true);
        expect(validThemes.has(s.tableTheme)).toBe(true);

        if (idx > 0) {
          expect(s.rewardCoins).toBeGreaterThan(TOURNAMENT_STAGES[idx - 1].rewardCoins);
          expect(s.rewardXp).toBeGreaterThan(TOURNAMENT_STAGES[idx - 1].rewardXp);
        }
      });
    });
  });

  describe('RefereeVoice reliability', () => {
    function setupMockSpeech(opts?: {
      voices?: Array<{ lang: string; localService: boolean; name: string }>;
      speaking?: boolean;
      pending?: boolean;
      paused?: boolean;
    }) {
      const spoken: MockUtterance[] = [];
      let voicesList = (opts?.voices ?? []) as unknown as SpeechSynthesisVoice[];
      const listeners = new Map<string, Array<() => void>>();

      const synth = {
        speaking: opts?.speaking ?? false,
        pending: opts?.pending ?? false,
        paused: opts?.paused ?? false,
        getVoices: vi.fn(() => voicesList),
        speak: vi.fn((utt: MockUtterance) => {
          spoken.push(utt);
        }),
        cancel: vi.fn(() => {
          synth.speaking = false;
          synth.pending = false;
        }),
        resume: vi.fn(() => {
          synth.paused = false;
        }),
        addEventListener: vi.fn((type: string, cb: () => void) => {
          const arr = listeners.get(type) ?? [];
          arr.push(cb);
          listeners.set(type, arr);
        }),
      };

      vi.stubGlobal('window', { speechSynthesis: synth });
      vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);

      return {
        synth,
        spoken,
        setVoices(next: Array<{ lang: string; localService: boolean; name: string }>) {
          voicesList = next as unknown as SpeechSynthesisVoice[];
          for (const cb of listeners.get('voiceschanged') ?? []) cb();
        },
      };
    }

    it('prefers local OS English voices over remote cloud voices', () => {
      const mock = setupMockSpeech({
        voices: [
          { lang: 'en-GB', localService: false, name: 'Google UK Remote' },
          { lang: 'en-US', localService: true, name: 'Microsoft David Local' },
        ],
      });
      const voice = new RefereeVoice();
      voice.announceScore(3, 2, false, false);
      expect(mock.synth.cancel).not.toHaveBeenCalled();
      expect(mock.spoken).toHaveLength(1);
      expect(mock.spoken[0].voice?.name).toBe('Microsoft David Local');
      expect(mock.spoken[0].text).toBe('Three, Two');
    });

    it('falls back to en-US when voices are initially empty, then picks up async voiceschanged', () => {
      const mock = setupMockSpeech({ voices: [] });
      const voice = new RefereeVoice();
      voice.announceLet();
      expect(mock.spoken).toHaveLength(1);
      expect(mock.spoken[0].voice).toBeNull();
      expect(mock.spoken[0].lang).toBe('en-US');
      expect(mock.spoken[0].text).toBe('Let');

      mock.setVoices([{ lang: 'en-GB', localService: true, name: 'Hazel Local' }]);
      voice.announceScore(0, 0, false, false);
      expect(mock.spoken).toHaveLength(2);
      expect(mock.spoken[1].voice?.name).toBe('Hazel Local');
      expect(mock.spoken[1].text).toBe('Love, Love');
    });

    it('cancels and defers speak by 45ms when interrupting active speech, and resumes if paused', () => {
      vi.useFakeTimers();
      const mock = setupMockSpeech({
        voices: [{ lang: 'en-US', localService: true, name: 'Local US' }],
        speaking: true,
        paused: true,
      });
      const voice = new RefereeVoice();
      voice.announceScore(10, 9, false, true, 'match');
      expect(mock.synth.cancel).toHaveBeenCalledTimes(1);
      expect(mock.spoken).toHaveLength(0);

      vi.advanceTimersByTime(45);
      expect(mock.synth.resume).toHaveBeenCalled();
      expect(mock.spoken).toHaveLength(1);
      expect(mock.spoken[0].text).toBe('Ten, Nine. Match point.');
    });

    it('sanitizes non-ASCII rival names to opponent while preserving English names', () => {
      const mock = setupMockSpeech({
        voices: [{ lang: 'en-US', localService: true, name: 'Local US' }],
      });
      const voice = new RefereeVoice();
      voice.announceGame('Captain Dragon', true);
      voice.announceGame('龙队', false);
      expect(mock.spoken[0].text).toBe('Game and match, Captain Dragon!');
      expect(mock.spoken[1].text).toBe('Game, opponent!');
    });

    it('cancels pending deferred speech when muted', () => {
      vi.useFakeTimers();
      const mock = setupMockSpeech({
        voices: [{ lang: 'en-US', localService: true, name: 'Local US' }],
        speaking: true,
      });
      const voice = new RefereeVoice();
      voice.announceScore(5, 4, false, false);
      voice.setMuted(true);
      vi.advanceTimersByTime(100);
      expect(mock.spoken).toHaveLength(0);
    });

    it('refuses to speak through non-English OS voices (e.g. zh-CN Huihui)', () => {
      const mock = setupMockSpeech({
        voices: [
          { lang: 'zh-CN', localService: true, name: 'Microsoft Huihui' },
          { lang: 'zh-CN', localService: true, name: 'Microsoft Kangkang' },
        ],
      });
      const voice = new RefereeVoice();
      voice.announceScore(3, 2, false, false);
      voice.announceGame('Player', true);
      voice.announceLet();
      expect(mock.synth.speak).not.toHaveBeenCalled();
      expect(mock.spoken).toHaveLength(0);
    });

    it('converts score numbers cleanly to English words and compound clip IDs', () => {
      expect(scoreNumberToWords(0)).toBe('Love');
      expect(scoreNumberToWords(1)).toBe('One');
      expect(scoreNumberToWords(19)).toBe('Nineteen');
      expect(scoreNumberToWords(20)).toBe('Twenty');
      expect(scoreNumberToWords(21)).toBe('Twenty-one');
      expect(scoreNumberToWords(59)).toBe('Fifty-nine');

      expect(numberToClipIds(0)).toEqual(['0']);
      expect(numberToClipIds(1)).toEqual(['1']);
      expect(numberToClipIds(19)).toEqual(['19']);
      expect(numberToClipIds(20)).toEqual(['20']);
      expect(numberToClipIds(21)).toEqual(['20', '1']);
      expect(numberToClipIds(59)).toEqual(['50', '9']);
      expect(numberToClipIds(60)).toBeNull();
      expect(numberToClipIds(-1)).toBeNull();
    });

    it('ships all 45 bundled English umpire MP3 clips (> 800 bytes each)', () => {
      expect(REFEREE_AUDIO_CLIP_IDS).toHaveLength(45);
      const dir = join(process.cwd(), 'public', 'audio', 'referee');
      for (const id of REFEREE_AUDIO_CLIP_IDS) {
        const filePath = join(dir, `${id}.mp3`);
        expect(existsSync(filePath), `Missing clip: ${filePath}`).toBe(true);
        expect(statSync(filePath).size, `Clip too small: ${filePath}`).toBeGreaterThan(800);
      }
    });

    it('plays bundled English MP3 clips sequentially via Web Audio without invoking speechSynthesis', async () => {
      const fetchedUrls: string[] = [];
      const startedAt: number[] = [];
      const playedClipIds: string[] = [];
      const stoppedSources: number[] = [];
      let sourceSeq = 0;

      const gainParam = { value: 1 };
      const synthSpeak = vi.fn();

      class MockClipAudioContext {
        state = 'running';
        currentTime = 1.0;
        destination = { connect: vi.fn(), disconnect: vi.fn() };
        resume = vi.fn(() => Promise.resolve());
        createGain = vi.fn(() => ({
          gain: gainParam,
          connect: vi.fn(),
          disconnect: vi.fn(),
        }));
        decodeAudioData = vi.fn(async (buf: ArrayBuffer) => {
          const clipId = new TextDecoder().decode(new Uint8Array(buf));
          return { duration: 0.4, clipId };
        });
        createBufferSource = vi.fn(() => {
          const id = ++sourceSeq;
          const node = {
            buffer: null as { duration: number; clipId: string } | null,
            onended: null as (() => void) | null,
            connect: vi.fn(),
            disconnect: vi.fn(),
            start: vi.fn((when: number) => {
              startedAt.push(when);
              if (node.buffer) playedClipIds.push(node.buffer.clipId);
            }),
            stop: vi.fn(() => {
              stoppedSources.push(id);
            }),
          };
          return node;
        });
      }

      vi.stubGlobal('window', {
        AudioContext: MockClipAudioContext,
        location: { href: 'app://spinlab/index.html' },
        speechSynthesis: {
          speaking: false,
          pending: false,
          paused: false,
          getVoices: vi.fn(() => []),
          speak: synthSpeak,
          cancel: vi.fn(),
          resume: vi.fn(),
          addEventListener: vi.fn(),
        },
      });
      vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          const strUrl = String(url);
          fetchedUrls.push(strUrl);
          const match = /audio\/referee\/([^/]+)\.mp3$/.exec(strUrl);
          const encoded = new TextEncoder().encode(match ? match[1] : 'unknown');
          return {
            ok: true,
            arrayBuffer: async () => encoded.buffer,
          };
        }),
      );

      const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

      const voice = new RefereeVoice();

      voice.announceScore(3, 2, false, false);
      await flush();
      expect(fetchedUrls.slice(-2)).toEqual([
        'app://spinlab/audio/referee/3.mp3',
        'app://spinlab/audio/referee/2.mp3',
      ]);
      expect(playedClipIds.slice(-2)).toEqual(['3', '2']);
      expect(startedAt).toHaveLength(2);
      expect(startedAt[1]).toBeGreaterThan(startedAt[0]);
      expect(synthSpeak).not.toHaveBeenCalled();

      voice.announceScore(10, 9, false, true, 'match');
      await flush();
      expect(playedClipIds.slice(-3)).toEqual(['10', '9', 'match_point']);

      voice.announceScore(21, 20, false, false);
      await flush();
      // 20.mp3 is fetched once and reused from bufferCache for both "20" parts
      expect(fetchedUrls.filter((u) => u.endsWith('/20.mp3'))).toHaveLength(1);
      expect(playedClipIds.slice(-3)).toEqual(['20', '1', '20']);

      voice.announceGame('Captain Dragon', true);
      await flush();
      expect(playedClipIds.slice(-2)).toEqual(['game_and_match', 'captain_dragon']);

      voice.announceGame('龙队', false);
      await flush();
      expect(playedClipIds.slice(-2)).toEqual(['game', 'opponent']);

      const beforeMuteStopped = stoppedSources.length;
      voice.setMuted(true);
      expect(stoppedSources.length).toBeGreaterThan(beforeMuteStopped);
      expect(synthSpeak).not.toHaveBeenCalled();
    });
  });

  describe('SoundEngine acoustic bus and spatial safety', () => {
    it('is safe without AudioContext across all spatial options and updated methods', () => {
      const sound = new SoundEngine();
      sound.setVolume(0.8);
      sound.playBallToss();
      sound.playTableBounce(5.5, false, { panX: -0.4, isFarSide: true });
      sound.playTableBounce(6.0, true, { panX: 0.5, isFarSide: false });
      sound.playPaddleHit(9.2, 4.8, {
        timbre: 'alc',
        rubberStyle: 'oiled_blue',
        panX: 0.3,
        isFarSide: false,
      });
      sound.playSpinCounter(10.5, 6.2, { panX: -0.2, isFarSide: false });
      sound.playNetHit(true);
      sound.playNetHit(false);
      sound.playFeverSmash();
      expect(true).toBe(true);
    });

    it('builds master bus and plays all 4 timbres × 5 rubber styles cleanly with mock AudioContext', () => {
      const makeParam = () => ({
        value: 0,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      });
      const makeNode = () => ({
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      let createdCompressor = false;
      let createdPanner = 0;

      class MockAudioContext {
        state = 'running';
        sampleRate = 48000;
        currentTime = 0;
        destination = makeNode();
        resume = vi.fn(() => Promise.resolve());
        suspend = vi.fn(() => Promise.resolve());
        createGain = vi.fn(() => ({ ...makeNode(), gain: makeParam() }));
        createDynamicsCompressor = vi.fn(() => {
          createdCompressor = true;
          return {
            ...makeNode(),
            threshold: makeParam(),
            knee: makeParam(),
            ratio: makeParam(),
            attack: makeParam(),
            release: makeParam(),
          };
        });
        createDelay = vi.fn(() => ({ ...makeNode(), delayTime: makeParam() }));
        createStereoPanner = vi.fn(() => {
          createdPanner += 1;
          return { ...makeNode(), pan: makeParam() };
        });
        createBiquadFilter = vi.fn(() => ({
          ...makeNode(),
          type: 'bandpass',
          frequency: makeParam(),
          Q: makeParam(),
        }));
        createOscillator = vi.fn(() => ({
          ...makeNode(),
          type: 'sine',
          frequency: makeParam(),
          start: vi.fn(),
          stop: vi.fn(),
        }));
        createBuffer = vi.fn((_ch: number, len: number) => ({
          getChannelData: () => new Float32Array(len),
        }));
        createBufferSource = vi.fn(() => ({
          ...makeNode(),
          buffer: null,
          loop: false,
          start: vi.fn(),
          stop: vi.fn(),
        }));
      }

      vi.stubGlobal('window', { AudioContext: MockAudioContext });
      const sound = new SoundEngine();
      sound.unlock();
      expect(createdCompressor).toBe(true);

      const timbres: BladeTimbre[] = ['wood', 'alc', 'zlc', 'def'];
      const styles: RubberAcousticStyle[] = ['tacky', 'crisp', 'oiled_blue', 'pips', 'mute'];
      for (const timbre of timbres) {
        for (const rubberStyle of styles) {
          sound.playPaddleHit(10.0, 5.0, { timbre, rubberStyle, panX: 0.25, isFarSide: false });
        }
      }
      sound.playTableBounce(5.2, false, { panX: -0.35, isFarSide: true });
      sound.playTableBounce(5.8, true, { panX: 0.65, isFarSide: false });
      sound.playBallToss();
      sound.playNetHit(true);
      sound.playFeverSmash();
      sound.playSpinCounter(10, 6, { panX: -0.15, isFarSide: false });

      expect(createdPanner).toBeGreaterThan(20);
    });
  });
});
