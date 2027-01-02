import type {
  LanMatchConfig,
  MatchResultSummary,
  PaddleSkinId,
  PlayerProfileData,
  RoguePerkId,
  RogueSnapshot,
  RubberId,
  SkillLoadout,
  TableThemeId,
  VersusConfig,
} from '../types';
import type { LanHostStartResult, LanServerStatus } from '../net/LanClient';
import { buildWsUrlFromHttpOrigin, normalizeHttpUrl } from '../net/LanClient';
import { renderQrSvg } from '../net/qrCode';
import {
  ACHIEVEMENTS,
  DEFAULT_SKILL_LOADOUT,
  PADDLE_SKINS,
  RUBBER_SHEETS,
  TABLE_THEMES,
  TACTICAL_SKILLS,
  TOURNAMENT_STAGES,
  ULTIMATE_SKILLS,
  getPaddleSkin,
  getRubberSheet,
  getSpinStyleWeakness,
  getTableTheme,
} from '../progression/catalog';
import { attachDialogLightDismissFallback } from './SettingsModal';
import { renderMiniBladeIconSvg, renderRealisticPaddleSvg } from './PaddlePreviewSvg';

export interface DialogsCallbacks {
  onSelectTourStage: (stageNum: number) => void;
  onBuyOrEquipPaddle: (id: PaddleSkinId) => { ok: boolean; reason?: string };
  onBuyOrEquipRubber?: (id: RubberId, side: 'fh' | 'bh') => { ok: boolean; reason?: string };
  onBuyOrEquipTheme: (id: TableThemeId) => { ok: boolean; reason?: string };
  onChangeSkillLoadout?: (patch: Partial<SkillLoadout>) => SkillLoadout;
  onPickRoguePerk?: (id: RoguePerkId) => void;
  onEnterRogueEndless?: () => void;
  onCashOutRogue?: () => void;
  onPauseResume: () => void;
  onPauseRestart: () => void;
  onPauseOpenSettings: () => void;
  onReturnLobby: () => void;
  onQuitApp?: () => void;
  onResultNextTour: (nextStageNum: number) => void;
  onResultReplay: () => void;
  onStartVersus?: (cfg: VersusConfig) => void;
  onStartLanHost?: (cfg: LanMatchConfig) => Promise<LanHostStartResult>;
  onStopLanHost?: () => Promise<void>;
  onJoinLan?: (wsUrl: string, guestName: string) => Promise<{ ok: boolean; error?: string }>;
  onLanRematch?: () => void;
}

const SHORT_BLADE_DESC: Record<PaddleSkinId, { summary: string; passive: string; ult: string }> = {
  classic: {
    summary: '林巴五夹纯木，持球稳、控制清晰。',
    passive: '每满 4 拍触发甜区并回能 +16',
    ult: '强上旋大角度重炮',
  },
  cyber: {
    summary: '六角异形碳板，甜区大、近台快弹干脆。',
    passive: '判定面积 +10%，蓄能 +28%',
    ult: '短暂心流 + 直线电光弹',
  },
  dragon: {
    summary: '内置芳碳结构，中小力量柔和、发力炸板。',
    passive: '重心伤害 +38%，二跳贴地窜',
    ult: '高破防内置重炮',
  },
  frost: {
    summary: '宽面桧木削球板，防守稳健、削中反攻。',
    passive: '短削迟滞对手，反攻增伤 +22%',
    ult: '低弧线强下旋贴地斩',
  },
  phantom: {
    summary: '外置蓝芳碳经典，台内拧拉与变线犀利。',
    passive: '侧旋弧度 +36%，抢点强化横拐',
    ult: '极限外拐复合侧上旋',
  },
  gold: {
    summary: '超级聚龙碳典藏，极宽甜区与极速兼具。',
    passive: '甜区窗口 +35%，完美击球回能 +18',
    ult: '极限角绝杀并返还 25 能量',
  },
};

const SHORT_RUBBER_DESC: Record<RubberId, { summary: string; trait: string }> = {
  h3_neo: {
    summary: '经典正手硬海绵粘套，咬球深、弧线贼。',
    trait: '上旋二跳下扎前冲',
  },
  t05: {
    summary: '高弹蛋糕海绵涩套，容错高、借力顺。',
    trait: '反手撕抽稳定提速 +5%',
  },
  d09c: {
    summary: '微粘混动面胶，拧拉与反撕兼备。',
    trait: '破旋强、二跳下扎削重心',
  },
  d64: {
    summary: '高速大孔径涩套，弧线低平脱板极快。',
    trait: '球速 +9%，压缩对手时间',
  },
  raw_pips: {
    summary: '外露颗粒生胶，弹击干脆、过网下沉。',
    trait: '吃转降低 75%，落台急沉',
  },
  blue_h3: {
    summary: '蓝海绵灌油特制，金声透板与暴冲兼具。',
    trait: '球速 +8%、旋转 +22%',
  },
  long_pips: {
    summary: '倒板奇袭长胶，借转反旋带蝴蝶飘。',
    trait: '115% 反转来球旋转并晃动',
  },
  anti_spin: {
    summary: '零摩擦镜面防弧，彻底免疫来球旋转。',
    trait: '卸力吸短成贴网死球',
  },
};

const SHORT_THEME_DESC: Record<TableThemeId, string> = {
  olympic: '深海蓝磨砂台面，国际大赛标准氛围。',
  emerald: '复古翠绿台面，柔和暖金俱乐部灯光。',
  cyber: '暗夜青边线，未来霓虹竞技氛围。',
  grandslam: '黑曜石台面配香槟金边线，总决赛质感。',
};

const SHORT_SKILL_DESC: Record<string, string> = {
  trick_shot: '反方向假动作急拐，晃开对手重心。',
  frost_chop: '极强下旋短球，落台倒跳并迟滞 2.4s。',
  gravity_well: '精准砸向侧边白线棱角，重创 45 重心。',
  net_cord_magic: '极低净空擦网坠落，形成贴网滚球。',
  banana_flick: '复合侧上旋拧拉，二跳向外剧烈逃逸。',
  power_counter: '3.8s 放大救球半径并借力极速反拉。',
  bullet_time: '全场放缓至 0.42×，自身保持常速击球。',
  guard_shield: '14s 远台护盾，漏球时自动救高球。',
  auto_paddle: '自动使用当前装备底板的专属必杀。',
  ult_classic: '大角度强上旋重炮，落台前冲。',
  ult_cyber: '短暂心流时缓配合直线高速弹击。',
  ult_dragon: '高破防内置重炮，重创对手重心令其步法失衡。',
  ult_frost: '极低贴地强下旋，冻结对手步法。',
  ult_phantom: '极限外拐侧上旋，二跳逃逸出界线。',
  ult_gold: '极限角超碳绝杀，释放后返还 25 能量。',
};

export class DialogsManager {
  private tourDialog = document.getElementById('tour-dialog') as HTMLDialogElement;
  private loadoutDialog = document.getElementById('loadout-dialog') as HTMLDialogElement;
  private rogueDraftDialog = document.getElementById('rogue-draft-dialog') as HTMLDialogElement;
  private armoryDialog = document.getElementById('armory-dialog') as HTMLDialogElement;
  private profileDialog = document.getElementById('profile-dialog') as HTMLDialogElement;
  private guideDialog = document.getElementById('guide-dialog') as HTMLDialogElement;
  private pauseDialog = document.getElementById('pause-dialog') as HTMLDialogElement;
  private resultDialog = document.getElementById('result-dialog') as HTMLDialogElement;
  private versusDialog = document.getElementById('versus-dialog') as HTMLDialogElement;
  private lanDialog = document.getElementById('lan-dialog') as HTMLDialogElement;
  private lanActiveUrl = '';
  private lastResultMode: MatchResultSummary['mode'] | null = null;

  private pendingNextStage: number | null = null;
  private nextTourTimer: number | null = null;

  private activeArmoryTab: 'blades' | 'rubbers' | 'tables' = 'blades';
  private activeRubberFilter: 'all' | 'inverted' | 'special' = 'all';
  private selectedBladeId: PaddleSkinId = 'classic';
  private selectedRubberId: RubberId = 'h3_neo';
  private selectedThemeId: TableThemeId = 'olympic';
  private previewSide: 'fh' | 'bh' = 'fh';
  private lastProfile: PlayerProfileData | null = null;

  private activeLoadoutSlot: 'slotQ' | 'slotE' | 'slotUlt' = 'slotQ';
  private callbacks: DialogsCallbacks;

  constructor(callbacks: DialogsCallbacks) {
    this.callbacks = callbacks;

    for (const dlg of [
      this.tourDialog,
      this.loadoutDialog,
      this.armoryDialog,
      this.profileDialog,
      this.guideDialog,
      this.pauseDialog,
      this.versusDialog,
      this.lanDialog,
    ]) {
      attachDialogLightDismissFallback(dlg);
    }

    document.getElementById('btn-tour-loadout')?.addEventListener('click', () => {
      this.tourDialog.close();
      if (!this.loadoutDialog.open) this.loadoutDialog.showModal();
    });

    // Armory Level-1 Category Tabs
    const tabBtns = Array.from(this.armoryDialog.querySelectorAll<HTMLButtonElement>('.armory-tab'));
    for (const btn of tabBtns) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as 'blades' | 'rubbers' | 'tables';
        this.activeArmoryTab = tab;
        for (const b of tabBtns) {
          const active = b.dataset.tab === tab;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        }
        document.getElementById('armory-rubber-filter')?.classList.toggle('hidden', tab !== 'rubbers');
        if (this.lastProfile) this.renderArmory(this.lastProfile);
      });
    }

    // Armory Level-2 Rubber Sub-filter
    const filterBtns = Array.from(this.armoryDialog.querySelectorAll<HTMLButtonElement>('.filter-chip'));
    for (const btn of filterBtns) {
      btn.addEventListener('click', () => {
        const filter = (btn.dataset.filter as 'all' | 'inverted' | 'special') ?? 'all';
        this.activeRubberFilter = filter;
        for (const b of filterBtns) b.classList.toggle('active', b.dataset.filter === filter);
        if (this.lastProfile) this.renderArmory(this.lastProfile);
      });
    }

    // Loadout Level-1 Slot Tabs
    const slotBtns = Array.from(this.loadoutDialog.querySelectorAll<HTMLButtonElement>('.loadout-slot-tab'));
    const slotPanels = Array.from(this.loadoutDialog.querySelectorAll<HTMLElement>('[data-slot-panel]'));
    for (const btn of slotBtns) {
      btn.addEventListener('click', () => {
        const slot = (btn.dataset.slot as 'slotQ' | 'slotE' | 'slotUlt') ?? 'slotQ';
        this.activeLoadoutSlot = slot;
        for (const b of slotBtns) {
          const active = b.dataset.slot === slot;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        }
        for (const p of slotPanels) {
          p.classList.toggle('hidden', p.dataset.slotPanel !== slot);
        }
      });
    }

    // Profile Tabs
    this.bindSimpleTabs(this.profileDialog, 'data-profile-tab', 'data-profile-panel');
    // Guide Tabs
    this.bindSimpleTabs(this.guideDialog, 'data-guide-tab', 'data-guide-panel');
    // LAN Tabs
    this.bindSimpleTabs(this.lanDialog, 'data-lan-tab', 'data-lan-panel');
    this.bindLanDialogHandlers();

    document.getElementById('btn-rogue-endless')?.addEventListener('click', () => {
      this.rogueDraftDialog.close();
      callbacks.onEnterRogueEndless?.();
    });
    document.getElementById('btn-rogue-cashout')?.addEventListener('click', () => {
      this.rogueDraftDialog.close();
      callbacks.onCashOutRogue?.();
    });
    this.rogueDraftDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
    });

    document.getElementById('btn-versus-start')?.addEventListener('click', () => {
      const pts = Number((document.getElementById('opt-versus-points') as HTMLSelectElement).value);
      const layout = (document.getElementById('opt-versus-layout') as HTMLSelectElement).value as 'mouse' | 'camera';
      this.versusDialog.close();
      callbacks.onStartVersus?.({
        targetPoints: pts === 5 ? 5 : 11,
        leftSideControl: layout === 'camera' ? 'camera' : 'mouse',
      });
    });

    this.resultDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.clearNextTourTimer();
      this.resultDialog.close();
      callbacks.onReturnLobby();
    });
    this.resultDialog.addEventListener('close', () => {
      this.clearNextTourTimer();
      this.resultDialog.returnValue = '';
    });

    this.pauseDialog.addEventListener('close', () => {
      callbacks.onPauseResume();
    });

    document.getElementById('btn-pause-resume')?.addEventListener('click', () => {
      this.pauseDialog.close();
      callbacks.onPauseResume();
    });
    document.getElementById('btn-pause-restart')?.addEventListener('click', () => {
      this.pauseDialog.close();
      callbacks.onPauseRestart();
    });
    document.getElementById('btn-pause-settings')?.addEventListener('click', () => {
      callbacks.onPauseOpenSettings();
    });
    document.getElementById('btn-pause-lobby')?.addEventListener('click', () => {
      this.pauseDialog.close();
      callbacks.onReturnLobby();
    });
    document.getElementById('btn-pause-quit')?.addEventListener('click', () => {
      callbacks.onQuitApp?.();
    });

    document.getElementById('btn-res-next-tour')?.addEventListener('click', () => {
      const next = this.pendingNextStage;
      this.clearNextTourTimer();
      this.resultDialog.close();
      if (next !== null) callbacks.onResultNextTour(next);
    });
    document.getElementById('btn-res-replay')?.addEventListener('click', () => {
      this.clearNextTourTimer();
      this.resultDialog.close();
      if (this.lastResultMode === 'lan' && this.callbacks.onLanRematch) {
        this.callbacks.onLanRematch();
      } else {
        callbacks.onResultReplay();
      }
    });
    document.getElementById('btn-res-lobby')?.addEventListener('click', () => {
      this.clearNextTourTimer();
      this.resultDialog.close();
      callbacks.onReturnLobby();
    });
  }

  private bindSimpleTabs(root: HTMLElement, tabAttr: string, panelAttr: string): void {
    const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>(`[${tabAttr}]`));
    const panels = Array.from(root.querySelectorAll<HTMLElement>(`[${panelAttr}]`));
    for (const tab of tabs) {
      tab.addEventListener('click', () => {
        const key = tab.getAttribute(tabAttr);
        for (const t of tabs) {
          const active = t.getAttribute(tabAttr) === key;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        }
        for (const p of panels) {
          p.classList.toggle('hidden', p.getAttribute(panelAttr) !== key);
        }
      });
    }
  }

  private clearNextTourTimer(): void {
    if (this.nextTourTimer !== null) {
      window.clearInterval(this.nextTourTimer);
      this.nextTourTimer = null;
    }
  }

  openTourSelector(profile: PlayerProfileData): void {
    const list = document.getElementById('tour-stages-list')!;
    list.innerHTML = '';

    for (const stage of TOURNAMENT_STAGES) {
      const unlocked = stage.stage <= profile.unlockedTourStage;
      const cleared = profile.completedTourStages.includes(stage.stage);
      const isCurrent = stage.stage === profile.unlockedTourStage && !cleared;

      const item = document.createElement('div');
      item.className = `tour-item${unlocked ? '' : ' locked'}${isCurrent ? ' current' : ''}`;

      const info = document.createElement('div');
      info.className = 'tour-info';
      const h3 = document.createElement('h3');
      h3.textContent = `${stage.title} · ${stage.rivalName}${cleared ? '（已通关）' : ''}`;
      const weak = getSpinStyleWeakness(stage.spinStyle);
      const p = document.createElement('p');
      const boLabel = `BO${stage.bestOfGames}`;
      p.textContent = `${stage.rivalTitle} · 弱点：${weak.label} · ${boLabel} / ${stage.targetPoints}分 · 奖励 +${stage.rewardCoins} CR`;
      info.append(h3, p);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = unlocked ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
      btn.disabled = !unlocked;
      btn.textContent = unlocked ? '挑战' : '未解锁';
      if (unlocked) {
        btn.addEventListener('click', () => {
          this.tourDialog.close();
          this.callbacks.onSelectTourStage(stage.stage);
        });
      }

      item.append(info, btn);
      list.appendChild(item);
    }

    if (!this.tourDialog.open) this.tourDialog.showModal();
  }

  openArmory(profile: PlayerProfileData): void {
    this.selectedBladeId = profile.equippedPaddle;
    this.selectedRubberId = profile.forehandRubber ?? 'h3_neo';
    this.selectedThemeId = profile.equippedTheme;
    this.renderArmory(profile);
    if (!this.armoryDialog.open) this.armoryDialog.showModal();
  }

  renderArmory(profile: PlayerProfileData, feedbackMsg?: string): void {
    this.lastProfile = profile;
    document.getElementById('armory-coins')!.textContent = String(profile.coins);
    const noteEl = document.getElementById('armory-feedback')!;
    if (feedbackMsg) noteEl.textContent = feedbackMsg;

    // Sync compact equipped summary bar
    const curBlade = getPaddleSkin(profile.equippedPaddle);
    const curFh = getRubberSheet(profile.forehandRubber ?? 'h3_neo');
    const curBh = getRubberSheet(profile.backhandRubber ?? 't05');
    const curTheme = getTableTheme(profile.equippedTheme);
    const wbBlade = document.getElementById('wb-blade-name');
    if (wbBlade) wbBlade.textContent = curBlade.name.split('·')[0].trim();
    const wbFhName = document.getElementById('wb-fh-name');
    if (wbFhName) wbFhName.textContent = curFh.codeLabel;
    const wbBhName = document.getElementById('wb-bh-name');
    if (wbBhName) wbBhName.textContent = curBh.codeLabel;
    const wbTheme = document.getElementById('wb-theme-name');
    if (wbTheme) wbTheme.textContent = curTheme.name;
    const wbFhSw = document.getElementById('wb-fh-swatch') as HTMLElement | null;
    if (wbFhSw) wbFhSw.style.background = curFh.faceColor;
    const wbBhSw = document.getElementById('wb-bh-swatch') as HTMLElement | null;
    if (wbBhSw) wbBhSw.style.background = curBh.faceColor;

    document.getElementById('armory-rubber-filter')?.classList.toggle('hidden', this.activeArmoryTab !== 'rubbers');

    const listEl = document.getElementById('armory-list')!;
    const detailEl = document.getElementById('armory-detail')!;
    listEl.innerHTML = '';
    detailEl.innerHTML = '';

    if (this.activeArmoryTab === 'blades') {
      this.renderBladesTab(profile, listEl, detailEl, noteEl);
    } else if (this.activeArmoryTab === 'rubbers') {
      this.renderRubbersTab(profile, listEl, detailEl, noteEl);
    } else {
      this.renderTablesTab(profile, listEl, detailEl, noteEl);
    }
  }

  private renderBladesTab(
    profile: PlayerProfileData,
    listEl: HTMLElement,
    detailEl: HTMLElement,
    noteEl: HTMLElement,
  ): void {
    for (const skin of PADDLE_SKINS) {
      const owned = profile.unlockedPaddles.includes(skin.id);
      const equipped = profile.equippedPaddle === skin.id;
      const selected = this.selectedBladeId === skin.id;

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `armory-list-row${selected ? ' selected' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(selected));

      const shortName = skin.name.split('·')[0].trim();
      const badgeClass = equipped ? 'equipped' : owned ? '' : 'price';
      const badgeText = equipped ? '使用中' : owned ? '已拥有' : `${skin.price} CR`;

      row.innerHTML = `
        ${renderMiniBladeIconSvg(skin)}
        <span class="list-row-text">
          <span class="list-row-name">${shortName}</span>
          <span class="list-row-sub">${skin.trait.archetype}</span>
        </span>
        <span class="list-row-badge ${badgeClass}">${badgeText}</span>
      `;
      row.addEventListener('click', () => {
        this.selectedBladeId = skin.id;
        this.renderArmory(profile);
      });
      listEl.appendChild(row);
    }

    const skin = getPaddleSkin(this.selectedBladeId);
    const fhRubber = getRubberSheet(profile.forehandRubber ?? 'h3_neo');
    const bhRubber = getRubberSheet(profile.backhandRubber ?? 't05');
    const owned = profile.unlockedPaddles.includes(skin.id);
    const equipped = profile.equippedPaddle === skin.id;
    const shortInfo = SHORT_BLADE_DESC[skin.id];

    const statBars = [
      ['速度', skin.trait.stats.speed, ''],
      ['旋转', skin.trait.stats.spin, 'gold'],
      ['控制', skin.trait.stats.control, 'ok'],
      ['底劲', skin.trait.stats.power, 'info'],
    ]
      .map(
        ([lbl, val, cls]) =>
          `<div class="detail-stat-row"><span>${lbl}</span><div class="detail-stat-track"><div class="detail-stat-fill ${cls}" style="width:${val}%"></div></div><span class="detail-stat-val">${val}</span></div>`,
      )
      .join('');

    detailEl.innerHTML = `
      <div class="detail-top">
        <div class="detail-hero-grid">
          <div class="paddle-stage-card">
            ${renderRealisticPaddleSvg(skin, fhRubber, bhRubber, this.previewSide, `armory-blade-${skin.id}`)}
            <button type="button" class="paddle-flip-btn" data-flip-side>
              ${this.previewSide === 'fh' ? '正手 FH' : '反手 BH'} · 翻面
            </button>
          </div>
          <div class="detail-hero-info">
            <div class="detail-title-group">
              <h2>${skin.name}</h2>
              <div class="detail-tags">
                <span class="status-tag">${skin.trait.archetype}</span>
                ${equipped ? '<span class="status-tag tag-ok">当前使用</span>' : ''}
              </div>
            </div>
            <p class="detail-tagline">${shortInfo.summary}</p>
            <div class="detail-stats">${statBars}</div>
          </div>
        </div>
        <div class="detail-specs">
          <div class="spec-row"><span class="spec-label">被动</span><span class="spec-value">${shortInfo.passive}</span></div>
          <div class="spec-row"><span class="spec-label">必杀</span><span class="spec-value">${skin.trait.ultimateName} · ${shortInfo.ult}</span></div>
        </div>
      </div>
      <div class="detail-actions"></div>
    `;

    detailEl.querySelector('[data-flip-side]')?.addEventListener('click', () => {
      this.previewSide = this.previewSide === 'fh' ? 'bh' : 'fh';
      this.renderArmory(profile);
    });

    const actions = detailEl.querySelector('.detail-actions')!;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = equipped ? 'btn btn-secondary' : 'btn btn-primary';
    btn.disabled = equipped;
    btn.textContent = equipped ? '当前已装配' : owned ? '装配底板' : `解锁并装配 · ${skin.price} CR`;
    btn.addEventListener('click', () => {
      const res = this.callbacks.onBuyOrEquipPaddle(skin.id);
      if (!res.ok && res.reason) {
        noteEl.textContent = res.reason;
      } else {
        noteEl.textContent = `已装配底板「${skin.name}」`;
      }
    });
    actions.appendChild(btn);
  }

  private renderRubbersTab(
    profile: PlayerProfileData,
    listEl: HTMLElement,
    detailEl: HTMLElement,
    noteEl: HTMLElement,
  ): void {
    const unlockedRubbers = profile.unlockedRubbers ?? ['h3_neo', 't05'];
    const filtered = RUBBER_SHEETS.filter((r) => {
      if (this.activeRubberFilter === 'inverted') return r.surfaceKind === 'inverted';
      if (this.activeRubberFilter === 'special') return r.surfaceKind !== 'inverted';
      return true;
    });

    if (!filtered.some((r) => r.id === this.selectedRubberId) && filtered.length > 0) {
      this.selectedRubberId = filtered[0].id;
    }

    for (const rub of filtered) {
      const owned = unlockedRubbers.includes(rub.id);
      const onFh = (profile.forehandRubber ?? 'h3_neo') === rub.id;
      const onBh = (profile.backhandRubber ?? 't05') === rub.id;
      const selected = this.selectedRubberId === rub.id;

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `armory-list-row${selected ? ' selected' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(selected));

      let badgeClass = owned ? '' : 'price';
      let badgeText = owned ? '已拥有' : `${rub.price} CR`;
      if (onFh && onBh) {
        badgeClass = 'equipped';
        badgeText = 'FH / BH';
      } else if (onFh) {
        badgeClass = 'fh';
        badgeText = '正手 FH';
      } else if (onBh) {
        badgeClass = 'bh';
        badgeText = '反手 BH';
      }

      const [nameLeft, nameRight] = rub.name.split('·').map((s) => s.trim());
      const displayLabel =
        nameLeft && nameLeft.toUpperCase() !== rub.codeLabel.toUpperCase()
          ? `${rub.codeLabel} · ${nameLeft}`
          : nameRight
            ? `${rub.codeLabel} · ${nameRight}`
            : rub.codeLabel;

      row.innerHTML = `
        <span class="list-swatch" style="background:${rub.faceColor};border-color:${rub.spongeColor};"></span>
        <span class="list-row-text">
          <span class="list-row-name">${displayLabel}</span>
          <span class="list-row-sub">${rub.categoryLabel}</span>
        </span>
        <span class="list-row-badge ${badgeClass}">${badgeText}</span>
      `;
      row.addEventListener('click', () => {
        this.selectedRubberId = rub.id;
        this.renderArmory(profile);
      });
      listEl.appendChild(row);
    }

    const rub = getRubberSheet(this.selectedRubberId);
    const curBlade = getPaddleSkin(profile.equippedPaddle);
    const curFh = this.previewSide === 'fh' ? rub : getRubberSheet(profile.forehandRubber ?? 'h3_neo');
    const curBh = this.previewSide === 'bh' ? rub : getRubberSheet(profile.backhandRubber ?? 't05');
    const owned = unlockedRubbers.includes(rub.id);
    const onFh = (profile.forehandRubber ?? 'h3_neo') === rub.id;
    const onBh = (profile.backhandRubber ?? 't05') === rub.id;
    const shortInfo = SHORT_RUBBER_DESC[rub.id];

    const statBars = [
      ['速度', rub.stats.speed, ''],
      ['旋转', rub.stats.spin, 'gold'],
      ['控制', rub.stats.control, 'ok'],
      ['诡变', rub.stats.deception, 'info'],
    ]
      .map(
        ([lbl, val, cls]) =>
          `<div class="detail-stat-row"><span>${lbl}</span><div class="detail-stat-track"><div class="detail-stat-fill ${cls}" style="width:${val}%"></div></div><span class="detail-stat-val">${val}</span></div>`,
      )
      .join('');

    detailEl.innerHTML = `
      <div class="detail-top">
        <div class="detail-hero-grid">
          <div class="paddle-stage-card">
            ${renderRealisticPaddleSvg(curBlade, curFh, curBh, this.previewSide, `armory-rub-${rub.id}`)}
            <button type="button" class="paddle-flip-btn" data-flip-side>
              ${this.previewSide === 'fh' ? '试贴正手 FH' : '试贴反手 BH'} · 翻面
            </button>
          </div>
          <div class="detail-hero-info">
            <div class="detail-title-group">
              <h2>${rub.name}</h2>
              <div class="detail-tags">
                <span class="status-tag">${rub.codeLabel}</span>
                <span class="status-tag">${rub.categoryLabel}</span>
                ${onFh ? '<span class="status-tag tag-accent">正手使用</span>' : ''}
                ${onBh ? '<span class="status-tag tag-info">反手使用</span>' : ''}
              </div>
            </div>
            <p class="detail-tagline">${shortInfo.summary}</p>
            <div class="detail-stats">${statBars}</div>
          </div>
        </div>
        <div class="detail-specs">
          <div class="spec-row"><span class="spec-label">特性</span><span class="spec-value">${shortInfo.trait}</span></div>
          <div class="spec-row"><span class="spec-label">倒板</span><span class="spec-value">对局中按 R 键互换正反手胶皮</span></div>
        </div>
      </div>
      <div class="detail-actions"></div>
    `;

    detailEl.querySelector('[data-flip-side]')?.addEventListener('click', () => {
      this.previewSide = this.previewSide === 'fh' ? 'bh' : 'fh';
      this.renderArmory(profile);
    });

    const actions = detailEl.querySelector('.detail-actions')!;
    const fhBtn = document.createElement('button');
    fhBtn.type = 'button';
    fhBtn.className = onFh ? 'btn btn-secondary' : 'btn btn-primary';
    fhBtn.disabled = onFh;
    fhBtn.textContent = onFh ? '正手使用中' : owned ? '贴正手 FH' : `解锁 · 贴 FH (${rub.price} CR)`;
    fhBtn.addEventListener('click', () => {
      const res = this.callbacks.onBuyOrEquipRubber?.(rub.id, 'fh');
      if (res && !res.ok && res.reason) noteEl.textContent = res.reason;
      else noteEl.textContent = `已将「${rub.codeLabel}」贴至正手 FH`;
    });

    const bhBtn = document.createElement('button');
    bhBtn.type = 'button';
    bhBtn.className = onBh ? 'btn btn-secondary' : 'btn btn-secondary';
    bhBtn.disabled = onBh;
    bhBtn.textContent = onBh ? '反手使用中' : owned ? '贴反手 BH' : `解锁 · 贴 BH (${rub.price} CR)`;
    bhBtn.addEventListener('click', () => {
      const res = this.callbacks.onBuyOrEquipRubber?.(rub.id, 'bh');
      if (res && !res.ok && res.reason) noteEl.textContent = res.reason;
      else noteEl.textContent = `已将「${rub.codeLabel}」贴至反手 BH`;
    });

    actions.append(fhBtn, bhBtn);
  }

  private renderTablesTab(
    profile: PlayerProfileData,
    listEl: HTMLElement,
    detailEl: HTMLElement,
    noteEl: HTMLElement,
  ): void {
    for (const theme of TABLE_THEMES) {
      const owned = profile.unlockedThemes.includes(theme.id);
      const equipped = profile.equippedTheme === theme.id;
      const selected = this.selectedThemeId === theme.id;

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `armory-list-row${selected ? ' selected' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(selected));

      const badgeClass = equipped ? 'equipped' : owned ? '' : 'price';
      const badgeText = equipped ? '使用中' : owned ? '已拥有' : `${theme.price} CR`;

      row.innerHTML = `
        <span class="list-swatch" style="background:${theme.tableTopMid};border-color:${theme.lineColor};"></span>
        <span class="list-row-text">
          <span class="list-row-name">${theme.name}</span>
          <span class="list-row-sub">球台与地胶配色</span>
        </span>
        <span class="list-row-badge ${badgeClass}">${badgeText}</span>
      `;
      row.addEventListener('click', () => {
        this.selectedThemeId = theme.id;
        this.renderArmory(profile);
      });
      listEl.appendChild(row);
    }

    const theme = getTableTheme(this.selectedThemeId);
    const owned = profile.unlockedThemes.includes(theme.id);
    const equipped = profile.equippedTheme === theme.id;

    detailEl.innerHTML = `
      <div class="detail-top">
        <div class="detail-header">
          <span class="detail-swatch" style="background:${theme.tableTopMid};border-color:${theme.lineColor};"></span>
          <div class="detail-title-group">
            <h2>${theme.name}</h2>
            <div class="detail-tags">
              <span class="status-tag">赛场主题</span>
              ${equipped ? '<span class="status-tag tag-ok">当前使用</span>' : ''}
            </div>
          </div>
        </div>
        <p class="detail-tagline">${SHORT_THEME_DESC[theme.id]}</p>
        <div class="theme-preview-strip">
          <div class="theme-swatch-card" style="background:${theme.tableTopMid};border-color:${theme.lineColor};">台面色</div>
          <div class="theme-swatch-card" style="background:${theme.courtColor};border-color:${theme.stripColor};">地胶色</div>
        </div>
      </div>
      <div class="detail-actions"></div>
    `;

    const actions = detailEl.querySelector('.detail-actions')!;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = equipped ? 'btn btn-secondary' : 'btn btn-primary';
    btn.disabled = equipped;
    btn.textContent = equipped ? '当前已启用' : owned ? '启用赛场' : `解锁并启用 · ${theme.price} CR`;
    btn.addEventListener('click', () => {
      const res = this.callbacks.onBuyOrEquipTheme(theme.id);
      if (!res.ok && res.reason) {
        noteEl.textContent = res.reason;
      } else {
        noteEl.textContent = `已启用赛场「${theme.name}」`;
      }
    });
    actions.appendChild(btn);
  }

  openProfile(profile: PlayerProfileData, level: number): void {
    const statsGrid = document.getElementById('profile-stats-grid')!;
    const winRate =
      profile.stats.matchesPlayed > 0
        ? `${Math.round((profile.stats.matchesWon / profile.stats.matchesPlayed) * 100)}%`
        : '--%';

    const entries: Array<[string, string]> = [
      ['生涯等级', `Lv.${level}`],
      ['胜场 / 胜率', `${profile.stats.matchesWon} 胜 · ${winRate}`],
      ['最高球速', `${profile.stats.maxSpeedKmh} km/h`],
      ['最高转速', `${profile.stats.maxSpinRev} r/s`],
      ['最长对拉', `${profile.stats.longestRally} 拍`],
      ['街机最高', `${profile.stats.arcadeHighScore}`],
    ];

    statsGrid.innerHTML = '';
    for (const [label, val] of entries) {
      const box = document.createElement('div');
      box.className = 'mini-stat-box';
      const s = document.createElement('span');
      s.textContent = label;
      const st = document.createElement('strong');
      st.textContent = val;
      box.append(s, st);
      statsGrid.appendChild(box);
    }

    document.getElementById('ach-count')!.textContent =
      `${profile.unlockedAchievements.length}/${ACHIEVEMENTS.length}`;
    const achList = document.getElementById('achievements-list')!;
    achList.innerHTML = '';
    ACHIEVEMENTS.forEach((ach, idx) => {
      const unlocked = profile.unlockedAchievements.includes(ach.id);
      const card = document.createElement('div');
      card.className = `ach-card${unlocked ? ' unlocked' : ''}`;
      card.innerHTML = `
        <span class="ach-index">${String(idx + 1).padStart(2, '0')}</span>
        <div class="ach-body">
          <div class="ach-title">
            <span>${ach.name}</span>
            <span class="ach-reward">${unlocked ? '已达成' : `+${ach.rewardCoins} CR`}</span>
          </div>
          <div class="ach-desc">${ach.description}</div>
        </div>
      `;
      achList.appendChild(card);
    });

    if (!this.profileDialog.open) this.profileDialog.showModal();
  }

  openGuide(): void {
    if (!this.guideDialog.open) this.guideDialog.showModal();
  }

  openPause(): void {
    if (!this.pauseDialog.open) this.pauseDialog.showModal();
  }

  closePause(): void {
    if (this.pauseDialog.open) this.pauseDialog.close();
  }

  openVersusSetup(): void {
    if (!this.versusDialog.open) this.versusDialog.showModal();
  }

  openLoadout(loadout: SkillLoadout): void {
    this.renderLoadout(loadout);
    if (!this.loadoutDialog.open) this.loadoutDialog.showModal();
  }

  renderLoadout(loadout: SkillLoadout = DEFAULT_SKILL_LOADOUT): void {
    const qSkill = TACTICAL_SKILLS.find((s) => s.id === loadout.slotQ) ?? TACTICAL_SKILLS[0];
    const eSkill = TACTICAL_SKILLS.find((s) => s.id === loadout.slotE) ?? TACTICAL_SKILLS[1];
    const uSkill = ULTIMATE_SKILLS.find((u) => u.id === loadout.slotUlt) ?? ULTIMATE_SKILLS[0];

    const qPrev = document.getElementById('slot-q-preview');
    if (qPrev) qPrev.textContent = qSkill.name;
    const ePrev = document.getElementById('slot-e-preview');
    if (ePrev) ePrev.textContent = eSkill.name;
    const uPrev = document.getElementById('slot-ult-preview');
    if (uPrev) uPrev.textContent = uSkill.name;

    const qGrid = document.getElementById('loadout-q-grid')!;
    const eGrid = document.getElementById('loadout-e-grid')!;
    const uGrid = document.getElementById('loadout-ult-grid')!;

    const renderTac = (container: HTMLElement, slot: 'slotQ' | 'slotE') => {
      container.innerHTML = '';
      for (const s of TACTICAL_SKILLS) {
        const active = loadout[slot] === s.id;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `loadout-card${active ? ' active' : ''}`;
        card.innerHTML = `
          <div class="loadout-card-head">
            <span><em class="skill-glyph" style="font-style:normal;">${s.icon}</em><strong>${s.name}</strong></span>
            <span class="loadout-cost">${s.cost}</span>
          </div>
          <div class="loadout-card-desc">${SHORT_SKILL_DESC[s.id] ?? s.description}</div>
        `;
        card.addEventListener('click', () => {
          const next = this.callbacks.onChangeSkillLoadout?.({ [slot]: s.id });
          if (next) this.renderLoadout(next);
        });
        container.appendChild(card);
      }
    };
    renderTac(qGrid, 'slotQ');
    renderTac(eGrid, 'slotE');

    uGrid.innerHTML = '';
    for (const u of ULTIMATE_SKILLS) {
      const active = loadout.slotUlt === u.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `loadout-card${active ? ' active ult' : ''}`;
      card.innerHTML = `
        <div class="loadout-card-head">
          <span><em class="skill-glyph" style="font-style:normal;">${u.icon}</em><strong>${u.name}</strong></span>
          <span class="loadout-cost">100</span>
        </div>
        <div class="loadout-card-desc">${SHORT_SKILL_DESC[u.id] ?? u.description}</div>
      `;
      card.addEventListener('click', () => {
        const next = this.callbacks.onChangeSkillLoadout?.({ slotUlt: u.id });
        if (next) this.renderLoadout(next);
      });
      uGrid.appendChild(card);
    }

    // Ensure panel visibility matches active slot
    const slotPanels = Array.from(this.loadoutDialog.querySelectorAll<HTMLElement>('[data-slot-panel]'));
    for (const p of slotPanels) {
      p.classList.toggle('hidden', p.dataset.slotPanel !== this.activeLoadoutSlot);
    }
  }

  openRogueDraft(rogue: RogueSnapshot): void {
    const titleEl = document.getElementById('rogue-draft-title')!;
    const pillEl = document.getElementById('rogue-draft-stage-pill')!;
    const subEl = document.getElementById('rogue-draft-sub')!;
    const gridEl = document.getElementById('rogue-draft-grid')!;
    const endlessEl = document.getElementById('rogue-endless-choice')!;

    gridEl.innerHTML = '';
    if (rogue.mainRunClearedPendingChoice) {
      titleEl.textContent = '主线五关已通关';
      pillEl.textContent = '魔王已击败';
      subEl.textContent = '立即结算奖励，或携带当前词条继续无尽挑战。';
      gridEl.classList.add('hidden');
      endlessEl.classList.remove('hidden');
    } else {
      titleEl.textContent = rogue.stage === 1 ? '选择初始词条' : `第 ${rogue.stage} 关词条选择`;
      pillEl.textContent = rogue.isEndless ? `无尽第 ${rogue.stage} 关` : `第 ${rogue.stage}/5 关`;
      subEl.textContent = `对手：${rogue.rivalName}（${rogue.mutatorText}）`;
      gridEl.classList.remove('hidden');
      endlessEl.classList.add('hidden');

      for (const def of rogue.draftChoices) {
        const curStacks = rogue.perks.find((p) => p.def.id === def.id)?.stacks ?? 0;
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `rogue-perk-card rarity-${def.rarity}`;
        card.style.setProperty('--perk-color', def.color);
        const rarityText = def.rarity === 'epic' ? '史诗' : def.rarity === 'rare' ? '稀有' : '普通';
        card.innerHTML = `
          <div class="perk-rarity">${rarityText} · ${curStacks}/${def.maxStacks}</div>
          <div class="perk-name">${def.name}</div>
          <div class="perk-desc">${def.description}</div>
        `;
        card.addEventListener('click', () => {
          this.rogueDraftDialog.close();
          this.callbacks.onPickRoguePerk?.(def.id);
        });
        gridEl.appendChild(card);
      }
    }

    if (!this.rogueDraftDialog.open) this.rogueDraftDialog.showModal();
  }

  private bindLanDialogHandlers(): void {
    const startBtn = document.getElementById('btn-lan-start-host') as HTMLButtonElement | null;
    const stopBtn = document.getElementById('btn-lan-stop-host') as HTMLButtonElement | null;
    const copyBtn = document.getElementById('btn-lan-copy-url') as HTMLButtonElement | null;
    const joinBtn = document.getElementById('btn-lan-join') as HTMLButtonElement | null;
    const hostErr = document.getElementById('lan-host-error');
    const hostSetup = document.getElementById('lan-host-setup');
    const hostWaiting = document.getElementById('lan-host-waiting');
    const joinStatus = document.getElementById('lan-join-status');

    startBtn?.addEventListener('click', async () => {
      if (!this.callbacks.onStartLanHost) return;
      hostErr?.classList.add('hidden');
      startBtn.disabled = true;
      startBtn.textContent = '正在启动...';
      const hostName = (document.getElementById('input-lan-host-name') as HTMLInputElement).value.trim() || '主机 P1';
      const pts = Number((document.getElementById('opt-lan-points') as HTMLSelectElement).value) === 5 ? 5 : 11;
      const boRaw = Number((document.getElementById('opt-lan-bestof') as HTMLSelectElement).value);
      const bestOfGames: 1 | 3 | 5 = boRaw === 1 ? 1 : boRaw === 5 ? 5 : 3;
      const port = Number((document.getElementById('input-lan-port') as HTMLInputElement).value) || 8765;
      const realisticSpin = (document.getElementById('opt-lan-realistic-spin') as HTMLInputElement).checked;
      const feverEnabled = (document.getElementById('opt-lan-fever') as HTMLInputElement).checked;

      const res = await this.callbacks.onStartLanHost({
        hostName,
        targetPoints: pts,
        bestOfGames,
        realisticSpin,
        feverEnabled,
        port,
      });
      startBtn.disabled = false;
      startBtn.textContent = '启动局域网房间';

      if (!res.ok) {
        if (hostErr) {
          hostErr.textContent = res.error || '启动失败';
          hostErr.classList.remove('hidden');
        }
        return;
      }

      hostSetup?.classList.add('hidden');
      hostWaiting?.classList.remove('hidden');
      const codeChip = document.getElementById('lan-room-code-chip');
      if (codeChip) codeChip.textContent = res.roomCode || '----';
      const urls = res.urls && res.urls.length > 0 ? res.urls : res.primaryUrl ? [res.primaryUrl] : [];
      this.setLanDisplayUrl(urls[0] || `http://127.0.0.1:${res.port || port}`);

      const chipsBox = document.getElementById('lan-ip-chips');
      if (chipsBox) {
        chipsBox.innerHTML = '';
        if (urls.length > 1) {
          chipsBox.classList.remove('hidden');
          urls.forEach((u, idx) => {
            const addr = res.addresses?.[idx];
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `lan-ip-chip${idx === 0 ? ' active' : ''}`;
            chip.textContent = addr ? `${addr.name} (${addr.address})` : u;
            chip.addEventListener('click', () => {
              chipsBox.querySelectorAll('.lan-ip-chip').forEach((el) => el.classList.remove('active'));
              chip.classList.add('active');
              this.setLanDisplayUrl(u);
            });
            chipsBox.appendChild(chip);
          });
        } else {
          chipsBox.classList.add('hidden');
        }
      }
    });

    stopBtn?.addEventListener('click', async () => {
      await this.callbacks.onStopLanHost?.();
      hostWaiting?.classList.add('hidden');
      hostSetup?.classList.remove('hidden');
    });

    copyBtn?.addEventListener('click', async () => {
      if (!this.lanActiveUrl) return;
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(this.lanActiveUrl);
          copied = true;
        }
      } catch {
        copied = false;
      }
      if (!copied) {
        const ta = document.createElement('textarea');
        ta.value = this.lanActiveUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          copied = document.execCommand('copy');
        } catch {
          copied = false;
        }
        document.body.removeChild(ta);
      }
      copyBtn.textContent = copied ? '已复制 ✓' : '请手动复制';
      window.setTimeout(() => {
        copyBtn.textContent = '复制网址';
      }, 1500);
    });

    joinBtn?.addEventListener('click', async () => {
      if (!this.callbacks.onJoinLan) return;
      const rawUrl = (document.getElementById('input-lan-host-url') as HTMLInputElement).value.trim();
      const guestName = (document.getElementById('input-lan-guest-name') as HTMLInputElement).value.trim() || '对手 P2';
      if (!rawUrl) {
        if (joinStatus) {
          joinStatus.textContent = '请输入主机网址，例如 192.168.1.105:8765';
          joinStatus.classList.remove('hidden');
        }
        return;
      }
      let targetOrigin: string;
      try {
        targetOrigin = normalizeHttpUrl(rawUrl);
      } catch {
        if (joinStatus) {
          joinStatus.textContent = '网址格式不正确，请输入 IP:端口';
          joinStatus.classList.remove('hidden');
        }
        return;
      }

      // If running in a browser and joining a different host origin, navigate directly so assets & WS share origin cleanly
      if (
        !window.spinlabDesktop &&
        (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
        targetOrigin !== window.location.origin
      ) {
        window.location.href = targetOrigin;
        return;
      }

      joinBtn.disabled = true;
      joinBtn.textContent = '连接中...';
      if (joinStatus) {
        joinStatus.textContent = '正在连接主机...';
        joinStatus.classList.remove('hidden');
      }
      const wsUrl = buildWsUrlFromHttpOrigin(targetOrigin, 'guest');
      const res = await this.callbacks.onJoinLan(wsUrl, guestName);
      joinBtn.disabled = false;
      joinBtn.textContent = '进入对局';
      if (!res.ok && joinStatus) {
        joinStatus.textContent = res.error || '连接失败';
        joinStatus.classList.remove('hidden');
      }
    });
  }

  private setLanDisplayUrl(url: string): void {
    this.lanActiveUrl = url;
    const urlEl = document.getElementById('lan-primary-url');
    if (urlEl) urlEl.textContent = url;
    const qrBox = document.getElementById('lan-qr-box');
    if (qrBox) {
      try {
        qrBox.innerHTML = renderQrSvg(url, 172);
      } catch {
        qrBox.textContent = '';
      }
    }
  }

  openLanDialog(tab: 'host' | 'join' = 'host', detected?: LanServerStatus | null): void {
    const tabs = Array.from(this.lanDialog.querySelectorAll<HTMLButtonElement>('[data-lan-tab]'));
    const panels = Array.from(this.lanDialog.querySelectorAll<HTMLElement>('[data-lan-panel]'));
    for (const t of tabs) {
      const active = t.dataset.lanTab === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    }
    for (const p of panels) {
      p.classList.toggle('hidden', p.dataset.lanPanel !== tab);
    }

    const detectedBox = document.getElementById('lan-detected-box');
    const hostInput = document.getElementById('input-lan-host-url') as HTMLInputElement | null;
    if (detected && detected.active) {
      detectedBox?.classList.remove('hidden');
      const titleEl = document.getElementById('lan-detected-title');
      const metaEl = document.getElementById('lan-detected-meta');
      if (titleEl) titleEl.textContent = `已检测到 ${detected.hostName} 的房间`;
      if (metaEl) {
        const cfg = detected.config;
        metaEl.textContent = `${cfg?.targetPoints ?? 11} 分制 · BO${cfg?.bestOfGames ?? 3}${cfg?.realisticSpin ? ' · 真实旋转' : ''}`;
      }
      if (hostInput && !hostInput.value) {
        hostInput.value = window.location.origin;
      }
    } else {
      detectedBox?.classList.add('hidden');
    }

    if (!this.lanDialog.open) this.lanDialog.showModal();
  }

  closeLanDialog(): void {
    if (this.lanDialog.open) this.lanDialog.close();
  }

  updateLanStatus(message: string): void {
    const hostTxt = document.getElementById('lan-host-status-text');
    if (hostTxt) hostTxt.textContent = message;
    const joinTxt = document.getElementById('lan-join-status');
    if (joinTxt) {
      joinTxt.textContent = message;
      joinTxt.classList.remove('hidden');
    }
  }

  hasAnyOpenModal(): boolean {
    return (
      this.tourDialog.open ||
      this.loadoutDialog.open ||
      this.rogueDraftDialog.open ||
      this.armoryDialog.open ||
      this.profileDialog.open ||
      this.guideDialog.open ||
      this.pauseDialog.open ||
      this.resultDialog.open ||
      this.versusDialog.open ||
      this.lanDialog.open
    );
  }

  isArmoryOpen(): boolean {
    return this.armoryDialog.open;
  }

  isResultOpen(): boolean {
    return this.resultDialog.open;
  }

  closeResult(): void {
    this.clearNextTourTimer();
    if (this.resultDialog.open) this.resultDialog.close();
  }

  triggerResultPrimary(): void {
    const next = this.pendingNextStage;
    this.clearNextTourTimer();
    if (this.resultDialog.open) this.resultDialog.close();
    if (next !== null) {
      this.callbacks.onResultNextTour(next);
    } else {
      this.callbacks.onResultReplay();
    }
  }

  triggerResultReplay(): void {
    this.triggerResultPrimary();
  }

  openResult(summary: MatchResultSummary): void {
    this.clearNextTourTimer();
    this.lastResultMode = summary.mode;
    document.getElementById('result-headline')!.textContent = summary.headline;
    document.getElementById('result-subtitle')!.textContent = summary.subtitle;
    document.getElementById('result-score')!.textContent = summary.scoreText;
    document.getElementById('res-coins')!.textContent = String(summary.coinsEarned);
    document.getElementById('res-xp')!.textContent = String(summary.xpEarned);
    document.getElementById('res-speed')!.textContent = `${summary.maxSpeedKmh} km/h`;
    document.getElementById('res-spin')!.textContent = `${summary.maxSpinRev} r/s`;
    document.getElementById('res-hl-label')!.textContent = summary.highlightStatLabel;
    document.getElementById('res-hl-val')!.textContent = summary.highlightStatValue;

    const achBox = document.getElementById('res-achievements')!;
    if (summary.newAchievements.length > 0) {
      achBox.innerHTML = summary.newAchievements
        .map((a) => `<div>解锁成就「${a.name}」 · +${a.rewardCoins} CR</div>`)
        .join('');
      achBox.classList.remove('hidden');
    } else {
      achBox.classList.add('hidden');
    }

    this.pendingNextStage = summary.nextTourStage;
    const nextBtn = document.getElementById('btn-res-next-tour')!;
    const replayBtn = document.getElementById('btn-res-replay')!;
    nextBtn.classList.toggle('hidden', summary.nextTourStage === null);

    if (summary.nextTourStage !== null) {
      replayBtn.textContent = '重打本站';
      let sec = 3;
      nextBtn.textContent = `挑战第 ${summary.nextTourStage} 站 (${sec}s)`;
      this.nextTourTimer = window.setInterval(() => {
        sec -= 1;
        if (sec <= 0) {
          const target = this.pendingNextStage;
          this.clearNextTourTimer();
          if (this.resultDialog.open) this.resultDialog.close();
          if (target !== null) this.callbacks.onResultNextTour(target);
        } else {
          nextBtn.textContent = `挑战第 ${summary.nextTourStage} 站 (${sec}s)`;
        }
      }, 1000);
    } else {
      replayBtn.textContent = '再来一局';
    }

    if (!this.resultDialog.open) this.resultDialog.showModal();
  }
}
