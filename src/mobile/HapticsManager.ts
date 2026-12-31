import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';

/**
 * Cross-platform haptics bridge: uses native @capacitor/haptics on iOS/Android
 * and falls back gracefully to Web Vibration API on mobile browsers.
 */
export class HapticsManager {
  private enabled = true;
  private isNative = false;

  constructor() {
    try {
      this.isNative = Capacitor.isNativePlatform();
    } catch {
      this.isNative = false;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  lightImpact(): void {
    if (!this.enabled) return;
    if (this.isNative) {
      void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
      return;
    }
    this.webVibrate(8);
  }

  mediumImpact(): void {
    if (!this.enabled) return;
    if (this.isNative) {
      void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
      return;
    }
    this.webVibrate(18);
  }

  heavyImpact(): void {
    if (!this.enabled) return;
    if (this.isNative) {
      void Haptics.impact({ style: ImpactStyle.Heavy }).catch(() => {});
      return;
    }
    this.webVibrate([26, 18, 32]);
  }

  successNotification(): void {
    if (!this.enabled) return;
    if (this.isNative) {
      void Haptics.notification({ type: NotificationType.Success }).catch(() => {});
      return;
    }
    this.webVibrate([16, 28, 24]);
  }

  private webVibrate(pattern: number | number[]): void {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // Ignore browsers that block vibration
    }
  }
}
