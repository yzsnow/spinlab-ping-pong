import * as THREE from 'three';
import type { CameraViewId, TableTheme } from '../types';
import {
  NET_HALF_WIDTH,
  NET_HEIGHT,
  TABLE_HALF_LENGTH,
  TABLE_HALF_WIDTH,
  TABLE_HEIGHT,
  TABLE_TOP_THICKNESS,
} from '../physics/constants';
import { TABLE_THEMES } from '../progression/catalog';

export interface CameraViewPreset {
  id: CameraViewId;
  label: string;
  camX: number;
  camY: number;
  camZ: number;
  lookAtX: number;
  lookAtY: number;
  lookAtZ: number;
  fov: number;
  followBallX: number;
}

export const CAMERA_VIEW_PRESETS: Record<CameraViewId, CameraViewPreset> = {
  standard: {
    id: 'standard',
    label: '标准后视',
    camX: 0,
    camY: 1.62,
    camZ: 2.76,
    lookAtX: 0,
    lookAtY: 0.82,
    lookAtZ: -0.34,
    fov: 46,
    followBallX: 0.14,
  },
  low: {
    id: 'low',
    label: '低机位沉浸',
    camX: 0,
    camY: 1.24,
    camZ: 2.38,
    lookAtX: 0,
    lookAtY: 0.88,
    lookAtZ: -0.45,
    fov: 50,
    followBallX: 0.18,
  },
  high: {
    id: 'high',
    label: '高空俯视',
    camX: 0,
    camY: 2.28,
    camZ: 2.52,
    lookAtX: 0,
    lookAtY: 0.76,
    lookAtZ: -0.18,
    fov: 45,
    followBallX: 0.10,
  },
  broadcast: {
    id: 'broadcast',
    label: '侧斜转播',
    camX: 1.05,
    camY: 1.72,
    camZ: 2.56,
    lookAtX: 0.04,
    lookAtY: 0.82,
    lookAtZ: -0.22,
    fov: 46,
    followBallX: 0.12,
  },
};

/**
 * Pure camera framing math (exported for deterministic viewport FOV unit tests).
 */
export function computeResponsiveCameraRig(
  width: number,
  height: number,
  view: CameraViewId = 'standard',
): {
  aspect: number;
  fov: number;
  camX: number;
  camY: number;
  camZ: number;
  lookAtX: number;
  lookAtY: number;
  lookAtZ: number;
  fogDensity: number;
  followBallX: number;
} {
  const aspect = Math.max(0.32, width / Math.max(1, height));
  const preset = CAMERA_VIEW_PRESETS[view] ?? CAMERA_VIEW_PRESETS.standard;

  if (aspect >= 1.1) {
    return {
      aspect,
      fov: preset.fov,
      camX: preset.camX,
      camY: preset.camY,
      camZ: preset.camZ,
      lookAtX: preset.lookAtX,
      lookAtY: preset.lookAtY,
      lookAtZ: preset.lookAtZ,
      fogDensity: 0.082,
      followBallX: preset.followBallX,
    };
  }

  const fov = THREE.MathUtils.clamp(preset.fov + (1.1 - aspect) * 30, preset.fov, 66);
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  const tanHalfH = Math.max(0.16, tanHalfV * aspect);
  const minDeltaZ = 1.04 / tanHalfH;
  const camZ = Math.max(preset.camZ, 1.42 + minDeltaZ);
  const extraZ = camZ - preset.camZ;
  const camY = preset.camY + extraZ * 0.37;
  const lookAtY = THREE.MathUtils.clamp(preset.lookAtY - extraZ * 0.03, 0.72, preset.lookAtY);
  const lookAtZ = THREE.MathUtils.clamp(preset.lookAtZ + extraZ * 0.08, preset.lookAtZ, -0.10);
  const fogDensity = 0.082 * (preset.camZ / camZ);

  return {
    aspect,
    fov,
    camX: preset.camX,
    camY,
    camZ,
    lookAtX: preset.lookAtX,
    lookAtY,
    lookAtZ,
    fogDensity,
    followBallX: preset.followBallX,
  };
}

export class SceneManager {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;

  private currentView: CameraViewId = 'standard';
  private baseCamPos = new THREE.Vector3(0, 1.62, 2.76);
  private targetCamPos = new THREE.Vector3(0, 1.62, 2.76);
  private currentLookAt = new THREE.Vector3(0, 0.82, -0.34);
  private targetLookAt = new THREE.Vector3(0, 0.82, -0.34);
  private targetFov = 46;
  private followBallX = 0.14;
  private camShake = 0;
  private raycaster = new THREE.Raycaster();
  private ndcVec = new THREE.Vector2();
  private tmpPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private tmpIntersect = new THREE.Vector3();
  private container: HTMLElement;
  private resizeHandler: () => void;

  // Dynamic themeable materials & lights
  private floorMat!: THREE.MeshStandardMaterial;
  private courtMatMat!: THREE.MeshStandardMaterial;
  private borderLineMat!: THREE.LineBasicMaterial;
  private stripMat!: THREE.MeshBasicMaterial;
  private rimLight!: THREE.DirectionalLight;
  private tableTopMat!: THREE.MeshStandardMaterial;
  private tableEdgeMat!: THREE.MeshStandardMaterial;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0a1220');
    this.scene.fog = new THREE.FogExp2('#0a1220', 0.082);

    this.camera = new THREE.PerspectiveCamera(46, 1.6, 0.05, 48);

    this.buildLighting();
    this.buildArena();
    this.buildTable(TABLE_THEMES[0]);
    this.buildNet();

    this.resizeHandler = () => this.updateViewportAndProjection();
    this.updateViewportAndProjection();
    window.addEventListener('resize', this.resizeHandler);
  }

  setCameraView(view: CameraViewId, immediate = false): void {
    this.currentView = view;
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const rig = computeResponsiveCameraRig(w, h, view);
    this.targetCamPos.set(rig.camX, rig.camY, rig.camZ);
    this.targetLookAt.set(rig.lookAtX, rig.lookAtY, rig.lookAtZ);
    this.targetFov = rig.fov;
    this.followBallX = rig.followBallX;
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.density = rig.fogDensity;
    }
    if (immediate) {
      this.baseCamPos.copy(this.targetCamPos);
      this.currentLookAt.copy(this.targetLookAt);
      this.camera.fov = this.targetFov;
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(this.baseCamPos);
      this.camera.lookAt(this.currentLookAt);
    }
  }

  private updateViewportAndProjection(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const rig = computeResponsiveCameraRig(w, h, this.currentView);

    this.camera.aspect = rig.aspect;
    this.targetFov = rig.fov;
    this.camera.fov = rig.fov;
    this.camera.updateProjectionMatrix();

    this.targetCamPos.set(rig.camX, rig.camY, rig.camZ);
    this.targetLookAt.set(rig.lookAtX, rig.lookAtY, rig.lookAtZ);
    this.followBallX = rig.followBallX;
    this.baseCamPos.copy(this.targetCamPos);
    this.currentLookAt.copy(this.targetLookAt);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.density = rig.fogDensity;
    }

    this.camera.position.copy(this.baseCamPos);
    this.camera.lookAt(this.currentLookAt);
    this.renderer.setSize(w, h);
  }

  private buildLighting(): void {
    const hemi = new THREE.HemisphereLight('#b8d4ff', '#1e293b', 0.72);
    this.scene.add(hemi);

    const keyLight = new THREE.SpotLight('#fff6e8', 22, 18, Math.PI * 0.32, 0.55, 1.15);
    keyLight.position.set(0.3, 4.6, 1.1);
    keyLight.target.position.set(0, TABLE_HEIGHT, -0.15);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 1.2;
    keyLight.shadow.camera.far = 9.5;
    keyLight.shadow.bias = -0.0004;
    this.scene.add(keyLight);
    this.scene.add(keyLight.target);

    this.rimLight = new THREE.DirectionalLight('#60a5fa', 1.15);
    this.rimLight.position.set(-2.2, 2.8, -3.5);
    this.scene.add(this.rimLight);

    const fill = new THREE.DirectionalLight('#f9a8d4', 0.35);
    fill.position.set(3.2, 1.8, 1.8);
    this.scene.add(fill);
  }

  private buildArena(): void {
    const floorGeo = new THREE.PlaneGeometry(18, 18);
    this.floorMat = new THREE.MeshStandardMaterial({
      color: '#1b2434',
      roughness: 0.72,
      metalness: 0.08,
    });
    const floor = new THREE.Mesh(floorGeo, this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const matGeo = new THREE.PlaneGeometry(5.6, 7.6);
    this.courtMatMat = new THREE.MeshStandardMaterial({
      color: '#211c2b',
      roughness: 0.8,
      metalness: 0.05,
    });
    const courtMat = new THREE.Mesh(matGeo, this.courtMatMat);
    courtMat.rotation.x = -Math.PI / 2;
    courtMat.position.y = 0.003;
    courtMat.receiveShadow = true;
    this.scene.add(courtMat);

    const borderEdges = new THREE.EdgesGeometry(new THREE.PlaneGeometry(5.52, 7.52));
    this.borderLineMat = new THREE.LineBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.28,
    });
    const borderLine = new THREE.LineSegments(borderEdges, this.borderLineMat);
    borderLine.rotation.x = -Math.PI / 2;
    borderLine.position.y = 0.006;
    this.scene.add(borderLine);

    const barrierMat = new THREE.MeshStandardMaterial({
      color: '#0f172a',
      roughness: 0.65,
      metalness: 0.2,
    });
    const backBarrier = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.72, 0.08), barrierMat);
    backBarrier.position.set(0, 0.36, -3.95);
    backBarrier.receiveShadow = true;
    this.scene.add(backBarrier);

    this.stripMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.025, 0.09), this.stripMat);
    strip.position.set(0, 0.66, -3.94);
    this.scene.add(strip);

    for (const side of [-1, 1]) {
      const sideBarrier = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.72, 7.8), barrierMat);
      sideBarrier.position.set(side * 3.15, 0.36, 0);
      this.scene.add(sideBarrier);
    }

    const lampBar = new THREE.Mesh(
      new THREE.BoxGeometry(2.8, 0.06, 0.24),
      new THREE.MeshBasicMaterial({ color: '#e0f2fe' }),
    );
    lampBar.position.set(0, 3.85, -0.3);
    this.scene.add(lampBar);
  }

  private createTableTexture(theme: TableTheme): THREE.CanvasTexture {
    const texCanvas = document.createElement('canvas');
    texCanvas.width = 1024;
    texCanvas.height = 1792;
    const ctx = texCanvas.getContext('2d')!;

    const grad = ctx.createLinearGradient(0, 0, 1024, 1792);
    grad.addColorStop(0, theme.tableTopStart);
    grad.addColorStop(0.5, theme.tableTopMid);
    grad.addColorStop(1, theme.tableTopEnd);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1024, 1792);

    ctx.fillStyle = 'rgba(255,255,255,0.015)';
    for (let i = 0; i < 3600; i++) {
      ctx.fillRect(Math.random() * 1024, Math.random() * 1792, 2, 2);
    }

    ctx.strokeStyle = theme.lineColor;
    ctx.lineWidth = 18;
    ctx.strokeRect(9, 9, 1006, 1774);

    ctx.fillStyle = theme.lineColor;
    ctx.fillRect(512 - 3, 0, 6, 1792);

    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(0, 896 - 4, 1024, 8);

    const tableTex = new THREE.CanvasTexture(texCanvas);
    tableTex.colorSpace = THREE.SRGBColorSpace;
    tableTex.anisotropy = 8;
    return tableTex;
  }

  private buildTable(initialTheme: TableTheme): void {
    const tableW = TABLE_HALF_WIDTH * 2;
    const tableL = TABLE_HALF_LENGTH * 2;

    this.tableTopMat = new THREE.MeshStandardMaterial({
      map: this.createTableTexture(initialTheme),
      roughness: 0.48,
      metalness: 0.08,
    });
    this.tableEdgeMat = new THREE.MeshStandardMaterial({
      color: initialTheme.edgeColor,
      roughness: 0.55,
      metalness: 0.2,
    });

    const tableTop = new THREE.Mesh(
      new THREE.BoxGeometry(tableW, TABLE_TOP_THICKNESS, tableL),
      [
        this.tableEdgeMat,
        this.tableEdgeMat,
        this.tableTopMat,
        this.tableEdgeMat,
        this.tableEdgeMat,
        this.tableEdgeMat,
      ],
    );
    tableTop.position.set(0, TABLE_HEIGHT - TABLE_TOP_THICKNESS * 0.5, 0);
    tableTop.receiveShadow = true;
    tableTop.castShadow = true;
    this.scene.add(tableTop);

    const frameMat = new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.45,
      metalness: 0.65,
    });
    const apron = new THREE.Mesh(
      new THREE.BoxGeometry(tableW - 0.14, 0.06, tableL - 0.18),
      frameMat,
    );
    apron.position.set(0, TABLE_HEIGHT - TABLE_TOP_THICKNESS - 0.03, 0);
    this.scene.add(apron);

    const legGeo = new THREE.BoxGeometry(0.055, TABLE_HEIGHT - TABLE_TOP_THICKNESS, 0.055);
    const legPositions: Array<[number, number]> = [
      [-TABLE_HALF_WIDTH + 0.18, -TABLE_HALF_LENGTH + 0.26],
      [TABLE_HALF_WIDTH - 0.18, -TABLE_HALF_LENGTH + 0.26],
      [-TABLE_HALF_WIDTH + 0.18, TABLE_HALF_LENGTH - 0.26],
      [TABLE_HALF_WIDTH - 0.18, TABLE_HALF_LENGTH - 0.26],
    ];
    for (const [lx, lz] of legPositions) {
      const leg = new THREE.Mesh(legGeo, frameMat);
      leg.position.set(lx, (TABLE_HEIGHT - TABLE_TOP_THICKNESS) * 0.5, lz);
      leg.castShadow = true;
      leg.receiveShadow = true;
      this.scene.add(leg);
    }

    for (const lz of [-TABLE_HALF_LENGTH + 0.26, TABLE_HALF_LENGTH - 0.26]) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(tableW - 0.36, 0.04, 0.04), frameMat);
      beam.position.set(0, 0.24, lz);
      this.scene.add(beam);
    }
  }

  applyTableTheme(theme: TableTheme): void {
    const oldMap = this.tableTopMat.map;
    this.tableTopMat.map = this.createTableTexture(theme);
    this.tableTopMat.needsUpdate = true;
    oldMap?.dispose();

    this.tableEdgeMat.color.set(theme.edgeColor);
    this.courtMatMat.color.set(theme.courtColor);
    this.floorMat.color.set(theme.floorColor);
    this.rimLight.color.set(theme.rimLightColor);
    this.stripMat.color.set(theme.stripColor);
    this.borderLineMat.color.set(theme.stripColor);
  }

  private buildNet(): void {
    const netW = NET_HALF_WIDTH * 2;

    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 128);

    ctx.strokeStyle = 'rgba(20, 32, 52, 0.85)';
    ctx.lineWidth = 2;
    for (let x = 0; x <= 512; x += 8) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 128);
      ctx.stroke();
    }
    for (let y = 0; y <= 128; y += 8) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(512, y);
      ctx.stroke();
    }

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 512, 14);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 10, 128);
    ctx.fillRect(502, 0, 10, 128);

    const netTex = new THREE.CanvasTexture(c);
    netTex.colorSpace = THREE.SRGBColorSpace;
    const netMat = new THREE.MeshStandardMaterial({
      map: netTex,
      transparent: true,
      alphaTest: 0.05,
      side: THREE.DoubleSide,
      roughness: 0.7,
    });

    const netMesh = new THREE.Mesh(new THREE.PlaneGeometry(netW, NET_HEIGHT), netMat);
    netMesh.position.set(0, TABLE_HEIGHT + NET_HEIGHT * 0.5, 0);
    netMesh.castShadow = true;
    this.scene.add(netMesh);

    const postMat = new THREE.MeshStandardMaterial({
      color: '#475569',
      roughness: 0.35,
      metalness: 0.85,
    });
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, NET_HEIGHT + 0.04, 12), postMat);
      post.position.set(side * NET_HALF_WIDTH, TABLE_HEIGHT + (NET_HEIGHT + 0.02) * 0.5, 0);
      post.castShadow = true;
      this.scene.add(post);

      const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.055, 0.04), postMat);
      clamp.position.set(side * (TABLE_HALF_WIDTH + 0.02), TABLE_HEIGHT - 0.015, 0);
      this.scene.add(clamp);
    }
  }

  addCameraShake(amount: number): void {
    this.camShake = Math.min(0.08, this.camShake + amount);
  }

  screenToWorldOnPlaneZ(ndcX: number, ndcYTopDown: number, planeZ: number): { x: number; y: number; z: number } {
    this.ndcVec.set(ndcX, -ndcYTopDown);
    this.raycaster.setFromCamera(this.ndcVec, this.camera);
    this.tmpPlane.set(new THREE.Vector3(0, 0, 1), -planeZ);
    const hit = this.raycaster.ray.intersectPlane(this.tmpPlane, this.tmpIntersect);
    if (!hit) {
      return { x: ndcX * 0.9, y: 1.0 - ndcYTopDown * 0.4, z: planeZ };
    }
    return { x: hit.x, y: hit.y, z: planeZ };
  }

  updateCamera(dt: number, ballX: number): void {
    const smooth = Math.min(1, dt * 6.0);
    const ballOffset = THREE.MathUtils.clamp(ballX * this.followBallX, -0.18, 0.18);
    this.baseCamPos.x += (this.targetCamPos.x + ballOffset - this.baseCamPos.x) * smooth;
    this.baseCamPos.y += (this.targetCamPos.y - this.baseCamPos.y) * smooth;
    this.baseCamPos.z += (this.targetCamPos.z - this.baseCamPos.z) * smooth;

    const lookX = this.targetLookAt.x + ballOffset * 0.28;
    this.currentLookAt.x += (lookX - this.currentLookAt.x) * smooth;
    this.currentLookAt.y += (this.targetLookAt.y - this.currentLookAt.y) * smooth;
    this.currentLookAt.z += (this.targetLookAt.z - this.currentLookAt.z) * smooth;

    if (Math.abs(this.camera.fov - this.targetFov) > 0.05) {
      this.camera.fov += (this.targetFov - this.camera.fov) * smooth;
      this.camera.updateProjectionMatrix();
    }

    this.camShake = Math.max(0, this.camShake - dt * 0.28);
    const sx = (Math.random() - 0.5) * 2 * this.camShake;
    const sy = (Math.random() - 0.5) * 2 * this.camShake;

    this.camera.position.set(this.baseCamPos.x + sx, this.baseCamPos.y + sy, this.baseCamPos.z);
    this.camera.lookAt(this.currentLookAt);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    window.removeEventListener('resize', this.resizeHandler);
    this.renderer.dispose();
  }
}
