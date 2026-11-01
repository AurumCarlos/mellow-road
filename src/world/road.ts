import { fbm1 } from '../core/rng';
import { clamp, smoothstep, wrapAngle } from '../core/math';
import type { RoadParams } from '../modes/types';
import type { CircuitLap } from './circuit';

/** Distance between centreline samples (m). */
export const DS = 2;
/** Height of the kerbs and of the shoulders above the road plane (the strips of roadMesh's profile). */
export const KERB_DY = 0.05;
export const SHOULDER_DY = -0.02;
const CELL = 32;

export interface RoadProjection {
  /** Arc length along the road. */
  s: number;
  /** Signed lateral offset, positive = left of the driving direction. */
  u: number;
  /** Road surface height at the projected point. */
  y: number;
  /** Road heading at the projected point. */
  h: number;
  /** Absolute sample index just before the point. */
  i: number;
}

export interface RoadPoint {
  x: number;
  z: number;
  y: number;
  h: number;
}

/** Index range reported for circuits, whose samples repeat without end. */
const LOOP_SPAN = 1e9;

const cellKey = (cx: number, cz: number): number => ((cx + 32768) & 0xffff) * 65536 + ((cz + 32768) & 0xffff);

/**
 * Infinite, deterministic road centreline.
 *
 * The curvature κ(s) is a smoothed noise of the arc length s. The heading is
 * its integral and the position the integral of the heading, so the road is a
 * chain of clothoid-like arcs: curvature always varies continuously, which is
 * what makes a road feel natural to drive. A soft pull towards heading 0 keeps
 * the road travelling roughly along +Z so it never loops back onto itself.
 *
 * With a `loop` (a real circuit) the samples are one closed lap instead,
 * repeated forever: indices and arc length keep growing lap after lap while
 * positions wrap, and headings keep unwrapping so they stay continuous.
 *
 * Convention: heading h, forward = (sin h, cos h), left = (cos h, −sin h).
 */
export class RoadPath {
  private xs: number[] = [];
  private zs: number[] = [];
  private ys: number[] = [];
  private hs: number[] = [];
  private base = 0;
  private grid = new Map<number, number[]>();
  private boxTmp: number[] = [];

  constructor(
    readonly seed: number,
    readonly params: RoadParams,
    readonly loop: CircuitLap | null = null,
  ) {
    if (!loop) {
      this.push(0, 0, this.elevation(0), 0);
      return;
    }
    for (let i = 0; i < loop.n; i++) this.push(loop.xs[i], loop.zs[i], loop.ys[i], loop.hs[i]);
  }

  get firstIndex(): number {
    return this.loop ? -LOOP_SPAN : this.base;
  }
  get lastIndex(): number {
    return this.loop ? LOOP_SPAN : this.base + this.xs.length - 1;
  }
  /** Length of one lap (0 for the endless road). */
  get lapLength(): number {
    return this.loop ? this.loop.n * DS : 0;
  }
  /** Index within the lap. */
  private wrap(i: number): number {
    const n = this.loop!.n;
    return ((i % n) + n) % n;
  }
  get startS(): number {
    return this.base * DS;
  }
  get endS(): number {
    return this.lastIndex * DS;
  }
  /** Distance from centreline to the outer edge of the shoulder. */
  get halfWidth(): number {
    return this.params.width / 2 + this.params.shoulder + (this.params.kerbs ? 1.2 : 0);
  }

  /** Height of the drawn strip at u above the road plane: kerbs stand proud, shoulders sit a little lower. */
  surfaceDy(u: number): number {
    const p = this.params;
    const a = Math.abs(u);
    if (a <= p.width / 2) return 0;
    return p.kerbs && a <= p.width / 2 + 1.2 ? KERB_DY : SHOULDER_DY;
  }

  /** Raw curvature from noise; straights appear where |noise| is below the dead-zone. */
  curvature(s: number): number {
    if (this.loop) return this.loop.kappa[this.wrap(Math.round(s / DS))];
    const p = this.params;
    const n = clamp(fbm1(this.seed + 11, s / p.curvScale, p.curvOctaves) * 1.7, -1, 1);
    const k = smoothstep(p.straightness, 1, Math.abs(n));
    return Math.sign(n) * k * p.curvAmp;
  }

  elevation(s: number): number {
    if (this.loop) {
      const f = s / DS;
      const i = Math.floor(f);
      return this.y(i) + (this.y(i + 1) - this.y(i)) * (f - i);
    }
    const p = this.params;
    return p.elevAmp * fbm1(this.seed + 23, s / p.elevScale, 3);
  }

  private push(x: number, z: number, y: number, h: number): void {
    const i = this.base + this.xs.length;
    this.xs.push(x);
    this.zs.push(z);
    this.ys.push(y);
    this.hs.push(h);
    const key = cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
    let cell = this.grid.get(key);
    if (!cell) this.grid.set(key, (cell = []));
    cell.push(i);
  }

  /** Generates samples until the road reaches arc length `sMax`. Returns the number of new samples. */
  ensure(sMax: number): number {
    if (this.loop) return 0;
    let added = 0;
    const lim = this.params.headingLimit;
    while (this.endS < sMax) {
      const j = this.xs.length - 1;
      const h0 = this.hs[j];
      const s = this.endS;
      let k = this.curvature(s + DS / 2);
      const r = h0 / lim;
      // Near the heading limit, forbid curving further outward and pull back gently.
      if (k * h0 > 0) k *= Math.max(0, 1 - r * r);
      k -= h0 * 0.0004;
      const h1 = h0 + k * DS;
      const hm = (h0 + h1) / 2;
      this.push(this.xs[j] + Math.sin(hm) * DS, this.zs[j] + Math.cos(hm) * DS, this.elevation(s + DS), h1);
      added++;
    }
    return added;
  }

  /** Drops samples behind `sMin` to bound memory. */
  prune(sMin: number): void {
    if (this.loop) return;
    const iMin = Math.floor(sMin / DS);
    const count = iMin - this.base;
    if (count < 500 || count >= this.xs.length - 2) return;
    for (let k = 0; k < count; k++) {
      const key = cellKey(Math.floor(this.xs[k] / CELL), Math.floor(this.zs[k] / CELL));
      const cell = this.grid.get(key);
      if (!cell) continue;
      const kept = cell.filter((i) => i >= iMin);
      if (kept.length) this.grid.set(key, kept);
      else this.grid.delete(key);
    }
    this.xs.splice(0, count);
    this.zs.splice(0, count);
    this.ys.splice(0, count);
    this.hs.splice(0, count);
    this.base = iMin;
  }

  hasIndex(i: number): boolean {
    return this.loop !== null || (i >= this.base && i <= this.lastIndex);
  }
  x(i: number): number {
    return this.loop ? this.xs[this.wrap(i)] : this.xs[i - this.base];
  }
  z(i: number): number {
    return this.loop ? this.zs[this.wrap(i)] : this.zs[i - this.base];
  }
  y(i: number): number {
    return this.loop ? this.ys[this.wrap(i)] : this.ys[i - this.base];
  }
  h(i: number): number {
    if (!this.loop) return this.hs[i - this.base];
    return this.hs[this.wrap(i)] + this.loop.turn * Math.floor(i / this.loop.n);
  }

  /** Cross slope dy/du at arc length s (banked corners of circuits), positive when the left side is higher. */
  bank(s: number): number {
    if (!this.loop) return 0;
    const f = s / DS;
    const i = Math.floor(f);
    const b = this.loop.bank;
    return b[this.wrap(i)] + (b[this.wrap(i + 1)] - b[this.wrap(i)]) * (f - i);
  }

  /** Whether sample i sits in a corner (circuits only paint kerbs there). */
  isCorner(i: number): boolean {
    if (!this.loop) return true;
    const k = this.loop.kappa;
    const n = this.loop.n;
    const m = this.wrap(i);
    // Look a little ahead and behind so kerbs cover corner entry and exit.
    const tight = 1 / (this.params.kerbRadius ?? 260);
    for (let d = -12; d <= 12; d += 4) if (Math.abs(k[(m + d + n) % n]) > tight) return true;
    return false;
  }

  /**
   * Circuits: whether lap samples a and b lie on different parts of the
   * track, i.e. much further apart along the lap than in a straight line
   * (the two legs of a hairpin, a bridge, parallel straights).
   */
  separate(a: number, b: number): boolean {
    const n = this.loop!.n;
    const gap = Math.abs(this.wrap(a) - this.wrap(b));
    const arc = Math.min(gap, n - gap) * DS;
    return arc > 2.5 * Math.hypot(this.x(a) - this.x(b), this.z(a) - this.z(b)) + 20;
  }

  /**
   * Circuits: whether another part of the lap (not the one around sample
   * `own`) passes under (x, z), within its paved width, lower than `maxY`.
   */
  otherBelow(x: number, z: number, own: number, maxY: number): boolean {
    if (!this.loop) return false;
    const r = this.halfWidth + 1;
    for (const i of this.samplesInBox(x - r, z - r, x + r, z + r, this.boxTmp)) {
      if (this.ys[i] >= maxY || !this.separate(i, own)) continue;
      if ((this.xs[i] - x) ** 2 + (this.zs[i] - z) ** 2 < r * r) return true;
    }
    return false;
  }

  /** Interpolated centreline point at arc length s. */
  sample(s: number, out: RoadPoint = { x: 0, z: 0, y: 0, h: 0 }): RoadPoint {
    if (this.loop) {
      const f = s / DS;
      const i = Math.floor(f);
      const t = f - i;
      out.x = this.x(i) + (this.x(i + 1) - this.x(i)) * t;
      out.z = this.z(i) + (this.z(i + 1) - this.z(i)) * t;
      out.y = this.y(i) + (this.y(i + 1) - this.y(i)) * t;
      out.h = this.h(i) + (this.h(i + 1) - this.h(i)) * t;
      return out;
    }
    const f = clamp(s / DS, this.base, this.lastIndex - 1e-6) - this.base;
    const i = Math.floor(f);
    const t = f - i;
    const j = Math.min(i + 1, this.xs.length - 1);
    out.x = this.xs[i] + (this.xs[j] - this.xs[i]) * t;
    out.z = this.zs[i] + (this.zs[j] - this.zs[i]) * t;
    out.y = this.ys[i] + (this.ys[j] - this.ys[i]) * t;
    out.h = this.hs[i] + (this.hs[j] - this.hs[i]) * t;
    return out;
  }

  /** Road slope dy/ds at arc length s. */
  slope(s: number): number {
    return (this.elevation(s + 1) - this.elevation(s - 1)) / 2;
  }

  /** Vertical curvature d²y/ds² (> 0 in a dip, < 0 over a crest). */
  vertCurv(s: number): number {
    const d = 3;
    return (this.elevation(s + d) - 2 * this.elevation(s) + this.elevation(s - d)) / (d * d);
  }

  /** World position of a point at (s, u) in road coordinates. */
  toWorld(s: number, u: number, out: RoadPoint = { x: 0, z: 0, y: 0, h: 0 }): RoadPoint {
    this.sample(s, out);
    out.x += Math.cos(out.h) * u;
    out.z -= Math.sin(out.h) * u;
    out.y += this.bank(s) * u;
    return out;
  }

  /** Projects a point onto the segments around index `i` (absolute). */
  refine(x: number, z: number, i: number, out: RoadProjection): RoadProjection {
    let best = Infinity;
    for (let a = i - 1; a <= i; a++) {
      if (a < this.firstIndex || a + 1 > this.lastIndex) continue;
      const ax = this.x(a);
      const az = this.z(a);
      const dx = this.x(a + 1) - ax;
      const dz = this.z(a + 1) - az;
      const t = clamp(((x - ax) * dx + (z - az) * dz) / (DS * DS), 0, 1);
      const px = ax + dx * t;
      const pz = az + dz * t;
      const d2 = (x - px) ** 2 + (z - pz) ** 2;
      if (d2 < best) {
        best = d2;
        const h = this.h(a) + (this.h(a + 1) - this.h(a)) * t;
        out.s = (a + t) * DS;
        out.h = h;
        out.u = (x - px) * Math.cos(h) - (z - pz) * Math.sin(h);
        out.y = this.y(a) + (this.y(a + 1) - this.y(a)) * t;
        out.i = a;
      }
    }
    return out;
  }

  /** Collects the indices of every sample inside an axis-aligned box. */
  samplesInBox(minX: number, minZ: number, maxX: number, maxZ: number, out: number[] = []): number[] {
    out.length = 0;
    for (let gx = Math.floor(minX / CELL); gx <= Math.floor(maxX / CELL); gx++) {
      for (let gz = Math.floor(minZ / CELL); gz <= Math.floor(maxZ / CELL); gz++) {
        const cell = this.grid.get(cellKey(gx, gz));
        if (cell) for (let k = 0; k < cell.length; k++) out.push(cell[k]);
      }
    }
    return out;
  }

  /**
   * Nearest point of the road using the spatial grid. Returns null when no
   * sample lies within `maxDist`.
   */
  nearest(x: number, z: number, maxDist: number, out: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 }): RoadProjection | null {
    const r = Math.ceil(maxDist / CELL);
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    let bestI = -1;
    let best = maxDist * maxDist;
    for (let gx = cx - r; gx <= cx + r; gx++) {
      for (let gz = cz - r; gz <= cz + r; gz++) {
        const cell = this.grid.get(cellKey(gx, gz));
        if (!cell) continue;
        for (let k = 0; k < cell.length; k++) {
          const i = cell[k];
          const d2 = (this.x(i) - x) ** 2 + (this.z(i) - z) ** 2;
          if (d2 < best) {
            best = d2;
            bestI = i;
          }
        }
      }
    }
    if (bestI < 0) return null;
    return this.refine(x, z, bestI, out);
  }

  /**
   * Projection with a hint index (previous frame): searches locally first,
   * which is both faster and avoids snapping to a far-away part of the road.
   */
  project(x: number, z: number, hint: number, out: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 }): RoadProjection {
    if (this.hasIndex(hint)) {
      let bestI = -1;
      let best = Infinity;
      const lo = Math.max(this.firstIndex, hint - 40);
      const hi = Math.min(this.lastIndex, hint + 40);
      for (let i = lo; i <= hi; i++) {
        const d2 = (this.x(i) - x) ** 2 + (this.z(i) - z) ** 2;
        if (d2 < best) {
          best = d2;
          bestI = i;
        }
      }
      if (bestI > lo && bestI < hi) return this.refine(x, z, bestI, out);
    }
    if (this.nearest(x, z, 400, out)) {
      // On a circuit the grid only knows lap 0: move the result to the lap of the hint.
      if (this.loop) {
        const laps = Math.round((hint - out.i) / this.loop.n);
        out.i += laps * this.loop.n;
        out.s += laps * this.lapLength;
        out.h += laps * this.loop.turn;
      }
      return out;
    }
    // Very far from the road: fall back on the closest end.
    return this.refine(x, z, this.loop ? hint : this.lastIndex, out);
  }

  /** Heading difference between a direction and the road at index i. */
  relativeHeading(heading: number, roadHeading: number): number {
    return wrapAngle(heading - roadHeading);
  }
}
