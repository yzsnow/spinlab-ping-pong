import * as THREE from 'three';
import type { BallState, SpinType } from '../types';
import { classifySpin } from '../physics/BallPhysics';
import {
  BALL_RADIUS,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
  TABLE_HEIGHT,
} from '../physics/constants';
import type { PredictedIntercept, PredictedLanding } from '../physics/TrajectoryPredictor';

const TRAIL_LEN = 26;

const SPIN_COLORS: Record<SpinType, THREE.Color> = {
  flat: new THREE.Color('#f8fafc'),
  topspin: new THREE.Color('#ff5a2a'),
  backspin: new THREE.Color('#38bdf8'),
  sidespin: new THREE.Color('#c084fc'),
};
const FEVER_COLOR = new THREE.Color('#fbbf24');

export class BallVisuals {
  public readonly mesh: THREE.Mesh;
  private shadowMesh: THREE.Mesh;
  private landingRing: THREE.Mesh;
  private serveHalo: THREE.Mesh;
  private reticleGroup: THREE.Group;
  private reticleInner: THREE.Mesh;
  private reticleOuter: THREE.Mesh;
  private trailLine: THREE.Line;
  private trailPositions: Float32Array;
  private trailColors: Float32Array;
  private history: Array<{ x: number; y: number; z: number; color: THREE.Color }> = [];
  private tmpQuat = new THREE.Quaternion();
  private tmpAxis = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // High-contrast 3-star ball texture so real physical spin is immediately visible
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff9ee';
    ctx.fillRect(0, 0, 256, 128);

    // Equator tournament accent stripe
    ctx.fillStyle = '#f97316';
    ctx.fillRect(0, 58, 256, 12);

    // Two dark emblem patches (clear rotation tracking cues)
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 24px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★★★', 64, 34);
    ctx.fillText('SPIN', 192, 96);

    const ballTex = new THREE.CanvasTexture(c);
    ballTex.colorSpace = THREE.SRGBColorSpace;

    const ballMat = new THREE.MeshStandardMaterial({
      map: ballTex,
      roughness: 0.25,
      metalness: 0.04,
      emissive: '#ffedd5',
      emissiveIntensity: 0.14,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_RADIUS, 24, 18), ballMat);
    this.mesh.castShadow = true;
    scene.add(this.mesh);

    // Projected drop shadow on table (crucial for 3D depth perception!)
    const sc = document.createElement('canvas');
    sc.width = 64;
    sc.height = 64;
    const sctx = sc.getContext('2d')!;
    const sgrad = sctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    sgrad.addColorStop(0, 'rgba(0,0,0,0.68)');
    sgrad.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = sgrad;
    sctx.fillRect(0, 0, 64, 64);

    const shadowMat = new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(sc),
      transparent: true,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.11), shadowMat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = TABLE_HEIGHT + 0.0025;
    scene.add(this.shadowMesh);

    // Predicted landing indicator ring
    const ringGeo = new THREE.RingGeometry(0.055, 0.082, 28);
    const ringMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.landingRing = new THREE.Mesh(ringGeo, ringMat);
    this.landingRing.rotation.x = -Math.PI / 2;
    this.landingRing.position.y = TABLE_HEIGHT + 0.003;
    this.landingRing.visible = false;
    scene.add(this.landingRing);

    // Glowing vertical Serve Ready Halo around the parked ball so players know to swing through it
    this.serveHalo = new THREE.Mesh(
      new THREE.TorusGeometry(BALL_RADIUS * 2.7, 0.0045, 10, 32),
      new THREE.MeshBasicMaterial({
        color: '#fbbf24',
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    this.serveHalo.visible = false;
    scene.add(this.serveHalo);

    // 3D Strike-Plane Target Reticle (vertical inner ring + shrinking timing ring at z = 1.42)
    this.reticleGroup = new THREE.Group();
    this.reticleGroup.renderOrder = 20;
    this.reticleInner = new THREE.Mesh(
      new THREE.RingGeometry(0.052, 0.074, 32),
      new THREE.MeshBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
        depthTest: false,
      }),
    );
    this.reticleOuter = new THREE.Mesh(
      new THREE.RingGeometry(0.082, 0.102, 36),
      new THREE.MeshBasicMaterial({
        color: '#38bdf8',
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        depthWrite: false,
        depthTest: false,
      }),
    );
    this.reticleInner.renderOrder = 20;
    this.reticleOuter.renderOrder = 20;
    this.reticleGroup.add(this.reticleInner);
    this.reticleGroup.add(this.reticleOuter);
    this.reticleGroup.visible = false;
    scene.add(this.reticleGroup);

    // Spin-colored velocity trail
    this.trailPositions = new Float32Array(TRAIL_LEN * 3);
    this.trailColors = new Float32Array(TRAIL_LEN * 3);
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    trailGeo.setAttribute('color', new THREE.BufferAttribute(this.trailColors, 3));
    const trailMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.trailLine = new THREE.Line(trailGeo, trailMat);
    this.trailLine.frustumCulled = false;
    scene.add(this.trailLine);
  }

  clearTrail(): void {
    this.history = [];
    this.trailPositions.fill(0);
    this.trailColors.fill(0);
    this.trailLine.geometry.setDrawRange(0, 0);
  }

  update(
    dt: number,
    nowSec: number,
    ball: BallState,
    landing: PredictedLanding | null,
    showLandingHint: boolean,
    isServeReady = false,
    intercept: PredictedIntercept | null = null,
    reticleAligned = false,
  ): void {
    this.mesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);

    // Serve ready glowing halo
    this.serveHalo.visible = isServeReady;
    if (isServeReady) {
      this.serveHalo.position.set(ball.pos.x, ball.pos.y, ball.pos.z);
      const s = 0.92 + Math.sin(nowSec * 6.5) * 0.16;
      this.serveHalo.scale.set(s, s, 1);
      (this.serveHalo.material as THREE.MeshBasicMaterial).opacity =
        0.55 + Math.sin(nowSec * 6.5) * 0.3;
    }

    // 3D Strike-Plane Target Reticle (eliminates 2D-monitor depth guessing!)
    const showReticle =
      showLandingHint &&
      ball.active &&
      ball.vel.z > 0.35 &&
      intercept !== null &&
      intercept.time > 0 &&
      intercept.time <= 0.95;
    this.reticleGroup.visible = showReticle;
    if (showReticle && intercept) {
      this.reticleGroup.position.set(intercept.pos.x, Math.max(0.84, intercept.pos.y), intercept.pos.z);
      const tNorm = Math.min(1, intercept.time / 0.75);
      const outerScale = 1.0 + tNorm * 1.45;
      this.reticleOuter.scale.set(outerScale, outerScale, 1);

      const innerMat = this.reticleInner.material as THREE.MeshBasicMaterial;
      const outerMat = this.reticleOuter.material as THREE.MeshBasicMaterial;
      if (reticleAligned) {
        innerMat.color.set('#34d399');
        outerMat.color.set('#34d399');
        innerMat.opacity = 0.92;
        outerMat.opacity = 0.85;
      } else if (intercept.time < 0.24) {
        innerMat.color.set('#fbbf24');
        outerMat.color.set('#fbbf24');
        innerMat.opacity = 0.85;
        outerMat.opacity = 0.78;
      } else {
        innerMat.color.set('#38bdf8');
        outerMat.color.set('#38bdf8');
        innerMat.opacity = 0.68;
        outerMat.opacity = 0.56;
      }
    }

    // Physically accurate quaternion rotation from angular velocity vector ω
    const wx = ball.spin.x;
    const wy = ball.spin.y;
    const wz = ball.spin.z;
    const omegaMag = Math.hypot(wx, wy, wz);
    if (omegaMag > 0.05) {
      this.tmpAxis.set(wx / omegaMag, wy / omegaMag, wz / omegaMag);
      this.tmpQuat.setFromAxisAngle(this.tmpAxis, omegaMag * dt);
      this.mesh.quaternion.premultiply(this.tmpQuat);
    }

    // Table drop shadow
    const overTable =
      Math.abs(ball.pos.x) <= TABLE_HALF_WIDTH + 0.08 &&
      Math.abs(ball.pos.z) <= TABLE_HALF_LENGTH + 0.08 &&
      ball.pos.y >= TABLE_HEIGHT - 0.02;
    this.shadowMesh.visible = overTable;
    if (overTable) {
      const h = Math.max(0, ball.pos.y - TABLE_HEIGHT);
      const scale = Math.max(0.55, 1.5 - h * 0.9);
      this.shadowMesh.position.set(ball.pos.x, TABLE_HEIGHT + 0.0025, ball.pos.z);
      this.shadowMesh.scale.set(scale, scale, 1);
      (this.shadowMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0.18, 0.85 - h * 0.65);
    }

    // Landing prediction ring (only shown for incoming ball on player's side)
    if (showLandingHint && ball.active && landing && landing.onTable && landing.z >= 0 && ball.vel.z > 0.5) {
      this.landingRing.visible = true;
      this.landingRing.position.set(landing.x, TABLE_HEIGHT + 0.0035, landing.z);
      const pulse = 0.88 + Math.sin(nowSec * 14) * 0.14;
      this.landingRing.scale.set(pulse, pulse, 1);
    } else {
      this.landingRing.visible = false;
    }

    // Update spin-colored ribbon trail (blazing golden-fire comet on Fever Smash!)
    if (ball.active) {
      const { spinType } = classifySpin(ball.vel, ball.spin);
      const col = ball.isFeverShot ? FEVER_COLOR : SPIN_COLORS[spinType];
      this.history.push({ x: ball.pos.x, y: ball.pos.y, z: ball.pos.z, color: col });
      if (this.history.length > TRAIL_LEN) this.history.shift();
    } else if (this.history.length > 0) {
      this.history.shift();
    }

    const n = this.history.length;
    for (let i = 0; i < n; i++) {
      const pt = this.history[i];
      const fade = (i + 1) / n;
      this.trailPositions[i * 3] = pt.x;
      this.trailPositions[i * 3 + 1] = pt.y;
      this.trailPositions[i * 3 + 2] = pt.z;
      this.trailColors[i * 3] = pt.color.r * fade;
      this.trailColors[i * 3 + 1] = pt.color.g * fade;
      this.trailColors[i * 3 + 2] = pt.color.b * fade;
    }
    this.trailLine.geometry.setDrawRange(0, n);
    (this.trailLine.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.trailLine.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }
}
