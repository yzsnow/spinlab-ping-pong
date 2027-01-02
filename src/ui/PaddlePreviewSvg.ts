import type { BladeShape, PaddleSkin, PaddleSkinId, RubberDef } from '../types';

const BLADE_SHOULDER_MARK: Record<PaddleSkinId, string> = {
  classic: 'KORBEL',
  cyber: 'CYBERSHAPE',
  dragon: 'W968',
  frost: 'MATSUSHITA',
  phantom: 'VISCARIA',
  gold: 'SUPER ZLC',
};

const HANDLE_STRIPE_COLOR: Record<PaddleSkinId, string> = {
  classic: '#4f3a24',
  cyber: '#38bdf8',
  dragon: '#f59e0b',
  frost: '#334e68',
  phantom: '#3b82f6',
  gold: '#eab308',
};

function bladeContourPath(shape: BladeShape): string {
  if (shape === 'cybershape') {
    // Authentic hexagonal / octagonal faceted blade profile
    return 'M 80 18 L 130 18 L 166 72 L 154 148 L 122 186 L 88 186 L 56 148 L 44 72 Z';
  }
  if (shape === 'oversize') {
    // Wide defensive chopper blade profile
    return 'M 105 15 C 148 15 170 48 170 98 C 170 144 150 176 122 186 L 88 186 C 60 176 40 144 40 98 C 40 48 62 15 105 15 Z';
  }
  // Classic competition egg-shaped offensive blade profile
  return 'M 105 16 C 143 16 164 49 164 98 C 164 142 146 175 121 186 L 89 186 C 64 175 46 142 46 98 C 46 49 67 16 105 16 Z';
}

function bladeInnerWoodPath(shape: BladeShape): string {
  if (shape === 'cybershape') {
    return 'M 82 22 L 128 22 L 162 74 L 150 146 L 120 183 L 90 183 L 60 146 L 48 74 Z';
  }
  if (shape === 'oversize') {
    return 'M 105 19 C 145 19 166 51 166 98 C 166 142 147 173 120 183 L 90 183 C 63 173 44 142 44 98 C 44 51 65 19 105 19 Z';
  }
  return 'M 105 20 C 140 20 160 51 160 98 C 160 140 143 172 119 183 L 91 183 C 67 172 50 140 50 98 C 50 51 70 20 105 20 Z';
}

function rubberCutY(shape: BladeShape): number {
  if (shape === 'cybershape') return 160;
  if (shape === 'oversize') return 162;
  return 161;
}

export function renderMiniBladeIconSvg(skin: PaddleSkin): string {
  const shape = skin.trait.shape;
  const headPath =
    shape === 'cybershape'
      ? 'M 12 3 L 20 3 L 26 11 L 24 22 L 19 27 L 13 27 L 8 22 L 6 11 Z'
      : shape === 'oversize'
        ? 'M 16 2 C 23 2 27 7 27 15 C 27 22 23 26 19 27 L 13 27 C 9 26 5 22 5 15 C 5 7 9 2 16 2 Z'
        : 'M 16 3 C 22 3 25 8 25 15 C 25 22 22 26 19 27 L 13 27 C 10 26 7 22 7 15 C 7 8 10 3 16 3 Z';

  return `<svg class="mini-blade-icon" viewBox="0 0 32 38" width="24" height="28" aria-hidden="true">
    <path d="${headPath}" fill="${skin.forehandColor}" stroke="${skin.rimColor}" stroke-width="1.6" />
    <path d="M 10 23 L 22 23 L 19.5 27 L 12.5 27 Z" fill="#c8a77b" opacity="0.92" />
    <path d="M 13.3 26.5 L 18.7 26.5 L 20.1 35.5 C 20.2 36.2 19.6 36.8 18.9 36.8 L 13.1 36.8 C 12.4 36.8 11.8 36.2 11.9 35.5 Z" fill="${skin.handleColor}" stroke="rgba(255,255,255,0.22)" stroke-width="0.9" />
    <line x1="15" y1="27" x2="14.5" y2="36" stroke="${HANDLE_STRIPE_COLOR[skin.id]}" stroke-width="1" />
    <line x1="17" y1="27" x2="17.5" y2="36" stroke="${HANDLE_STRIPE_COLOR[skin.id]}" stroke-width="1" />
  </svg>`;
}

export function renderRealisticPaddleSvg(
  skin: PaddleSkin,
  fhRubber: RubberDef,
  bhRubber: RubberDef,
  side: 'fh' | 'bh',
  uidPrefix: string,
): string {
  const shape = skin.trait.shape;
  const rubber = side === 'fh' ? fhRubber : bhRubber;
  const contour = bladeContourPath(shape);
  const innerWood = bladeInnerWoodPath(shape);
  const cutY = rubberCutY(shape);
  const shoulderText = BLADE_SHOULDER_MARK[skin.id];
  const stripeColor = HANDLE_STRIPE_COLOR[skin.id];
  const sideText = side === 'fh' ? 'FH' : 'BH';
  const safeId = uidPrefix.replace(/[^a-zA-Z0-9_-]/g, '_');

  const pipsPatternDef =
    rubber.surfaceKind === 'pips'
      ? `<pattern id="${safeId}-pips" width="8" height="8" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1.45" fill="rgba(255,255,255,0.16)" />
          <circle cx="2" cy="2.35" r="1.2" fill="rgba(0,0,0,0.28)" />
          <circle cx="6" cy="6" r="1.45" fill="rgba(255,255,255,0.16)" />
          <circle cx="6" cy="6.35" r="1.2" fill="rgba(0,0,0,0.28)" />
        </pattern>`
      : '';

  const surfaceOverlay =
    rubber.surfaceKind === 'pips'
      ? `<rect x="34" y="12" width="142" height="${cutY - 12}" fill="url(#${safeId}-pips)" opacity="0.92" />`
      : rubber.surfaceKind === 'mirror'
        ? `<path d="M 48 118 L 132 16 L 154 16 L 62 134 Z" fill="rgba(255,255,255,0.22)" />
           <path d="M 88 158 L 166 64 L 170 84 L 106 160 Z" fill="rgba(255,255,255,0.11)" />`
        : `<path d="M 52 108 L 122 18 L 142 18 L 66 124 Z" fill="rgba(255,255,255,0.08)" />`;

  return `<svg class="realistic-paddle-svg" viewBox="0 0 210 296" role="img" aria-label="${skin.name} ${sideText} ${rubber.codeLabel}">
    <defs>
      <filter id="${safeId}-shadow" x="-16%" y="-10%" width="132%" height="128%">
        <feDropShadow dx="0" dy="10" stdDeviation="9" flood-color="#000000" flood-opacity="0.48" />
      </filter>
      <linearGradient id="${safeId}-wood" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#b89263" />
        <stop offset="30%" stop-color="#d4b383" />
        <stop offset="68%" stop-color="#c9a473" />
        <stop offset="100%" stop-color="#a88052" />
      </linearGradient>
      <linearGradient id="${safeId}-rubber" x1="15%" y1="0%" x2="88%" y2="100%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.2" />
        <stop offset="34%" stop-color="#ffffff" stop-opacity="0.03" />
        <stop offset="100%" stop-color="#000000" stop-opacity="0.32" />
      </linearGradient>
      <linearGradient id="${safeId}-handle" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="rgba(0,0,0,0.34)" />
        <stop offset="28%" stop-color="rgba(255,255,255,0.16)" />
        <stop offset="56%" stop-color="rgba(255,255,255,0.04)" />
        <stop offset="100%" stop-color="rgba(0,0,0,0.42)" />
      </linearGradient>
      <clipPath id="${safeId}-rubber-clip">
        <path d="${innerWood}" />
        <rect x="30" y="12" width="150" height="${cutY - 12}" />
      </clipPath>
      <clipPath id="${safeId}-face-clip">
        <path d="${innerWood}" />
      </clipPath>
      ${pipsPatternDef}
    </defs>

    <g filter="url(#${safeId}-shadow)">
      <!-- Blade outer edge tape / ply laminate rim -->
      <path d="${contour}" fill="url(#${safeId}-wood)" stroke="${skin.rimColor}" stroke-width="3.2" stroke-linejoin="round" />

      <!-- Natural bare wood shoulder visible below cut rubber -->
      <path d="${innerWood}" fill="url(#${safeId}-wood)" />
      <g clip-path="url(#${safeId}-face-clip)" opacity="0.22" stroke="#6d4c2d" stroke-width="0.8">
        <line x1="60" y1="${cutY}" x2="58" y2="188" />
        <line x1="76" y1="${cutY}" x2="74" y2="188" />
        <line x1="94" y1="${cutY}" x2="93" y2="188" />
        <line x1="114" y1="${cutY}" x2="115" y2="188" />
        <line x1="132" y1="${cutY}" x2="134" y2="188" />
        <line x1="150" y1="${cutY}" x2="152" y2="188" />
      </g>

      <!-- Rubber sheet & exposed colored sponge edge -->
      <g clip-path="url(#${safeId}-face-clip)">
        <rect x="34" y="${cutY - 3.6}" width="142" height="4.8" fill="${rubber.spongeColor}" />
        <rect x="34" y="12" width="142" height="${cutY - 15.2}" fill="${rubber.faceColor}" />
        <rect x="34" y="12" width="142" height="${cutY - 15.2}" fill="url(#${safeId}-rubber)" />
        ${surfaceOverlay}
        <!-- Rubber stamp print near bottom edge -->
        <text
          x="105"
          y="${cutY - 12}"
          text-anchor="middle"
          font-size="8.5"
          font-weight="800"
          letter-spacing="1.4"
          fill="rgba(255,255,255,0.68)"
        >${rubber.codeLabel}</text>
      </g>

      <!-- Blade shoulder model stencil -->
      <text
        x="105"
        y="175"
        text-anchor="middle"
        font-size="${shoulderText.length > 8 ? '6.1' : '7.4'}"
        font-weight="800"
        letter-spacing="${shoulderText.length > 8 ? '0.6' : '1.0'}"
        fill="rgba(42,28,16,0.78)"
      >${shoulderText}</text>

      <!-- Flared (FL) ergonomic wooden handle -->
      <path
        d="M 88 182 L 122 182 C 122 198 119 216 121 236 L 126.5 274 C 127 279 123 283 117 283 L 93 283 C 87 283 83 279 83.5 274 L 89 236 C 91 216 88 198 88 182 Z"
        fill="${skin.handleColor}"
        stroke="rgba(0,0,0,0.45)"
        stroke-width="1.2"
      />
      <!-- Inlaid dual laminate stripes along handle -->
      <path d="M 96 183 L 99 183 L 95 282 L 91.5 282 Z" fill="${stripeColor}" opacity="0.88" />
      <path d="M 111 183 L 114 183 L 118.5 282 L 115 282 Z" fill="${stripeColor}" opacity="0.88" />
      <!-- Subtle cylindrical lighting sheen on handle -->
      <path
        d="M 88 182 L 122 182 C 122 198 119 216 121 236 L 126.5 274 C 127 279 123 283 117 283 L 93 283 C 87 283 83 279 83.5 274 L 89 236 C 91 216 88 198 88 182 Z"
        fill="url(#${safeId}-handle)"
      />
      <!-- Metal butt lens emblem -->
      <ellipse cx="105" cy="256" rx="6.2" ry="12" fill="#181c24" stroke="${skin.rimColor}" stroke-width="1.4" />
      <text
        x="105"
        y="258.5"
        text-anchor="middle"
        font-size="5.6"
        font-weight="800"
        letter-spacing="0.4"
        fill="#f2f4f7"
      >${sideText}</text>
    </g>
  </svg>`;
}
