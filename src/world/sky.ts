import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';

const vert = /* glsl */ `
varying vec3 vDir;
void main() {
  // View direction from the actual camera, so the dome never needs to sit
  // exactly on it (a dome lagging the camera made the whole sky twitch).
  vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}`;

const frag = /* glsl */ `
uniform vec3 top;
uniform vec3 horizon;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform float night;
uniform float clouds;
uniform float time;
varying vec3 vDir;

float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float n2(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = hash(vec3(i, 1.0)), b = hash(vec3(i + vec2(1.0, 0.0), 1.0));
  float c = hash(vec3(i + vec2(0.0, 1.0), 1.0)), d = hash(vec3(i + vec2(1.0, 1.0), 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = mix(horizon, top, pow(smoothstep(-0.02, 0.55, h), 0.75));
  float sd = max(dot(d, sunDir), 0.0);
  col += sunColor * (pow(sd, 900.0) * 6.0 + pow(sd, 10.0) * 0.28 + pow(sd, 3.0) * 0.08) * smoothstep(-0.15, 0.02, h);
  // Soft cloud bands projected on a virtual plane.
  if (h > 0.0) {
    vec2 uv = d.xz / (h + 0.12) * 1.6 + vec2(time * 0.004, 0.0);
    float c = n2(uv) * 0.6 + n2(uv * 2.3) * 0.3 + n2(uv * 5.1) * 0.1;
    c = smoothstep(0.55, 0.85, c) * clouds * smoothstep(0.0, 0.25, h);
    vec3 cloudCol = mix(horizon * 1.08, vec3(1.0), 0.35 * (1.0 - night)) + sunColor * 0.15;
    col = mix(col, cloudCol, c * 0.55);
  }
  // Stars
  vec3 q = floor(d * 380.0);
  float st = step(0.9982, hash(q)) * night * smoothstep(0.02, 0.25, h);
  col += vec3(st * (0.6 + 0.4 * hash(q + 3.1)));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

interface Key {
  e: number;
  top: number;
  horizon: number;
  sun: number;
}

/** Sky palette keyed by sun elevation (sin). */
const KEYS: Key[] = [
  { e: -1, top: 0x070b1c, horizon: 0x141a33, sun: 0x000000 },
  { e: -0.18, top: 0x0b1229, horizon: 0x1f2747, sun: 0x000000 },
  { e: -0.04, top: 0x283a6b, horizon: 0xd98466, sun: 0xff7a3d },
  { e: 0.06, top: 0x4d76b5, horizon: 0xf2b07e, sun: 0xffa060 },
  { e: 0.2, top: 0x5b8fd0, horizon: 0xe8d2b4, sun: 0xffd2a0 },
  { e: 0.45, top: 0x4d8ad6, horizon: 0xc4dcee, sun: 0xfff4e2 },
  { e: 1, top: 0x3f7fd1, horizon: 0xbcd6ec, sun: 0xffffff },
];

const ca = new THREE.Color();
const cb = new THREE.Color();
function palette(e: number, field: 'top' | 'horizon' | 'sun', out: THREE.Color): THREE.Color {
  for (let k = 0; k < KEYS.length - 1; k++) {
    const a = KEYS[k];
    const b = KEYS[k + 1];
    if (e <= b.e) {
      const t = clamp((e - a.e) / (b.e - a.e), 0, 1);
      return out.copy(ca.setHex(a[field])).lerp(cb.setHex(b[field]), t);
    }
  }
  return out.setHex(KEYS[KEYS.length - 1][field]);
}

export type Weather = 'clear' | 'mist' | 'rain';

/**
 * Gradient sky dome, sun/moon light, hemisphere ambient and fog, all driven by
 * the time of day. The dome is drawn first with depth test off, so its size
 * does not matter.
 */
export class Sky {
  readonly mesh: THREE.Mesh;
  readonly sun = new THREE.DirectionalLight(0xffffff, 2);
  readonly hemi = new THREE.HemisphereLight(0xbcd6ec, 0x3c5a2e, 1);
  readonly fog = new THREE.Fog(0xbcd6ec, 100, 800);
  /** 0 at day, 1 in full night. */
  night = 0;
  readonly sunDir = new THREE.Vector3(0, 1, 0);
  private mat: THREE.ShaderMaterial;
  private time = 0;

  constructor(scene: THREE.Scene) {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: {
        top: { value: new THREE.Color() },
        horizon: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunColor: { value: new THREE.Color() },
        night: { value: 0 },
        clouds: { value: 0.6 },
        time: { value: 0 },
      },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), this.mat);
    // Re-centre on the camera at draw time, after the camera has moved this frame.
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      this.mesh.position.copy(camera.position);
      this.mesh.updateMatrixWorld();
    };
    this.mesh.renderOrder = -10;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
    scene.add(this.sun, this.sun.target, this.hemi);
    scene.fog = this.fog;
  }

  /**
   * @param hour 0..24
   * @param viewDist far fog distance at fog density 0
   * @param fogAmount 0..1 user setting
   */
  update(hour: number, viewDist: number, fogAmount: number, weather: Weather, cam: THREE.Camera, focus: THREE.Vector3, dt: number): void {
    this.time += dt;
    this.mesh.position.copy(cam.position);
    // Sun path: low arc for long grazing light.
    const ang = ((hour - 6) / 12) * Math.PI;
    const el = Math.sin(ang) * 0.95;
    const az = ang * 0.9 + 0.6;
    this.sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).normalize();
    const e = this.sunDir.y;
    this.night = 1 - smoothstep(-0.2, 0.02, e);

    const u = this.mat.uniforms;
    const overcast = weather === 'rain' ? 0.55 : weather === 'mist' ? 0.3 : 0;
    palette(e, 'top', u.top.value as THREE.Color);
    palette(e, 'horizon', u.horizon.value as THREE.Color);
    palette(e, 'sun', u.sunColor.value as THREE.Color);
    const grey = new THREE.Color(0x8a9097).multiplyScalar(lerp(1, 0.15, this.night));
    (u.top.value as THREE.Color).lerp(grey, overcast);
    (u.horizon.value as THREE.Color).lerp(grey, overcast * 0.8);
    (u.sunColor.value as THREE.Color).multiplyScalar(1 - overcast * 0.8);
    (u.sunDir.value as THREE.Vector3).copy(this.sunDir);
    u.night.value = this.night * Math.max(0, 1 - overcast * 1.7);
    u.clouds.value = 0.45 + overcast;
    u.time.value = this.time;

    this.fog.color.copy(u.horizon.value as THREE.Color);
    const weatherFog = weather === 'mist' ? 0.55 : weather === 'rain' ? 0.35 : 0;
    const f = clamp(fogAmount + weatherFog, 0, 1);
    this.fog.far = viewDist * lerp(0.97, 0.3, f);
    this.fog.near = this.fog.far * lerp(0.25, 0.02, f);

    // Directional light: sun by day, a dim bluish moon at night.
    const day = smoothstep(-0.06, 0.12, e);
    const dir = new THREE.Vector3();
    if (day > 0.01) {
      dir.copy(this.sunDir);
      dir.y = Math.max(dir.y, 0.14);
      this.sun.color.copy(u.sunColor.value as THREE.Color).lerp(new THREE.Color(0xffffff), 0.12);
      this.sun.intensity = 3.3 * day * (1 - overcast * 0.6);
    } else {
      dir.set(-this.sunDir.x, 0.6, -this.sunDir.z).normalize();
      this.sun.color.setHex(0x8fa6d8);
      this.sun.intensity = 0.35;
    }
    this.sun.position.copy(focus).addScaledVector(dir.normalize(), 150);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();

    // Ambient from the whole dome: warm at sunset where the horizon glows.
    this.hemi.color.copy(u.top.value as THREE.Color).lerp(u.horizon.value as THREE.Color, 0.5).lerp(new THREE.Color(0xffffff), 0.25);
    this.hemi.groundColor.setHex(0x4a5a34).multiplyScalar(lerp(1, 0.25, this.night));
    this.hemi.intensity = lerp(1.2, 0.7, this.night);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
