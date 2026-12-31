import type { CameraViewId, GameSettings } from '../types';

export interface SettingsCallbacks {
  onChange: (patch: Partial<GameSettings>) => void;
  onCalibrate: () => void;
}

export function attachDialogLightDismissFallback(dialog: HTMLDialogElement): void {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e)) dialog.close();
    });
  }
  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
  });
}

export class SettingsModal {
  private dialog: HTMLDialogElement;
  private optControlMode: HTMLSelectElement;
  private optCameraView: HTMLSelectElement;
  private optHandedness: HTMLSelectElement;
  private optAssist: HTMLSelectElement;
  private optSensitivity: HTMLInputElement;
  private lblSensitivity: HTMLElement;
  private optOpacity: HTMLInputElement;
  private lblOpacity: HTMLElement;
  private optVolume: HTMLInputElement;
  private lblVolume: HTMLElement;
  private optFever: HTMLInputElement;
  private optRealisticSpin: HTMLInputElement;
  private optLandingHint: HTMLInputElement;
  private optStrikeReticle: HTMLInputElement;
  private optMiniRadar: HTMLInputElement;
  private optVerticalMagnet: HTMLInputElement;
  private wrapVerticalMagnet: HTMLElement | null;
  private optCrowd: HTMLInputElement;
  private optPip: HTMLInputElement;
  private optMuted: HTMLInputElement;
  private optReplay: HTMLInputElement;
  private optFullscreen: HTMLInputElement;
  private optGraphicsQuality: HTMLSelectElement;
  private optFpsLimit: HTMLSelectElement;

  constructor(callbacks: SettingsCallbacks) {
    this.dialog = document.getElementById('settings-dialog') as HTMLDialogElement;
    this.optControlMode = document.getElementById('opt-control-mode') as HTMLSelectElement;
    this.optCameraView = document.getElementById('opt-camera-view') as HTMLSelectElement;
    this.optHandedness = document.getElementById('opt-handedness') as HTMLSelectElement;
    this.optAssist = document.getElementById('opt-assist') as HTMLSelectElement;
    this.optSensitivity = document.getElementById('opt-sensitivity') as HTMLInputElement;
    this.lblSensitivity = document.getElementById('lbl-sensitivity')!;
    this.optOpacity = document.getElementById('opt-opacity') as HTMLInputElement;
    this.lblOpacity = document.getElementById('lbl-opacity')!;
    this.optVolume = document.getElementById('opt-volume') as HTMLInputElement;
    this.lblVolume = document.getElementById('lbl-volume')!;
    this.optFever = document.getElementById('opt-fever') as HTMLInputElement;
    this.optRealisticSpin = document.getElementById('opt-realistic-spin') as HTMLInputElement;
    this.optLandingHint = document.getElementById('opt-landing-hint') as HTMLInputElement;
    this.optStrikeReticle = document.getElementById('opt-strike-reticle') as HTMLInputElement;
    this.optMiniRadar = document.getElementById('opt-mini-radar') as HTMLInputElement;
    this.optVerticalMagnet = document.getElementById('opt-vertical-magnet') as HTMLInputElement;
    this.wrapVerticalMagnet = document.getElementById('wrap-vertical-magnet');
    this.optCrowd = document.getElementById('opt-crowd') as HTMLInputElement;
    this.optPip = document.getElementById('opt-pip') as HTMLInputElement;
    this.optMuted = document.getElementById('opt-muted') as HTMLInputElement;
    this.optReplay = document.getElementById('opt-replay') as HTMLInputElement;
    this.optFullscreen = document.getElementById('opt-fullscreen') as HTMLInputElement;
    this.optGraphicsQuality = document.getElementById('opt-graphics-quality') as HTMLSelectElement;
    this.optFpsLimit = document.getElementById('opt-fps-limit') as HTMLSelectElement;

    attachDialogLightDismissFallback(this.dialog);

    this.optControlMode.addEventListener('change', () => {
      callbacks.onChange({ controlMode: this.optControlMode.value as GameSettings['controlMode'] });
    });
    this.optCameraView.addEventListener('change', () => {
      callbacks.onChange({ cameraView: this.optCameraView.value as CameraViewId });
    });
    this.optHandedness.addEventListener('change', () => {
      callbacks.onChange({ handedness: this.optHandedness.value as GameSettings['handedness'] });
    });
    this.optAssist.addEventListener('change', () => {
      callbacks.onChange({ assistLevel: this.optAssist.value as GameSettings['assistLevel'] });
    });
    this.optSensitivity.addEventListener('input', () => {
      const val = Number(this.optSensitivity.value);
      this.lblSensitivity.textContent = `${val.toFixed(2)}×`;
      callbacks.onChange({ sensitivity: val });
    });
    this.optOpacity.addEventListener('input', () => {
      const val = Number(this.optOpacity.value);
      this.lblOpacity.textContent = `${Math.round(val * 100)}%`;
      callbacks.onChange({ paddleOpacity: val });
    });
    this.optVolume.addEventListener('input', () => {
      const val = Number(this.optVolume.value);
      this.lblVolume.textContent = `${Math.round(val * 100)}%`;
      callbacks.onChange({ masterVolume: val });
    });
    this.optFever.addEventListener('change', () => {
      callbacks.onChange({ feverEnabled: this.optFever.checked });
    });
    this.optRealisticSpin.addEventListener('change', () => {
      callbacks.onChange({ realisticSpin: this.optRealisticSpin.checked });
    });
    this.optLandingHint.addEventListener('change', () => {
      callbacks.onChange({ showLandingHint: this.optLandingHint.checked });
    });
    this.optStrikeReticle.addEventListener('change', () => {
      callbacks.onChange({ showStrikeReticle: this.optStrikeReticle.checked });
    });
    this.optMiniRadar.addEventListener('change', () => {
      callbacks.onChange({ showMiniRadar: this.optMiniRadar.checked });
    });
    this.optVerticalMagnet.addEventListener('change', () => {
      callbacks.onChange({ verticalMagnet: this.optVerticalMagnet.checked });
    });
    this.optCrowd.addEventListener('change', () => {
      callbacks.onChange({ crowdAudioEnabled: this.optCrowd.checked });
    });
    this.optPip.addEventListener('change', () => {
      callbacks.onChange({ showWebcamPip: this.optPip.checked });
    });
    this.optMuted.addEventListener('change', () => {
      callbacks.onChange({ muted: this.optMuted.checked });
    });
    this.optReplay.addEventListener('change', () => {
      callbacks.onChange({ replayEnabled: this.optReplay.checked });
    });
    this.optFullscreen.addEventListener('change', () => {
      callbacks.onChange({ fullscreen: this.optFullscreen.checked });
    });
    this.optGraphicsQuality.addEventListener('change', () => {
      callbacks.onChange({
        graphicsQuality: this.optGraphicsQuality.value as GameSettings['graphicsQuality'],
      });
    });
    this.optFpsLimit.addEventListener('change', () => {
      callbacks.onChange({
        fpsLimit: Number(this.optFpsLimit.value) as GameSettings['fpsLimit'],
      });
    });

    document.getElementById('btn-dialog-calibrate')?.addEventListener('click', () => {
      this.dialog.close();
      callbacks.onCalibrate();
    });
  }

  open(): void {
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  sync(settings: GameSettings): void {
    this.optControlMode.value = settings.controlMode;
    this.optCameraView.value = settings.cameraView;
    this.optHandedness.value = settings.handedness;
    this.optAssist.value = settings.assistLevel === 'pro' ? 'standard' : settings.assistLevel;
    this.optSensitivity.value = String(settings.sensitivity);
    this.lblSensitivity.textContent = `${settings.sensitivity.toFixed(2)}×`;
    this.optOpacity.value = String(settings.paddleOpacity);
    this.lblOpacity.textContent = `${Math.round(settings.paddleOpacity * 100)}%`;
    this.optVolume.value = String(settings.masterVolume);
    this.lblVolume.textContent = `${Math.round(settings.masterVolume * 100)}%`;
    this.optFever.checked = settings.feverEnabled;
    this.optRealisticSpin.checked = settings.realisticSpin;
    this.optLandingHint.checked = settings.showLandingHint;
    this.optStrikeReticle.checked = settings.showStrikeReticle;
    this.optMiniRadar.checked = settings.showMiniRadar;
    this.optVerticalMagnet.checked = settings.verticalMagnet;
    this.wrapVerticalMagnet?.classList.toggle('hidden', settings.controlMode !== 'camera');
    this.optCrowd.checked = settings.crowdAudioEnabled;
    this.optPip.checked = settings.showWebcamPip;
    this.optMuted.checked = settings.muted;
    this.optReplay.checked = settings.replayEnabled;
    this.optFullscreen.checked = settings.fullscreen;
    this.optGraphicsQuality.value = settings.graphicsQuality;
    this.optFpsLimit.value = String(settings.fpsLimit);
  }

  isOpen(): boolean {
    return this.dialog.open;
  }
}
