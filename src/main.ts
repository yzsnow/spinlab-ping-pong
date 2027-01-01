import './style.css';
import { GameEngine } from './game/GameEngine';
import { DialogsManager } from './ui/DialogsManager';
import { HudManager } from './ui/HudManager';
import { SettingsModal } from './ui/SettingsModal';
import { UpdateManager } from './ui/UpdateManager';

function bootstrap(): void {
  const container = document.getElementById('canvas-container');
  if (!container) throw new Error('Missing #canvas-container');

  let engine!: GameEngine;
  let lastMatchOver = false;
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
    onBuyOrEquipPaddle: (id) => {
      const res = engine.buyOrEquipPaddle(id);
      dialogs.renderArmory(engine.profile.getData());
      return res;
    },
    onBuyOrEquipTheme: (id) => {
      const res = engine.buyOrEquipTheme(id);
      dialogs.renderArmory(engine.profile.getData());
      return res;
    },
    onPauseResume: () => engine.setPaused(false),
    onPauseRestart: () => engine.restartCurrentMode(),
    onPauseOpenSettings: () => {
      settingsModal.sync(engine.settings);
      settingsModal.open();
    },
    onReturnLobby: () => engine.openLobby(),
    onQuitApp: quitGame,
    onResultNextTour: (nextStage) => engine.startTourStage(nextStage),
    onResultReplay: () => engine.restartCurrentMode(),
  });

  hud = new HudManager({
    onModeChange: (mode) => engine.setMode(mode),
    onStartTour: () => engine.startTourStage(),
    onOpenTourSelect: () => dialogs.openTourSelector(engine.profile.getData()),
    onOpenVersusSetup: () => dialogs.openVersusSetup(),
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
      const isMatchLike = engine.mode === 'match' || engine.mode === 'tour' || engine.mode === 'versus';
      if (engine.mode === 'arcade' || (isMatchLike && lastMatchOver)) {
        engine.restartCurrentMode();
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
  });

  engine = new GameEngine(container, {
    onHudUpdate: (snap) => {
      lastMatchOver = snap.match.phase === 'MATCH_OVER';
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
    onCloseResult: () => {
      dialogs.closeResult();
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
      dialogs.triggerResultReplay();
    }
  });

  engine.attachPipCanvas(hud.pipCanvas);
  hud.syncSettings(engine.settings);
  settingsModal.sync(engine.settings);
  new UpdateManager({
    onCallout: (text, subtext, tone) => hud.showCallout({ text, subtext, tone, durationMs: 2200 }),
  });
  void engine.start();
}

bootstrap();
