import type {
  AIDifficulty,
  CalloutEvent,
  ControlMode,
  GameModeId,
  GameSettings,
  HudSnapshot,
  PlacementMode,
  PracticeConfig,
  SpinPreset,
} from '../types';
import { TABLE_HALF_LENGTH, TABLE_HALF_WIDTH } from '../physics/constants';
import { TOURNAMENT_STAGES, getTournamentStage } from '../progression/catalog';
import { CAMERA_VIEW_PRESETS } from '../render/SceneManager';

export interface HudCallbacks {
  onModeChange: (mode: GameModeId) => void;
  onStartTour: () => void;
  onOpenTourSelect: () => void;
  onOpenVersusSetup: () => void;
  onOpenLanSetup?: () => void;
  onTouchDropShot?: (active: boolean) => void;
  onTouchServe?: (highToss: boolean) => void;
  onTouchServeSpinChange?: (key: import('../types').ServeSpinKey) => void;
  onStartTutorial: (lessonIdx?: number) => void;
  onSkipTutorialCamera: () => void;
  onDismissWelcome: () => void;
  onSkipReplay: () => void;
  onOpenLobby: () => void;
  onOpenArmory: () => void;
  onOpenLoadout?: () => void;
  onStartRogue?: () => void;
  onOpenProfile: () => void;
  onOpenGuide: () => void;
  onToggleControl: () => void;
  onToggleCameraView: () => void;
  onOpenSettings: () => void;
  onQuitApp?: () => void;
  onPause: () => void;
  onRestart: () => void;
  onServeClick: () => void;
  onCalibrate: () => void;
  onAiDifficultyChange: (diff: AIDifficulty) => void;
  onPracticePreset: (preset: SpinPreset) => void;
  onPracticeConfigChange: (patch: Partial<PracticeConfig>) => void;
  onPracticeFireNow: () => void;
  onTriggerSkill?: (skill: 'trick' | 'bullet' | 'ultimate') => void;
  onTwiddle?: () => void;
}

type LobbyCategory = 'compete' | 'challenge';

interface LobbyModeMeta {
  key: string;
  cat: LobbyCategory;
  indexText: string;
  title: string;
  badge: string;
  badgeTone: 'tag-gold' | 'tag-accent' | 'tag-ok' | 'tag-info' | '';
  desc: string;
  primaryLabel: string;
  secondaryLabel?: string;
  art: string;
}

const LOBBY_MODES: ReadonlyArray<LobbyModeMeta> = [
  {
    key: 'tour',
    cat: 'compete',
    indexText: '01 / TOUR',
    title: '世界巡回赛',
    badge: `1/${TOURNAMENT_STAGES.length} 站`,
    badgeTone: 'tag-gold',
    desc: '十一位名将风格递进挑战，赢取积分与黑金赛场。',
    primaryLabel: '进入赛场',
    secondaryLabel: '选关',
    art: './art/mode-tour.jpg',
  },
  {
    key: 'match',
    cat: 'compete',
    indexText: '02 / MATCH',
    title: '11 分快战',
    badge: 'BO1 / BO3 / BO5',
    badgeTone: '',
    desc: '四档难度随时开打，支持抛球发球与划动加转。',
    primaryLabel: '开始对战',
    art: './art/mode-match.jpg',
  },
  {
    key: 'versus',
    cat: 'compete',
    indexText: '03 / VERSUS',
    title: '本地双人',
    badge: '左右分屏',
    badgeTone: 'tag-info',
    desc: '鼠标与体感同台分屏对决，支持 5/11 分制。',
    primaryLabel: '开战设置',
    art: './art/mode-versus.jpg',
  },
  {
    key: 'lan',
    cat: 'compete',
    indexText: '04 / LAN PVP',
    title: '局域网联机',
    badge: '手机 / PC 浏览器',
    badgeTone: 'tag-ok',
    desc: '主机创建房间后生成网址与二维码，对手用手机或电脑浏览器直连对战。',
    primaryLabel: '创建 / 加入房间',
    art: './art/mode-versus.jpg',
  },
  {
    key: 'roguelike',
    cat: 'challenge',
    indexText: '01 / ROGUE',
    title: '狂想闯关',
    badge: '最高 0 关',
    badgeTone: 'tag-accent',
    desc: '每关三选一叠加词条，通关五关后可冲刺无尽。',
    primaryLabel: '开始闯关',
    art: './art/mode-tour.jpg',
  },
  {
    key: 'arcade',
    cat: 'challenge',
    indexText: '02 / ARCADE',
    title: '街机靶心',
    badge: '最高 0',
    badgeTone: 'tag-gold',
    desc: '60 秒限时击碎移动靶与暴击门，冲击五倍连击。',
    primaryLabel: '开始挑战',
    art: './art/mode-arcade.jpg',
  },
  {
    key: 'practice',
    cat: 'challenge',
    indexText: '03 / LAB',
    title: '发球机训练',
    badge: '旋转实验',
    badgeTone: '',
    desc: '自定义球速、旋转与落点分布，实时监测落点。',
    primaryLabel: '进入训练',
    art: './art/mode-practice.jpg',
  },
  {
    key: 'tutorial',
    cat: 'challenge',
    indexText: '04 / ACADEMY',
    title: '互动教学',
    badge: '0/5 课',
    badgeTone: 'tag-ok',
    desc: '五节短课掌握发球、旋转与体感，全通奖励 200 CR。',
    primaryLabel: '开始学习',
    art: './art/mode-tutorial.jpg',
  },
];

const MODE_LABELS: Record<GameModeId, string> = {
  tour: '世界巡回赛',
  match: '11 分快战',
  versus: '本地双人',
  lan: '局域网联机',
  roguelike: '狂想闯关',
  arcade: '街机靶心',
  practice: '发球机训练',
  tutorial: '互动教学',
};

const SPIN_LABELS: Record<string, string> = {
  flat: '平击',
  topspin: '上旋',
  backspin: '下旋',
  sidespin: '侧旋',
};

const CONTROL_BADGES: Record<ControlMode, { chip: string; full: string; tip: string }> = {
  camera: {
    chip: '体感',
    full: '指尖体感',
    tip: '上挑抛球 · 绿环挥拍发球 · R 倒板 · V 切视角 · P 暂停',
  },
  mouse: {
    chip: '鼠标',
    full: '鼠标',
    tip: '左键重炮 · 右键/S 搓短 · Q/E 战术 · Space 必杀 · R 倒板',
  },
};

export class HudManager {
  private callbacks: HudCallbacks;
  private lobbyOverlay = document.getElementById('lobby-overlay')!;

  // Two-level lobby controls
  private lobbyCatTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-lobby-cat]'));
  private lobbyModeRows = Array.from(document.querySelectorAll<HTMLButtonElement>('.lobby-mode-row'));
  private activeLobbyCat: LobbyCategory = 'compete';
  private activeModeKey = 'tour';

  private spotlightArt = document.getElementById('spotlight-art')!;
  private spotlightIndex = document.getElementById('spotlight-index')!;
  private spotlightTitle = document.getElementById('spotlight-title')!;
  private spotlightBadge = document.getElementById('spotlight-badge')!;
  private spotlightDesc = document.getElementById('spotlight-desc')!;
  private btnSpotlightStart = document.getElementById('btn-spotlight-start') as HTMLButtonElement;
  private btnSpotlightSecondary = document.getElementById('btn-spotlight-secondary') as HTMLButtonElement;

  // Dynamic lobby badges cache
  private dynamicMeta: Record<string, { badge: string; desc?: string }> = {};

  private lobbyLevel = document.getElementById('lobby-level')!;
  private lobbyXpFill = document.getElementById('lobby-xp-fill')!;
  private lobbyCoins = document.getElementById('lobby-coins')!;
  private lobbyTourProgress = document.getElementById('lobby-tour-progress')!;
  private lobbyArcadeBest = document.getElementById('lobby-arcade-best')!;
  private lobbyRogueBest = document.getElementById('lobby-rogue-best');
  private lobbyTutorialProgress = document.getElementById('lobby-tutorial-progress')!;
  private welcomeToast = document.getElementById('lobby-welcome-toast')!;
  private btnLobbyControl = document.getElementById('btn-lobby-control') as HTMLButtonElement;

  // In-game HUD & grouped mode menu
  private ingameHud = document.getElementById('ingame-hud')!;
  private btnModeMenu = document.getElementById('btn-mode-menu') as HTMLButtonElement;
  private modeMenuLabel = document.getElementById('mode-menu-label')!;
  private hudModeDropdown = document.getElementById('hud-mode-dropdown')!;
  private modeMenuOpen = false;

  private splitDivider = document.getElementById('split-divider')!;
  private splitBadgeLeft = document.getElementById('split-badge-left')!;
  private splitBadgeRight = document.getElementById('split-badge-right')!;
  private versusFeverP1 = document.getElementById('versus-fever-p1')!;
  private versusFeverP2 = document.getElementById('versus-fever-p2')!;
  private vP1Pct = document.getElementById('v-p1-pct')!;
  private vP1Fill = document.getElementById('v-p1-fill')!;
  private vP2Pct = document.getElementById('v-p2-pct')!;
  private vP2Fill = document.getElementById('v-p2-fill')!;

  private tutorialBanner = document.getElementById('tutorial-banner')!;
  private tutTitle = document.getElementById('tut-title')!;
  private tutHint = document.getElementById('tut-hint')!;
  private tutPills = document.getElementById('tut-lesson-pills')!;
  private tutProgFill = document.getElementById('tut-prog-fill')!;
  private tutProgText = document.getElementById('tut-prog-text')!;
  private btnTutSkipCam = document.getElementById('btn-tut-skip-cam') as HTMLButtonElement;
  private btnTutNext = document.getElementById('btn-tut-next') as HTMLButtonElement;
  private currentTutLesson = 0;

  private replayBanner = document.getElementById('replay-banner') as HTMLButtonElement;

  private calloutBox = document.getElementById('callout-box')!;
  private calloutMain = document.getElementById('callout-main')!;
  private calloutSub = document.getElementById('callout-sub')!;
  private calloutTimeout: number | null = null;

  private modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-btn'));
  private btnToggleControl = document.getElementById('btn-toggle-control') as HTMLButtonElement;
  private btnToggleView = document.getElementById('btn-toggle-view') as HTMLButtonElement;
  private boardMatch = document.getElementById('board-match')!;
  private boardArcade = document.getElementById('board-arcade')!;
  private boardPractice = document.getElementById('board-practice')!;

  private scorePlayer = document.getElementById('score-player')!;
  private scoreAi = document.getElementById('score-ai')!;
  private gamesPlayer = document.getElementById('games-player')!;
  private gamesAi = document.getElementById('games-ai')!;
  private gamesHistoryChip = document.getElementById('games-history-chip')!;
  private labelOpponent = document.getElementById('label-opponent')!;
  private matchTag = document.getElementById('match-tag')!;
  private tourStageChip = document.getElementById('tour-stage-chip')!;
  private lanRttChip = document.getElementById('lan-rtt-chip');
  private mobileTouchControls = document.getElementById('mobile-touch-controls');
  private btnTouchServeSpin = document.getElementById('btn-touch-serve-spin') as HTMLButtonElement | null;
  private btnTouchServe = document.getElementById('btn-touch-serve') as HTMLButtonElement | null;
  private btnTouchDrop = document.getElementById('btn-touch-drop') as HTMLButtonElement | null;
  private touchServeSpinIdx = 0;
  private dotPlayerServe = document.getElementById('dot-player-serve')!;
  private dotAiServe = document.getElementById('dot-ai-serve')!;
  private quickAiDiff = document.getElementById('quick-ai-diff') as HTMLSelectElement;

  private arcadeTimer = document.getElementById('arcade-timer')!;
  private arcadeScore = document.getElementById('arcade-score')!;
  private arcadeCombo = document.getElementById('arcade-combo')!;
  private arcadeHigh = document.getElementById('arcade-high')!;

  private practiceStreak = document.getElementById('practice-streak')!;
  private practiceAcc = document.getElementById('practice-acc')!;
  private practiceAvg = document.getElementById('practice-avg')!;
  private practiceDrawer = document.getElementById('practice-drawer')!;
  private btnPracticePause = document.getElementById('btn-practice-pause') as HTMLButtonElement;
  private presetBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.preset-btn'));
  private rangePSpeed = document.getElementById('range-p-speed') as HTMLInputElement;
  private lblPSpeed = document.getElementById('lbl-p-speed')!;
  private rangePSpin = document.getElementById('range-p-spin') as HTMLInputElement;
  private lblPSpin = document.getElementById('lbl-p-spin')!;
  private rangePInterval = document.getElementById('range-p-interval') as HTMLInputElement;
  private lblPInterval = document.getElementById('lbl-p-interval')!;
  private selectPPlacement = document.getElementById('select-p-placement') as HTMLSelectElement;

  private hudBottomLeft = document.querySelector('.hud-bottom-left') as HTMLElement;
  private teleSpeed = document.getElementById('tele-speed')!;
  private teleSpin = document.getElementById('tele-spin')!;
  private teleSpinPill = document.getElementById('tele-spin-pill')!;
  private feverLabel = document.getElementById('fever-label')!;
  private feverPct = document.getElementById('fever-pct')!;
  private feverFill = document.getElementById('fever-fill')!;
  private aiPostureWrap = document.getElementById('ai-posture-wrap')!;
  private aiWeaknessChip = document.getElementById('ai-weakness-chip')!;
  private aiPostureVal = document.getElementById('ai-posture-val')!;
  private aiPostureFill = document.getElementById('ai-posture-fill')!;
  private bulletTimeOverlay = document.getElementById('bullet-time-overlay')!;
  private paddleArchetypeChip = document.getElementById('paddle-archetype-chip')!;
  private btnHudTwiddle = document.getElementById('btn-hud-twiddle') as HTMLButtonElement | null;
  private hudFhRubber = document.getElementById('hud-fh-rubber');
  private hudBhRubber = document.getElementById('hud-bh-rubber');
  private skillBar = document.getElementById('skill-bar')!;
  private btnSkillTrick = document.getElementById('btn-skill-trick') as HTMLButtonElement;
  private btnSkillBullet = document.getElementById('btn-skill-bullet') as HTMLButtonElement;
  private btnSkillUlt = document.getElementById('btn-skill-ult') as HTMLButtonElement;
  private skillQName = document.getElementById('skill-q-name')!;
  private skillQCost = document.getElementById('skill-q-cost')!;
  private skillEName = document.getElementById('skill-e-name')!;
  private skillECost = document.getElementById('skill-e-cost')!;
  private skillUltName = document.getElementById('skill-ult-name')!;
  private rogueHudStrip = document.getElementById('rogue-hud-strip')!;
  private rogueStageLabel = document.getElementById('rogue-stage-label')!;
  private rogueHearts = document.getElementById('rogue-hearts')!;
  private rogueBuffsLabel = document.getElementById('rogue-buffs-label')!;
  private roguePerksRow = document.getElementById('rogue-perks-row')!;
  private miniRadar = document.getElementById('mini-radar')!;
  private radarDots = document.getElementById('radar-dots')!;

  private servePromptWrap = document.getElementById('serve-prompt-wrap')!;
  private btnServePrompt = document.getElementById('btn-serve-prompt') as HTMLButtonElement;
  private controlTip = document.getElementById('control-tip')!;

  private calOverlay = document.getElementById('calibration-overlay')!;
  private calNum = document.getElementById('cal-num')!;

  private webcamPip = document.getElementById('webcam-pip')!;
  private pipBody = document.getElementById('pip-body')!;
  private pipAltOverlay = document.getElementById('pip-alt-overlay')!;
  private pipAltTitle = document.getElementById('pip-alt-title')!;
  private btnQuickCal = document.getElementById('btn-quick-cal') as HTMLButtonElement;
  private trackingDot = document.getElementById('tracking-dot')!;
  private trackingLabel = document.getElementById('tracking-label')!;
  private pipCollapsed = false;
  private pipCameraActive = false;
  private currentControlMode: ControlMode = 'mouse';

  public readonly pipCanvas = document.getElementById('pip-canvas') as HTMLCanvasElement;

  constructor(callbacks: HudCallbacks) {
    this.callbacks = callbacks;

    // Level-1 Lobby category tabs
    this.lobbyCatTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const cat = (tab.dataset.lobbyCat as LobbyCategory) ?? 'compete';
        this.setLobbyCategory(cat);
      });
    });

    // Level-2 Lobby mode rows
    this.lobbyModeRows.forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.dataset.modeKey ?? 'tour';
        if (this.activeModeKey === key) {
          this.launchMode(key);
        } else {
          this.setActiveModeKey(key);
        }
      });
    });

    // Spotlight actions
    this.btnSpotlightStart.addEventListener('click', () => this.launchMode(this.activeModeKey));
    this.btnSpotlightSecondary.addEventListener('click', () => {
      if (this.activeModeKey === 'tour') callbacks.onOpenTourSelect();
    });

    // Lobby keyboard navigation (ignored while any dialog is open)
    window.addEventListener('keydown', (e) => {
      if (this.lobbyOverlay.classList.contains('hidden')) return;
      if (document.querySelector('dialog[open]')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
        this.setLobbyCategory(this.activeLobbyCat === 'compete' ? 'challenge' : 'compete');
      } else if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
        e.preventDefault();
        const visible = LOBBY_MODES.filter((m) => m.cat === this.activeLobbyCat);
        const curIdx = Math.max(0, visible.findIndex((m) => m.key === this.activeModeKey));
        const delta = e.code === 'ArrowDown' ? 1 : -1;
        const next = visible[(curIdx + delta + visible.length) % visible.length];
        if (next) this.setActiveModeKey(next.key);
      } else if (e.code === 'Enter' && tag !== 'BUTTON' && tag !== 'A') {
        this.launchMode(this.activeModeKey);
      }
    });

    // Lobby utility buttons
    document.getElementById('btn-welcome-tutorial')?.addEventListener('click', () => {
      callbacks.onDismissWelcome();
      callbacks.onStartTutorial(0);
    });
    document.getElementById('btn-welcome-dismiss')?.addEventListener('click', () => callbacks.onDismissWelcome());
    document.getElementById('btn-open-loadout')?.addEventListener('click', () => callbacks.onOpenLoadout?.());
    document.getElementById('btn-hud-loadout')?.addEventListener('click', () => callbacks.onOpenLoadout?.());
    document.getElementById('btn-open-armory')?.addEventListener('click', () => callbacks.onOpenArmory());
    document.getElementById('btn-lobby-coins')?.addEventListener('click', () => callbacks.onOpenArmory());
    document.getElementById('btn-open-profile')?.addEventListener('click', () => callbacks.onOpenProfile());
    document.getElementById('btn-open-guide')?.addEventListener('click', () => callbacks.onOpenGuide());
    document.getElementById('btn-lobby-settings')?.addEventListener('click', () => callbacks.onOpenSettings());
    document.getElementById('btn-lobby-quit')?.addEventListener('click', () => callbacks.onQuitApp?.());
    this.btnLobbyControl.addEventListener('click', () => callbacks.onToggleControl());

    // In-game mode dropdown menu
    this.btnModeMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setModeMenuOpen(!this.modeMenuOpen);
    });
    document.addEventListener('click', (e) => {
      if (!this.modeMenuOpen) return;
      const target = e.target as Node;
      if (!this.hudModeDropdown.contains(target) && !this.btnModeMenu.contains(target)) {
        this.setModeMenuOpen(false);
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.modeMenuOpen) {
        this.setModeMenuOpen(false);
      }
    });

    // In-game HUD actions
    document.getElementById('btn-back-lobby')?.addEventListener('click', () => {
      this.setModeMenuOpen(false);
      callbacks.onOpenLobby();
    });
    for (const btn of this.modeButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as GameModeId;
        this.setModeMenuOpen(false);
        this.launchMode(mode);
      });
    }

    this.replayBanner.addEventListener('click', () => callbacks.onSkipReplay());
    this.btnTutSkipCam.addEventListener('click', () => callbacks.onSkipTutorialCamera());
    this.btnTutNext.addEventListener('click', () => {
      if (this.currentTutLesson < 4) callbacks.onStartTutorial(this.currentTutLesson + 1);
      else callbacks.onOpenLobby();
    });

    this.btnToggleControl.addEventListener('click', () => callbacks.onToggleControl());
    this.btnToggleView.addEventListener('click', () => callbacks.onToggleCameraView());
    document.getElementById('btn-open-settings')?.addEventListener('click', () => {
      this.setModeMenuOpen(false);
      callbacks.onOpenSettings();
    });
    document.getElementById('btn-pause')?.addEventListener('click', () => callbacks.onPause());
    document.getElementById('btn-restart')?.addEventListener('click', () => callbacks.onRestart());
    this.btnServePrompt.addEventListener('click', () => callbacks.onServeClick());
    this.btnQuickCal.addEventListener('click', () => callbacks.onCalibrate());
    this.btnSkillTrick.addEventListener('click', () => callbacks.onTriggerSkill?.('trick'));
    this.btnSkillBullet.addEventListener('click', () => callbacks.onTriggerSkill?.('bullet'));
    this.btnSkillUlt.addEventListener('click', () => callbacks.onTriggerSkill?.('ultimate'));
    this.btnHudTwiddle?.addEventListener('click', () => callbacks.onTwiddle?.());

    this.quickAiDiff.addEventListener('change', () => {
      callbacks.onAiDifficultyChange(this.quickAiDiff.value as AIDifficulty);
    });

    document.getElementById('btn-practice-fire')?.addEventListener('click', () => callbacks.onPracticeFireNow());
    this.btnPracticePause.addEventListener('click', () => {
      const isPaused = this.btnPracticePause.dataset.paused === 'true';
      callbacks.onPracticeConfigChange({ paused: !isPaused });
    });

    for (const btn of this.presetBtns) {
      btn.addEventListener('click', () => {
        callbacks.onPracticePreset(btn.dataset.preset as SpinPreset);
      });
    }

    this.rangePSpeed.addEventListener('input', () => {
      const val = Number(this.rangePSpeed.value);
      this.lblPSpeed.textContent = `${val} km/h`;
      callbacks.onPracticeConfigChange({ speedKmh: val });
    });
    this.rangePSpin.addEventListener('input', () => {
      const val = Number(this.rangePSpin.value);
      this.lblPSpin.textContent = `${val} rev/s`;
      callbacks.onPracticeConfigChange({ spinRevPerSec: val });
    });
    this.rangePInterval.addEventListener('input', () => {
      const val = Number(this.rangePInterval.value);
      this.lblPInterval.textContent = `${val.toFixed(1)} s`;
      callbacks.onPracticeConfigChange({ intervalSec: val });
    });
    this.selectPPlacement.addEventListener('change', () => {
      callbacks.onPracticeConfigChange({ placement: this.selectPPlacement.value as PlacementMode });
    });

    const collapseBtn = document.getElementById('btn-pip-collapse') as HTMLButtonElement;
    collapseBtn.addEventListener('click', () => {
      this.pipCollapsed = !this.pipCollapsed;
      this.pipBody.classList.toggle('hidden', this.pipCollapsed);
      collapseBtn.textContent = this.pipCollapsed ? '+' : '−';
    });

    // Tutorial lesson pills 1..5
    for (let i = 0; i < 5; i++) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'tut-pill';
      pill.textContent = `L${i + 1}`;
      pill.dataset.lesson = String(i);
      pill.addEventListener('click', () => callbacks.onStartTutorial(i));
      this.tutPills.appendChild(pill);
    }

    // Mobile touch action pad bindings
    if (this.btnTouchDrop) {
      const setDrop = (active: boolean) => {
        this.btnTouchDrop?.classList.toggle('active', active);
        callbacks.onTouchDropShot?.(active);
      };
      this.btnTouchDrop.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        setDrop(true);
      });
      this.btnTouchDrop.addEventListener('pointerup', () => setDrop(false));
      this.btnTouchDrop.addEventListener('pointercancel', () => setDrop(false));
      this.btnTouchDrop.addEventListener('pointerleave', () => setDrop(false));
    }
    if (this.btnTouchServe) {
      let serveDownAt = 0;
      this.btnTouchServe.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        serveDownAt = performance.now();
        this.btnTouchServe?.classList.add('active');
      });
      const finishServe = (e: PointerEvent) => {
        if (!serveDownAt) return;
        e.preventDefault();
        const heldMs = performance.now() - serveDownAt;
        serveDownAt = 0;
        this.btnTouchServe?.classList.remove('active');
        callbacks.onTouchServe?.(heldMs >= 260);
      };
      this.btnTouchServe.addEventListener('pointerup', finishServe);
      this.btnTouchServe.addEventListener('pointercancel', () => {
        serveDownAt = 0;
        this.btnTouchServe?.classList.remove('active');
      });
    }
    if (this.btnTouchServeSpin) {
      const spinOrder: Array<{ key: import('../types').ServeSpinKey; label: string }> = [
        { key: 'none', label: '平击' },
        { key: 'topspin', label: '上旋' },
        { key: 'backspin', label: '下旋' },
        { key: 'left_sidespin', label: '左侧' },
        { key: 'right_sidespin', label: '右侧' },
      ];
      this.btnTouchServeSpin.addEventListener('click', () => {
        this.touchServeSpinIdx = (this.touchServeSpinIdx + 1) % spinOrder.length;
        const cur = spinOrder[this.touchServeSpinIdx];
        if (this.btnTouchServeSpin) this.btnTouchServeSpin.textContent = cur.label;
        callbacks.onTouchServeSpinChange?.(cur.key);
      });
    }

    this.renderSpotlight();
  }

  private setLobbyCategory(cat: LobbyCategory): void {
    this.activeLobbyCat = cat;
    this.lobbyCatTabs.forEach((tab) => {
      const active = tab.dataset.lobbyCat === cat;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    this.lobbyModeRows.forEach((row) => {
      row.classList.toggle('hidden', row.dataset.cat !== cat);
    });
    const current = LOBBY_MODES.find((m) => m.key === this.activeModeKey);
    if (!current || current.cat !== cat) {
      const firstInCat = LOBBY_MODES.find((m) => m.cat === cat);
      if (firstInCat) this.setActiveModeKey(firstInCat.key);
    }
  }

  private setActiveModeKey(key: string): void {
    this.activeModeKey = key;
    this.lobbyModeRows.forEach((row) => {
      row.classList.toggle('active', row.dataset.modeKey === key);
    });
    this.renderSpotlight();
  }

  private renderSpotlight(): void {
    const meta = LOBBY_MODES.find((m) => m.key === this.activeModeKey) ?? LOBBY_MODES[0];
    const dyn = this.dynamicMeta[meta.key];
    this.spotlightArt.style.backgroundImage = `url('${meta.art}')`;
    this.spotlightIndex.textContent = meta.indexText;
    this.spotlightTitle.textContent = meta.title;
    this.spotlightBadge.textContent = dyn?.badge ?? meta.badge;
    this.spotlightBadge.className = `status-tag${meta.badgeTone ? ` ${meta.badgeTone}` : ''}`;
    this.spotlightDesc.textContent = dyn?.desc ?? meta.desc;
    this.btnSpotlightStart.textContent = meta.primaryLabel;
    this.btnSpotlightSecondary.classList.toggle('hidden', !meta.secondaryLabel);
    if (meta.secondaryLabel) {
      this.btnSpotlightSecondary.textContent = meta.secondaryLabel;
    }
  }

  private setModeMenuOpen(open: boolean): void {
    this.modeMenuOpen = open;
    this.hudModeDropdown.classList.toggle('hidden', !open);
    this.btnModeMenu.setAttribute('aria-expanded', String(open));
  }

  private launchMode(key: string): void {
    if (key === 'tour') this.callbacks.onStartTour();
    else if (key === 'roguelike') this.callbacks.onStartRogue?.();
    else if (key === 'match') this.callbacks.onModeChange('match');
    else if (key === 'versus') this.callbacks.onOpenVersusSetup();
    else if (key === 'lan') this.callbacks.onOpenLanSetup?.();
    else if (key === 'arcade') this.callbacks.onModeChange('arcade');
    else if (key === 'practice') this.callbacks.onModeChange('practice');
    else if (key === 'tutorial') this.callbacks.onStartTutorial();
  }

  syncSettings(settings: GameSettings): void {
    const meta = CONTROL_BADGES[settings.controlMode] ?? CONTROL_BADGES.mouse;
    const viewPreset = CAMERA_VIEW_PRESETS[settings.cameraView] ?? CAMERA_VIEW_PRESETS.standard;
    this.btnToggleControl.textContent = meta.chip;
    this.btnToggleView.textContent = viewPreset.label;
    this.btnLobbyControl.textContent = `操控：${meta.full}`;
    this.controlTip.textContent = meta.tip;
    this.quickAiDiff.value = settings.aiDifficulty;

    this.miniRadar.classList.toggle('hidden', !settings.showMiniRadar);
    this.webcamPip.classList.toggle('hidden', !settings.showWebcamPip);
    this.pipAltOverlay.classList.toggle('hidden', settings.controlMode === 'camera');
    this.pipAltTitle.textContent = meta.full;
    this.btnQuickCal.classList.toggle('hidden', settings.controlMode !== 'camera');
    this.currentControlMode = settings.controlMode;
    this.pipCameraActive = settings.controlMode === 'camera';
    this.pipBody.classList.toggle('hidden', this.pipCollapsed || !this.pipCameraActive);
    this.webcamPip.classList.toggle('compact-mouse', !this.pipCameraActive);
    this.webcamPip.classList.toggle('non-camera-mobile', !this.pipCameraActive);
  }

  showCallout(event: CalloutEvent): void {
    if (this.calloutTimeout !== null) {
      window.clearTimeout(this.calloutTimeout);
    }
    this.calloutMain.textContent = event.text;
    this.calloutSub.textContent = event.subtext ?? '';
    this.calloutBox.className = `callout-box tone-${event.tone}`;
    void this.calloutBox.offsetWidth;
    this.calloutBox.classList.remove('hidden');

    this.calloutTimeout = window.setTimeout(() => {
      this.calloutBox.classList.add('hidden');
      this.calloutTimeout = null;
    }, event.durationMs ?? 1100);
  }

  update(snap: HudSnapshot): void {
    this.lobbyOverlay.classList.toggle('hidden', !snap.inLobby);
    this.ingameHud.classList.toggle('hidden', snap.inLobby);
    if (snap.inLobby && this.modeMenuOpen) {
      this.setModeMenuOpen(false);
    }

    this.lobbyLevel.textContent = `Lv.${snap.level}`;
    this.lobbyXpFill.style.width = `${Math.max(8, Math.round(snap.levelProgress * 100))}%`;
    this.lobbyCoins.textContent = String(snap.profile.coins);

    const curStage = getTournamentStage(snap.profile.unlockedTourStage);
    const clearedAll = snap.profile.completedTourStages.length >= TOURNAMENT_STAGES.length;
    const tourBadge = clearedAll ? '全满贯通关' : `${curStage.stage}/${TOURNAMENT_STAGES.length} 站`;
    const tourDesc = clearedAll
      ? '已征服全部十一站名将，可随时重战刷取高分。'
      : `当前：${curStage.rivalName}（${curStage.rivalTitle}），击败解锁下一站。`;
    this.lobbyTourProgress.textContent = tourBadge;

    const arcadeBest = Math.max(snap.arcade.highScore, snap.profile.stats.arcadeHighScore);
    this.lobbyArcadeBest.textContent = `最高 ${arcadeBest}`;
    const rogueBest = snap.profile.stats.bestRogueStage ?? 0;
    if (this.lobbyRogueBest) {
      this.lobbyRogueBest.textContent = `最高 ${rogueBest} 关`;
    }
    const tutBadge = `${snap.profile.completedTutorials.length}/5 课`;
    this.lobbyTutorialProgress.textContent = tutBadge;
    this.welcomeToast.classList.toggle('hidden', snap.profile.tutorialPromptSeen);

    this.dynamicMeta = {
      tour: { badge: tourBadge, desc: tourDesc },
      roguelike: { badge: `最高 ${rogueBest} 关` },
      arcade: { badge: `最高 ${arcadeBest}` },
      tutorial: { badge: tutBadge },
    };

    if (snap.inLobby) {
      this.renderSpotlight();
      return;
    }

    // Update mode dropdown label and active item
    this.modeMenuLabel.textContent = MODE_LABELS[snap.mode] ?? snap.mode;
    for (const btn of this.modeButtons) {
      btn.classList.toggle('active', btn.dataset.mode === snap.mode);
    }

    const isLan = snap.mode === 'lan';
    const isLanGuest = isLan && snap.lan?.role === 'guest';
    const isVersus = snap.mode === 'versus';
    const isRogue = snap.mode === 'roguelike';
    const isTutorial = snap.mode === 'tutorial';
    const isMatchLike = snap.mode === 'match' || snap.mode === 'tour' || isVersus || isRogue || isLan;

    this.replayBanner.classList.toggle('hidden', !snap.replayPlaying);

    // Split-screen 2P overlays
    this.splitDivider.classList.toggle('hidden', !isVersus);
    this.splitBadgeLeft.classList.toggle('hidden', !isVersus);
    this.splitBadgeRight.classList.toggle('hidden', !isVersus);
    this.versusFeverP1.classList.toggle('hidden', !isVersus);
    this.versusFeverP2.classList.toggle('hidden', !isVersus);
    this.hudBottomLeft.classList.toggle('hidden', isVersus);

    if (isVersus && snap.versus) {
      const leftMouse = snap.versus.leftSideControl === 'mouse';
      this.splitBadgeLeft.textContent = leftMouse ? 'P1 · 鼠标' : 'P2 · 体感';
      this.splitBadgeRight.textContent = leftMouse ? 'P2 · 体感' : 'P1 · 鼠标';
      this.vP1Pct.textContent = snap.versus.p1FeverReady ? 'MAX' : `${snap.versus.p1FeverEnergy}%`;
      this.vP1Fill.style.width = `${snap.versus.p1FeverEnergy}%`;
      this.vP1Fill.classList.toggle('ready', snap.versus.p1FeverReady);
      this.vP2Pct.textContent = snap.versus.p2FeverReady ? 'MAX' : `${snap.versus.p2FeverEnergy}%`;
      this.vP2Fill.style.width = `${snap.versus.p2FeverEnergy}%`;
      this.vP2Fill.classList.toggle('ready', snap.versus.p2FeverReady);
    }

    // Tutorial banner
    this.tutorialBanner.classList.toggle('hidden', !isTutorial || !snap.tutorial);
    if (isTutorial && snap.tutorial) {
      this.currentTutLesson = snap.tutorial.lessonIndex;
      this.tutTitle.textContent = `第 ${snap.tutorial.lessonIndex + 1} 课 · ${snap.tutorial.title}`;
      this.tutHint.textContent = snap.tutorial.hint;
      const pct = Math.min(100, Math.round((snap.tutorial.progress / Math.max(1, snap.tutorial.target)) * 100));
      this.tutProgFill.style.width = `${pct}%`;
      this.tutProgText.textContent = snap.tutorial.lessonCleared
        ? '已完成'
        : `${snap.tutorial.progress}/${snap.tutorial.target}`;
      this.btnTutSkipCam.classList.toggle(
        'hidden',
        !snap.tutorial.requiresCamera || snap.tutorial.lessonCleared,
      );
      this.btnTutNext.classList.toggle('hidden', !snap.tutorial.lessonCleared);
      this.btnTutNext.textContent = snap.tutorial.lessonIndex < 4 ? '下一课' : '返回大厅';

      const pillEls = Array.from(this.tutPills.querySelectorAll<HTMLButtonElement>('.tut-pill'));
      for (const el of pillEls) {
        const li = Number(el.dataset.lesson);
        el.classList.toggle('active', li === snap.tutorial.lessonIndex);
        el.classList.toggle('done', snap.tutorial.completedLessons.includes(li));
      }
    }

    this.boardMatch.classList.toggle('hidden', !isMatchLike);
    this.boardArcade.classList.toggle('hidden', snap.mode !== 'arcade');
    this.boardPractice.classList.toggle('hidden', snap.mode !== 'practice');
    this.practiceDrawer.classList.toggle('hidden', snap.mode !== 'practice');

    if (isMatchLike) {
      const myScore = isLanGuest ? snap.match.aiScore : snap.match.playerScore;
      const oppScore = isLanGuest ? snap.match.playerScore : snap.match.aiScore;
      const myGames = isLanGuest ? snap.match.aiGames : snap.match.playerGames;
      const oppGames = isLanGuest ? snap.match.playerGames : snap.match.aiGames;
      const myServer = isLanGuest ? snap.match.server === 'ai' : snap.match.server === 'player';
      const oppServer = isLanGuest ? snap.match.server === 'player' : snap.match.server === 'ai';

      this.scorePlayer.textContent = String(myScore);
      this.scoreAi.textContent = String(oppScore);
      const showGames = snap.match.bestOfGames > 1;
      this.gamesPlayer.classList.toggle('hidden', !showGames);
      this.gamesAi.classList.toggle('hidden', !showGames);
      this.gamesPlayer.textContent = String(myGames);
      this.gamesAi.textContent = String(oppGames);
      const showHist = showGames && snap.match.gameHistory.length > 0;
      this.gamesHistoryChip.classList.toggle('hidden', !showHist);
      if (showHist) {
        this.gamesHistoryChip.textContent = snap.match.gameHistory
          .map((g) => (isLanGuest ? `${g.ai}-${g.player}` : `${g.player}-${g.ai}`))
          .join(' / ');
      }
      this.labelOpponent.textContent = isVersus
        ? 'P2'
        : isLan
          ? isLanGuest
            ? snap.lan?.hostName || '主机'
            : snap.lan?.guestName || '对手'
          : snap.match.rivalLabel;
      this.dotPlayerServe.classList.toggle('active', myServer);
      this.dotAiServe.classList.toggle('active', oppServer);

      this.quickAiDiff.classList.toggle('hidden', snap.mode !== 'match');
      this.tourStageChip.classList.toggle('hidden', snap.mode !== 'tour');
      if (snap.mode === 'tour' && snap.tourStage) {
        this.tourStageChip.textContent = `第 ${snap.tourStage.stage} 站`;
      }
      if (this.lanRttChip) {
        this.lanRttChip.classList.toggle('hidden', !isLan);
        if (isLan) {
          this.lanRttChip.textContent =
            snap.lan?.rttMs !== null && snap.lan?.rttMs !== undefined
              ? `LAN · ${snap.lan.rttMs}ms`
              : snap.lan?.connected
                ? 'LAN 已连'
                : 'LAN 断开';
        }
      }

      this.matchTag.textContent = snap.match.isDeuce
        ? 'DEUCE'
        : snap.match.isMatchPoint
          ? showGames
            ? '赛/局点'
            : 'MATCH PT'
          : snap.match.rallyHits > 3
            ? `${snap.match.rallyHits} 拍`
            : showGames
              ? `BO${snap.match.bestOfGames} · G${snap.match.currentGameNumber}`
              : `${snap.match.targetPoints} 分制`;
    }

    // Roguelike HUD strip
    this.rogueHudStrip.classList.toggle('hidden', !isRogue || !snap.rogue);
    if (isRogue && snap.rogue) {
      const r = snap.rogue;
      this.rogueStageLabel.textContent = r.isEndless ? `无尽第 ${r.stage} 关` : `狂想 ${r.stage}/5 关`;
      this.rogueHearts.textContent = `生命 ${r.hearts}/2`;
      const buffTags: string[] = [];
      if (r.shieldCharges > 0) buffTags.push(`护盾×${r.shieldCharges}`);
      if (r.doublePointArmed) buffTags.push('双倍分');
      if (r.giantPadActive) buffTags.push('巨拍');
      if (r.shrinkAiActive) buffTags.push('缩敌');
      this.rogueBuffsLabel.textContent = buffTags.join(' · ');
      this.roguePerksRow.innerHTML = r.perks
        .map((p) => `<span class="rogue-perk-badge" title="${p.def.description}">${p.def.name}${p.stacks > 1 ? ` ×${p.stacks}` : ''}</span>`)
        .join('');
    }

    if (snap.mode === 'arcade') {
      this.arcadeTimer.textContent = snap.arcade.timeRemaining.toFixed(1);
      this.arcadeScore.textContent = String(snap.arcade.score);
      this.arcadeCombo.textContent =
        snap.arcade.multiplier >= 5 ? 'x5 MAX' : `x${snap.arcade.multiplier}`;
      this.arcadeHigh.textContent = String(snap.arcade.highScore);
    }

    if (snap.mode === 'practice') {
      const att = snap.practice.stats.recentAttempts;
      const pct = att.length > 0 ? Math.round((att.filter(Boolean).length / att.length) * 100) : null;
      this.practiceStreak.textContent = String(snap.practice.stats.streak);
      this.practiceAcc.textContent = pct !== null ? `${pct}%` : '--%';
      this.practiceAvg.textContent = `${snap.practice.stats.avgSpeedKmh}`;

      const cfg = snap.practice.config;
      this.btnPracticePause.dataset.paused = String(cfg.paused);
      this.btnPracticePause.textContent = cfg.paused ? '继续' : '暂停';
      for (const btn of this.presetBtns) {
        btn.classList.toggle('active', btn.dataset.preset === cfg.preset);
      }
      this.rangePSpeed.value = String(cfg.speedKmh);
      this.lblPSpeed.textContent = `${cfg.speedKmh} km/h`;
      this.rangePSpin.value = String(cfg.spinRevPerSec);
      this.lblPSpin.textContent = `${cfg.spinRevPerSec} rev/s`;
      this.rangePInterval.value = String(cfg.intervalSec);
      this.lblPInterval.textContent = `${cfg.intervalSec.toFixed(1)} s`;
      this.selectPPlacement.value = cfg.placement;
    }

    // Serve prompt
    let promptText: string | null = null;
    if (snap.replayPlaying) {
      promptText = null;
    } else if (isMatchLike) {
      promptText = snap.match.servePrompt;
    } else if (isTutorial && snap.tutorial && (snap.tutorial.lessonIndex === 1 || snap.tutorial.lessonIndex === 2)) {
      promptText = snap.match.servePrompt;
    } else if (snap.mode === 'arcade' && snap.arcade.gameOver) {
      promptText = `最终得分 ${snap.arcade.score} · 点击再来一局`;
    }
    this.servePromptWrap.classList.toggle('hidden', !promptText);
    if (promptText) this.btnServePrompt.textContent = promptText;

    // Telemetry & energy
    this.teleSpeed.textContent = String(snap.telemetry.speedKmh);
    this.teleSpin.textContent = String(snap.telemetry.spinRevPerSec);
    this.teleSpinPill.className = `spin-pill ${snap.telemetry.spinType}`;
    this.teleSpinPill.textContent =
      snap.telemetry.incomingSpinHint ?? SPIN_LABELS[snap.telemetry.spinType] ?? '平击';

    this.feverPct.textContent = snap.feverReady ? 'MAX' : `${snap.feverEnergy}%`;
    this.feverLabel.textContent = snap.feverReady ? '必杀就绪' : '战术能量';
    this.feverFill.style.width = `${snap.feverEnergy}%`;
    this.feverFill.classList.toggle('ready', snap.feverReady);

    const combat = snap.combat;
    const showAiPosture =
      (snap.mode === 'tour' || snap.mode === 'match' || snap.mode === 'roguelike') && Boolean(combat);
    this.aiPostureWrap.classList.toggle('hidden', !showAiPosture);
    if (showAiPosture && combat) {
      this.aiWeaknessChip.textContent = combat.aiPostureBroken
        ? '重心失衡'
        : combat.aiSlowed
          ? `迟滞 · ${combat.aiWeaknessLabel}`
          : combat.aiWeaknessLabel;
      this.aiPostureVal.textContent = String(combat.aiPosture);
      this.aiPostureFill.style.width = `${combat.aiPosture}%`;
      this.aiPostureFill.classList.toggle('warn', combat.aiPosture <= 50 && !combat.aiPostureBroken);
      this.aiPostureFill.classList.toggle('broken', combat.aiPostureBroken || combat.aiPosture <= 15);
    }

    const bulletActive = Boolean(combat && combat.bulletTimeRemaining > 0.05 && !isVersus && !isLan);
    this.bulletTimeOverlay.classList.toggle('hidden', !bulletActive);

    this.skillBar.classList.toggle('hidden', isVersus || isLan);
    this.paddleArchetypeChip.classList.toggle('hidden', isVersus || isLan);
    this.btnHudTwiddle?.classList.toggle('hidden', isVersus || isLan);
    document.getElementById('btn-hud-loadout')?.classList.toggle('hidden', isVersus || isLan);

    // Mobile touch action pad visibility
    const showTouchPad = !snap.inLobby && !isVersus && !snap.replayPlaying;
    this.mobileTouchControls?.classList.toggle('hidden', !showTouchPad);
    if (showTouchPad) {
      const myServeTurn = isMatchLike
        ? isLanGuest
          ? snap.match.server === 'ai'
          : snap.match.server === 'player'
        : false;
      const showServeBtn =
        myServeTurn &&
        (snap.match.phase === 'SERVE_READY' || snap.match.phase === 'SERVE_TOSS');
      this.btnTouchServe?.classList.toggle('hidden', !showServeBtn);
      this.btnTouchServeSpin?.classList.toggle('hidden', !showServeBtn);
      if (this.btnTouchServe) {
        this.btnTouchServe.textContent = snap.match.phase === 'SERVE_TOSS' ? '击球!' : '抛球';
      }
    }
    if (combat && !isVersus) {
      const bladeShort = (combat.bladeName ?? combat.paddleArchetype).split('·')[0].trim();
      this.paddleArchetypeChip.textContent =
        combat.shieldCharges > 0
          ? `护盾×${combat.shieldCharges} · ${bladeShort}`
          : `${bladeShort} · ${combat.paddleArchetype}`;
      if (this.hudFhRubber && combat.forehandRubber) {
        this.hudFhRubber.textContent = combat.forehandRubber.codeLabel;
      }
      if (this.hudBhRubber && combat.backhandRubber) {
        this.hudBhRubber.textContent = combat.backhandRubber.codeLabel;
      }
      this.skillQName.textContent = combat.slotQ.shortName;
      this.skillQCost.textContent = String(combat.slotQCost);
      this.btnSkillTrick.title = `Q · ${combat.slotQ.name}（${combat.slotQCost}）`;
      this.skillEName.textContent = combat.slotE.shortName;
      this.skillECost.textContent = String(combat.slotECost);
      this.btnSkillBullet.title = `E · ${combat.slotE.name}（${combat.slotECost}）`;
      this.skillUltName.textContent = combat.paddleUltimateName;

      const isSkillArmed = (id: string) =>
        (id === 'trick_shot' && combat.armedSkill === 'trick') ||
        (id === 'frost_chop' && combat.armedSkill === 'frost_chop') ||
        (id === 'gravity_well' && combat.armedSkill === 'gravity_well') ||
        (id === 'net_cord_magic' && combat.armedSkill === 'net_cord_magic') ||
        (id === 'banana_flick' && combat.armedSkill === 'banana_flick');
      const isSkillActive = (id: string) =>
        (id === 'bullet_time' && bulletActive) ||
        (id === 'guard_shield' && combat.shieldCharges > 0) ||
        (id === 'power_counter' && combat.powerCounterRemaining > 0);

      this.btnSkillTrick.classList.toggle('ready', snap.feverEnergy >= combat.slotQCost);
      this.btnSkillTrick.classList.toggle('armed', isSkillArmed(combat.slotQ.id));
      this.btnSkillTrick.classList.toggle('active', isSkillActive(combat.slotQ.id));

      this.btnSkillBullet.classList.toggle('ready', snap.feverEnergy >= combat.slotECost);
      this.btnSkillBullet.classList.toggle('armed', isSkillArmed(combat.slotE.id));
      this.btnSkillBullet.classList.toggle('active', isSkillActive(combat.slotE.id));

      this.btnSkillUlt.classList.toggle('ready', snap.feverEnergy >= 100);
      this.btnSkillUlt.classList.toggle('armed', combat.armedSkill === 'ultimate');
    }

    this.updateRadar(snap.recentLandings, isLanGuest);

    this.trackingDot.className = `status-dot ${snap.tracking.state}`;
    this.trackingLabel.textContent = snap.tracking.label;

    const showCamPip = isVersus || this.currentControlMode === 'camera';
    if (showCamPip !== this.pipCameraActive) {
      this.pipCameraActive = showCamPip;
      this.pipBody.classList.toggle('hidden', this.pipCollapsed || !showCamPip);
      this.webcamPip.classList.toggle('compact-mouse', !showCamPip);
      this.webcamPip.classList.toggle('non-camera-mobile', !showCamPip);
      this.pipAltOverlay.classList.toggle('hidden', showCamPip);
      this.btnQuickCal.classList.toggle('hidden', !showCamPip);
    }

    const showCal = snap.calibrationCountdown !== null;
    this.calOverlay.classList.toggle('hidden', !showCal);
    if (showCal) {
      this.calNum.textContent = String(Math.max(1, snap.calibrationCountdown!));
    }
  }

  private updateRadar(landings: HudSnapshot['recentLandings'], mirrorForGuest = false): void {
    const svgNS = 'http://www.w3.org/2000/svg';
    this.radarDots.innerHTML = '';
    const n = landings.length;
    for (let i = 0; i < n; i++) {
      const l = landings[i];
      const lx = mirrorForGuest ? -l.x : l.x;
      const lz = mirrorForGuest ? -l.z : l.z;
      const cx = 50 + (lx / TABLE_HALF_WIDTH) * 42;
      const cy = 80 + (lz / TABLE_HALF_LENGTH) * 72;
      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', String(Math.max(8, Math.min(92, cx))));
      dot.setAttribute('cy', String(Math.max(8, Math.min(152, cy))));
      dot.setAttribute('r', i === n - 1 ? '4.2' : '2.8');
      const opacity = (i + 1) / n;
      const isMine = mirrorForGuest ? l.by === 'ai' : l.by === 'player';
      dot.setAttribute('fill', isMine ? '#d93848' : '#4f8cc9');
      dot.setAttribute('fill-opacity', String(0.3 + opacity * 0.7));
      this.radarDots.appendChild(dot);
    }
  }
}
