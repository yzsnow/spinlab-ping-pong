import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { StatusBar } from '@capacitor/status-bar';

export interface NativeLifecycleHandlers {
  onBackground: () => void;
  onForeground: () => void;
  onBackButton: () => void;
}

/**
 * Configures native Capacitor fullscreen immersive status bar, app background pause,
 * and Android hardware back-button handling. No-ops safely on standard web browsers.
 */
export async function initNativeMobileBridge(handlers: NativeLifecycleHandlers): Promise<void> {
  let isNative = false;
  try {
    isNative = Capacitor.isNativePlatform();
  } catch {
    isNative = false;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        handlers.onBackground();
      } else {
        handlers.onForeground();
      }
    });
  }

  if (!isNative) return;

  try {
    await StatusBar.hide();
  } catch {
    // Ignore on devices without controllable status bar
  }

  try {
    await App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) handlers.onForeground();
      else handlers.onBackground();
    });
    await App.addListener('backButton', () => {
      handlers.onBackButton();
    });
  } catch {
    // Ignore listener errors
  }
}
