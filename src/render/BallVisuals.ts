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

const TRAIL_LEN = 30;

const SPIN_COLORS: Record<SpinType, THREE.Color> = {
  flat: new THREE.Color('#f8fafc'),
  topspin: new THREE.Color('#ff5a2a'),
  backspin: new THREE.Color('#38bdf8'),
  sidespin: new THREE.Color('#c084fc'),
};
const FEVER_CORE_COLOR = new THREE.Color('#fde047');
const PERFECT_SERVE_COLOR = new THREE.Color('#38bdf8');
const PERFECT_SERVE_GOLD = new THREE.Color('#fef08a');
const CHANCE_BALL_COLOR = new THREE.Color('#fbbf24');
const CHANCE_BALL_RING = new THREE.Color('#34d399');
const TRICK_SHOT_COLOR = new THREE.Color('#c084fc');
const DROP_SHOT_COLOR = new THREE.Color('#38bdf8');
const PERFECT_TIMING_COLOR = new THREE.Color('#34d399');
const tmpSkillColor = new THREE.Color();

interface TrailSample {
  x: number;
  y: number;
  z: number;
  width: number;
  color: THREE.Color;
}

export class BallVisuals {
  public readonly mesh: THREE.Mesh;
  private auraMesh: THREE.Mesh;
  private auraRing: THREE.Mesh;
  private shadowMesh: THREE.Mesh;
  private landingRing: THREE.Mesh;
  private serveHalo: THREE.Mesh;
  private reticleGroup: THREE.Group;
  private reticleInner: THREE.Mesh;
  private reticleOuter: THREE.Mesh;

  // Dual-plane volumetric 3D ribbon trail (thick, glowing, never restricted to 1px!)
  private ribbonHMesh: THREE.Mesh;
  private ribbonVMesh: THREE.Mesh;
  private ribbonHPos: Float32Array;
  private ribbonVPos: Float32Array;
  private ribbonColors: Float32Array;
  private history: TrailSample[] = [];

  private tmpQuat = new THREE.Quaternion();
  private tmpAxis = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // High-contrast 3-star ball texture with equatorial band & pole dots so spin axis is unmistakable
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff9ee';
    ctx.fillRect(0, 0, 512, 256);

    ctx.fillStyle = '#f97316';
    ctx.fillRect(0, 118, 512, 20);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 112, 512, 6);
    ctx.fillRect(0, 138, 512, 6);

    // Pole stripes for crisp rotation perception
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, 0, 512, 16);
    ctx.fillStyle = '#e11d48';
    ctx.fillRect(0, 240, 512, 16);

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 42px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★★★', 128, 66);
    ctx.fillText('★★★', 384, 66);
    ctx.fillText('SPIN', 128, 192);
    ctx.fillText('LAB', 384, 192);

    const ballTex = new THREE.CanvasTexture(c);
    ballTex.colorSpace = THREE.SRGBColorSpace;
    ballTex.anisotropy = 4;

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

    // Skill-ball glowing plasma aura + spinning halo ring (Fever Smash / Perfect Serve!)
    this.auraMesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_RADIUS * 1.85, 18, 14),
      new THREE.MeshBasicMaterial({
        color: '#ff7b00',
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.auraMesh.visible = false;
    scene.add(this.auraMesh);

    this.auraRing = new THREE.Mesh(
      new THREE.TorusGeometry(BALL_RADIUS * 2.4, 0.005, 8, 28),
      new THREE.MeshBasicMaterial({
        color: '#fde047',
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.auraRing.visible = false;
    scene.add(this.auraRing);

    // Projected drop shadow on table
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

    // Serve ready / toss timing halo
    this.serveHalo = new THREE.Mesh(
      new THREE.TorusGeometry(BALL_RADIUS * 2.8, 0.005, 10, 32),
      new THREE.MeshBasicMaterial({
        color: '#fbbf24',
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    this.serveHalo.visible = false;
    scene.add(this.serveHalo);

    // 3D Strike-Plane Target Reticle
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

    // Volumetric dual-crossed 3D ribbon geometry (horizontal + vertical strips)
    const maxVerts = TRAIL_LEN * 2;
    const indices: number[] = [];
    for (let i = 0; i < TRAIL_LEN - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const cIdx = a + 2;
      const d = a + 3;
      indices.push(a, b, cIdx, b, d, cIdx);
    }

    this.ribbonHPos = new Float32Array(maxVerts * 3);
    this.ribbonVPos = new Float32Array(maxVerts * 3);
    this.ribbonColors = new Float32Array(maxVerts * 3);

    const ribbonMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const geoH = new THREE.BufferGeometry();
    geoH.setAttribute('position', new THREE.BufferAttribute(this.ribbonHPos, 3));
    geoH.setAttribute('color', new THREE.BufferAttribute(this.ribbonColors, 3));
    geoH.setIndex(indices);
    geoH.setDrawRange(0, 0);
    this.ribbonHMesh = new THREE.Mesh(geoH, ribbonMat);
    this.ribbonHMesh.frustumCulled = false;
    scene.add(this.ribbonHMesh);

    const geoV = new THREE.BufferGeometry();
    geoV.setAttribute('position', new THREE.BufferAttribute(this.ribbonVPos, 3));
    geoV.setAttribute('color', new THREE.BufferAttribute(this.ribbonColors, 3));
    geoV.setIndex(indices);
    geoV.setDrawRange(0, 0);
    this.ribbonVMesh = new THREE.Mesh(geoV, ribbonMat);
    this.ribbonVMesh.frustumCulled = false;
    scene.add(this.ribbonVMesh);
  }

  clearTrail(): void {
    this.history = [];
    this.ribbonHMesh.geometry.setDrawRange(0, 0);
    this.ribbonVMesh.geometry.setDrawRange(0, 0);
    this.auraMesh.visible = false;
    this.auraRing.visible = false;
  }

  update(
    dt: number,
    nowSec: number,
    ball: BallState,
    landing: PredictedLanding | null,
    showLandingHint: boolean,
    showStrikeReticle: boolean,
    isServeReady = false,
    intercept: PredictedIntercept | null = null,
    reticleAligned = false,
    isServeToss = false,
    tossStrikeReady = false,
    isPerfectTossWindow = false,
  ): void {
    const fade = Math.max(0, Math.min(1, ball.fadeOut ?? 1));
    this.mesh.visible = (ball.active || isServeReady || isServeToss) && fade > 0.02;
    this.mesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);

    // Skill-ball energy aura (Fever Smash / Golden Chance Ball / Trick / Perfect Serve)
    const isFever = Boolean(ball.active && ball.isFeverShot && fade > 0.25);
    const isChance = Boolean(ball.active && ball.isChanceBall && !isFever && fade > 0.25);
    const isTrick = Boolean(ball.active && ball.isTrickShot && !isFever && !isChance && fade > 0.25);
    const isDrop = Boolean(ball.active && ball.isDropShot && !isFever && !isChance && !isTrick && fade > 0.25);
    const isPerfectHit = Boolean(
      ball.active && ball.isPerfectTiming && !isFever && !isChance && !isTrick && fade > 0.25,
    );
    const isPerfect = Boolean(
      ball.active && ball.isPerfectServe && !isFever && !isChance && !isTrick && fade > 0.25,
    );
    const spinInfo = classifySpin(ball.vel, ball.spin);
    const hasHeavyIncomingSpin =
      ball.active &&
      ball.vel.z > 0.4 &&
      spinInfo.revPerSec >= 8 &&
      !isFever &&
      !isChance &&
      !isTrick &&
      !isPerfect &&
      !isPerfectHit &&
      fade > 0.35;
    const hasSkillAura = isFever || isChance || isTrick || isPerfect || isPerfectHit;
    this.auraMesh.visible = hasSkillAura || hasHeavyIncomingSpin;
    this.auraRing.visible = hasSkillAura;
    const ballMat = this.mesh.material as THREE.MeshStandardMaterial;
    const needFadeTransparent = fade < 0.99;
    if (ballMat.transparent !== needFadeTransparent) {
      ballMat.transparent = needFadeTransparent;
      ballMat.needsUpdate = true;
    }
    ballMat.opacity = fade;

    if (hasSkillAura) {
      this.auraMesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);
      this.auraRing.position.set(ball.pos.x, ball.pos.y, ball.pos.z);
      const pulse = 1.0 + Math.sin(nowSec * (isChance ? 22 : 28)) * 0.22;
      this.auraMesh.scale.setScalar(
        isFever ? pulse * 1.18 : isChance ? pulse * 1.24 : pulse * 0.96,
      );
      this.auraRing.scale.setScalar(isFever ? 1.15 : isChance ? 1.32 : 0.95);
      this.auraRing.rotation.x += dt * (isChance ? 8 : 11);
      this.auraRing.rotation.y += dt * (isChance ? 12 : 15);

      const auraMat = this.auraMesh.material as THREE.MeshBasicMaterial;
      const ringMat = this.auraRing.material as THREE.MeshBasicMaterial;
      if (isFever) {
        tmpSkillColor.set(ball.skillColor ?? '#ff5a00');
        auraMat.color.copy(tmpSkillColor);
        auraMat.opacity = 0.52;
        ringMat.color.copy(FEVER_CORE_COLOR);
        ballMat.emissive.copy(tmpSkillColor);
        ballMat.emissiveIntensity = 0.95;
      } else if (isChance) {
        auraMat.color.copy(CHANCE_BALL_COLOR);
        auraMat.opacity = 0.60;
        ringMat.color.copy(CHANCE_BALL_RING);
        ballMat.emissive.copy(CHANCE_BALL_COLOR);
        ballMat.emissiveIntensity = 1.0;
      } else if (isTrick) {
        auraMat.color.copy(TRICK_SHOT_COLOR);
        auraMat.opacity = 0.44;
        ringMat.color.copy(TRICK_SHOT_COLOR);
        ballMat.emissive.copy(TRICK_SHOT_COLOR);
        ballMat.emissiveIntensity = 0.78;
      } else if (isPerfectHit) {
        auraMat.color.copy(PERFECT_TIMING_COLOR);
        auraMat.opacity = 0.38;
        ringMat.color.copy(PERFECT_SERVE_GOLD);
        ballMat.emissive.copy(PERFECT_TIMING_COLOR);
        ballMat.emissiveIntensity = 0.65;
      } else {
        auraMat.color.copy(PERFECT_SERVE_COLOR);
        auraMat.opacity = 0.42;
        ringMat.color.copy(PERFECT_SERVE_GOLD);
        ballMat.emissive.set('#38bdf8');
        ballMat.emissiveIntensity = 0.72;
      }
    } else if (isDrop) {
      this.auraMesh.visible = true;
      this.auraMesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);
      this.auraMesh.scale.setScalar(0.86);
      const auraMat = this.auraMesh.material as THREE.MeshBasicMaterial;
      auraMat.color.copy(DROP_SHOT_COLOR);
      auraMat.opacity = 0.25;
      ballMat.emissive.copy(DROP_SHOT_COLOR);
      ballMat.emissiveIntensity = 0.32;
    } else if (hasHeavyIncomingSpin) {
      this.auraMesh.position.set(ball.pos.x, ball.pos.y, ball.pos.z);
      this.auraMesh.scale.setScalar(0.84 + Math.sin(nowSec * 16) * 0.08);
      const auraMat = this.auraMesh.material as THREE.MeshBasicMaterial;
      auraMat.color.copy(SPIN_COLORS[spinInfo.spinType]);
      auraMat.opacity = 0.24;
      ballMat.emissive.copy(SPIN_COLORS[spinInfo.spinType]);
      ballMat.emissiveIntensity = 0.26;
    } else {
      ballMat.emissive.set('#ffedd5');
      ballMat.emissiveIntensity = 0.14;
    }

    // Serve ready / toss timing glowing halo
    const showServeHalo = isServeReady || isServeToss;
    this.serveHalo.visible = showServeHalo;
    if (showServeHalo) {
      this.serveHalo.position.set(ball.pos.x, ball.pos.y, ball.pos.z);
      const haloMat = this.serveHalo.material as THREE.MeshBasicMaterial;
      if (isServeToss && isPerfectTossWindow) {
        haloMat.color.set('#34d399');
        const s = 1.24 + Math.sin(nowSec * 18) * 0.16;
        this.serveHalo.scale.set(s, s, 1);
        haloMat.opacity = 0.95;
      } else if (isServeToss && tossStrikeReady) {
        haloMat.color.set('#fde047');
        const s = 1.05 + Math.sin(nowSec * 12) * 0.1;
        this.serveHalo.scale.set(s, s, 1);
        haloMat.opacity = 0.8;
      } else if (isServeToss) {
        haloMat.color.set('#38bdf8');
        this.serveHalo.scale.set(0.92, 0.92, 1);
        haloMat.opacity = 0.65;
      } else {
        haloMat.color.set('#fbbf24');
        const s = 0.92 + Math.sin(nowSec * 6.5) * 0.16;
        this.serveHalo.scale.set(s, s, 1);
        haloMat.opacity = 0.55 + Math.sin(nowSec * 6.5) * 0.3;
      }
    }

    // 3D Strike-Plane Target Reticle (independently toggleable in settings!)
    const showReticle =
      showStrikeReticle &&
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
      if (ball.isChanceBall) {
        const pulse = 1.15 + Math.sin(nowSec * 18) * 0.14;
        this.reticleInner.scale.set(pulse, pulse, 1);
        innerMat.color.set('#fbbf24');
        outerMat.color.set('#34d399');
        innerMat.opacity = 0.98;
        outerMat.opacity = 0.92;
      } else if (reticleAligned) {
        this.reticleInner.scale.set(1, 1, 1);
        innerMat.color.set('#34d399');
        outerMat.color.set('#34d399');
        innerMat.opacity = 0.92;
        outerMat.opacity = 0.85;
      } else if (intercept.time < 0.24) {
        this.reticleInner.scale.set(1, 1, 1);
        innerMat.color.set('#fbbf24');
        outerMat.color.set('#fbbf24');
        innerMat.opacity = 0.85;
        outerMat.opacity = 0.78;
      } else {
        this.reticleInner.scale.set(1, 1, 1);
        innerMat.color.set('#38bdf8');
        outerMat.color.set('#38bdf8');
        innerMat.opacity = 0.68;
        outerMat.opacity = 0.56;
      }
    }

    // Quaternion rotation from angular velocity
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
    this.shadowMesh.visible = overTable && this.mesh.visible;
    if (this.shadowMesh.visible) {
      const h = Math.max(0, ball.pos.y - TABLE_HEIGHT);
      const scale = Math.max(0.55, 1.5 - h * 0.9);
      this.shadowMesh.position.set(ball.pos.x, TABLE_HEIGHT + 0.0025, ball.pos.z);
      this.shadowMesh.scale.set(scale, scale, 1);
      (this.shadowMesh.material as THREE.MeshBasicMaterial).opacity =
        Math.max(0.18, 0.85 - h * 0.65) * fade;
    }

    // Landing prediction ring (independently toggleable in settings!)
    if (showLandingHint && ball.active && landing && landing.onTable && landing.z >= 0 && ball.vel.z > 0.5) {
      this.landingRing.visible = true;
      this.landingRing.position.set(landing.x, TABLE_HEIGHT + 0.0035, landing.z);
      const pulse = 0.88 + Math.sin(nowSec * 14) * 0.14;
      this.landingRing.scale.set(pulse, pulse, 1);
    } else {
      this.landingRing.visible = false;
    }

    // Update volumetric 3D ribbon trail (huge blazing flame/lightning comet on skill balls!)
    if (ball.active) {
      if (this.history.length > 0) {
        const last = this.history[this.history.length - 1];
        const dx = ball.pos.x - last.x;
        const dy = ball.pos.y - last.y;
        const dz = ball.pos.z - last.z;
        if (dx * dx + dy * dy + dz * dz > 0.35 * 0.35) {
          this.history = [];
        }
      }
      const { spinType } = classifySpin(ball.vel, ball.spin);
      const col = isFever
        ? tmpSkillColor.set(ball.skillColor ?? '#ff5a00').clone()
        : isChance
          ? CHANCE_BALL_COLOR
          : isTrick
            ? TRICK_SHOT_COLOR
            : isPerfectHit
              ? PERFECT_TIMING_COLOR
              : isDrop
                ? DROP_SHOT_COLOR
                : isPerfect
                  ? PERFECT_SERVE_COLOR
                  : SPIN_COLORS[spinType];
      const baseWidth = isFever ? 0.044 : isChance ? 0.036 : isTrick || isPerfect ? 0.032 : isPerfectHit ? 0.024 : 0.014;
      this.history.push({ x: ball.pos.x, y: ball.pos.y, z: ball.pos.z, width: baseWidth, color: col });
      if (this.history.length > TRAIL_LEN) this.history.shift();
    } else if (this.history.length > 0) {
      this.history.shift();
    }

    const n = this.history.length;
    if (n < 2) {
      this.ribbonHMesh.geometry.setDrawRange(0, 0);
      this.ribbonVMesh.geometry.setDrawRange(0, 0);
      return;
    }

    for (let i = 0; i < n; i++) {
      const pt = this.history[i];
      const fade = (i + 1) / n;
      const halfW = pt.width * fade;
      const vIdx = i * 6;

      // Horizontal strip (+/- X)
      this.ribbonHPos[vIdx] = pt.x - halfW;
      this.ribbonHPos[vIdx + 1] = pt.y;
      this.ribbonHPos[vIdx + 2] = pt.z;
      this.ribbonHPos[vIdx + 3] = pt.x + halfW;
      this.ribbonHPos[vIdx + 4] = pt.y;
      this.ribbonHPos[vIdx + 5] = pt.z;

      // Vertical strip (+/- Y) so ribbon looks volumetric from EVERY camera angle!
      this.ribbonVPos[vIdx] = pt.x;
      this.ribbonVPos[vIdx + 1] = pt.y - halfW;
      this.ribbonVPos[vIdx + 2] = pt.z;
      this.ribbonVPos[vIdx + 3] = pt.x;
      this.ribbonVPos[vIdx + 4] = pt.y + halfW;
      this.ribbonVPos[vIdx + 5] = pt.z;

      // Brighten leading edge toward white-gold on skill balls
      const bright = fade * fade;
      const r = Math.min(1, pt.color.r * bright + (isFever && fade > 0.7 ? 0.35 : 0));
      const g = Math.min(1, pt.color.g * bright + (hasSkillAura && fade > 0.7 ? 0.32 : 0));
      const b = Math.min(1, pt.color.b * bright + (isPerfect && fade > 0.7 ? 0.3 : 0));

      this.ribbonColors[vIdx] = r;
      this.ribbonColors[vIdx + 1] = g;
      this.ribbonColors[vIdx + 2] = b;
      this.ribbonColors[vIdx + 3] = r;
      this.ribbonColors[vIdx + 4] = g;
      this.ribbonColors[vIdx + 5] = b;
    }

    const triIndexCount = (n - 1) * 6;
    this.ribbonHMesh.geometry.setDrawRange(0, triIndexCount);
    this.ribbonVMesh.geometry.setDrawRange(0, triIndexCount);
    (this.ribbonHMesh.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.ribbonVMesh.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.ribbonHMesh.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    (this.ribbonVMesh.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }
}
