import * as THREE from 'three';
import { G } from '../core/math';
import type { CarParams } from '../modes/types';
import { DS, type RoadPath } from './road';

const RHO = 1.225;
/**
 * Extra turn the tyres give beyond the steering lock (slip angles at the limit, rad):
 * without it the tightest hairpins (Monaco's Loews, 10 m) would look impossible.
 */
const SLIP_BONUS = 0.06;
/** How fast the car can swing from one cornering load to the other (m/s³), from test laps with the game's physics. */
const LATERAL_JERK = 60;
/**
 * Target speeds are this share of the computed limit: a bot following the line with the
 * game's physics and default driving aid stays on track at Monaco, Monza, Silverstone and Spa
 * at 95 %, and runs wide here and there at 100 % (steady-state limits ignore how long the car
 * takes to settle into a corner).
 */
const MARGIN = 0.95;

/**
 * Ideal line around a circuit for one car: lateral offset u(s) from the
 * centreline and the speed the car can hold at each lap sample.
 */
export interface RacingLine {
  n: number;
  /** Offset from the centreline (m, + = left). */
  u: Float32Array;
  /** Target speed (m/s). */
  v: Float32Array;
  /** Sample sits in a braking zone or a corner (shown in "corners only" mode). */
  zone: Uint8Array;
  /** Braking deceleration the car can manage at speed v (m/s²). */
  brake: (v: number) => number;
}

/**
 * Minimum-curvature line: each point is moved to where the bend through
 * its neighbours would be most even — the bi-Laplacian target
 * (−P[i−2k] + 4P[i−k] + 4P[i+k] − P[i+2k]) / 6, which flattens second
 * differences (curvature), not first ones (length: that would be the
 * shortest path, hugging every inside). Then it is clamped inside the track
 * (minus half the car and a margin). Coarse then fine neighbourhoods, so the
 * line swings wide before a corner, clips the apex and runs out wide again.
 */
function lineOffsets(road: RoadPath, half: number): Float32Array {
  const n = road.loop!.n;
  const cx = new Float64Array(n), cz = new Float64Array(n), lx = new Float64Array(n), lz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    cx[i] = road.x(i);
    cz[i] = road.z(i);
    lx[i] = Math.cos(road.h(i));
    lz[i] = -Math.sin(road.h(i));
  }
  const u = new Float64Array(n);
  const px = (i: number) => cx[i] + lx[i] * u[i];
  const pz = (i: number) => cz[i] + lz[i] * u[i];
  for (const [k, iters] of [
    [16, 200],
    [8, 200],
    [4, 200],
    [2, 150],
    [1, 100],
  ] as const) {
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < n; i++) {
        const a2 = (i - 2 * k + n) % n, a = (i - k + n) % n, b = (i + k) % n, b2 = (i + 2 * k) % n;
        const mx = (-px(a2) + 4 * px(a) + 4 * px(b) - px(b2)) / 6;
        const mz = (-pz(a2) + 4 * pz(a) + 4 * pz(b) - pz(b2)) / 6;
        const target = (mx - cx[i]) * lx[i] + (mz - cz[i]) * lz[i];
        u[i] = Math.max(-half, Math.min(half, u[i] + (target - u[i]) * 0.5));
      }
    }
  }
  return Float32Array.from(u);
}

/** Peak engine power at the wheels (W), from the torque curve. */
function power(car: CarParams): number {
  let p = 0;
  for (const [rpm, torque] of car.engine.torqueCurve) p = Math.max(p, (torque * rpm * Math.PI) / 30);
  return p * car.drivetrainEff;
}

/**
 * Speed profile along the line: the cornering limit from grip (with
 * downforce, which grows with v²), then a forward pass limited by power and
 * traction and a backward pass limited by braking. The lap is closed, so
 * both passes go round twice.
 */
export function computeRacingLine(road: RoadPath, car: CarParams): RacingLine {
  const n = road.loop!.n;
  // A little more room where a barrier, not run-off, waits beyond the kerb.
  const half = road.params.width / 2 - car.body.width / 2 - (road.params.rails ? 0.9 : 0.4);
  const u = lineOffsets(road, half);

  // Curvature of the line itself.
  const px = new Float64Array(n), pz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const h = road.h(i);
    px[i] = road.x(i) + Math.cos(h) * u[i];
    pz[i] = road.z(i) - Math.sin(h) * u[i];
  }
  const kappa = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - 2 + n) % n, b = (i + 2) % n;
    const h0 = Math.atan2(px[i] - px[a], pz[i] - pz[a]);
    const h1 = Math.atan2(px[b] - px[i], pz[b] - pz[i]);
    let dh = h1 - h0;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    const ds = (Math.hypot(px[i] - px[a], pz[i] - pz[a]) + Math.hypot(px[b] - px[i], pz[b] - pz[i])) / 2 || DS;
    // Signed (+ = turning left), so S-bends show up as a change of sign.
    kappa[i] = dh / ds;
  }
  // Smooth out the noise of 2 m samples (σ ≈ 6 m) so corners are judged by their real radius.
  const ks = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let a = 0, w = 0;
    for (let d = -9; d <= 9; d++) {
      const g = Math.exp(-(d * d) / 18);
      a += kappa[(i + d + n) % n] * g;
      w += g;
    }
    ks[i] = a / w;
  }

  const m = car.mass;
  const lift = (0.5 * RHO * car.liftArea) / m;
  // Tyre grip with load sensitivity: more downforce, slightly less μ (matches the car model:
  // an F1 corners at about 2 g at 100 km/h and a little over 3 g at 250 km/h), with a small margin.
  const mu0 = Math.min(car.front.mu, car.rear.mu) * 0.93;
  const sens = Math.max(car.front.loadSens, car.rear.loadSens);
  const muAt = (v: number) => mu0 * Math.max(0.5, 1 - sens * ((lift * v * v) / G));
  const drag = (0.5 * RHO * car.dragArea) / m;
  const P = power(car);
  const vTop = Math.cbrt((2 * P) / (RHO * car.dragArea));
  const driven = car.drive === 'awd' ? 1 : car.drive === 'rwd' ? 1 - car.cgToFront / car.wheelbase : car.cgToFront / car.wheelbase;
  const brake = (v: number) => muAt(v) * 0.95 * (G + lift * v * v) + drag * v * v;
  const accel = (v: number) => Math.max(0, Math.min(muAt(v) * driven * (G + lift * v * v), P / (m * Math.max(v, 5))) - drag * v * v);
  /** Grip-limited speed for curvature k: highest v with v²·k ≤ μ(v)·(g + lift·v²), by bisection. */
  /** Steering lock at speed v, as in the car model: it shrinks with speed so the car stays stable. */
  const lockAt = (v: number) => Math.max(car.minSteer, car.maxSteer / (1 + (v / car.steerSpeedRef) ** 2));
  /**
   * Highest speed for curvature k: within tyre grip (v²·k ≤ μ(v)·(g + lift·v²)) and within the
   * steering lock (k ≤ tan(lock(v)) / wheelbase), which is what limits tight, quick changes of
   * direction like Monaco's swimming-pool chicane. Both get stricter with speed: bisection.
   */
  // Hairpins tighter than full lock allows are taken by rotating the car on its tyres at low
  // speed: the steering limit only counts where speed itself takes lock away.
  const kSteerCap = (0.8 * Math.tan(car.maxSteer + SLIP_BONUS)) / car.wheelbase;
  const cornerSpeed = (k: number) => {
    if (k < 1e-5) return vTop;
    let lo = 0, hi = vTop;
    for (let it = 0; it < 30; it++) {
      const mid = (lo + hi) / 2;
      const grip = mid * mid * k <= muAt(mid) * (G + lift * mid * mid);
      const steer = Math.min(k, kSteerCap) <= Math.tan(lockAt(mid) + SLIP_BONUS) / car.wheelbase;
      if (grip && steer) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  const vLat = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    vLat[i] = cornerSpeed(Math.abs(ks[i]));
    // Changing direction takes time: lateral acceleration can only change so fast
    // (v³·|dκ/ds| ≤ jerk). This is what slows quick S-bends like the swimming-pool chicane.
    const dk = Math.abs(ks[(i + 3) % n] - ks[(i - 3 + n) % n]) / (6 * DS);
    if (dk > 1e-7) vLat[i] = Math.min(vLat[i], Math.cbrt(LATERAL_JERK / dk));
  }
  const v = Float64Array.from(vLat);
  const step = (i: number) => Math.hypot(px[(i + 1) % n] - px[i], pz[(i + 1) % n] - pz[i]) || DS;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * accel(v[i]) * step(i)));
    }
  }
  const fwd = Float64Array.from(v);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const j = (i + 1) % n;
      v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * brake(v[j]) * step(i)));
    }
  }
  // Corners and the braking before them, widened a little either side.
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) raw[i] = v[i] < fwd[i] - 0.5 || vLat[i] <= v[i] + 0.5 ? 1 : 0;
  const zone = new Uint8Array(n);
  const pad = Math.round(20 / DS);
  for (let i = 0; i < n; i++) if (raw[i]) for (let d = -pad; d <= pad; d++) zone[(i + d + n) % n] = 1;
  return { n, u, v: Float32Array.from(v, (x) => x * MARGIN), zone, brake };
}

export type LineMode = 'off' | 'corners' | 'full';

const GREEN = new THREE.Color(0x3ddc6a);
const YELLOW = new THREE.Color(0xf2c335);
const RED = new THREE.Color(0xe8423a);
/** Markers shown ahead of the car, and their spacing (m). */
const COUNT = 32;
const SPACING = 6;

/**
 * The line drawn on the track ahead of the car, like a racing game's
 * assist: flat dashes coloured from the car's speed against the target
 * speed at each dash. Green: on pace; yellow: lift; red: brake now.
 */
export class RacingLineView {
  readonly mesh: THREE.InstancedMesh;
  private geo = new THREE.PlaneGeometry(0.9, 2.6).rotateX(-Math.PI / 2);
  private mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  private m = new THREE.Matrix4();
  /** Dash frame: along the line, across it (left) and normal to the surface. */
  private f = new THREE.Vector3();
  private l = new THREE.Vector3();
  private n = new THREE.Vector3();

  constructor() {
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, COUNT);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.count = 0;
  }

  update(road: RoadPath, line: RacingLine | null, mode: LineMode, s: number, speed: number): void {
    if (!line || mode === 'off') {
      this.mesh.count = 0;
      return;
    }
    const n = line.n;
    const at = (arr: Float32Array | Uint8Array, f: number) => {
      const i = Math.floor(f / DS);
      const t = f / DS - i;
      return arr[((i % n) + n) % n] * (1 - t) + arr[(((i + 1) % n) + n) % n] * t;
    };
    let k = 0;
    // Dashes sit on a fixed 6 m grid along the lap so they do not slide with the car.
    const first = Math.ceil((s + 5) / SPACING) * SPACING;
    for (let j = 0; j < COUNT; j++) {
      const sj = first + j * SPACING;
      if (mode === 'corners' && at(line.zone, sj) < 0.5) continue;
      const target = at(line.v, sj);
      const d = sj - s;
      // Deceleration needed to be at the target speed by then, against what the brakes can do.
      const need = speed > target ? (speed * speed - target * target) / (2 * d) : 0;
      const ratio = need / line.brake(speed);
      const color = ratio > 0.55 ? RED : ratio > 0.12 || speed > target * 1.02 ? YELLOW : GREEN;
      const u = at(line.u, sj);
      const q = road.toWorld(sj, u);
      // Lie flat on the surface: along the line's 3D tangent (climbs, dips) and across its banking,
      // or a 2.6 m dash would dig into the road on the way up and float on the way down.
      const back = road.toWorld(sj - 1.3, at(line.u, sj - 1.3));
      const ahead = road.toWorld(sj + 1.3, at(line.u, sj + 1.3));
      this.f.set(ahead.x - back.x, ahead.y - back.y, ahead.z - back.z).normalize();
      this.l.set(Math.cos(q.h), road.bank(sj), -Math.sin(q.h));
      this.n.crossVectors(this.f, this.l).normalize();
      this.l.crossVectors(this.n, this.f);
      this.m.makeBasis(this.l, this.n, this.f);
      this.m.setPosition(q.x + this.n.x * 0.04, q.y + this.n.y * 0.04, q.z + this.n.z * 0.04);
      this.mesh.setMatrixAt(k, this.m);
      this.mesh.setColorAt(k, color);
      k++;
    }
    this.mesh.count = k;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
    this.mesh.dispose();
  }
}
