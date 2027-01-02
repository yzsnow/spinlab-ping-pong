import type { TutorialSnapshot } from '../types';

export interface TutorialLessonDef {
  index: number;
  title: string;
  objective: string;
  hint: string;
  target: number;
  rewardCoins: number;
  forceRealisticSpin?: boolean;
  requiresCamera?: boolean;
}

export const TUTORIAL_LESSONS: TutorialLessonDef[] = [
  {
    index: 0,
    title: '移动与击球',
    objective: '连续回击发球机喂来的柔和来球',
    hint: '移动鼠标控制球拍，对准桌面光环与瞄准圈轻松击回 5 球',
    target: 5,
    rewardCoins: 40,
  },
  {
    index: 1,
    title: '规范抛球发球',
    objective: '完成 3 次先弹本方球台的合法发球',
    hint: '单击左键/空格抛球 → 球跃至最高点绿环时挥拍或再点发球',
    target: 3,
    rewardCoins: 40,
  },
  {
    index: 2,
    title: '花式旋转发球',
    objective: '打出 3 次花式旋转发球',
    hint: '抛球后按住 W上旋 / S下旋 / A·D侧旋 / Q·E侧上·下旋（长按左键/空格高抛）再击球',
    target: 3,
    rewardCoins: 40,
  },
  {
    index: 3,
    title: '真实旋转接发球',
    objective: '在真实旋转模式下成功回击 4 球',
    hint: '下旋来球向上提拉，上旋来球往前压拍，侧旋反向横拨抵消拐弯',
    target: 4,
    rewardCoins: 40,
    forceRealisticSpin: true,
  },
  {
    index: 4,
    title: '体感校准与挥拍',
    objective: '完成体感居中校准并挥拍击球 3 次',
    hint: '点击右下「校准」将手掌对准画面中央；无摄像头可点「体验完成」领取奖励',
    target: 3,
    rewardCoins: 40,
    requiresCamera: true,
  },
];

export class TutorialMode {
  public lessonIndex = 0;
  public progress = 0;
  public lessonCleared = false;
  public calibratedInLesson = false;

  startLesson(index: number): void {
    this.lessonIndex = Math.max(0, Math.min(TUTORIAL_LESSONS.length - 1, index));
    this.progress = 0;
    this.lessonCleared = false;
    this.calibratedInLesson = false;
  }

  getCurrentDef(): TutorialLessonDef {
    return TUTORIAL_LESSONS[this.lessonIndex];
  }

  recordProgress(amount = 1): boolean {
    if (this.lessonCleared) return false;
    const def = this.getCurrentDef();
    this.progress = Math.min(def.target, this.progress + amount);
    if (this.progress >= def.target) {
      this.lessonCleared = true;
      return true;
    }
    return false;
  }

  markCalibrated(): void {
    this.calibratedInLesson = true;
  }

  completeLessonSkipCamera(): boolean {
    if (this.lessonCleared) return false;
    const def = this.getCurrentDef();
    this.progress = def.target;
    this.lessonCleared = true;
    return true;
  }

  getSnapshot(completedLessons: number[]): TutorialSnapshot {
    const def = this.getCurrentDef();
    return {
      lessonIndex: this.lessonIndex,
      title: def.title,
      objective: def.objective,
      hint: def.hint,
      progress: this.progress,
      target: def.target,
      completedLessons: [...completedLessons],
      lessonCleared: this.lessonCleared,
      requiresCamera: Boolean(def.requiresCamera),
    };
  }
}
