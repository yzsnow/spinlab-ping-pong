import './style.css';
import { GameEngine } from './game/GameEngine';
import { DialogsManager } from './ui/DialogsManager';
import { HudManager } from './ui/HudManager';
import { SettingsModal } from './ui/SettingsModal';
import { UpdateManager } from './ui/UpdateManager';
import { fetchCurrentOriginLanStatus } from './net/LanClient';

function bootstrap(): void {
  const container = document.getElementById('canvas-container');
  if (!container) throw new Error('Missing #canvas-container');

  // Tag body with client environment classes for responsive/mobile rules
  document.body.classList.toggle('is-desktop-app', Boolean(window.spinlabDesktop));
  document.body.classList.toggle('is-web-client', !window.spinlabDesktop);
  const updateMobileClass = () => {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    const narrow = Math.min(window.innerWidth, window.innerHeight) <= 640;
    document.body.classList.toggle('is-mobile-device', Boolean(coarse || narrow));
  };
  updateMobileClass();
  window.addEventListener('resize', updateMobileClass);
  window.addEventListener('orientationchange', updateMobileClass);

  let engine!: GameEngine;
  let lastMatchOver = false;
  let latestRogueSnap: import('./types').RogueSnapshot | null = null;
  let hud!: HudManager;

  const quitGame = () => {
    if (window.spinlabDesktop?.quitApp) {
      void window.spinlabDesktop.quitApp();
    } else {
      window.close();
      hud.showCallout({
        text: '浏览器预览模式',
        subtext: '请直接关闭当前标签页；桌面端点击将立即退出应用',
        tone: 'info',
        durationMs: 1800,
      });
    }
  };

  const settingsModal = new SettingsModal({
    onChange: (patch) => {
      void engine.updateSettings(patch);
    },
    onCalibrate: () => {
      engine.startCalibration();
    },
  });

  const dialogs = new DialogsManager({
    onSelectTourStage: (stageNum) => engine.startTourStage(stageNum),
    onStartVersus: (cfg) => engine.startVersusMatch(cfg),
    onStartLanHost: (cfg) => engine.startLanHost(cfg),
    onStopLanHost: () => engine.stopLanHost(),
    onJoinLan: (wsUrl, guestName) => engine.joinLanMatch(wsUrl, guestName),
    onLanRematch: () => engine.requestLanRematch(),
    onBuyOrEquipPaddle: (id) => {
      const res = engine.buyOrEquipPaddle(id);
      dialogs.renderArmory(engine.profile.getData());
      return res;
    },
    onBuyOrEquipRubber: (id, side) => {
      const res = engine.buyOrEquipRubber(id, side);
      dialogs.renderArmory(engine.profile.getData());
      return res;
    },
    onBuyOrEquipTheme: (id) => {
      const res = engine.buyOrEquipTheme(id);
      dialogs.renderArmory(engine.profile.getData());
      return res;
    },
    onChangeSkillLoadout: (patch) => engine.setSkillLoadout(patch),
    onPickRoguePerk: (id) => engine.pickRoguePerk(id),
    onEnterRogueEndless: () => engine.enterRogueEndless(),
    onCashOutRogue: () => engine.cashOutRogueRun(),
    onPauseResume: () => engine.setPaused(false),
    onPauseRestart: () => engine.replayCurrentStageExplicit(),
    onPauseOpenSettings: () => {
      settingsModal.sync(engine.settings);
      settingsModal.open();
    },
    onReturnLobby: () => engine.openLobby(),
    onQuitApp: quitGame,
    onResultNextTour: (nextStage) => engine.startTourStage(nextStage),
    onResultReplay: () => engine.replayCurrentStageExplicit(),
  });

  hud = new HudManager({
    onModeChange: (mode) => engine.setMode(mode),
    onStartTour: () => engine.startTourStage(),
    onStartRogue: () => engine.startRoguelikeRun(),
    onOpenLoadout: () => dialogs.openLoadout(engine.profile.getSkillLoadout()),
    onOpenTourSelect: () => dialogs.openTourSelector(engine.profile.getData()),
    onOpenVersusSetup: () => dialogs.openVersusSetup(),
    onOpenLanSetup: () => dialogs.openLanDialog('host'),
    onTouchDropShot: (active) => engine.setTouchDropShot(active),
    onTouchServe: (highToss) => engine.triggerTouchServe(highToss),
    onTouchServeSpinChange: (key) => engine.setTouchServeSpinKey(key),
    onStartTutorial: (lessonIdx) => engine.startTutorial(lessonIdx),
    onSkipTutorialCamera: () => engine.skipTutorialCamera(),
    onDismissWelcome: () => engine.dismissWelcomeToast(),
    onSkipReplay: () => engine.skipReplay(),
    onOpenLobby: () => engine.openLobby(),
    onOpenArmory: () => dialogs.openArmory(engine.profile.getData()),
    onOpenProfile: () =>
      dialogs.openProfile(engine.profile.getData(), engine.profile.getLevelInfo().level),
    onOpenGuide: () => dialogs.openGuide(),
    onToggleControl: () => engine.cycleControlMode(),
    onToggleCameraView: () => engine.cycleCameraView(),
    onOpenSettings: () => {
      settingsModal.sync(engine.settings);
      settingsModal.open();
    },
    onQuitApp: quitGame,
    onPause: () => {
      engine.setPaused(true);
      dialogs.openPause();
    },
    onRestart: () => engine.restartCurrentMode(),
    onServeClick: () => {
      const isMatchLike =
        engine.mode === 'match' ||
        engine.mode === 'tour' ||
        engine.mode === 'versus' ||
        engine.mode === 'roguelike';
      if (engine.mode === 'arcade') {
        engine.restartCurrentMode();
      } else if (isMatchLike && lastMatchOver) {
        dialogs.closeResult();
        engine.continueAfterMatchOver();
      } else {
        engine.triggerManualServe();
      }
    },
    onCalibrate: () => engine.startCalibration(),
    onAiDifficultyChange: (aiDifficulty) => {
      void engine.updateSettings({ aiDifficulty });
    },
    onPracticePreset: (preset) => engine.setPracticePreset(preset),
    onPracticeConfigChange: (patch) => engine.updatePracticeConfig(patch),
    onPracticeFireNow: () => engine.triggerManualServe(),
    onTriggerSkill: (skill) => {
      engine.triggerSkill(skill);
    },
    onTwiddle: () => {
      engine.toggleTwiddle();
    },
  });

  engine = new GameEngine(container, {
    onHudUpdate: (snap) => {
      lastMatchOver = snap.match.phase === 'MATCH_OVER';
      if (snap.rogue) latestRogueSnap = snap.rogue;
      hud.update(snap);
      if (dialogs.isArmoryOpen()) {
        dialogs.renderArmory(snap.profile);
      }
    },
    onCallout: (ev) => hud.showCallout(ev),
    onSettingsChange: (s) => {
      hud.syncSettings(s);
      settingsModal.sync(s);
    },
    onResultSummary: (summary) => {
      dialogs.openResult(summary);
    },
    onRogueDraftOpen: () => {
      const snap = engine.profile.getData();
      // Pass fresh draft state via a quick emitHud snapshot captured in GameEngine
      void snap;
      if (latestRogueSnap) dialogs.openRogueDraft(latestRogueSnap);
    },
    onCloseResult: () => {
      dialogs.closeResult();
    },
    onLanMatchStarted: () => {
      dialogs.closeLanDialog();
    },
    onLanStatusChange: (status) => {
      if (status.message) dialogs.updateLanStatus(status.message);
    },
    onTogglePause: () => {
      if (settingsModal.isOpen()) return;
      if (engine.paused) {
        dialogs.closePause();
        engine.setPaused(false);
        return;
      }
      if (dialogs.hasAnyOpenModal()) return;
      engine.setPaused(true);
      dialogs.openPause();
    },
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && dialogs.isResultOpen()) {
      e.preventDefault();
      dialogs.triggerResultPrimary();
    }
  });

  engine.attachPipCanvas(hud.pipCanvas);
  hud.syncSettings(engine.settings);
  settingsModal.sync(engine.settings);
  new UpdateManager({
    onCallout: (text, subtext, tone) => hud.showCallout({ text, subtext, tone, durationMs: 2200 }),
  });
  void engine.start();

  // Auto-detect active LAN room when a phone/PC browser opens the host's URL directly
  if (!window.spinlabDesktop) {
    void fetchCurrentOriginLanStatus().then((status) => {
      if (status?.active && engine.inLobby) {
        dialogs.openLanDialog('join', status);
      }
    });
  }
}

bootstrap();
