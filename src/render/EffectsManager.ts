import * as THREE from 'three';
import type { ArcadeTarget, Vec3 } from '../types';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  active: boolean;
}

interface Ripple {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  active: boolean;
}

const MAX_PARTICLES = 140;
const MAX_RIPPLES = 8;

export class EffectsManager {
  private particles: Particle[] = [];
  private ripples: Ripple[] = [];
  private targetMeshes = new Map<string, THREE.Group>();
  private shieldMesh: THREE.Mesh;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    const pGeo = new THREE.BoxGeometry(0.014, 0.014, 0.014);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0,
      });
      const mesh = new THREE.Mesh(pGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 0.4,
        active: false,
      });
    }

    const rGeo = new THREE.RingGeometry(0.025, 0.04, 24);
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(rGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      scene.add(mesh);
      this.ripples.push({ mesh, life: 0, maxLife: 0.35, active: false });
    }

    // Translucent cyan Guard Shield energy barrier behind player baseline
    this.shieldMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.72, 0.24),
      new THREE.MeshBasicMaterial({
        color: '#22d3ee',
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.shieldMesh.position.set(0, 0.90, 1.48);
    this.shieldMesh.visible = false;
    scene.add(this.shieldMesh);
  }

  updateShield(active: boolean, nowSec: number): void {
    this.shieldMesh.visible = active;
    if (!active) return;
    const mat = this.shieldMesh.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.24 + Math.sin(nowSec * 9) * 0.12;
  }

  spawnImpactBurst(pos: Vec3, colorHex: string, count = 12, speed = 2.8): void {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.active) continue;
      p.active = true;
      p.life = 0;
      p.maxLife = 0.28 + Math.random() * 0.24;
      p.mesh.position.set(pos.x, pos.y, pos.z);
      p.mesh.scale.setScalar(0.8 + Math.random() * 0.9);
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.color.set(colorHex);
      mat.opacity = 1;
      p.mesh.visible = true;

      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI;
      const sp = speed * (0.45 + Math.random() * 0.75);
      p.vel.set(
        Math.sin(phi) * Math.cos(theta) * sp,
        Math.abs(Math.cos(phi)) * sp * 0.8 + 0.5,
        Math.sin(phi) * Math.sin(theta) * sp,
      );

      spawned++;
      if (spawned >= count) break;
    }
  }

  /**
   * Emits a continuous glowing ember / lightning spark along a skill ball's trajectory.
   */
  spawnTrailSpark(pos: Vec3, colorHex: string, secondaryHex?: string, count = 2): void {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.active) continue;
      p.active = true;
      p.life = 0;
      p.maxLife = 0.22 + Math.random() * 0.18;
      p.mesh.position.set(
        pos.x + (Math.random() - 0.5) * 0.032,
        pos.y + (Math.random() - 0.5) * 0.032,
        pos.z + (Math.random() - 0.5) * 0.032,
      );
      p.mesh.scale.setScalar(0.65 + Math.random() * 1.15);
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.color.set(secondaryHex && Math.random() > 0.5 ? secondaryHex : colorHex);
      mat.opacity = 0.95;
      p.mesh.visible = true;

      p.vel.set(
        (Math.random() - 0.5) * 1.4,
        0.35 + Math.random() * 0.95,
        (Math.random() - 0.5) * 1.4,
      );

      spawned++;
      if (spawned >= count) break;
    }
  }

  spawnTableRipple(pos: Vec3, colorHex = '#93c5fd'): void {
    for (const r of this.ripples) {
      if (r.active) continue;
      r.active = true;
      r.life = 0;
      r.maxLife = 0.32;
      r.mesh.position.set(pos.x, pos.y + 0.004, pos.z);
      r.mesh.scale.setScalar(0.6);
      const mat = r.mesh.material as THREE.MeshBasicMaterial;
      mat.color.set(colorHex);
      mat.opacity = 0.75;
      r.mesh.visible = true;
      break;
    }
  }

  syncTargets(targets: ArcadeTarget[], visible: boolean): void {
    const activeIds = new Set(visible ? targets.filter((t) => t.alive).map((t) => t.id) : []);

    // Remove dead/hidden targets
    for (const [id, group] of this.targetMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(group);
        this.targetMeshes.delete(id);
      }
    }

    if (!visible) return;

    for (const t of targets) {
      if (!t.alive) continue;
      let group = this.targetMeshes.get(t.id);
      if (!group) {
        group = this.createTargetMesh(t);
        this.targetMeshes.set(t.id, group);
        this.scene.add(group);
      }
      group.position.set(t.pos.x, t.pos.y, t.pos.z);
      group.rotation.z += 0.015;
    }
  }

  private createTargetMesh(t: ArcadeTarget): THREE.Group {
    const group = new THREE.Group();

    const outerRing = new THREE.Mesh(
      new THREE.TorusGeometry(t.radius, 0.016, 12, 32),
      new THREE.MeshStandardMaterial({
        color: t.color,
        emissive: t.color,
        emissiveIntensity: 0.75,
        roughness: 0.25,
      }),
    );
    group.add(outerRing);

    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(t.radius * 0.92, 28),
      new THREE.MeshBasicMaterial({
        color: t.color,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
      }),
    );
    group.add(disc);

    // Bullseye center
    const center = new THREE.Mesh(
      new THREE.CircleGeometry(t.radius * 0.34, 20),
      new THREE.MeshBasicMaterial({
        color: t.kind === 'gold' ? '#fef08a' : '#f8fafc',
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
      }),
    );
    center.position.z = 0.004;
    group.add(center);

    // Spin-gate crosshair marker
    if (t.kind === 'spin_gate') {
      const innerRing = new THREE.Mesh(
        new THREE.TorusGeometry(t.radius * 0.62, 0.008, 8, 24),
        new THREE.MeshBasicMaterial({ color: '#e879f9' }),
      );
      innerRing.position.z = 0.005;
      group.add(innerRing);
    }

    // Floating label badge for Roguelike power-up rings
    if (t.label) {
      const lc = document.createElement('canvas');
      lc.width = 256;
      lc.height = 64;
      const lctx = lc.getContext('2d')!;
      lctx.fillStyle = 'rgba(6, 12, 24, 0.82)';
      lctx.strokeStyle = t.color;
      lctx.lineWidth = 4;
      lctx.beginPath();
      lctx.roundRect(10, 6, 236, 52, 26);
      lctx.fill();
      lctx.stroke();
      lctx.fillStyle = '#ffffff';
      lctx.font = 'bold 28px system-ui, sans-serif';
      lctx.textAlign = 'center';
      lctx.textBaseline = 'middle';
      lctx.fillText(t.label, 128, 33);
      const tex = new THREE.CanvasTexture(lc);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }),
      );
      sprite.scale.set(0.32, 0.08, 1);
      sprite.position.set(0, t.radius + 0.09, 0);
      group.add(sprite);
    }

    return group;
  }

  update(dt: number): void {
    for (const p of this.particles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 7.2 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += dt * 7;
      p.mesh.rotation.y += dt * 5;
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = 1 - p.life / p.maxLife;
    }

    for (const r of this.ripples) {
      if (!r.active) continue;
      r.life += dt;
      if (r.life >= r.maxLife) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const prog = r.life / r.maxLife;
      r.mesh.scale.setScalar(0.6 + prog * 2.2);
      const mat = r.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - prog) * 0.72;
    }
  }
}
