import * as THREE from 'three';
import { hash1, mulberry32 } from '../core/rng';
import { lerp, smoothstep } from '../core/math';
import { GeomBuilder } from './geom';
import { DS, type RoadPath, type RoadPoint, type RoadProjection } from './road';
import { CHUNK_SAMPLES, type RoadHooks } from './roadMesh';
import type { Terrain } from './terrain';

/** Length of a layout block: each holds at most one big feature. */
const BLOCK = 1000;
/** Central reservation between the two carriageways. */
const MEDIAN = 3;
/** Height of the overpass deck above the motorway. */
export const DECK_H = 7.5;
/** Inside height of the tunnel tubes. */
const TUNNEL_H = 6.6;
/** Slip roads: exit from s−350 to s−12, entry from s+12 to s+400 around the overpass at s. */
export const EXIT_FROM = 350;
export const EXIT_TO = 12;
export const ENTRY_TO = 400;
/** How far the slip roads swing out to meet the overpass road. */
const RAMP_SWING = 52;
const RAMP_W = 4.2;
/** Length over which the hill slopes down in front of each tunnel portal. */
const SLOPE = 40;

export interface Tunnel {
  s0: number;
  s1: number;
}
export interface Junction {
  s: number;
}
export interface Bridge {
  s: number;
}
interface Block {
  tunnel: Tunnel | null;
  junction: Junction | null;
  bridge: Bridge | null;
  breakdown: number | null;
}
export interface RampPoint {
  /** Lateral offset of the slip road centre (negative: right of the motorway). */
  u: number;
  /** Height above the motorway at that arc length. */
  y: number;
  /** Paved width. */
  w: number;
  /** 0..1 along the slip road (exit: from the motorway; entry: towards it). */
  t: number;
}

const COL = {
  concrete: 0xbdb7aa,
  tile: 0xd9d5c9,
  wallDark: 0x63666b,
  ceiling: 0x3b3d42,
  rock: 0x8a857a,
  metal: 0xa9adb0,
  post: 0x6d7073,
  white: 0xe9e6dc,
  blue: 0x1f4fa3,
  orange: 0xf08a1c,
  red: 0xc8392f,
  pole: 0x8a8f94,
  median: 0x6c7258,
};

/**
 * Motorway furniture and layout for the endless highway: the opposite
 * carriageway behind a central reservation, twin-tube tunnels through hills,
 * overpasses, junctions with exit and entry slip roads, emergency phones,
 * broken-down cars on the hard shoulder and signs before each exit.
 *
 * Everything is placed by arc length in 1 km blocks seeded from the road, so
 * a seed always gives the same motorway. Positions use road coordinates
 * (s along, u across, u > 0 to the left).
 */
export class HighwayLayout {
  readonly W: number;
  readonly shL: number;
  readonly shR: number;
  /** Left edge of the reservation and of the oncoming carriageway. */
  readonly med0: number;
  readonly med1: number;
  readonly oppLanes0: number;
  readonly oppLanes1: number;
  /** Outer edge of the oncoming carriageway. */
  readonly opp1: number;
  readonly laneW: number;
  /** Overpass deck ends (u). */
  readonly deckR: number;
  readonly deckL: number;
  private blocks = new Map<number, Block>();

  constructor(
    readonly road: RoadPath,
    private seed: number,
  ) {
    const p = road.params;
    this.W = p.width / 2;
    this.shL = p.shoulderLeft ?? p.shoulder;
    this.shR = p.shoulder;
    this.med0 = this.W + this.shL;
    this.med1 = this.med0 + MEDIAN;
    this.oppLanes0 = this.med1 + this.shL;
    this.oppLanes1 = this.oppLanes0 + p.width;
    this.opp1 = this.oppLanes1 + this.shR;
    this.laneW = p.width / p.lanes;
    this.deckR = -(this.W + 1.5 + RAMP_SWING + RAMP_W);
    this.deckL = this.opp1 + 6;
  }

  /** Lane centres of the oncoming carriageway, its slow lane (outermost) first. */
  get oncomingLanes(): number[] {
    const n = this.road.params.lanes;
    return Array.from({ length: n }, (_, k) => this.oppLanes1 - this.laneW * (k + 0.5));
  }

  private block(k: number): Block {
    let b = this.blocks.get(k);
    if (b) return b;
    b = { tunnel: null, junction: null, bridge: null, breakdown: null };
    if (k >= 1) {
      // Hash the block number first: nearby seeds would give correlated first draws.
      const r = mulberry32(Math.floor(hash1(this.seed + 911, k) * 4294967296) >>> 0);
      r();
      // The first two kilometres show a junction then a tunnel, then it is up to the seed.
      const roll = k === 1 ? 0.4 : k === 2 ? 0.1 : r();
      const base = k * BLOCK;
      if (roll < 0.22) b.tunnel = { s0: base + 120 + r() * 120, s1: 0 };
      else if (roll < 0.58) b.junction = { s: base + 560 };
      else if (roll < 0.86) b.bridge = { s: base + 250 + r() * 500 };
      if (b.tunnel) b.tunnel.s1 = b.tunnel.s0 + 300 + r() * 420;
      if (r() < 0.3) {
        // A broken-down car somewhere clear of tunnels and slip roads.
        const s = base + 60 + r() * 880;
        const t = b.tunnel;
        const j = b.junction;
        const clear = (!t || s < t.s0 - 60 || s > t.s1 + 60) && (!j || s < j.s - EXIT_FROM - 900 || s > j.s + ENTRY_TO + 40);
        if (clear) b.breakdown = s;
      }
    }
    this.blocks.set(k, b);
    if (this.blocks.size > 400) this.blocks.delete(this.blocks.keys().next().value as number);
    return b;
  }

  private blocksAround(s: number, reach: number): Block[] {
    const out: Block[] = [];
    for (let k = Math.floor((s - reach) / BLOCK); k <= Math.floor((s + reach) / BLOCK); k++) out.push(this.block(k));
    return out;
  }

  tunnelAt(s: number): Tunnel | null {
    const t = this.block(Math.floor(s / BLOCK)).tunnel;
    return t && s >= t.s0 && s <= t.s1 ? t : null;
  }

  tunnelsIn(s0: number, s1: number): Tunnel[] {
    return this.blocksAround((s0 + s1) / 2, (s1 - s0) / 2 + 10).flatMap((b) => (b.tunnel && b.tunnel.s1 > s0 && b.tunnel.s0 < s1 ? [b.tunnel] : []));
  }

  junctionNear(s: number): Junction | null {
    for (const b of this.blocksAround(s, ENTRY_TO + 900)) {
      const j = b.junction;
      if (j && s > j.s - EXIT_FROM - 900 && s < j.s + ENTRY_TO + 40) return j;
    }
    return null;
  }

  /** Overpasses (plain bridges and the ones at junctions) within [s0, s1]. */
  bridgesIn(s0: number, s1: number): Bridge[] {
    const out: Bridge[] = [];
    for (const b of this.blocksAround((s0 + s1) / 2, (s1 - s0) / 2 + 10)) {
      const s = b.bridge?.s ?? b.junction?.s;
      if (s !== undefined && s >= s0 && s < s1) out.push({ s });
    }
    return out;
  }

  breakdownsIn(s0: number, s1: number): number[] {
    return this.blocksAround((s0 + s1) / 2, (s1 - s0) / 2 + 10).flatMap((b) => (b.breakdown !== null && b.breakdown >= s0 && b.breakdown < s1 ? [b.breakdown] : []));
  }

  /** Exit slip road at arc length s (diverges from the hard shoulder, climbs to the overpass). */
  exitAt(j: Junction, s: number): RampPoint | null {
    const a = j.s - EXIT_FROM;
    const b = j.s - EXIT_TO;
    if (s < a || s > b) return null;
    const t = (s - a) / (b - a);
    return { u: -(this.W + 1.5) - RAMP_SWING * smoothstep(0.25, 1, t), y: DECK_H * smoothstep(0.35, 1, t), w: RAMP_W, t };
  }

  /** Entry slip road: comes down from the overpass and becomes an acceleration lane. */
  entryAt(j: Junction, s: number): RampPoint | null {
    const a = j.s + EXIT_TO;
    const b = j.s + ENTRY_TO;
    if (s < a || s > b) return null;
    const t = (s - a) / (b - a);
    const w = RAMP_W * (1 - smoothstep(0.85, 1, t));
    return { u: -(this.W + 1.5) - RAMP_SWING * (1 - smoothstep(0, 0.7, t)) + (RAMP_W - w) / 2, y: DECK_H * (1 - smoothstep(0, 0.6, t)), w, t };
  }

  /** Slip lane beside lane 0 (the hard shoulder becomes a lane): dashed edge line. */
  slipLane(s: number): boolean {
    const j = this.junctionNear(s);
    if (!j) return false;
    const e = this.exitAt(j, s);
    if (e && e.t < 0.3) return true;
    const n = this.entryAt(j, s);
    return !!n && n.t > 0.68;
  }

  /** No barrier on the right where a slip road leaves or joins. */
  railGap(s: number): boolean {
    const j = this.junctionNear(s);
    if (!j) return false;
    const e = this.exitAt(j, s);
    if (e && e.t >= 0.2) return true;
    const n = this.entryAt(j, s);
    return !!n && n.t <= 0.8;
  }

  /** Height (above the motorway) of a slip road under (s, u), or null. */
  rampHeight(s: number, u: number): number | null {
    const j = this.junctionNear(s);
    if (!j) return null;
    for (const q of [this.exitAt(j, s), this.entryAt(j, s)]) if (q && Math.abs(u - q.u) <= q.w / 2 + 0.4) return q.y;
    return null;
  }

  /**
   * Terrain shaping in road coordinates: flatten under the oncoming
   * carriageway, build embankments under the slip roads and the approaches of
   * the overpasses.
   */
  shape(p: RoadProjection, v: number): number {
    const { s, u, y } = p;
    let out = v;
    if (u > 0) {
      const edge = this.opp1 + 2;
      out = lerp(y - 0.3, out, smoothstep(edge, edge + 40, u));
    }
    const j = this.junctionNear(s);
    if (j) {
      for (const q of [this.exitAt(j, s), this.entryAt(j, s)]) {
        if (!q || q.w <= 0) continue;
        const d = Math.abs(u - q.u);
        out = lerp(y + q.y - 0.25, out, smoothstep(q.w / 2 + 1.5, q.w / 2 + 22, d));
      }
    }
    for (const b of this.bridgesIn(s - 40, s + 40)) {
      const end = u < 0 ? this.deckR - u : u - this.deckL;
      if (end < -2) continue;
      const deckY = this.road.sample(b.s).y + DECK_H - 0.3;
      const along = smoothstep(7, 30, Math.abs(s - b.s));
      out = lerp(lerp(deckY, out, smoothstep(40, 80, end)), out, along);
    }
    return out;
  }

  /** Where the car's wheels should rest when off the main carriageway (slip roads), else null. */
  pavedHeight(s: number, u: number, roadY: number): number | null {
    const h = this.rampHeight(s, u);
    return h === null ? null : roadY + h;
  }

  hooks(): RoadHooks {
    return {
      rightEdgeDashed: (i) => this.slipLane(i * DS),
      railGap: (i, side) => side < 0 && this.railGap(i * DS),
    };
  }
}

export interface HighwayMaterials {
  surface: THREE.Material;
  lamp: THREE.Material;
  ground: THREE.Material;
}

interface HwChunk {
  group: THREE.Group;
  geos: THREE.BufferGeometry[];
}

/** Streams the motorway furniture alongside the road chunks. */
export class Highway {
  readonly layout: HighwayLayout;
  readonly group = new THREE.Group();
  private chunks = new Map<number, HwChunk>();
  private light = new THREE.MeshBasicMaterial({ color: 0xffe2b0 });
  private tmp: RoadPoint = { x: 0, z: 0, y: 0, h: 0 };

  constructor(
    readonly road: RoadPath,
    private terrain: Terrain,
    seed: number,
    private mats: HighwayMaterials,
    public shadows: boolean,
  ) {
    this.layout = new HighwayLayout(road, seed);
  }

  inTunnel(s: number): boolean {
    return this.layout.tunnelAt(s) !== null;
  }

  stream(c0: number, c1: number): void {
    for (const [c, ch] of this.chunks) {
      if (c < c0 || c > c1) {
        this.group.remove(ch.group);
        for (const g of ch.geos) g.dispose();
        this.chunks.delete(c);
      }
    }
    for (let c = c0; c <= c1; c++) {
      if (!this.chunks.has(c)) {
        const ch = this.build(c);
        this.chunks.set(c, ch);
        this.group.add(ch.group);
      }
    }
  }

  dispose(): void {
    for (const ch of this.chunks.values()) for (const g of ch.geos) g.dispose();
    this.chunks.clear();
    this.group.clear();
    this.light.dispose();
  }

  // ------------------------------------------------------------------ building

  private build(c: number): HwChunk {
    const road = this.road;
    const L = this.layout;
    const i0 = c * CHUNK_SAMPLES;
    const i1 = i0 + CHUNK_SAMPLES;
    const sA = i0 * DS;
    const sB = i1 * DS;
    const ox = road.x(i0);
    const oy = road.y(i0);
    const oz = road.z(i0);
    const g = new GeomBuilder();
    const lamps = new GeomBuilder();
    const lights = new GeomBuilder();
    const mound = new GeomBuilder();
    const tmp = this.tmp;

    /** World point at (s, u) raised by dy, relative to the chunk origin. */
    const at = (s: number, u: number, dy = 0): number[] => {
      road.toWorld(s, u, tmp);
      return [tmp.x - ox, tmp.y + dy - oy, tmp.z - oz];
    };
    /** Upward-facing strip between u0 < u1 from s0 to s1. */
    const strip = (s0: number, s1: number, u0: number, u1: number, dy: number, color: number) => g.quad(at(s0, u0, dy), at(s0, u1, dy), at(s1, u0, dy), at(s1, u1, dy), color);
    /** Vertical wall at u from y0 to y1, facing +u (left) or −u (right). */
    const wall = (b: GeomBuilder, s0: number, s1: number, u: number, y0: number, y1: number, facing: 1 | -1, color: number) => {
      const b0 = at(s0, u, y0), t0 = at(s0, u, y1), b1 = at(s1, u, y0), t1 = at(s1, u, y1);
      if (facing > 0) b.quad(t0, b0, t1, b1, color);
      else b.quad(b0, t0, b1, t1, color);
    };

    const p = road.params;
    const asphaltA = new THREE.Color(p.colors.asphalt);
    const asphaltB = asphaltA.clone().multiplyScalar(1.08);
    const tunnels = L.tunnelsIn(sA, sB);
    const inTunnel = (s: number) => tunnels.some((t) => s >= t.s0 && s <= t.s1);

    for (let i = i0; i < i1; i++) {
      const s0 = i * DS;
      const s1 = s0 + DS;
      const tun = inTunnel(s0 + DS / 2);
      const asphalt = hash1(road.seed + 3, i >> 2) > 0.5 ? asphaltA : asphaltB;

      // --- Central reservation: gravel strip and a concrete safety barrier.
      if (!tun) {
        strip(s0, s1, L.med0, L.med1, -0.04, COL.median);
        const mid = (L.med0 + L.med1) / 2;
        // Trapezoid barrier: two sloped faces and a flat top.
        g.quad(at(s0, mid - 0.3, 0), at(s0, mid - 0.1, 0.85), at(s1, mid - 0.3, 0), at(s1, mid - 0.1, 0.85), COL.concrete);
        g.quad(at(s0, mid + 0.1, 0.85), at(s0, mid + 0.3, 0), at(s1, mid + 0.1, 0.85), at(s1, mid + 0.3, 0), COL.concrete);
        strip(s0, s1, mid - 0.1, mid + 0.1, 0.85, COL.concrete);
      }

      // --- Oncoming carriageway (mirror of ours: its hard shoulder is on the far side).
      strip(s0, s1, L.med1, L.oppLanes0, -0.02, p.colors.shoulder);
      strip(s0, s1, L.oppLanes0, L.oppLanes0 + 0.25, 0, COL.white);
      let u = L.oppLanes0 + 0.25;
      for (let k = 1; k < p.lanes; k++) {
        const cu = L.oppLanes0 + k * L.laneW;
        strip(s0, s1, u, cu - 0.08, 0, asphalt.getHex());
        strip(s0, s1, cu - 0.08, cu + 0.08, 0, i % 6 < 2 ? COL.white : asphalt.getHex());
        u = cu + 0.08;
      }
      strip(s0, s1, u, L.oppLanes1 - 0.25, 0, asphalt.getHex());
      strip(s0, s1, L.oppLanes1 - 0.25, L.oppLanes1, 0, COL.white);
      strip(s0, s1, L.oppLanes1, L.opp1, -0.02, p.colors.shoulder);
      // Outer skirt and barrier.
      g.quad(at(s0, L.opp1, -0.02), at(s0, L.opp1 + 1, -2), at(s1, L.opp1, -0.02), at(s1, L.opp1 + 1, -2), 0x4a4a46);
      const ur = L.opp1 - 0.45;
      wall(g, s0, s1, ur, 0.5, 0.82, 1, COL.metal);
      wall(g, s0, s1, ur, 0.5, 0.82, -1, COL.metal);
      if (i % 2 === 0) g.box(...(at(s0, ur + 0.05, 0.3) as [number, number, number]), 0.12, 0.6, 0.12, COL.post);

      // --- Lamps on the central reservation, every 50 m, both ways.
      if (i % 25 === 0 && !tun && !L.bridgesIn(s0 - 12, s0 + 12).length) {
        const mid = (L.med0 + L.med1) / 2;
        const base = at(s0, mid, 0.85);
        g.box(base[0], base[1] + 5, base[2], 0.2, 10, 0.2, COL.pole);
        for (const side of [-1, 1]) {
          const arm = at(s0, mid + side * 2.4, 10);
          g.box((base[0] + arm[0]) / 2, arm[1], (base[2] + arm[2]) / 2, Math.abs(arm[0] - base[0]) + 0.12, 0.12, Math.abs(arm[2] - base[2]) + 0.12, COL.pole);
          lamps.box(arm[0], arm[1] - 0.12, arm[2], 0.7, 0.16, 0.7, 0xfff1c8);
        }
      }

      // --- Emergency phone every 2 km, behind the right barrier.
      if (i % 1000 === 500) {
        const q = at(s0, -(L.W + L.shR + 0.5), 0);
        g.box(q[0], q[1] + 0.6, q[2], 0.12, 1.2, 0.12, COL.post);
        g.box(q[0], q[1] + 1.3, q[2], 0.45, 0.8, 0.35, COL.orange);
        g.box(q[0], q[1] + 1.75, q[2], 0.5, 0.08, 0.4, COL.white);
      }

      // --- Tunnel tubes.
      if (tun) this.tunnelSegment(g, lights, at, wall, s0, s1, i);
    }

    for (const t of L.tunnelsIn(sA - SLOPE, sB + SLOPE)) {
      if (t.s0 >= sA && t.s0 < sB) this.portal(g, at, t.s0, -1);
      if (t.s1 >= sA && t.s1 < sB) this.portal(g, at, t.s1, 1);
      this.mound(mound, at, t, Math.max(sA, t.s0 - SLOPE), Math.min(sB, t.s1 + SLOPE));
    }
    for (const b of L.bridgesIn(sA, sB)) this.overpass(g, at, b.s);
    this.slipRoads(g, at, sA, sB);
    this.signs(g, at, sA, sB);

    const group = new THREE.Group();
    group.position.set(ox, oy, oz);
    const geos: THREE.BufferGeometry[] = [];
    const add = (b: GeomBuilder, mat: THREE.Material, cast: boolean) => {
      if (b.empty) return;
      const geo = b.build();
      geos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = cast && this.shadows;
      m.receiveShadow = true;
      group.add(m);
    };
    add(g, this.mats.surface, true);
    add(lamps, this.mats.lamp, false);
    add(lights, this.light, false);
    add(mound, this.mats.ground, true);
    group.updateMatrixWorld(true);
    return { group, geos };
  }

  /** Twin tubes: walls, central dividing wall, ceiling and two rows of lights per tube. */
  private tunnelSegment(
    g: GeomBuilder,
    lights: GeomBuilder,
    at: (s: number, u: number, dy?: number) => number[],
    wall: (b: GeomBuilder, s0: number, s1: number, u: number, y0: number, y1: number, facing: 1 | -1, color: number) => void,
    s0: number,
    s1: number,
    i: number,
  ): void {
    const L = this.layout;
    const right = -(L.W + L.shR + 0.3);
    const outer = L.opp1 + 0.3;
    const H = TUNNEL_H;
    // Our tube: tiled lower band, darker upper wall.
    wall(g, s0, s1, right, -0.05, 3.2, 1, COL.tile);
    wall(g, s0, s1, right, 3.2, H, 1, COL.wallDark);
    wall(g, s0, s1, L.med0, -0.05, 3.2, -1, COL.tile);
    wall(g, s0, s1, L.med0, 3.2, H, -1, COL.wallDark);
    // Oncoming tube.
    wall(g, s0, s1, L.med1, -0.05, 3.2, 1, COL.tile);
    wall(g, s0, s1, L.med1, 3.2, H, 1, COL.wallDark);
    wall(g, s0, s1, outer, -0.05, 3.2, -1, COL.tile);
    wall(g, s0, s1, outer, 3.2, H, -1, COL.wallDark);
    // Ceiling (facing down) and the slab on top.
    g.quad(at(s0, outer, H), at(s0, right, H), at(s1, outer, H), at(s1, right, H), COL.ceiling);
    g.quad(at(s0, right, H + 1), at(s0, outer, H + 1), at(s1, right, H + 1), at(s1, outer, H + 1), COL.concrete);
    // Lights: short glowing strips every 6 m.
    if (i % 3 === 0) {
      const glow = (u: number) => lights.quad(at(s0 + 0.4, u + 0.25, H - 0.06), at(s0 + 0.4, u - 0.25, H - 0.06), at(s0 + 2, u + 0.25, H - 0.06), at(s0 + 2, u - 0.25, H - 0.06), 0xffffff);
      for (const u of [-2.4, 2.4, L.oppLanes0 + 4.8, L.oppLanes1 - 4.8]) glow(u);
    }
  }

  /** Half width of the band the tubes occupy (centred on moundCentre). */
  private get band(): number {
    const L = this.layout;
    return (L.opp1 + 0.3 + L.W + L.shR + 0.3) / 2;
  }

  private get moundCentre(): number {
    const L = this.layout;
    return (L.opp1 - L.W - L.shR) / 2;
  }

  /**
   * Height of the hill over a tunnel: full over the tubes, sloping down to
   * the surrounding terrain sideways and, beyond the portals, along the road
   * (but never over the carriageways outside the tunnel).
   */
  private moundY(t: Tunnel, s: number, roadY: number, u: number, x: number, z: number): number {
    const d = Math.abs(u - this.moundCentre);
    const top = TUNNEL_H + 2.5 + 9 * (1 - smoothstep(0, 45, d));
    const hump = 1 - smoothstep(32, 95, d);
    const inside = s >= t.s0 && s <= t.s1;
    const along = inside ? 1 : s < t.s0 ? smoothstep(t.s0 - SLOPE, t.s0, s) : 1 - smoothstep(t.s1, t.s1 + SLOPE, s);
    const k = !inside && d < this.band + 1 ? 0 : hump * along;
    return lerp(this.terrain.heightAt(x, z), roadY + top, k);
  }

  private moundColumns(): number[] {
    const cols: number[] = [];
    for (let k = -10; k <= 10; k++) cols.push(this.moundCentre + k * 9.5);
    // Columns on the edges of the tube band, so the slopes start right at the road edge.
    cols.push(this.moundCentre - this.band - 1, this.moundCentre + this.band + 1);
    return cols.sort((a, b) => a - b);
  }

  /** The hill over the tunnel, rows from s0 to s1 (already clipped to this chunk). */
  private mound(b: GeomBuilder, at: (s: number, u: number, dy?: number) => number[], t: Tunnel, s0: number, s1: number): void {
    if (s1 <= s0) return;
    const road = this.road;
    const cols = this.moundColumns();
    const grass = new THREE.Color(road.params.colors.grass);
    const dry = new THREE.Color(road.params.colors.grassDry);
    const rock = new THREE.Color(road.params.colors.rock);
    const rows: number[] = [];
    // Rows on a fixed 6 m grid, plus the portals themselves, so chunks join seamlessly.
    for (let s = Math.ceil(s0 / 6) * 6; s < s1; s += 6) rows.push(s);
    rows.push(s0, s1);
    if (t.s0 > s0 && t.s0 < s1) rows.push(t.s0);
    if (t.s1 > s0 && t.s1 < s1) rows.push(t.s1);
    rows.sort((a, b) => a - b);
    const tmp = this.tmp;
    const centre = this.moundCentre;
    const point = (s: number, u: number): number[] => {
      road.toWorld(s, u, tmp);
      const ry = tmp.y;
      const y = this.moundY(t, s, ry, u, tmp.x, tmp.z) + (hash1(road.seed + 41, Math.round(s * 7 + u * 13)) - 0.5) * 0.6;
      // at() is relative to the road height at s, so add the height above it.
      return at(s, u, y - ry);
    };
    const c = new THREE.Color();
    for (let r = 0; r < rows.length - 1; r++) {
      const sa = rows[r];
      const sb = rows[r + 1];
      if (sb - sa < 0.01) continue;
      const outside = sb <= t.s0 || sa >= t.s1;
      for (let k = 0; k < cols.length - 1; k++) {
        // Outside the tunnel nothing covers the carriageways.
        if (outside && Math.abs((cols[k] + cols[k + 1]) / 2 - centre) < this.band) continue;
        const a = point(sa, cols[k]);
        const bb = point(sa, cols[k + 1]);
        const cc = point(sb, cols[k]);
        const d = point(sb, cols[k + 1]);
        const steep = Math.abs(a[1] - bb[1]) / Math.max(1, cols[k + 1] - cols[k]);
        c.copy(grass).lerp(dry, hash1(road.seed + 5, Math.round(sa) * 31 + k) * 0.5).lerp(rock, smoothstep(0.5, 1.1, steep));
        b.quad(a, bb, cc, d, c.getHex());
      }
    }
  }

  /** Portal at s: a concrete head wall over both tubes, up to the hill. dir −1 faces the driver at the entrance. */
  private portal(g: GeomBuilder, at: (s: number, u: number, dy?: number) => number[], s: number, dir: 1 | -1): void {
    const L = this.layout;
    const road = this.road;
    const right = -(L.W + L.shR + 0.3);
    const outer = L.opp1 + 0.3;
    const openings: [number, number][] = [
      [right, L.med0],
      [L.med1, outer],
    ];
    const centre = this.moundCentre;
    const half = this.band + 1;
    // Same columns as the hill so the wall top meets it exactly, plus the opening edges.
    const us = [...new Set([...this.moundColumns().filter((u) => Math.abs(u - centre) <= half + 1e-6), right, L.med0, L.med1, outer])].sort((x, y) => x - y);
    const tmp0 = this.tmp;
    const tunnel = this.layout.tunnelAt(s + dir * -0.5) ?? { s0: s - 1, s1: s + 1 };
    const topAt = (u: number) => {
      road.toWorld(s, u, tmp0);
      return Math.max(this.moundY(tunnel, s, tmp0.y, u, tmp0.x, tmp0.z) - tmp0.y, TUNNEL_H + 1.2);
    };
    for (let k = 0; k < us.length - 1; k++) {
      const ua = us[k];
      const ub = us[k + 1];
      const mid = (ua + ub) / 2;
      const inOpening = openings.some(([a, b]) => mid > a && mid < b);
      const y0 = inOpening ? TUNNEL_H : -1.5;
      const A = at(s, ua, y0), B = at(s, ub, y0), C = at(s, ua, topAt(ua)), D = at(s, ub, topAt(ub));
      if (dir < 0) g.quad(A, B, C, D, COL.concrete);
      else g.quad(B, A, D, C, COL.concrete);
    }
    // A lighter lintel band just above the openings, and a capping line at the top.
    const tmp = this.tmp;
    road.sample(s, tmp);
    const off = dir * 0.12;
    const push = (q: number[]) => [q[0] + Math.sin(tmp.h) * off, q[1], q[2] + Math.cos(tmp.h) * off];
    for (const [y0, y1, col] of [
      [TUNNEL_H, TUNNEL_H + 1.1, 0xd6d0c2],
      [TUNNEL_H + 2.4, TUNNEL_H + 2.7, 0xa39d90],
    ] as const) {
      const A = push(at(s, centre - half, y0)), B = push(at(s, centre + half, y0)), C = push(at(s, centre - half, y1)), D = push(at(s, centre + half, y1));
      if (dir < 0) g.quad(A, B, C, D, col);
      else g.quad(B, A, D, C, col);
    }
  }

  /** Overpass at s: a deck across both carriageways, piers, parapets and its approaches. */
  private overpass(g: GeomBuilder, at: (s: number, u: number, dy?: number) => number[], s: number): void {
    const L = this.layout;
    const road = this.road;
    const C = road.sample(s);
    const fx = Math.sin(C.h), fz = Math.cos(C.h);
    const lx = Math.cos(C.h), lz = -Math.sin(C.h);
    const o = at(s, 0, 0);
    // Straight deck along the left axis at s, so it stays straight even if the motorway curves.
    const pt = (u: number, along: number, dy: number) => [o[0] + lx * u + fx * along, o[1] + dy, o[2] + lz * u + fz * along];
    const half = 5;
    const top = DECK_H;
    const bottom = DECK_H - 1.3;
    const u0 = L.deckR;
    const u1 = L.deckL;
    // Deck: top (asphalt), underside, both faces.
    g.quad(pt(u0, -half, top), pt(u1, -half, top), pt(u0, half, top), pt(u1, half, top), 0x55565a);
    g.quad(pt(u1, -half, bottom), pt(u0, -half, bottom), pt(u1, half, bottom), pt(u0, half, bottom), 0x8d8a83);
    g.quad(pt(u1, -half, bottom), pt(u1, -half, top), pt(u0, -half, bottom), pt(u0, -half, top), COL.concrete);
    g.quad(pt(u0, half, bottom), pt(u0, half, top), pt(u1, half, bottom), pt(u1, half, top), COL.concrete);
    // Parapets.
    for (const side of [-1, 1]) {
      const a = side * (half - 0.2);
      g.box(...(pt((u0 + u1) / 2, a, top + 0.5) as [number, number, number]), Math.abs(lx) * (u1 - u0) + Math.abs(fx) * 0.3, 1, Math.abs(lz) * (u1 - u0) + Math.abs(fz) * 0.3, COL.concrete);
    }
    // Centre line on the overpass road.
    g.quad(pt(u0, -0.08, top + 0.02), pt(u1, -0.08, top + 0.02), pt(u0, 0.08, top + 0.02), pt(u1, 0.08, top + 0.02), COL.white);
    // Piers: beside the hard shoulder, in the reservation, beyond the oncoming carriageway.
    for (const u of [-(L.W + L.shR + 1.6), (L.med0 + L.med1) / 2, L.opp1 + 1.6]) {
      const q = pt(u, 0, 0);
      const ground = -1.5;
      g.box(q[0], q[1] + (bottom + ground) / 2, q[2], 1.2, bottom - ground, 1.2, COL.concrete);
    }
    // Approach roads beyond each end of the deck. The terrain is shaped into an
    // embankment there (see HighwayLayout.shape), so the road simply follows it.
    const groundAt = (u: number) => this.terrain.heightAt(C.x + lx * u, C.z + lz * u) - C.y + 0.32;
    for (const side of [-1, 1]) {
      const from = side < 0 ? u0 : u1;
      for (let k = 0; k < 10; k++) {
        const ua = from + side * k * 8;
        const ub = from + side * (k + 1) * 8;
        const ya = k === 0 ? top + 0.02 : Math.min(top + 0.02, groundAt(ua));
        const yb = Math.min(top + 0.02, groundAt(ub));
        const [lo, hi] = side < 0 ? [ub, ua] : [ua, ub];
        const [ylo, yhi] = side < 0 ? [yb, ya] : [ya, yb];
        g.quad(pt(lo, -half + 0.6, ylo), pt(hi, -half + 0.6, yhi), pt(lo, half - 0.6, ylo), pt(hi, half - 0.6, yhi), 0x55565a);
      }
    }
  }

  /** Exit and entry slip roads overlapping [sA, sB]. */
  private slipRoads(g: GeomBuilder, at: (s: number, u: number, dy?: number) => number[], sA: number, sB: number): void {
    const L = this.layout;
    const j = L.junctionNear((sA + sB) / 2) ?? L.junctionNear(sA) ?? L.junctionNear(sB);
    if (!j) return;
    const asphalt = this.road.params.colors.asphalt;
    for (const path of [(s: number) => L.exitAt(j, s), (s: number) => L.entryAt(j, s)]) {
      for (let s = sA; s < sB; s += DS) {
        const a = path(s);
        const b = path(s + DS);
        if (!a || !b || a.w < 0.05) continue;
        // Exit: the first 30 % runs on the hard shoulder (no extra surface yet); entry: the last 30 %.
        const onShoulder = (q: RampPoint) => Math.abs(q.u + (L.W + 1.5)) < 1.6 && q.y < 0.05;
        if (onShoulder(a) && onShoulder(b)) continue;
        const ya = a.y + 0.03, yb = b.y + 0.03;
        g.quad(at(s, a.u - a.w / 2, ya), at(s, a.u + a.w / 2, ya), at(s + DS, b.u - b.w / 2, yb), at(s + DS, b.u + b.w / 2, yb), asphalt);
        // Edge lines.
        for (const e of [-1, 1]) {
          const ea = a.u + e * (a.w / 2 - 0.3), eb = b.u + e * (b.w / 2 - 0.3);
          g.quad(at(s, ea - 0.08, ya + 0.01), at(s, ea + 0.08, ya + 0.01), at(s + DS, eb - 0.08, yb + 0.01), at(s + DS, eb + 0.08, yb + 0.01), COL.white);
        }
        // Barriers once the slip road is away from the motorway, and side walls when raised.
        const away = Math.abs(a.u) > L.W + L.shR + 4;
        for (const e of [-1, 1] as const) {
          const ua = a.u + e * (a.w / 2 + 0.3), ub = b.u + e * (b.w / 2 + 0.3);
          if (away) {
            const b0 = at(s, ua, ya + 0.5), t0 = at(s, ua, ya + 0.82), b1 = at(s + DS, ub, yb + 0.5), t1 = at(s + DS, ub, yb + 0.82);
            g.quad(b0, t0, b1, t1, COL.metal);
            g.quad(t0, b0, t1, b1, COL.metal);
          }
          const d0 = at(s, ua, ya), d1 = at(s + DS, ub, yb), k0 = at(s, ua + e * 1.5, ya - 2.5), k1 = at(s + DS, ub + e * 1.5, yb - 2.5);
          if (e > 0) g.quad(d0, k0, d1, k1, 0x4a4a46);
          else g.quad(k0, d0, k1, d1, 0x4a4a46);
        }
      }
    }
    // Short patches joining each slip road to the side of the overpass deck.
    const u = L.deckR + RAMP_W / 2;
    for (const [a, b] of [
      [j.s - EXIT_TO, j.s - 5],
      [j.s + 5, j.s + EXIT_TO],
    ]) {
      if (a < sA || a >= sB) continue;
      const y = DECK_H + 0.03;
      g.quad(at(a, u - RAMP_W / 2, y), at(a, u + RAMP_W / 2, y), at(b, u - RAMP_W / 2, y), at(b, u + RAMP_W / 2, y), asphalt);
    }
  }

  /** Blue exit sign and countdown markers before each junction. */
  private signs(g: GeomBuilder, at: (s: number, u: number, dy?: number) => number[], sA: number, sB: number): void {
    const L = this.layout;
    const j = L.junctionNear(sB + 900) ?? L.junctionNear(sA);
    if (!j) return;
    const uPost = -(L.W + L.shR + 0.9);
    const panelS = j.s - EXIT_FROM - 700;
    if (panelS >= sA && panelS < sB) {
      const left = at(panelS, uPost + 2.4, 0);
      const right = at(panelS, uPost - 2.4, 0);
      for (const q of [left, right]) g.box(q[0], q[1] + 1.9, q[2], 0.15, 3.8, 0.15, COL.pole);
      // Panel facing the driver (towards −s), with a white border and an arrow up-right.
      const P = (u: number, y: number) => at(panelS - 0.1, uPost + u, y);
      const panel = (u0: number, u1: number, y0: number, y1: number, col: number) => g.quad(P(u1, y0), P(u0, y0), P(u1, y1), P(u0, y1), col);
      panel(-2.6, 2.6, 2.4, 5.4, COL.white);
      panel(-2.45, 2.45, 2.55, 5.25, COL.blue);
      panel(-0.25, 0.25, 2.9, 4.4, COL.white);
      g.tri(P(0.75, 4.3), P(-0.75, 4.3), P(0, 5.0), COL.white);
      panel(-0.25 - 1.2, -0.25, 3.6, 3.9, COL.white);
    }
    // 300 / 200 / 100 m countdown markers with 3, 2, 1 red bars.
    for (let n = 3; n >= 1; n--) {
      const s = j.s - EXIT_FROM - n * 100;
      if (s < sA || s >= sB) continue;
      const q = at(s, uPost, 0);
      g.box(q[0], q[1] + 0.9, q[2], 0.35, 1.8, 0.12, COL.white);
      for (let k = 0; k < n; k++) g.box(q[0], q[1] + 1.55 - k * 0.32, q[2], 0.37, 0.12, 0.14, COL.red);
    }
  }
}
