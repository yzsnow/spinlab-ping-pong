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
import {
  createNetTexture,
  createSponsorBannerTexture,
  createTableSurfaceMaps,
} from './ProceduralTextures';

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
      fogDensity: 0.068,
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
  const fogDensity = 0.068 * (preset.camZ / camZ);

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
  public readonly cameraP2: THREE.PerspectiveCamera;

  private currentView: CameraViewId = 'standard';
  private perspectiveSide: 'near' | 'far' = 'near';
  private baseCamPos = new THREE.Vector3(0, 1.62, 2.76);
  private targetCamPos = new THREE.Vector3(0, 1.62, 2.76);
  private currentLookAt = new THREE.Vector3(0, 0.82, -0.34);
  private targetLookAt = new THREE.Vector3(0, 0.82, -0.34);
  private targetFov = 46;
  private followBallX = 0.14;
  private camShake = 0;
  private replayMode = false;
  private raycaster = new THREE.Raycaster();
  private ndcVec = new THREE.Vector2();
  private tmpPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private tmpIntersect = new THREE.Vector3();
  private container: HTMLElement;
  private resizeHandler: () => void;

  // Dynamic themeable materials & lights
  private keyLight!: THREE.SpotLight;
  private floorMat!: THREE.MeshStandardMaterial;
  private courtMatMat!: THREE.MeshStandardMaterial;
  private borderLineMat!: THREE.LineBasicMaterial;
  private stripMat!: THREE.MeshBasicMaterial;
  private rimLight!: THREE.DirectionalLight;
  private tableTopMat!: THREE.MeshStandardMaterial;
  private tableEdgeMat!: THREE.MeshStandardMaterial;

  // Rich stadium elements: crowd silhouettes + animated cheer + LED scoreboard
  private crowdGroup = new THREE.Group();
  private crowdHeads!: THREE.InstancedMesh;
  private crowdBasePositions: THREE.Vector3[] = [];
  private crowdCheerTimer = 0;
  private ledCanvas!: HTMLCanvasElement;
  private ledCtx!: CanvasRenderingContext2D;
  private ledTex!: THREE.CanvasTexture;
  private ledScoreboardGroup = new THREE.Group();
  private lastLedKey = '';
  private dummyObj = new THREE.Object3D();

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
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#09101d');
    this.scene.fog = new THREE.FogExp2('#09101d', 0.068);

    this.camera = new THREE.PerspectiveCamera(46, 1.6, 0.05, 56);
    this.cameraP2 = new THREE.PerspectiveCamera(48, 0.8, 0.05, 56);
    this.cameraP2.position.set(0, 1.62, -2.76);
    this.cameraP2.lookAt(0, 0.82, 0.34);

    this.buildLighting();
    this.buildArena();
    this.buildStadiumCrowd();
    this.buildLedScoreboard();
    this.buildTable(TABLE_THEMES[0]);
    this.buildNet();

    this.resizeHandler = () => this.updateViewportAndProjection();
    this.updateViewportAndProjection();
    window.addEventListener('resize', this.resizeHandler);
    window.addEventListener('orientationchange', this.resizeHandler);
    window.visualViewport?.addEventListener('resize', this.resizeHandler);
  }

  applyQualityTier(tier: 'low' | 'medium' | 'high'): void {
    const dpr = window.devicePixelRatio || 1;
    if (tier === 'low') {
      this.renderer.setPixelRatio(Math.min(dpr, 1.0));
      this.renderer.shadowMap.enabled = false;
      this.crowdGroup.visible = false;
    } else if (tier === 'medium') {
      this.renderer.setPixelRatio(Math.min(dpr, 1.35));
      this.renderer.shadowMap.enabled = true;
      this.keyLight.shadow.mapSize.set(1024, 1024);
      this.keyLight.shadow.map?.dispose();
      this.keyLight.shadow.map = null;
      this.crowdGroup.visible = true;
    } else {
      this.renderer.setPixelRatio(Math.min(dpr, 2.0));
      this.renderer.shadowMap.enabled = true;
      this.keyLight.shadow.mapSize.set(2048, 2048);
      this.keyLight.shadow.map?.dispose();
      this.keyLight.shadow.map = null;
      this.crowdGroup.visible = true;
    }
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h);
  }

  setPerspectiveSide(side: 'near' | 'far', immediate = false): void {
    if (this.perspectiveSide === side && !immediate) return;
    this.perspectiveSide = side;
    this.setCameraView(this.currentView, immediate);
  }

  getPerspectiveSide(): 'near' | 'far' {
    return this.perspectiveSide;
  }

  setCameraView(view: CameraViewId, immediate = false): void {
    this.currentView = view;
    this.replayMode = false;
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const rig = computeResponsiveCameraRig(w, h, view);
    const s = this.perspectiveSide === 'far' ? -1 : 1;
    this.targetCamPos.set(rig.camX * s, rig.camY, rig.camZ * s);
    this.targetLookAt.set(rig.lookAtX * s, rig.lookAtY, rig.lookAtZ * s);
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

  setReplayCamera(active: boolean, ballPos?: { x: number; y: number; z: number }): void {
    this.replayMode = active;
    if (active && ballPos) {
      this.targetCamPos.set(1.85, 1.46, 0.95);
      this.targetLookAt.set(ballPos.x * 0.25, Math.max(0.84, ballPos.y * 0.82), ballPos.z * 0.45);
      this.targetFov = 42;
    } else if (!active) {
      this.setCameraView(this.currentView, false);
    }
  }

  isReplayCameraActive(): boolean {
    return this.replayMode;
  }

  clearCameraShake(): void {
    this.camShake = 0;
  }

  triggerCrowdCheer(): void {
    this.crowdCheerTimer = 2.0;
  }

  private updateViewportAndProjection(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const rig = computeResponsiveCameraRig(w, h, this.currentView);
    const s = this.perspectiveSide === 'far' ? -1 : 1;

    this.camera.aspect = rig.aspect;
    this.targetFov = rig.fov;
    this.camera.fov = rig.fov;
    this.camera.updateProjectionMatrix();

    this.targetCamPos.set(rig.camX * s, rig.camY, rig.camZ * s);
    this.targetLookAt.set(rig.lookAtX * s, rig.lookAtY, rig.lookAtZ * s);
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
    const hemi = new THREE.HemisphereLight('#b8d4ff', '#1e293b', 0.78);
    this.scene.add(hemi);

    this.keyLight = new THREE.SpotLight('#fff6e8', 24, 20, Math.PI * 0.34, 0.52, 1.12);
    this.keyLight.position.set(0.35, 4.7, 1.05);
    this.keyLight.target.position.set(0, TABLE_HEIGHT, -0.15);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 1.2;
    this.keyLight.shadow.camera.far = 10.5;
    this.keyLight.shadow.bias = -0.0004;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight('#60a5fa', 1.25);
    this.rimLight.position.set(-2.4, 2.9, -3.6);
    this.scene.add(this.rimLight);

    const fill = new THREE.DirectionalLight('#f9a8d4', 0.38);
    fill.position.set(3.2, 1.8, 1.8);
    this.scene.add(fill);
  }

  private buildArena(): void {
    const floorGeo = new THREE.PlaneGeometry(24, 24);
    this.floorMat = new THREE.MeshStandardMaterial({
      color: '#172030',
      roughness: 0.74,
      metalness: 0.08,
    });
    const floor = new THREE.Mesh(floorGeo, this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const matGeo = new THREE.PlaneGeometry(5.6, 7.6);
    this.courtMatMat = new THREE.MeshStandardMaterial({
      color: '#211c2b',
      roughness: 0.78,
      metalness: 0.06,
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
      opacity: 0.34,
    });
    const borderLine = new THREE.LineSegments(borderEdges, this.borderLineMat);
    borderLine.rotation.x = -Math.PI / 2;
    borderLine.position.y = 0.006;
    this.scene.add(borderLine);

    // Perimeter LED Sponsor Boards
    const backBannerTex = createSponsorBannerTexture('SPINLAB PRO  ·  WORLD TOUR', '#38bdf8');
    const sideBannerTexL = createSponsorBannerTexture('480HZ SPIN PHYSICS', '#fbbf24');
    const sideBannerTexR = createSponsorBannerTexture('GRAND SLAM ARENA', '#fb7185');

    const backBannerMat = new THREE.MeshStandardMaterial({
      map: backBannerTex,
      emissiveMap: backBannerTex,
      emissive: '#ffffff',
      emissiveIntensity: 0.35,
      roughness: 0.4,
      metalness: 0.25,
    });
    const backBarrier = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.78, 0.08), backBannerMat);
    backBarrier.position.set(0, 0.39, -3.95);
    backBarrier.receiveShadow = true;
    this.scene.add(backBarrier);

    // Opposite-side barrier (visible when playing P2 far-side split screen!)
    const frontBarrier = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.78, 0.08), backBannerMat);
    frontBarrier.position.set(0, 0.39, 3.95);
    frontBarrier.rotation.y = Math.PI;
    this.scene.add(frontBarrier);

    this.stripMat = new THREE.MeshBasicMaterial({ color: '#38bdf8' });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(6.2, 0.03, 0.09), this.stripMat);
    strip.position.set(0, 0.78, -3.94);
    this.scene.add(strip);

    const sideMatL = new THREE.MeshStandardMaterial({
      map: sideBannerTexL,
      emissiveMap: sideBannerTexL,
      emissive: '#ffffff',
      emissiveIntensity: 0.28,
      roughness: 0.4,
      metalness: 0.25,
    });
    const sideMatR = new THREE.MeshStandardMaterial({
      map: sideBannerTexR,
      emissiveMap: sideBannerTexR,
      emissive: '#ffffff',
      emissiveIntensity: 0.28,
      roughness: 0.4,
      metalness: 0.25,
    });

    const leftBarrier = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.78, 7.8), sideMatL);
    leftBarrier.position.set(-3.15, 0.39, 0);
    this.scene.add(leftBarrier);
    const rightBarrier = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.78, 7.8), sideMatR);
    rightBarrier.position.set(3.15, 0.39, 0);
    this.scene.add(rightBarrier);

    // Overhead competition lighting truss
    const trussMat = new THREE.MeshStandardMaterial({
      color: '#334155',
      roughness: 0.4,
      metalness: 0.8,
    });
    const truss = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.12, 0.42), trussMat);
    truss.position.set(0, 3.92, -0.3);
    this.scene.add(truss);
    const lampBar = new THREE.Mesh(
      new THREE.BoxGeometry(2.9, 0.06, 0.26),
      new THREE.MeshBasicMaterial({ color: '#e0f2fe' }),
    );
    lampBar.position.set(0, 3.84, -0.3);
    this.scene.add(lampBar);
  }

  private buildStadiumCrowd(): void {
    const tierMat = new THREE.MeshStandardMaterial({
      color: '#0d1526',
      roughness: 0.85,
      metalness: 0.1,
    });

    // Tiered seating blocks behind & around court
    const positions: THREE.Vector3[] = [];
    for (let row = 0; row < 3; row++) {
      const y = 0.65 + row * 0.62;
      const zBack = -4.95 - row * 0.72;

      const backStep = new THREE.Mesh(new THREE.BoxGeometry(10.5, 0.60, 0.68), tierMat);
      backStep.position.set(0, y - 0.30, zBack);
      this.crowdGroup.add(backStep);

      for (let x = -4.4; x <= 4.4; x += 0.52) {
        if (Math.random() < 0.14) continue;
        positions.push(new THREE.Vector3(x + (Math.random() - 0.5) * 0.16, y + 0.24, zBack));
      }

      for (const side of [-1, 1]) {
        const sx = side * (4.15 + row * 0.72);
        const sideStep = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.60, 8.6), tierMat);
        sideStep.position.set(sx, y - 0.30, -0.4);
        this.crowdGroup.add(sideStep);

        for (let z = -3.9; z <= 2.9; z += 0.56) {
          if (Math.random() < 0.18) continue;
          positions.push(new THREE.Vector3(sx, y + 0.24, z + (Math.random() - 0.5) * 0.18));
        }
      }
    }

    const personGeo = new THREE.CapsuleGeometry(0.14, 0.26, 4, 8);
    const personMat = new THREE.MeshStandardMaterial({
      color: '#334155',
      roughness: 0.85,
      metalness: 0.05,
    });
    this.crowdHeads = new THREE.InstancedMesh(personGeo, personMat, positions.length);
    this.crowdBasePositions = positions;

    const palette = ['#334155', '#3b4a62', '#475569', '#2b3b55', '#4b3b52'];
    const c = new THREE.Color();
    for (let i = 0; i < positions.length; i++) {
      this.dummyObj.position.copy(positions[i]);
      this.dummyObj.scale.set(1, 0.88 + Math.random() * 0.28, 1);
      this.dummyObj.updateMatrix();
      this.crowdHeads.setMatrixAt(i, this.dummyObj.matrix);
      c.set(palette[i % palette.length]);
      this.crowdHeads.setColorAt(i, c);
    }
    this.crowdHeads.instanceMatrix.needsUpdate = true;
    if (this.crowdHeads.instanceColor) this.crowdHeads.instanceColor.needsUpdate = true;
    this.crowdGroup.add(this.crowdHeads);
    this.scene.add(this.crowdGroup);
  }

  private buildLedScoreboard(): void {
    this.ledCanvas = document.createElement('canvas');
    this.ledCanvas.width = 512;
    this.ledCanvas.height = 160;
    this.ledCtx = this.ledCanvas.getContext('2d')!;
    this.ledTex = new THREE.CanvasTexture(this.ledCanvas);
    this.ledTex.colorSpace = THREE.SRGBColorSpace;
    this.updateArenaScoreboard('YOU', 0, 'AI', 0, 'SPINLAB ARENA');

    const frameMat = new THREE.MeshStandardMaterial({
      color: '#0f172a',
      roughness: 0.35,
      metalness: 0.8,
    });
    const screenMat = new THREE.MeshBasicMaterial({ map: this.ledTex });

    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.65, 0.86, 0.14), frameMat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(2.50, 0.76), screenMat);
    screen.position.set(0, 0, 0.08);
    this.ledScoreboardGroup.position.set(0, 1.88, -4.85);
    this.ledScoreboardGroup.add(frame, screen);
    this.scene.add(this.ledScoreboardGroup);
  }

  setArenaScoreboardVisible(visible: boolean): void {
    this.ledScoreboardGroup.visible = visible;
  }

  updateArenaScoreboard(
    p1Name: string,
    p1Score: number,
    p2Name: string,
    p2Score: number,
    tagText: string,
  ): void {
    const key = `${p1Name}:${p1Score}:${p2Name}:${p2Score}:${tagText}`;
    if (key === this.lastLedKey) return;
    this.lastLedKey = key;

    const ctx = this.ledCtx;
    ctx.fillStyle = '#060c18';
    ctx.fillRect(0, 0, 512, 160);

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 504, 152);

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(tagText, 256, 30);

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.fillText(p1Name, 118, 68);
    ctx.fillText(p2Name, 394, 68);

    ctx.fillStyle = '#fbbf24';
    ctx.font = 'bold 64px system-ui, sans-serif';
    ctx.fillText(String(p1Score), 118, 128);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(':', 256, 122);
    ctx.fillStyle = '#fb7185';
    ctx.fillText(String(p2Score), 394, 128);

    this.ledTex.needsUpdate = true;
  }

  private buildTable(initialTheme: TableTheme): void {
    const tableW = TABLE_HALF_WIDTH * 2;
    const tableL = TABLE_HALF_LENGTH * 2;

    const maps = createTableSurfaceMaps(initialTheme);
    this.tableTopMat = new THREE.MeshStandardMaterial({
      map: maps.map,
      roughnessMap: maps.roughnessMap,
      roughness: 0.44,
      metalness: 0.08,
    });
    this.tableEdgeMat = new THREE.MeshStandardMaterial({
      color: initialTheme.edgeColor,
      roughness: 0.48,
      metalness: 0.28,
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
      color: '#253244',
      roughness: 0.34,
      metalness: 0.82,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: '#cbd5e1',
      roughness: 0.22,
      metalness: 0.92,
    });

    const apron = new THREE.Mesh(
      new THREE.BoxGeometry(tableW - 0.14, 0.065, tableL - 0.18),
      frameMat,
    );
    apron.position.set(0, TABLE_HEIGHT - TABLE_TOP_THICKNESS - 0.032, 0);
    this.scene.add(apron);

    // Metallic tubular legs with leveling feet & angled competition cross-bracing
    const legGeo = new THREE.CylinderGeometry(0.026, 0.026, TABLE_HEIGHT - TABLE_TOP_THICKNESS, 16);
    const footGeo = new THREE.CylinderGeometry(0.042, 0.048, 0.024, 16);
    const footMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.9 });
    const legPositions: Array<[number, number]> = [
      [-TABLE_HALF_WIDTH + 0.20, -TABLE_HALF_LENGTH + 0.30],
      [TABLE_HALF_WIDTH - 0.20, -TABLE_HALF_LENGTH + 0.30],
      [-TABLE_HALF_WIDTH + 0.20, TABLE_HALF_LENGTH - 0.30],
      [TABLE_HALF_WIDTH - 0.20, TABLE_HALF_LENGTH - 0.30],
    ];
    for (const [lx, lz] of legPositions) {
      const leg = new THREE.Mesh(legGeo, chromeMat);
      leg.position.set(lx, (TABLE_HEIGHT - TABLE_TOP_THICKNESS) * 0.5, lz);
      leg.castShadow = true;
      leg.receiveShadow = true;
      this.scene.add(leg);

      const foot = new THREE.Mesh(footGeo, footMat);
      foot.position.set(lx, 0.012, lz);
      this.scene.add(foot);
    }

    for (const lz of [-TABLE_HALF_LENGTH + 0.30, TABLE_HALF_LENGTH - 0.30]) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(tableW - 0.40, 0.04, 0.04), frameMat);
      beam.position.set(0, 0.24, lz);
      this.scene.add(beam);
    }
    const centerStrut = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.04, tableL - 0.60), frameMat);
    centerStrut.position.set(0, 0.24, 0);
    this.scene.add(centerStrut);
  }

  applyTableTheme(theme: TableTheme): void {
    const oldMap = this.tableTopMat.map;
    const oldRough = this.tableTopMat.roughnessMap;
    const maps = createTableSurfaceMaps(theme);
    this.tableTopMat.map = maps.map;
    this.tableTopMat.roughnessMap = maps.roughnessMap;
    this.tableTopMat.needsUpdate = true;
    oldMap?.dispose();
    oldRough?.dispose();

    this.tableEdgeMat.color.set(theme.edgeColor);
    this.courtMatMat.color.set(theme.courtColor);
    this.floorMat.color.set(theme.floorColor);
    this.rimLight.color.set(theme.rimLightColor);
    this.stripMat.color.set(theme.stripColor);
    this.borderLineMat.color.set(theme.stripColor);
  }

  private buildNet(): void {
    const netW = NET_HALF_WIDTH * 2;
    const netMat = new THREE.MeshStandardMaterial({
      map: createNetTexture(),
      transparent: true,
      alphaTest: 0.05,
      side: THREE.DoubleSide,
      roughness: 0.68,
    });

    const netMesh = new THREE.Mesh(new THREE.PlaneGeometry(netW, NET_HEIGHT), netMat);
    netMesh.position.set(0, TABLE_HEIGHT + NET_HEIGHT * 0.5, 0);
    netMesh.castShadow = true;
    this.scene.add(netMesh);

    const postMat = new THREE.MeshStandardMaterial({
      color: '#64748b',
      roughness: 0.28,
      metalness: 0.88,
    });
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, NET_HEIGHT + 0.04, 14), postMat);
      post.position.set(side * NET_HALF_WIDTH, TABLE_HEIGHT + (NET_HEIGHT + 0.02) * 0.5, 0);
      post.castShadow = true;
      this.scene.add(post);

      // Detailed clamp body & tightening screw knob
      const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.06, 0.044), postMat);
      clamp.position.set(side * (TABLE_HALF_WIDTH + 0.02), TABLE_HEIGHT - 0.018, 0);
      this.scene.add(clamp);

      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.036, 10), postMat);
      screw.position.set(side * (TABLE_HALF_WIDTH + 0.024), TABLE_HEIGHT - 0.058, 0);
      this.scene.add(screw);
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
    // Animate crowd cheering wave subtly after great points
    if (this.crowdCheerTimer > 0 && this.crowdGroup.visible) {
      this.crowdCheerTimer = Math.max(0, this.crowdCheerTimer - dt);
      const waveAmp = Math.min(1, this.crowdCheerTimer) * 0.09;
      for (let i = 0; i < this.crowdBasePositions.length; i++) {
        const bp = this.crowdBasePositions[i];
        const hop = Math.abs(Math.sin(this.crowdCheerTimer * 10 + i * 0.7)) * waveAmp;
        this.dummyObj.position.set(bp.x, bp.y + hop, bp.z);
        this.dummyObj.scale.set(1, 1, 1);
        this.dummyObj.updateMatrix();
        this.crowdHeads.setMatrixAt(i, this.dummyObj.matrix);
      }
      this.crowdHeads.instanceMatrix.needsUpdate = true;
    }

    const smooth = Math.min(1, dt * (this.replayMode ? 3.5 : 6.0));
    const ballOffset = this.replayMode ? 0 : THREE.MathUtils.clamp(ballX * this.followBallX, -0.18, 0.18);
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

    // Keep P2 far-side split-screen camera softly tracking ball
    const p2BallOff = THREE.MathUtils.clamp(-ballX * 0.14, -0.18, 0.18);
    this.cameraP2.position.x += (p2BallOff - this.cameraP2.position.x) * smooth;
    this.cameraP2.position.y = 1.62;
    this.cameraP2.position.z = -2.76;
    this.cameraP2.lookAt(p2BallOff * 0.25, 0.82, 0.34);
  }

  render(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
    if (Math.abs(this.camera.aspect - w / h) > 0.01) {
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this.renderer.render(this.scene, this.camera);
  }

  renderSplitScreen(leftIsNearSide: boolean): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const halfW = Math.floor(w / 2);
    const halfAspect = Math.max(0.32, halfW / h);

    this.camera.aspect = halfAspect;
    this.camera.fov = 52;
    this.camera.updateProjectionMatrix();
    this.cameraP2.aspect = halfAspect;
    this.cameraP2.fov = 52;
    this.cameraP2.updateProjectionMatrix();

    this.renderer.setScissorTest(true);

    // Left viewport
    this.renderer.setViewport(0, 0, halfW, h);
    this.renderer.setScissor(0, 0, halfW, h);
    this.renderer.render(this.scene, leftIsNearSide ? this.camera : this.cameraP2);

    // Right viewport
    this.renderer.setViewport(halfW, 0, w - halfW, h);
    this.renderer.setScissor(halfW, 0, w - halfW, h);
    this.renderer.render(this.scene, leftIsNearSide ? this.cameraP2 : this.camera);

    this.renderer.setScissorTest(false);
  }

  dispose(): void {
    window.removeEventListener('resize', this.resizeHandler);
    window.removeEventListener('orientationchange', this.resizeHandler);
    window.visualViewport?.removeEventListener('resize', this.resizeHandler);
    this.renderer.dispose();
  }
}
