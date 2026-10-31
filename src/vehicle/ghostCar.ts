import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { ghostPoseAt, type GhostLap, type GhostPose } from '../world/ghost';
import { CarVisual, type CarKind } from './carModel';

/** Opacity of the ghost at a distance. */
const OPACITY = 0.36;

/**
 * Rendering of a ghost lap: the player's car model, translucent, without
 * shadow or collision, posed from the replay at the lap time.
 */
export class GhostCar {
  readonly visual: CarVisual;
  private mat: THREE.MeshStandardMaterial;
  private pose: GhostPose = { x: 0, y: 0, z: 0, heading: 0, steer: 0, roll: 0, pitch: 0, groundRoll: 0, groundPitch: 0 };
  private spin = 0;
  private lastX = 0;
  private lastZ = 0;
  private spins = [0, 0, 0, 0];

  constructor(kind: CarKind, color: number) {
    this.mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.5,
      transparent: true,
      opacity: OPACITY,
      depthWrite: false,
      emissive: 0x6f8fb0,
      emissiveIntensity: 0.25,
    });
    const mats = { body: this.mat, lights: this.mat, blink: this.mat };
    this.visual = new CarVisual(kind, color, mats, true, this.mat);
    this.visual.root.traverse((o) => {
      o.castShadow = false;
      o.receiveShadow = false;
      // Drawn after the opaque scene so the track shows through.
      o.renderOrder = 2;
    });
    this.visual.root.visible = false;
  }

  /**
   * Poses the ghost at lap time t (null hides it). With a `viewer` (the
   * cockpit camera), the ghost fades out as it gets close, so it never sits
   * in the driver's face.
   */
  update(lap: GhostLap | null, t: number | null, viewer: { x: number; z: number } | null = null): void {
    const root = this.visual.root;
    // Just past the line the clock can sit a hair before the first sample.
    if (!lap || t === null || !ghostPoseAt(lap, Math.max(t, lap.t0), this.pose)) {
      root.visible = false;
      return;
    }
    const fade = viewer ? smoothstep(4, 12, Math.hypot(this.pose.x - viewer.x, this.pose.z - viewer.z)) : 1;
    if (fade <= 0.01) {
      root.visible = false;
      return;
    }
    const p = this.pose;
    // Wheels roll by the distance covered since the last frame.
    const moved = root.visible ? Math.hypot(p.x - this.lastX, p.z - this.lastZ) : 0;
    if (moved < 20) this.spin += moved / this.visual.dims.wheelR;
    this.lastX = p.x;
    this.lastZ = p.z;
    this.spins.fill(this.spin);
    root.visible = true;
    this.visual.setPose(p.x, p.y, p.z, p.heading, p.roll, p.pitch, p.groundRoll, p.groundPitch);
    this.visual.setWheels(p.steer, this.spins);
    this.mat.opacity = OPACITY * fade;
  }

  get visible(): boolean {
    return this.visual.root.visible;
  }

  dispose(): void {
    this.visual.dispose();
    this.mat.dispose();
  }
}
