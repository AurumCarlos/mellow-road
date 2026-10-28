import * as THREE from 'three';

const MAX_SEGMENTS = 2400;
const REBASE_DIST = 3000;

/**
 * Tyre marks as a ring buffer of quads in one mesh. Positions are stored
 * relative to a local origin that is reset when the car gets far away, so
 * float32 precision never degrades.
 */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(MAX_SEGMENTS * 6 * 3);
  private col = new Float32Array(MAX_SEGMENTS * 6 * 4);
  private next = 0;
  private last: ({ x: number; y: number; z: number } | null)[] = [null, null, null, null];
  private origin = new THREE.Vector3();
  private mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  clear(): void {
    this.pos.fill(0);
    this.col.fill(0);
    this.last = [null, null, null, null];
    this.next = 0;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  /**
   * @param intensity 0 = lift the pen, 1 = darkest mark
   * @param hx, hz unit heading vector of the car (marks are perpendicular to it)
   */
  add(wheel: number, x: number, y: number, z: number, hx: number, hz: number, intensity: number, width: number): void {
    if (Math.hypot(x - this.origin.x, z - this.origin.z) > REBASE_DIST) {
      this.clear();
      this.origin.set(x, 0, z);
      this.mesh.position.copy(this.origin);
    }
    const lx = x - this.origin.x;
    const lz = z - this.origin.z;
    const ly = y + 0.03;
    const prev = this.last[wheel];
    if (intensity <= 0.02) {
      this.last[wheel] = null;
      return;
    }
    if (!prev) {
      this.last[wheel] = { x: lx, y: ly, z: lz };
      return;
    }
    if ((lx - prev.x) ** 2 + (lz - prev.z) ** 2 < 0.25) return;
    const px = hz * width * 0.5;
    const pz = -hx * width * 0.5;
    const o = this.next * 18;
    const quad = [
      prev.x - px, prev.y, prev.z - pz,
      lx - px, ly, lz - pz,
      prev.x + px, prev.y, prev.z + pz,
      prev.x + px, prev.y, prev.z + pz,
      lx - px, ly, lz - pz,
      lx + px, ly, lz + pz,
    ];
    this.pos.set(quad, o);
    const a = Math.min(0.55, intensity * 0.55);
    for (let k = 0; k < 6; k++) this.col.set([0.07, 0.07, 0.07, a], this.next * 24 + k * 4);
    this.next = (this.next + 1) % MAX_SEGMENTS;
    this.last[wheel] = { x: lx, y: ly, z: lz };
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}

const SMOKE_MAX = 500;

const smokeVert = /* glsl */ `
attribute float size;
attribute float alpha;
uniform float scale;
varying float vAlpha;
#include <fog_pars_vertex>
void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = size * scale / max(0.1, -mvPosition.z);
  gl_Position = projectionMatrix * mvPosition;
  vAlpha = alpha;
  #include <fog_vertex>
}`;

const smokeFrag = /* glsl */ `
uniform vec3 color;
varying float vAlpha;
#include <fog_pars_fragment>
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.05, d) * vAlpha;
  if (a < 0.01) discard;
  gl_FragColor = vec4(color, a);
  #include <fog_fragment>
  #include <colorspace_fragment>
}`;

/** Soft tyre smoke as a pool of point sprites. */
export class Smoke {
  readonly points: THREE.Points;
  private geo = new THREE.BufferGeometry();
  private mat: THREE.ShaderMaterial;
  private pos = new Float32Array(SMOKE_MAX * 3);
  private vel = new Float32Array(SMOKE_MAX * 3);
  private size = new Float32Array(SMOKE_MAX);
  private alpha = new Float32Array(SMOKE_MAX);
  private life = new Float32Array(SMOKE_MAX);
  private next = 0;
  private origin = new THREE.Vector3();

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('size', new THREE.BufferAttribute(this.size, 1));
    this.geo.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: smokeVert,
      fragmentShader: smokeFrag,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { scale: { value: 400 }, color: { value: new THREE.Color(0xdedcd8) } }]),
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
  }

  setScale(viewportHeight: number): void {
    this.mat.uniforms.scale.value = viewportHeight * 0.5;
  }

  setColor(c: THREE.Color): void {
    (this.mat.uniforms.color.value as THREE.Color).copy(c);
  }

  emit(x: number, y: number, z: number, vx: number, vz: number, amount: number): void {
    if (Math.hypot(x - this.origin.x, z - this.origin.z) > REBASE_DIST) {
      this.life.fill(0);
      this.alpha.fill(0);
      this.origin.set(x, 0, z);
      this.points.position.copy(this.origin);
    }
    const i = this.next;
    this.next = (this.next + 1) % SMOKE_MAX;
    this.pos[i * 3] = x - this.origin.x + (Math.random() - 0.5) * 0.3;
    this.pos[i * 3 + 1] = y + 0.25;
    this.pos[i * 3 + 2] = z - this.origin.z + (Math.random() - 0.5) * 0.3;
    this.vel[i * 3] = vx * 0.25 + (Math.random() - 0.5) * 1.2;
    this.vel[i * 3 + 1] = 0.5 + Math.random() * 0.6;
    this.vel[i * 3 + 2] = vz * 0.25 + (Math.random() - 0.5) * 1.2;
    this.life[i] = 1;
    this.size[i] = 0.8;
    this.alpha[i] = 0.32 * Math.min(1, amount);
  }

  update(dt: number): void {
    for (let i = 0; i < SMOKE_MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt / 2.6;
      const k = i * 3;
      const drag = Math.exp(-1.6 * dt);
      this.vel[k] *= drag;
      this.vel[k + 2] *= drag;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      this.size[i] += dt * 3.2;
      this.alpha[i] *= Math.exp(-1.1 * dt);
      if (this.life[i] <= 0) this.alpha[i] = 0;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
    this.geo.attributes.alpha.needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
