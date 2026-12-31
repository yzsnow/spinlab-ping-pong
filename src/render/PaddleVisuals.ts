import * as THREE from 'three';
import type { PaddleSkin, PaddleState } from '../types';
import { PADDLE_RADIUS } from '../physics/constants';
import {
  createHandleWoodTexture,
  createRubberNormalMap,
  createWoodLaminateTexture,
} from './ProceduralTextures';

let sharedRubberNormal: THREE.CanvasTexture | null = null;
let sharedWoodEdge: THREE.CanvasTexture | null = null;

function getRubberNormalMap(): THREE.CanvasTexture {
  if (!sharedRubberNormal) sharedRubberNormal = createRubberNormalMap();
  return sharedRubberNormal;
}

function getWoodEdgeTexture(): THREE.CanvasTexture {
  if (!sharedWoodEdge) sharedWoodEdge = createWoodLaminateTexture();
  return sharedWoodEdge;
}

export class PaddleVisuals {
  public readonly group = new THREE.Group();
  private bladeRedMat: THREE.MeshStandardMaterial;
  private bladeBlackMat: THREE.MeshStandardMaterial;
  private rimMat: THREE.MeshStandardMaterial;
  private woodEdgeMat: THREE.MeshStandardMaterial;
  private handleMat: THREE.MeshStandardMaterial;
  private isPlayer: boolean;
  private baseRimHex = '#38bdf8';
  private flashTimer = 0;
  private strikeGlow = false;
  private feverGlow = false;
  private targetQuat = new THREE.Quaternion();
  private targetNormal = new THREE.Vector3();
  private lookMatrix = new THREE.Matrix4();
  private upVec = new THREE.Vector3(0, 1, 0);
  private rightVec = new THREE.Vector3();
  private correctedUp = new THREE.Vector3();

  constructor(scene: THREE.Scene, isPlayer: boolean, opacity = 0.72) {
    this.isPlayer = isPlayer;
    const transparent = isPlayer && opacity < 0.99;
    const rubberNormal = getRubberNormalMap();

    // Realistic pimpled rubber sheets with crisp anisotropic specular sheen
    this.bladeRedMat = new THREE.MeshStandardMaterial({
      color: isPlayer ? '#e11d48' : '#dc2626',
      normalMap: rubberNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.36,
      metalness: 0.12,
      transparent,
      opacity: isPlayer ? opacity : 1,
      emissive: isPlayer ? '#ff5a2a' : '#7f1d1d',
      emissiveIntensity: 0.08,
    });

    this.bladeBlackMat = new THREE.MeshStandardMaterial({
      color: '#171d29',
      normalMap: rubberNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.38,
      metalness: 0.14,
      transparent,
      opacity: isPlayer ? opacity : 1,
    });

    // 5-ply wood + carbon edge tape laminate
    this.woodEdgeMat = new THREE.MeshStandardMaterial({
      map: getWoodEdgeTexture(),
      roughness: 0.62,
      metalness: 0.08,
      transparent,
      opacity: isPlayer ? Math.min(1, opacity + 0.18) : 1,
    });

    // Glowing side edge tape highlight ring
    this.rimMat = new THREE.MeshStandardMaterial({
      color: isPlayer ? '#38bdf8' : '#cbd5e1',
      roughness: 0.32,
      metalness: 0.35,
      emissive: isPlayer ? '#38bdf8' : '#000000',
      emissiveIntensity: isPlayer ? 0.35 : 0,
      transparent,
      opacity: isPlayer ? Math.min(1, opacity + 0.2) : 1,
    });

    // Ergonomic flared wooden handle with inlaid stripe texture
    this.handleMat = new THREE.MeshStandardMaterial({
      map: createHandleWoodTexture('#c29b6d'),
      roughness: 0.68,
      metalness: 0.04,
      transparent,
      opacity: isPlayer ? Math.min(1, opacity + 0.12) : 1,
    });

    const bladeGeo = new THREE.CylinderGeometry(PADDLE_RADIUS, PADDLE_RADIUS, 0.010, 40);
    bladeGeo.rotateX(Math.PI / 2);
    bladeGeo.scale(0.95, 1.05, 1);

    const bladeMesh = new THREE.Mesh(bladeGeo, [this.woodEdgeMat, this.bladeRedMat, this.bladeBlackMat]);
    bladeMesh.castShadow = !isPlayer;
    this.group.add(bladeMesh);

    const rimRing = new THREE.Mesh(
      new THREE.TorusGeometry(PADDLE_RADIUS * 0.992, 0.0042, 10, 42),
      this.rimMat,
    );
    rimRing.scale.set(0.95, 1.05, 1);
    this.group.add(rimRing);

    // Flared ergonomic wooden handle (wider at butt, sleek waist near neck)
    const lathePts = [
      new THREE.Vector2(0.001, -0.052),
      new THREE.Vector2(0.0185, -0.050),
      new THREE.Vector2(0.016, -0.028),
      new THREE.Vector2(0.013, 0.012),
      new THREE.Vector2(0.0145, 0.045),
      new THREE.Vector2(0.001, 0.048),
    ];
    const handleGeo = new THREE.LatheGeometry(lathePts, 16);
    handleGeo.scale(1.0, 1.0, 0.72);
    const handle = new THREE.Mesh(handleGeo, this.handleMat);
    handle.position.set(0, -PADDLE_RADIUS - 0.040, 0);
    this.group.add(handle);

    // Metallic butt-cap lens accent
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0085, 0.0085, 0.004, 14),
      this.rimMat,
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, -PADDLE_RADIUS - 0.068, 0.010);
    this.group.add(lens);

    scene.add(this.group);
  }

  applySkin(skin: PaddleSkin): void {
    this.bladeRedMat.color.set(skin.forehandColor);
    this.bladeBlackMat.color.set(skin.backhandColor);
    this.baseRimHex = skin.rimColor;
    this.rimMat.color.set(skin.rimColor);
    this.rimMat.emissive.set(skin.rimColor);

    const oldMap = this.handleMat.map;
    this.handleMat.map = createHandleWoodTexture(skin.handleColor);
    this.handleMat.needsUpdate = true;
    oldMap?.dispose();
  }

  setRivalColor(hex: string): void {
    this.bladeRedMat.color.set(hex);
  }

  setOpacity(opacity: number): void {
    if (!this.isPlayer) return;
    const t = opacity < 0.99;
    for (const m of [
      this.bladeRedMat,
      this.bladeBlackMat,
      this.rimMat,
      this.woodEdgeMat,
      this.handleMat,
    ]) {
      m.transparent = t;
      m.needsUpdate = true;
    }
    this.bladeRedMat.opacity = opacity;
    this.bladeBlackMat.opacity = opacity;
    this.woodEdgeMat.opacity = Math.min(1, opacity + 0.18);
    this.rimMat.opacity = Math.min(1, opacity + 0.2);
    this.handleMat.opacity = Math.min(1, opacity + 0.12);
  }

  triggerImpactFlash(): void {
    this.flashTimer = 0.16;
  }

  setStrikeZoneGlow(active: boolean): void {
    this.strikeGlow = active;
  }

  setFeverGlow(active: boolean): void {
    this.feverGlow = active;
  }

  update(dt: number, state: PaddleState, visible = true, nowSec = 0): void {
    this.group.visible = visible;
    if (!visible) return;

    this.group.position.set(state.pos.x, state.pos.y, state.pos.z);

    this.targetNormal.set(state.normal.x, state.normal.y, state.normal.z).normalize();
    const tiltX = this.isPlayer
      ? THREE.MathUtils.clamp(state.pos.x * 0.42, -0.55, 0.55)
      : THREE.MathUtils.clamp(-state.pos.x * 0.35, -0.45, 0.45);
    this.upVec.set(tiltX, 1, 0).normalize();
    this.rightVec.crossVectors(this.upVec, this.targetNormal);
    if (this.rightVec.lengthSq() < 1e-4) {
      this.rightVec.set(1, 0, 0);
    } else {
      this.rightVec.normalize();
    }
    this.correctedUp.crossVectors(this.targetNormal, this.rightVec).normalize();
    this.lookMatrix.makeBasis(this.rightVec, this.correctedUp, this.targetNormal);
    this.targetQuat.setFromRotationMatrix(this.lookMatrix);
    this.group.quaternion.slerp(this.targetQuat, Math.min(1, dt * 32));

    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt);
      const glow = (this.flashTimer / 0.16) * 0.85;
      this.bladeRedMat.emissiveIntensity = 0.08 + glow;
      if (this.isPlayer) {
        this.rimMat.color.set('#ffffff');
        this.rimMat.emissive.set('#fbbf24');
        this.rimMat.emissiveIntensity = 0.55 + glow * 1.2;
      }
    } else if (this.isPlayer && this.feverGlow) {
      const pulse = 0.9 + Math.sin(nowSec * 12) * 0.35;
      this.bladeRedMat.emissive.set('#ff5a2a');
      this.bladeRedMat.emissiveIntensity = 0.35 * pulse;
      this.rimMat.color.set('#fbbf24');
      this.rimMat.emissive.set('#ff5a2a');
      this.rimMat.emissiveIntensity = 1.15 * pulse;
    } else {
      this.bladeRedMat.emissiveIntensity = 0.08;
      if (this.isPlayer) {
        if (this.strikeGlow) {
          this.rimMat.color.set('#34d399');
          this.rimMat.emissive.set('#fbbf24');
          this.rimMat.emissiveIntensity = 0.95;
        } else {
          this.rimMat.color.set(this.baseRimHex);
          this.rimMat.emissive.set(this.baseRimHex);
          this.rimMat.emissiveIntensity = 0.35;
        }
      }
    }
  }
}
