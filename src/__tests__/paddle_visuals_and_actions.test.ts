import { describe, expect, it } from 'vitest';
import { PADDLE_SKINS, RUBBER_SHEETS } from '../progression/catalog';
import { renderMiniBladeIconSvg, renderRealisticPaddleSvg } from '../ui/PaddlePreviewSvg';
import {
  evaluateActionMotion,
  evaluateStancePose,
  getActionDuration,
  type PaddleActionType,
} from '../render/PaddleMotion';

describe('Realistic Paddle SVG Preview & 3D Action Motion', () => {
  it('renders authentic blade silhouettes, sponge color, and stencil marks for all blades and rubbers', () => {
    const defaultFh = RUBBER_SHEETS[0];
    const defaultBh = RUBBER_SHEETS[1];

    for (const skin of PADDLE_SKINS) {
      const mini = renderMiniBladeIconSvg(skin);
      expect(mini).toContain('<svg');
      expect(mini).toContain(skin.rimColor);
      expect(mini).toContain(skin.handleColor);

      const fhSvg = renderRealisticPaddleSvg(skin, defaultFh, defaultBh, 'fh', `t-fh-${skin.id}`);
      const bhSvg = renderRealisticPaddleSvg(skin, defaultFh, defaultBh, 'bh', `t-bh-${skin.id}`);
      expect(fhSvg).toContain(defaultFh.faceColor);
      expect(fhSvg).toContain(defaultFh.spongeColor);
      expect(fhSvg).toContain(defaultFh.codeLabel);
      expect(bhSvg).toContain(defaultBh.faceColor);
      expect(bhSvg).toContain(defaultBh.spongeColor);
      expect(bhSvg).toContain(defaultBh.codeLabel);
    }

    // Pips & mirror surface details
    const blade = PADDLE_SKINS[0];
    const longPips = RUBBER_SHEETS.find((r) => r.id === 'long_pips')!;
    const anti = RUBBER_SHEETS.find((r) => r.id === 'anti_spin')!;
    expect(renderRealisticPaddleSvg(blade, longPips, defaultBh, 'fh', 'lp')).toContain('-pips');
    expect(renderRealisticPaddleSvg(blade, anti, defaultBh, 'fh', 'anti')).toContain('ANTI');
  });

  it('produces valid, distinct, returning-to-rest motion curves for every paddle action', () => {
    const actions: PaddleActionType[] = [
      'serve_toss',
      'serve_topspin',
      'serve_backspin',
      'serve_sidespin',
      'serve_perfect',
      'ultimate',
      'chance_killer',
      'banana_flick',
      'frost_chop',
      'trick_shot',
      'gravity_well',
      'net_cord_magic',
      'power_counter',
      'drop_shot',
      'spin_counter',
      'perfect_timing',
      'drive',
    ];

    for (const act of actions) {
      expect(getActionDuration(act)).toBeGreaterThanOrEqual(0.2);
      const end = evaluateActionMotion(act, 1, 1);
      expect(end.pos.x).toBe(0);
      expect(end.pos.y).toBe(0);
      expect(end.pos.z).toBe(0);
      expect(end.rot.x).toBe(0);
      expect(end.rot.y).toBe(0);
      expect(end.rot.z).toBe(0);

      const mid = evaluateActionMotion(act, 0.3, 1);
      expect(Number.isFinite(mid.pos.z)).toBe(true);
      expect(Number.isFinite(mid.rot.x)).toBe(true);
    }

    // Directional physical sanity checks (whipCurve peaks around t=0.55)
    expect(evaluateActionMotion('ultimate', 0.55, 1).rot.x).toBeGreaterThan(0.4);
    expect(evaluateActionMotion('ultimate', 0.55, 1).pos.z).toBeGreaterThan(0.08);
    expect(evaluateActionMotion('frost_chop', 0.3, 1).rot.x).toBeLessThan(-0.5);
    expect(evaluateActionMotion('serve_backspin', 0.28, 1).rot.x).toBeLessThan(-0.5);
    expect(Math.abs(evaluateActionMotion('banana_flick', 0.34, 1).rot.z)).toBeGreaterThan(0.4);

    // Trick shot feints one way then snaps the opposite way
    const trickEarly = evaluateActionMotion('trick_shot', 0.2, 1).rot.y;
    const trickLate = evaluateActionMotion('trick_shot', 0.72, 1).rot.y;
    expect(trickEarly * trickLate).toBeLessThan(0);
  });

  it('produces distinct serve_toss preparation stances by spin key', () => {
    const back = evaluateStancePose({ phase: 'serve_toss', spinKey: 'backspin', handedness: 'right' }, 0);
    const top = evaluateStancePose({ phase: 'serve_toss', spinKey: 'topspin', handedness: 'right' }, 0);
    const left = evaluateStancePose({ phase: 'serve_toss', spinKey: 'left_sidespin', handedness: 'right' }, 0);
    expect(back.rot.x).toBeLessThan(0);
    expect(top.rot.x).toBeGreaterThan(0);
    expect(Math.abs(left.rot.z)).toBeGreaterThan(0.2);
  });
});
