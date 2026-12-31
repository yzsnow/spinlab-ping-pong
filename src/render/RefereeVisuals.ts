import * as THREE from 'three';
import { TABLE_HEIGHT } from '../physics/constants';

/**
 * Low-poly stylized umpire seated on a chair beside the net,
 * complete with a physical flip-card scoreboard & animated arm signals!
 */
export class RefereeVisuals {
  public readonly group = new THREE.Group();
  private bodyGroup = new THREE.Group();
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
    // Positioned beside the net on the left side facing +X toward the table center
    this.group.position.set(-1.38, 0, 0);
    this.group.rotation.y = Math.PI / 2;

    const chairMat = new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.48,
      metalness: 0.65,
    });
    const suitMat = new THREE.MeshStandardMaterial({
      color: '#1e3a5f',
      roughness: 0.65,
      metalness: 0.08,
    });
    const shirtMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.7 });
    const skinMat = new THREE.MeshStandardMaterial({ color: '#f1c29b', roughness: 0.65 });
    const hairMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.75 });
    const goldMat = new THREE.MeshStandardMaterial({ color: '#fbbf24', roughness: 0.35, metalness: 0.7 });

    // Umpire chair
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.05, 0.42), chairMat);
    seat.position.set(0, 0.56, -0.04);
    seat.castShadow = true;
    this.group.add(seat);

    const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.38, 0.05), chairMat);
    backrest.position.set(0, 0.77, -0.22);
    backrest.castShadow = true;
    this.group.add(backrest);

    const legGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.56, 8);
    for (const [lx, lz] of [
      [-0.17, -0.21],
      [0.17, -0.21],
      [-0.17, 0.13],
      [0.17, 0.13],
    ]) {
      const leg = new THREE.Mesh(legGeo, chairMat);
      leg.position.set(lx, 0.28, lz);
      this.group.add(leg);
    }

    // Referee body group (shifts smoothly upward when standing on Match Point!)
    this.bodyGroup.position.set(0, 0.58, -0.04);
    this.group.add(this.bodyGroup);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.40, 0.20), suitMat);
    torso.position.set(0, 0.34, 0);
    torso.castShadow = true;
    this.bodyGroup.add(torso);

    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.21), shirtMat);
    collar.position.set(0, 0.50, 0.01);
    this.bodyGroup.add(collar);

    const badge = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.06, 0.02), goldMat);
    badge.position.set(-0.08, 0.40, 0.105);
    this.bodyGroup.add(badge);

    // Legs
    const legMeshL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.26, 0.14), suitMat);
    legMeshL.position.set(-0.08, 0.09, 0.08);
    const legMeshR = legMeshL.clone();
    legMeshR.position.x = 0.08;
    this.bodyGroup.add(legMeshL, legMeshR);

    // Head (tracks ball Z during rallies)
    this.headGroup.position.set(0, 0.67, 0.02);
    this.bodyGroup.add(this.headGroup);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.22, 0.20), skinMat);
    head.castShadow = true;
    this.headGroup.add(head);
    const hair = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.08, 0.21), hairMat);
    hair.position.set(0, 0.09, -0.01);
    this.headGroup.add(hair);
    const eyeGeo = new THREE.BoxGeometry(0.03, 0.028, 0.02);
    const eyeL = new THREE.Mesh(eyeGeo, hairMat);
    eyeL.position.set(-0.045, 0.01, 0.10);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.045;
    this.headGroup.add(eyeL, eyeR);

    // Articulated arms (left = toward AI/-Z, right = toward Player/+Z in referee's local frame)
    const armGeo = new THREE.BoxGeometry(0.085, 0.30, 0.085);
    const leftArm = new THREE.Mesh(armGeo, suitMat);
    leftArm.position.set(0, -0.14, 0);
    const leftHand = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.075, 0.075), skinMat);
    leftHand.position.set(0, -0.29, 0);
    this.leftArmPivot.position.set(-0.21, 0.49, 0);
    this.leftArmPivot.add(leftArm, leftHand);
    this.bodyGroup.add(this.leftArmPivot);

    const rightArm = new THREE.Mesh(armGeo, suitMat);
    rightArm.position.set(0, -0.14, 0);
    const rightHand = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.075, 0.075), skinMat);
    rightHand.position.set(0, -0.29, 0);
    this.rightArmPivot.position.set(0.21, 0.49, 0);
    this.rightArmPivot.add(rightArm, rightHand);
    this.bodyGroup.add(this.rightArmPivot);

    // Umpire side table + physical flip-card scoreboard
    const sideTable = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.28), chairMat);
    sideTable.position.set(0, TABLE_HEIGHT - 0.06, 0.34);
    this.group.add(sideTable);
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.04, TABLE_HEIGHT - 0.08, 8), chairMat);
    pedestal.position.set(0, (TABLE_HEIGHT - 0.08) * 0.5, 0.34);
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
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.19, 0.03), [
      chairMat,
      chairMat,
      chairMat,
      chairMat,
      boardMat,
      boardMat,
    ]);
    board.position.set(0, TABLE_HEIGHT + 0.06, 0.34);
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

    // Two flip cards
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
    ctx.fillText(String(aiScore), 65, 66);
    ctx.fillText(String(playerScore), 191, 66);

    // Flip hinge line
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(10, 62, 110, 3);
    ctx.fillRect(136, 62, 110, 3);

    this.flipTex.needsUpdate = true;
  }

  update(dt: number, ballZ: number): void {
    if (!this.group.visible) return;

    // Smooth sit/stand animation on Match Point or Match Over
    const targetStand = this.standing ? 1 : 0;
    this.standBlend += (targetStand - this.standBlend) * Math.min(1, dt * 6);
    this.bodyGroup.position.y = 0.58 + this.standBlend * 0.20;

    // Head follows ball along Z axis (positive Z is referee's right)
    const targetYaw = THREE.MathUtils.clamp(-ballZ * 0.45, -0.68, 0.68);
    this.headGroup.rotation.y += (targetYaw - this.headGroup.rotation.y) * Math.min(1, dt * 8);

    // Arm raising signal for point winner
    if (this.signalTimer > 0) {
      this.signalTimer = Math.max(0, this.signalTimer - dt);
    }
    const leftTarget = this.signalTimer > 0 && this.signalSide === 'ai' ? -2.25 : -0.18;
    const rightTarget = this.signalTimer > 0 && this.signalSide === 'player' ? 2.25 : 0.18;
    this.leftArmPivot.rotation.z += (leftTarget - this.leftArmPivot.rotation.z) * Math.min(1, dt * 12);
    this.rightArmPivot.rotation.z += (rightTarget - this.rightArmPivot.rotation.z) * Math.min(1, dt * 12);
  }
}
