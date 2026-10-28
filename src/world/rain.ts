import * as THREE from 'three';

const COUNT = 1400;
const BOX = 50;
const HEIGHT = 26;

/** Soft rain streaks living in a box that follows the camera. */
export class Rain {
  readonly group = new THREE.Group();
  private geo = new THREE.BufferGeometry();
  private mat = new THREE.LineBasicMaterial({ color: 0xb8c4d0, transparent: true, opacity: 0.2, depthWrite: false });
  private drops = new Float32Array(COUNT * 3);
  private pos = new Float32Array(COUNT * 6);

  constructor() {
    for (let i = 0; i < COUNT; i++) {
      this.drops[i * 3] = (Math.random() - 0.5) * BOX;
      this.drops[i * 3 + 1] = Math.random() * HEIGHT - 4;
      this.drops[i * 3 + 2] = (Math.random() - 0.5) * BOX;
    }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    const lines = new THREE.LineSegments(this.geo, this.mat);
    lines.frustumCulled = false;
    this.group.add(lines);
    this.group.visible = false;
  }

  /** `vel` is the camera velocity, so streaks lean as you drive. */
  update(dt: number, camPos: THREE.Vector3, vel: THREE.Vector3, enabled: boolean): void {
    this.group.visible = enabled;
    if (!enabled) return;
    this.group.position.copy(camPos);
    const fall = 14;
    const sx = -vel.x * 0.03;
    const sz = -vel.z * 0.03;
    for (let i = 0; i < COUNT; i++) {
      const k = i * 3;
      let x = this.drops[k] - vel.x * dt;
      let y = this.drops[k + 1] - fall * dt;
      let z = this.drops[k + 2] - vel.z * dt;
      if (y < -4) y += HEIGHT;
      if (x < -BOX / 2) x += BOX;
      else if (x > BOX / 2) x -= BOX;
      if (z < -BOX / 2) z += BOX;
      else if (z > BOX / 2) z -= BOX;
      this.drops[k] = x;
      this.drops[k + 1] = y;
      this.drops[k + 2] = z;
      const o = i * 6;
      this.pos[o] = x;
      this.pos[o + 1] = y;
      this.pos[o + 2] = z;
      this.pos[o + 3] = x + sx;
      this.pos[o + 4] = y + 0.55;
      this.pos[o + 5] = z + sz;
    }
    this.geo.attributes.position.needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
