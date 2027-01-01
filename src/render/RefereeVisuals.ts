import * as THREE from 'three';
import { TABLE_HEIGHT } from '../physics/constants';

/**
 * Low-poly stylized umpire seated on a chair beside the net.
 * Built with strict non-coplanar geometry (zero Z-fighting), no small-part shadow shimmer,
 * HUD-matching flip-card scoreboard (Player LEFT / AI RIGHT), calm rate-limited motion,
 * and anatomically correct arm-raising side for the point winner.
 */
export class RefereeVisuals {
  public readonly group = new THREE.Group();
  private upperBodyGroup = new THREE.Group();
  private headGroup = new THREE.Group();
  private leftArmPivot = new THREE.Group();
  private rightArmPivot = new THREE.Group();
  private flipCanvas: HTMLCanvasElement;
  private flipCtx: CanvasRenderingContext2D;
  private flipTex: THREE.CanvasTexture;

  private signalTimer = 0;
  private signalSide: 'player' | 'ai' | null = null;
  private standing = false;
  private standBlend = 0;
  private lastScoreKey = '';

  constructor(scene: THREE.Scene) {
    // Positioned well clear of the net post (world x = -0.915), facing +X toward table center.
    // Because rotation.y = +PI/2: local -X is world +Z (Player side), local +X is world -Z (AI side).
    this.group.position.set(-1.68, 0, 0);
    this.group.rotation.y = Math.PI / 2;

    const chairMat = new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.48,
      metalness: 0.65,
    });
    const suitMat = new THREE.MeshStandardMaterial({
      color: '#1e3a5f',
      roughness: 0.68,
      metalness: 0.06,
    });
    const shirtMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.72 });
    const skinMat = new THREE.MeshStandardMaterial({ color: '#f1c29b', roughness: 0.66 });
    const hairMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.78 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.8 });
    const goldMat = new THREE.MeshStandardMaterial({ color: '#fbbf24', roughness: 0.35, metalness: 0.7 });

    // ==================== Umpire Chair (Zero Coplanar Faces) ====================
    // seat: x in [-0.21, 0.21], y in [0.56, 0.60], z in [-0.22, 0.14]
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.36), chairMat);
    seat.position.set(0, 0.58, -0.04);
    this.group.add(seat);

    // backrest: strictly narrower, strictly above seat (0.61..1.01), strictly behind seat (-0.265..-0.225)
    const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.40, 0.04), chairMat);
    backrest.position.set(0, 0.81, -0.245);
    this.group.add(backrest);

    // Small rear support struts connecting seat back to backrest
    const strutGeo = new THREE.BoxGeometry(0.025, 0.06, 0.025);
    for (const sx of [-0.16, 0.16]) {
      const strut = new THREE.Mesh(strutGeo, chairMat);
      strut.position.set(sx, 0.59, -0.23);
      this.group.add(strut);
    }

    const legGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.56, 10);
    for (const [lx, lz] of [
      [-0.18, -0.19],
      [0.18, -0.19],
      [-0.18, 0.11],
      [0.18, 0.11],
    ]) {
      const leg = new THREE.Mesh(legGeo, chairMat);
      leg.position.set(lx, 0.28, lz);
      this.group.add(leg);
    }

    // Horizontal footrest bar supporting shoes cleanly
    const footrest = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.03, 0.03), chairMat);
    footrest.position.set(0, 0.21, 0.21);
    this.group.add(footrest);

    const railGeo = new THREE.BoxGeometry(0.024, 0.024, 0.11);
    for (const rx of [-0.18, 0.18]) {
      const rail = new THREE.Mesh(railGeo, chairMat);
      rail.position.set(rx, 0.21, 0.155);
      this.group.add(rail);
    }

    // ==================== Seated Pelvis & Legs (Strictly Separated) ====================
    // pelvis: y in [0.608, 0.688] -> 8mm above seat top (0.60), 12mm below torso base (0.70)
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.18), suitMat);
    pelvis.position.set(0, 0.648, -0.05);
    this.group.add(pelvis);

    const thighGeo = new THREE.BoxGeometry(0.095, 0.085, 0.24);
    const kneeGeo = new THREE.SphereGeometry(0.046, 12, 10);
    const shinGeo = new THREE.CylinderGeometry(0.042, 0.036, 0.36, 10);
    const shoeGeo = new THREE.BoxGeometry(0.09, 0.055, 0.15);

    for (const sx of [-0.082, 0.082]) {
      // thigh: y in [0.6095, 0.6945]
      const thigh = new THREE.Mesh(thighGeo, suitMat);
      thigh.position.set(sx, 0.652, 0.08);
      this.group.add(thigh);

      const knee = new THREE.Mesh(kneeGeo, suitMat);
      knee.position.set(sx, 0.65, 0.20);
      this.group.add(knee);

      const shin = new THREE.Mesh(shinGeo, suitMat);
      shin.position.set(sx, 0.45, 0.20);
      this.group.add(shin);

      // shoe: bottom at 0.2245 resting cleanly on footrest (top 0.225)
      const shoe = new THREE.Mesh(shoeGeo, shoeMat);
      shoe.position.set(sx, 0.252, 0.23);
      this.group.add(shoe);
    }

    // ==================== Upper Body (Pivots at hip y = 0.70) ====================
    this.upperBodyGroup.position.set(0, 0.70, -0.06);
    this.group.add(this.upperBodyGroup);

    const waist = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.115, 0.05, 12), suitMat);
    waist.position.set(0, 0.01, 0);
    this.upperBodyGroup.add(waist);

    // torso: local y in [0.02, 0.38], z in [-0.09, +0.09]
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.36, 0.18), suitMat);
    torso.position.set(0, 0.20, 0);
    this.upperBodyGroup.add(torso);

    // Collar & badge strictly 2mm proud of torso front face (+0.09) -> zero Z-fighting
    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.012), shirtMat);
    collar.position.set(0, 0.33, 0.098);
    this.upperBodyGroup.add(collar);

    const badge = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.052, 0.010), goldMat);
    badge.position.set(-0.08, 0.24, 0.097);
    this.upperBodyGroup.add(badge);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.044, 0.08, 12), skinMat);
    neck.position.set(0, 0.415, 0.005);
    this.upperBodyGroup.add(neck);

    // ==================== Head (Zero Forehead/Eye Z-Fighting) ====================
    this.headGroup.position.set(0, 0.535, 0.005);
    this.upperBodyGroup.add(this.headGroup);

    // head: front face at z = +0.0925
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.195, 0.185), skinMat);
    this.headGroup.add(head);

    // hair: front face at -0.002 + 0.100 = +0.098 (5.5mm strictly proud of head +0.0925!)
    const hair = new THREE.Mesh(new THREE.BoxGeometry(0.200, 0.065, 0.200), hairMat);
    hair.position.set(0, 0.082, -0.002);
    this.headGroup.add(hair);

    // eyes: z in [+0.094, +0.102] (strictly proud of head +0.0925!)
    const eyeGeo = new THREE.BoxGeometry(0.026, 0.026, 0.008);
    const eyeL = new THREE.Mesh(eyeGeo, hairMat);
    eyeL.position.set(-0.042, 0.008, 0.098);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.042;
    this.headGroup.add(eyeL, eyeR);

    // ==================== Articulated Arms with Seamless Joint Spheres ====================
    const buildArm = (pivot: THREE.Group, sideX: number) => {
      pivot.position.set(sideX, 0.33, 0);

      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.050, 12, 10), suitMat);
      pivot.add(shoulder);

      const upperArm = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.035, 0.18, 10), suitMat);
      upperArm.position.set(0, -0.09, 0);
      pivot.add(upperArm);

      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), suitMat);
      elbow.position.set(0, -0.18, 0);
      pivot.add(elbow);

      const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.029, 0.16, 10), suitMat);
      forearm.position.set(0, -0.26, 0);
      pivot.add(forearm);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), skinMat);
      hand.position.set(0, -0.35, 0);
      pivot.add(hand);

      this.upperBodyGroup.add(pivot);
    };

    // local -X = world +Z (Player side); local +X = world -Z (AI side)
    buildArm(this.leftArmPivot, -0.205);
    buildArm(this.rightArmPivot, 0.205);
    this.leftArmPivot.rotation.z = -0.16;
    this.rightArmPivot.rotation.z = 0.16;

    // ==================== Side Table & Physical Flip-Card Scoreboard ====================
    // local z = 0.44 -> world x = -1.24, well clear of net post at x = -0.915
    const sideTable = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.035, 0.24), chairMat);
    sideTable.position.set(0, TABLE_HEIGHT - 0.06, 0.44);
    this.group.add(sideTable);

    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.04, TABLE_HEIGHT - 0.078, 10),
      chairMat,
    );
    pedestal.position.set(0, (TABLE_HEIGHT - 0.078) * 0.5, 0.44);
    this.group.add(pedestal);

    this.flipCanvas = document.createElement('canvas');
    this.flipCanvas.width = 256;
    this.flipCanvas.height = 128;
    this.flipCtx = this.flipCanvas.getContext('2d')!;
    this.flipTex = new THREE.CanvasTexture(this.flipCanvas);
    this.flipTex.colorSpace = THREE.SRGBColorSpace;
    this.updateScore(0, 0);

    const boardMat = new THREE.MeshStandardMaterial({
      map: this.flipTex,
      roughness: 0.4,
      metalness: 0.1,
    });
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.18, 0.03), [
      chairMat,
      chairMat,
      chairMat,
      chairMat,
      boardMat,
      boardMat,
    ]);
    board.position.set(0, TABLE_HEIGHT + 0.055, 0.44);
    board.rotation.y = -0.28;
    this.group.add(board);

    scene.add(this.group);
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  signalPoint(winner: 'player' | 'ai'): void {
    this.signalSide = winner;
    this.signalTimer = 1.6;
  }

  setStanding(standing: boolean): void {
    this.standing = standing;
  }

  updateScore(playerScore: number, aiScore: number): void {
    const key = `${playerScore}:${aiScore}`;
    if (key === this.lastScoreKey) return;
    this.lastScoreKey = key;

    const ctx = this.flipCtx;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 256, 128);

    // Match HUD order: Player score on LEFT (sky blue), AI score on RIGHT (coral)
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(10, 14, 110, 100);
    ctx.fillRect(136, 14, 110, 100);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3;
    ctx.strokeRect(10, 14, 110, 100);
    ctx.strokeStyle = '#fb7185';
    ctx.strokeRect(136, 14, 110, 100);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 64px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(playerScore), 65, 66);
    ctx.fillText(String(aiScore), 191, 66);

    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(10, 62, 110, 3);
    ctx.fillRect(136, 62, 110, 3);

    this.flipTex.needsUpdate = true;
  }

  update(dt: number, ballZ: number, ballActive = true): void {
    if (!this.group.visible) return;

    const safeDt = Math.min(0.05, Math.max(0.001, dt));

    // Calm, rate-limited lean on Match Point / Deuce / Match Over
    const targetStand = this.standing ? 1 : 0;
    const standDiff = targetStand - this.standBlend;
    this.standBlend += THREE.MathUtils.clamp(standDiff * safeDt * 3.0, -0.25 * safeDt, 0.25 * safeDt);
    this.upperBodyGroup.rotation.x = this.standBlend * 0.06;

    // Gentle, jitter-free head tracking (narrow ±0.26 rad arc, max 1.05 rad/s)
    const rawTarget = ballActive ? THREE.MathUtils.clamp(-ballZ * 0.18, -0.26, 0.26) : 0;
    const headDiff = rawTarget - this.headGroup.rotation.y;
    const maxHeadStep = 1.05 * safeDt;
    this.headGroup.rotation.y += THREE.MathUtils.clamp(headDiff * safeDt * 2.5, -maxHeadStep, maxHeadStep);

    // Smooth rate-limited arm signal pointing toward the winner side:
    // leftArmPivot (-X local -> +Z world = Player), rightArmPivot (+X local -> -Z world = AI)
    if (this.signalTimer > 0) {
      this.signalTimer = Math.max(0, this.signalTimer - safeDt);
    }
    const leftTarget = this.signalTimer > 0 && this.signalSide === 'player' ? -2.05 : -0.16;
    const rightTarget = this.signalTimer > 0 && this.signalSide === 'ai' ? 2.05 : 0.16;
    const maxArmStep = 3.2 * safeDt;
    const lDiff = leftTarget - this.leftArmPivot.rotation.z;
    const rDiff = rightTarget - this.rightArmPivot.rotation.z;
    this.leftArmPivot.rotation.z += THREE.MathUtils.clamp(lDiff * safeDt * 6.5, -maxArmStep, maxArmStep);
    this.rightArmPivot.rotation.z += THREE.MathUtils.clamp(rDiff * safeDt * 6.5, -maxArmStep, maxArmStep);
  }
}
