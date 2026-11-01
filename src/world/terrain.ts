import { fbm2 } from '../core/rng';
import { lerp, smoothstep } from '../core/math';
import { groundHeight } from './circuit';
import type { RoadPath, RoadProjection } from './road';

/** Width of the band over which the terrain blends from road level to the hills. */
const BLEND = 60;

/**
 * Height field of the landscape. Far from the road it is pure fBm hills; near
 * the road it is flattened slightly below the asphalt so the road never gets
 * buried, with a smooth embankment in between.
 */
export class Terrain {
  private proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  private near: number[] = [];
  /** Sea test from a mapped coastline (street circuits with city data), see seaTest(). */
  sea: ((x: number, z: number) => boolean | null) | null = null;
  /** Distance to the road centreline of the last query (Infinity if far). */
  lastDist = Infinity;
  /**
   * Extra shaping in road coordinates (motorway: oncoming carriageway, slip
   * road embankments, overpass approaches), applied after the road blend.
   */
  shape: ((p: RoadProjection, v: number) => number) | null = null;
  /** How much further than the usual blend band the road still shapes the ground. */
  extraReach = 0;
  /**
   * Distance of a point from paved ground beyond the road (a circuit's pit
   * lane), counted like `lastDist` from the road's edge, or null for none:
   * trees and rocks keep clear of it as of the road.
   */
  clearance: ((p: RoadProjection) => number) | null = null;

  constructor(
    private road: RoadPath,
    private seed: number,
  ) {}

  get flatWidth(): number {
    // Circuits rise steeply beside the track (Monaco): keep a wider flat strip so that
    // terrain triangles (up to ~11 m wide) never lean over the run-off.
    return this.road.halfWidth + (this.road.loop ? 6 : 2.5);
  }

  /** Height of open water (coastal circuits), else -Infinity. */
  get water(): number {
    return this.road.loop?.ground?.water ?? -Infinity;
  }

  hills(x: number, z: number): number {
    const ground = this.road.loop?.ground;
    if (ground) {
      // Real landscape around a circuit, with a little texture the 150 m grid cannot hold.
      let h = groundHeight(ground, x, z);
      const w = ground.water;
      // Near a mapped coastline it decides: harbour basins are sea, quays stay dry.
      const side = w === -Infinity ? null : this.sea?.(x, z) ?? null;
      if (side === true) return w;
      if (side === false) h = Math.max(h, w + 0.9);
      // Flat sea up to just above its level, then land.
      if (h < w + 0.6) return w;
      const shore = w === -Infinity ? 1 : smoothstep(w + 0.6, w + 4, h);
      return h + 1.2 * fbm2(this.seed + 9, x / 70, z / 70, 2) * shore;
    }
    const p = this.road.params;
    const s = p.hillScale;
    const large = fbm2(this.seed + 5, x / (s * 3), z / (s * 3), 2);
    const small = fbm2(this.seed + 9, x / s, z / s, 4);
    return p.hillAmp * (large * 0.9 + small * 0.45) + p.hillAmp * 0.35;
  }

  private blend(x: number, z: number, p: RoadProjection | null): number {
    const base = this.hills(x, z);
    if (!p) {
      this.lastDist = Infinity;
      return base;
    }
    const d = Math.abs(p.u);
    this.lastDist = d;
    const flat = this.flatWidth;
    // Towards open water the embankment is short: quays and sea fronts sit right by the track.
    const w = this.water;
    // With a mapped coastline the quay edge is exact, so the embankment can be shorter still.
    const blend = w === -Infinity ? BLEND : lerp(this.sea ? 8 : 18, BLEND, smoothstep(w, w + 4, base));
    const t = smoothstep(flat, flat + blend, d);
    // Banked corners: follow the cross slope out to the edge of the run-off.
    const hw = this.road.halfWidth;
    const y = p.y + this.road.bank(p.s) * Math.max(-hw, Math.min(hw, p.u));
    // Circuits sit the ground a little lower: steep, winding sections need margin for the terrain's triangles.
    const v = lerp(y - (this.road.loop ? 0.8 : 0.3), base, t);
    if (this.clearance) this.lastDist = Math.min(d, this.clearance(p));
    return this.shape ? this.shape(p, v) : v;
  }

  /** Single query using the road's spatial grid. */
  heightAt(x: number, z: number): number {
    if (this.bridges) {
      const m = this.margin;
      return this.heightFrom(x, z, this.road.samplesInBox(x - m, z - m, x + m, z + m, this.near));
    }
    return this.blend(x, z, this.road.nearest(x, z, this.flatWidth + BLEND + this.extraReach, this.proj));
  }

  /**
   * Batch-friendly query: the caller pre-collects nearby sample indices
   * (e.g. for a whole terrain tile) so each vertex is a short linear scan.
   */
  heightFrom(x: number, z: number, candidates: number[]): number {
    let bestI = -1;
    let best = (this.flatWidth + BLEND + 4 + this.extraReach) ** 2;
    const road = this.road;
    for (let k = 0; k < candidates.length; k++) {
      const i = candidates[k];
      const d2 = (road.x(i) - x) ** 2 + (road.z(i) - z) ** 2;
      if (d2 < best) {
        best = d2;
        bestI = i;
      }
    }
    if (bestI < 0) return this.blend(x, z, null);
    const p = road.refine(x, z, bestI, this.proj);
    if (this.bridges) this.underBridge(x, z, bestI, candidates, p);
    return this.blend(x, z, p);
  }

  /** Circuits: other parts of the lap may run close by, or below (bridges, Monaco's hairpin over the tunnel). */
  private get bridges(): boolean {
    return this.road.loop !== null;
  }

  /**
   * Where another part of the track lies within its own paved band of this
   * point and lower down, the ground follows that lower road: it never
   * covers a road, and the higher one becomes a bridge over it.
   */
  private underBridge(x: number, z: number, bestI: number, candidates: number[], p: RoadProjection): void {
    const road = this.road;
    const flat = this.flatWidth;
    for (let k = 0; k < candidates.length; k++) {
      const i = candidates[k];
      const y = road.y(i);
      if (y >= p.y || !road.separate(i, bestI)) continue;
      const d = Math.hypot(road.x(i) - x, road.z(i) - z);
      // Stay fully down for one terrain cell beyond its band, so no triangle leans over its kerb.
      if (d >= flat + 14) continue;
      p.y = Math.min(p.y, lerp(y, p.y, smoothstep(flat + 6, flat + 14, d)));
    }
  }

  get margin(): number {
    return this.flatWidth + BLEND + 4 + this.extraReach;
  }

  /** Forgets the heights computed so far: call after changing `shape`. */
  reshaped(): void {
    this.vertexCache.clear();
  }

  /** Spacing of the rendered terrain grid (tile size / resolution); 0 = unknown. */
  gridStep = 0;
  private vertexCache = new Map<number, number>();
  private cachedStep = 0;

  private vertex(i: number, j: number): number {
    const key = (i + 500000) * 1000000 + (j + 500000);
    let h = this.vertexCache.get(key);
    if (h === undefined) {
      if (this.vertexCache.size > 4096) this.vertexCache.clear();
      h = this.heightAt(i * this.gridStep, j * this.gridStep);
      this.vertexCache.set(key, h);
    }
    return h;
  }

  /**
   * Height of the surface as it is drawn: the tile mesh is a grid of flat
   * triangles, (i,j)-(i,j+1)-(i+1,j) and (i+1,j)-(i,j+1)-(i+1,j+1), so the
   * same interpolation puts the car exactly on the visible facets.
   */
  surfaceAt(x: number, z: number): number {
    const step = this.gridStep;
    if (step <= 0) return this.heightAt(x, z);
    if (step !== this.cachedStep) {
      this.vertexCache.clear();
      this.cachedStep = step;
    }
    const fi = x / step;
    const fj = z / step;
    const i = Math.floor(fi);
    const j = Math.floor(fj);
    const fx = fi - i;
    const fz = fj - j;
    const hb = this.vertex(i + 1, j);
    const hc = this.vertex(i, j + 1);
    if (fx + fz <= 1) {
      const ha = this.vertex(i, j);
      return ha + (hb - ha) * fx + (hc - ha) * fz;
    }
    const hd = this.vertex(i + 1, j + 1);
    return hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz);
  }
}
