import * as THREE from 'three';
import type { BladeShape, PaddleSkin, PaddleState, RubberDef } from '../types';
import { PADDLE_RADIUS } from '../physics/constants';
import {
  createHandleWoodTexture,
  createPipsOutNormalMap,
  createRubberNormalMap,
  createWoodLaminateTexture,
} from './ProceduralTextures';
import {
  evaluateActionMotion,
  evaluateStancePose,
  getActionDuration,
  type PaddleActionType,
  type PaddleStanceState,
} from './PaddleMotion';

let sharedRubberNormal: THREE.CanvasTexture | null = null;
let sharedPipsNormal: THREE.CanvasTexture | null = null;
let sharedWoodEdge: THREE.CanvasTexture | null = null;

function getRubberNormalMap(): THREE.CanvasTexture {
  if (!sharedRubberNormal) sharedRubberNormal = createRubberNormalMap();
  return sharedRubberNormal;
}

function getPipsNormalMap(): THREE.CanvasTexture {
  if (!sharedPipsNormal) sharedPipsNormal = createPipsOutNormalMap();
  return sharedPipsNormal;
}

function getWoodEdgeTexture(): THREE.CanvasTexture {
  if (!sharedWoodEdge) sharedWoodEdge = createWoodLaminateTexture();
  return sharedWoodEdge;
}

function createBladeShapeGeometry(shape: BladeShape): {
  bladeGeo: THREE.BufferGeometry;
  rimGeo: THREE.BufferGeometry;
} {
  if (shape === 'cybershape') {
    const r = PADDLE_RADIUS * 1.07;
    const pts: Array<[number, number]> = [
      [-r * 0.44, r * 0.98],
      [r * 0.44, r * 0.98],
      [r * 0.96, r * 0.22],
      [r * 0.78, -r * 0.68],
      [r * 0.28, -r * 0.96],
      [-r * 0.28, -r * 0.96],
      [-r * 0.78, -r * 0.68],
      [-r * 0.96, r * 0.22],
    ];
    const s = new THREE.Shape();
    s.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
    s.closePath();

    const extrude = new THREE.ExtrudeGeometry(s, {
      depth: 0.0085,
      bevelEnabled: true,
      bevelThickness: 0.001,
      bevelSize: 0.001,
      bevelSegments: 1,
    });
    extrude.translate(0, 0, -0.00425);

    const ringPts = pts.map(([x, y]) => new THREE.Vector3(x * 1.01, y * 1.01, 0));
    const curve = new THREE.CatmullRomCurve3(ringPts, true, 'catmullrom', 0.04);
    const rimGeo = new THREE.TubeGeometry(curve, 64, 0.0038, 8, true);
    return { bladeGeo: extrude, rimGeo };
  }

  const radScale = shape === 'oversize' ? 1.08 : 1.0;
  const bladeGeo = new THREE.CylinderGeometry(
    PADDLE_RADIUS * radScale,
    PADDLE_RADIUS * radScale,
    0.010,
    40,
  );
  bladeGeo.rotateX(Math.PI / 2);
  bladeGeo.scale(0.95, 1.05, 1);

  const rimGeo = new THREE.TorusGeometry(PADDLE_RADIUS * radScale * 0.992, 0.0042, 10, 42);
  rimGeo.scale(0.95, 1.05, 1);
  return { bladeGeo, rimGeo };
}

export class PaddleVisuals {
  public readonly group = new THREE.Group();
  private actionGroup = new THREE.Group();
  private bladeHeadGroup = new THREE.Group();
  private bladeMesh: THREE.Mesh;
  private rimRing: THREE.Mesh;
  private currentShape: BladeShape = 'standard';
  private bladeRedMat: THREE.MeshStandardMaterial;
  private bladeBlackMat: THREE.MeshStandardMaterial;
  private rimMat: THREE.MeshStandardMaterial;
  private woodEdgeMat: THREE.MeshStandardMaterial;
  private handleMat: THREE.MeshStandardMaterial;
  private isPlayer: boolean;
  private baseRimHex = '#38bdf8';
  private baseFhHex = '#e11d48';
  private flashTimer = 0;
  private strikeGlow = false;
  private feverGlow = false;
  private scaleMult = 1;
  private targetScaleMult = 1;
  private twiddleAngle = 0;
  private targetTwiddleAngle = 0;
  private activeAction: PaddleActionType | null = null;
  private actionElapsed = 0;
  private actionDuration = 0.28;
  private actionDirSign = 1;
  private stance: PaddleStanceState = { phase: 'idle' };
  private stancePos = new THREE.Vector3();
  private stanceRot = new THREE.Vector3();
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

    const { bladeGeo, rimGeo } = createBladeShapeGeometry('standard');
    this.bladeMesh = new THREE.Mesh(bladeGeo, [this.woodEdgeMat, this.bladeRedMat, this.bladeBlackMat]);
    this.bladeMesh.castShadow = !isPlayer;
    this.bladeHeadGroup.add(this.bladeMesh);

    this.rimRing = new THREE.Mesh(rimGeo, this.rimMat);
    this.bladeHeadGroup.add(this.rimRing);
    this.actionGroup.add(this.bladeHeadGroup);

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
    this.actionGroup.add(handle);

    // Metallic butt-cap lens accent
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0085, 0.0085, 0.004, 14),
      this.rimMat,
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.set(0, -PADDLE_RADIUS - 0.068, 0.010);
    this.actionGroup.add(lens);

    this.group.add(this.actionGroup);
    scene.add(this.group);
  }

  private applyRubberFaceMat(mat: THREE.MeshStandardMaterial, rubber?: RubberDef): void {
    if (!rubber) {
      mat.normalMap = getRubberNormalMap();
      mat.roughness = 0.36;
      mat.metalness = 0.12;
      mat.needsUpdate = true;
      return;
    }
    mat.color.set(rubber.faceColor);
    if (rubber.surfaceKind === 'pips') {
      mat.normalMap = getPipsNormalMap();
      mat.normalScale.set(0.75, 0.75);
      mat.roughness = 0.56;
      mat.metalness = 0.04;
    } else if (rubber.surfaceKind === 'mirror') {
      mat.normalMap = null;
      mat.roughness = 0.12;
      mat.metalness = 0.28;
    } else {
      mat.normalMap = getRubberNormalMap();
      mat.normalScale.set(0.45, 0.45);
      mat.roughness = rubber.category === 'tacky' ? 0.28 : 0.38;
      mat.metalness = 0.12;
    }
    mat.needsUpdate = true;
  }

  private setBladeShape(shape: BladeShape): void {
    if (shape === this.currentShape) return;
    this.currentShape = shape;
    const { bladeGeo, rimGeo } = createBladeShapeGeometry(shape);
    this.bladeMesh.geometry.dispose();
    this.rimRing.geometry.dispose();
    this.bladeMesh.geometry = bladeGeo;
    this.rimRing.geometry = rimGeo;
    if (shape === 'cybershape') {
      this.bladeMesh.material = [this.bladeRedMat, this.woodEdgeMat];
    } else {
      this.bladeMesh.material = [this.woodEdgeMat, this.bladeRedMat, this.bladeBlackMat];
    }
  }

  applySkin(skin: PaddleSkin): void {
    this.applyEquipment(skin);
  }

  applyEquipment(skin: PaddleSkin, fhRubber?: RubberDef, bhRubber?: RubberDef): void {
    this.setBladeShape(skin.trait.shape);
    this.baseFhHex = fhRubber?.faceColor ?? skin.forehandColor;
    this.bladeRedMat.color.set(this.baseFhHex);
    this.bladeBlackMat.color.set(bhRubber?.faceColor ?? skin.backhandColor);
    this.applyRubberFaceMat(this.bladeRedMat, fhRubber);
    this.applyRubberFaceMat(this.bladeBlackMat, bhRubber);

    this.baseRimHex = skin.rimColor;
    this.rimMat.color.set(skin.rimColor);
    this.rimMat.emissive.set(skin.rimColor);

    const oldMap = this.handleMat.map;
    this.handleMat.map = createHandleWoodTexture(skin.handleColor);
    this.handleMat.needsUpdate = true;
    oldMap?.dispose();
  }

  setTwiddled(twiddled: boolean): void {
    this.targetTwiddleAngle = twiddled ? Math.PI : 0;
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

  triggerAction(type: PaddleActionType, dirSign = 1): void {
    this.activeAction = type;
    this.actionElapsed = 0;
    this.actionDuration = getActionDuration(type);
    this.actionDirSign = dirSign >= 0 ? 1 : -1;
  }

  setStance(stance: PaddleStanceState): void {
    this.stance = stance;
  }

  setStrikeZoneGlow(active: boolean): void {
    this.strikeGlow = active;
  }

  setFeverGlow(active: boolean): void {
    this.feverGlow = active;
  }

  setScaleMultiplier(mult: number): void {
    this.targetScaleMult = Math.max(0.45, Math.min(1.9, mult));
  }

  update(dt: number, state: PaddleState, visible = true, nowSec = 0): void {
    this.group.visible = visible;
    if (!visible) return;

    if (Math.abs(this.twiddleAngle - this.targetTwiddleAngle) > 0.005) {
      this.twiddleAngle += (this.targetTwiddleAngle - this.twiddleAngle) * Math.min(1, dt * 18);
      this.bladeHeadGroup.rotation.y = this.twiddleAngle;
    }

    if (Math.abs(this.scaleMult - this.targetScaleMult) > 0.004) {
      this.scaleMult += (this.targetScaleMult - this.scaleMult) * Math.min(1, dt * 10);
      this.group.scale.setScalar(this.scaleMult);
    }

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

    // Smooth stance pose + one-shot serve/special strike animation on actionGroup
    const stancePose = evaluateStancePose(this.stance, nowSec);
    const blend = Math.min(1, dt * 12);
    this.stancePos.x += (stancePose.pos.x - this.stancePos.x) * blend;
    this.stancePos.y += (stancePose.pos.y - this.stancePos.y) * blend;
    this.stancePos.z += (stancePose.pos.z - this.stancePos.z) * blend;
    this.stanceRot.x += (stancePose.rot.x - this.stanceRot.x) * blend;
    this.stanceRot.y += (stancePose.rot.y - this.stanceRot.y) * blend;
    this.stanceRot.z += (stancePose.rot.z - this.stanceRot.z) * blend;

    let actPx = 0;
    let actPy = 0;
    let actPz = 0;
    let actRx = 0;
    let actRy = 0;
    let actRz = 0;
    if (this.activeAction) {
      this.actionElapsed += dt;
      const t = this.actionElapsed / Math.max(0.05, this.actionDuration);
      if (t >= 1) {
        this.activeAction = null;
      } else {
        const off = evaluateActionMotion(this.activeAction, t, this.actionDirSign);
        actPx = off.pos.x;
        actPy = off.pos.y;
        actPz = off.pos.z;
        actRx = off.rot.x;
        actRy = off.rot.y;
        actRz = off.rot.z;
      }
    }
    this.actionGroup.position.set(
      this.stancePos.x + actPx,
      this.stancePos.y + actPy,
      this.stancePos.z + actPz,
    );
    this.actionGroup.rotation.set(
      this.stanceRot.x + actRx,
      this.stanceRot.y + actRy,
      this.stanceRot.z + actRz,
    );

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
