import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { clamp, wrapAngle } from '../src/core/math';
import { hashString } from '../src/core/rng';
import { highway } from '../src/modes/highway';
import { createCarMaterials } from '../src/vehicle/carModel';
import { Player } from '../src/vehicle/player';
import { ENTRY_TO, EXIT_FROM, EXIT_TO, Highway, type Junction, type RampPoint } from '../src/world/highway';
import { DS, RoadPath } from '../src/world/road';
import { buildRoadChunk, CHUNK_SAMPLES } from '../src/world/roadMesh';
import { CorridorJoin } from '../src/world/sideCorridor';
import { Terrain } from '../src/world/terrain';
import type { World } from '../src/world/world';
import { SurfaceProbe } from './surfaceProbe';

const WHITE = 0xe9e6dc;

interface Stats {
  /** Widest stretch of a cross-section where the wheels feel pavement but none is drawn, or the reverse (m). */
  lateral: number;
  /** Largest gap between the ground the physics gives and the drawn surface (m). */
  vertical: number;
  /** Largest jump of the drawn surface between two points 2 cm apart (m). */
  step: number;
  /** Points where two surfaces are drawn within 5 mm of each other (flicker). */
  coplanar: number;
  /** Points where the terrain is drawn over pavement. */
  grassOver: number;
  where: string;
}

/**
 * Builds the real road and motorway meshes around the first junction of the
 * default seed and probes them: what is drawn (the vertex buffers the GPU
 * gets, plus the terrain's facets) against what the car's wheels stand on
 * (Player.step's rules: the carriageway plane and its strips, else
 * HighwayLayout.pavedHeight, else the terrain).
 */
function survey(gridStep: number, near = 1560) {
  const seed = hashString('mellow:highway');
  const road = new RoadPath(seed, highway.road);
  road.ensure(near + 2000);
  const terrain = new Terrain(road, seed);
  const mat = new THREE.MeshBasicMaterial();
  const hw = new Highway(road, terrain, seed, { surface: mat, lamp: mat, ground: mat }, false);
  const layout = hw.layout;
  terrain.shape = (p, v) => layout.shape(p, v);
  terrain.extraReach = 80;
  terrain.gridStep = gridStep;
  const j = layout.junctionNear(near) as Junction;
  const probe = new SurfaceProbe();
  const c0 = Math.floor((j.s - EXIT_FROM - 40) / (CHUNK_SAMPLES * DS));
  const c1 = Math.floor((j.s + ENTRY_TO + 40) / (CHUNK_SAMPLES * DS));
  for (let c = c0; c <= c1; c++) probe.add(buildRoadChunk(road, c, { surface: mat, lamp: mat, fence: mat }, undefined, layout.hooks()).group);
  hw.stream(c0, c1);
  probe.add(hw.group);

  const half = road.halfWidth;
  const W = road.params.width / 2;
  const drawn = (s: number, u: number) => {
    const p = road.toWorld(s, u);
    // Several hits at one height are neighbouring faces met on their shared edge (probes avoid edges, but diagonals remain).
    const hits = probe.hits(p.x, p.z).filter((h, k, all) => k === 0 || all[k - 1].y - h.y > 1e-5);
    const ter = terrain.surfaceAt(p.x, p.z);
    const top = hits[0];
    const paved = !!top && top.y >= ter - 0.005;
    // Painted lines sit 1 cm over their own surface: only other surfaces count as stacked.
    const under = hits.filter((h) => h !== top && h.color !== WHITE && (top.color === WHITE || top.y - h.y < 0.15));
    const surf = top && top.color === WHITE ? under[0] : top;
    const second = surf ? hits.find((h) => h !== top && h !== surf && h.color !== WHITE) : undefined;
    return { paved, y: paved ? top.y : ter, coplanar: !!surf && !!second && surf.y - second.y < 0.005, grassOver: !!top && ter > top.y + 0.005 && ter - top.y < 0.5 };
  };
  const physics = (s: number, u: number, fromY: number) => {
    const a = Math.abs(u);
    const paved = a > half ? layout.pavedHeight(s, u, fromY) : null;
    const grip = a <= W || paved !== null ? 1 : a <= half ? 0.95 : 0.6;
    let ground: number;
    if (paved !== null) ground = paved;
    else if (a <= half) ground = road.sample(s).y + road.surfaceDy(s, u);
    else {
      const p = road.toWorld(s, u);
      ground = terrain.surfaceAt(p.x, p.z);
    }
    return { paved: grip >= 0.95, ground };
  };

  /** Cross-sections every 0.5 m from sFrom to sTo, scanned every 2 cm across band(s), off the meshes' rows and strip edges. */
  const sweep = (sFrom: number, sTo: number, band: (s: number) => [number, number] | null): Stats => {
    const out: Stats = { lateral: 0, vertical: 0, step: 0, coplanar: 0, grassOver: 0, where: '' };
    for (let s = sFrom + 0.0137; s <= sTo; s += 0.5) {
      const b = band(s);
      if (!b) continue;
      let run = 0;
      let prev: number | null = null;
      for (let u = b[0] + 0.0071; u <= b[1]; u += 0.02) {
        const d = drawn(s, u);
        const ph = physics(s, u, d.y);
        run = ph.paved !== d.paved ? run + 0.02 : 0;
        if (run > out.lateral) [out.lateral, out.where] = [run, `lateral at s = j${(s - j.s).toFixed(1)}, u = ${u.toFixed(2)}`];
        if (ph.paved && d.paved) out.vertical = Math.max(out.vertical, Math.abs(d.y - ph.ground));
        if (d.paved && prev !== null) out.step = Math.max(out.step, Math.abs(d.y - prev));
        prev = d.paved ? d.y : null;
        if (d.coplanar) out.coplanar++;
        if (d.grassOver) out.grassOver++;
      }
    }
    return out;
  };

  const E = layout.W + layout.shR;
  const zone = (path: (s: number) => RampPoint | null) => (s: number): [number, number] | null => {
    const q = path(s);
    // The join: from lane 0 to beyond the slip road, while it is within 4 m of the hard shoulder's edge.
    if (!q || -(q.u + q.w / 2) > E + 4) return null;
    return [Math.min(q.u - q.w / 2, -E) - 0.6, -W + 0.6];
  };
  const body = (path: (s: number) => RampPoint | null) => (s: number): [number, number] | null => {
    const q = path(s);
    if (!q || q.w < 0.5 || -(q.u + q.w / 2) < E + 0.5) return null;
    return [q.u - q.w / 2 - 0.5, q.u + q.w / 2 + 0.5];
  };
  const exitAt = (s: number) => layout.exitAt(j, s);
  const entryAt = (s: number) => layout.entryAt(j, s);

  /** Along a slip road's last centre line onto the deck: drawn surface continuity and physics against it. */
  const onto = (sFrom: number, sTo: number, u: number) => {
    let step = 0, holes = 0, vertical = 0;
    let prev: number | null = null;
    for (let s = sFrom; s <= sTo; s += 0.02) {
      const d = drawn(s, u);
      if (!d.paved || d.y < road.sample(s).y + 5) holes++;
      else vertical = Math.max(vertical, Math.abs(d.y - physics(s, u, d.y).ground));
      if (prev !== null && d.paved) step = Math.max(step, Math.abs(d.y - prev));
      prev = d.paved ? d.y : null;
    }
    return { step, holes, vertical };
  };

  return {
    j,
    layout,
    exitJoin: sweep(j.s - EXIT_FROM - 10, j.s - EXIT_TO, zone(exitAt)),
    entryJoin: sweep(j.s + EXIT_TO, j.s + ENTRY_TO + 10, zone(entryAt)),
    exitBody: sweep(j.s - EXIT_FROM, j.s - EXIT_TO, body(exitAt)),
    entryBody: sweep(j.s + EXIT_TO, j.s + ENTRY_TO, body(entryAt)),
    exitDeck: onto(j.s - EXIT_TO - 6, j.s, exitAt(j.s - EXIT_TO)!.u),
    entryDeck: onto(j.s, j.s + EXIT_TO + 6, entryAt(j.s + EXIT_TO)!.u),
    drawnBeyond: (s: number) => drawn(s, -E - 0.05).paved,
    physicsBeyond: (s: number) => physics(s, -E - 0.05, drawn(s, -E - 0.05).y).paved,
  };
}

describe('slip road junctions', () => {
  // A junction on the flat, one in a cutting, one in a bend; low and high terrain resolution (the quality presets' tile grids).
  for (const [near, gridStep] of [[1560, 256 / 24], [1560, 256 / 48], [10560, 256 / 24], [25560, 256 / 24]]) {
    it(`join the motorway with no gap, step or flicker (junction at ${near} m, terrain grid ${gridStep.toFixed(1)} m)`, () => {
      const r = survey(gridStep, near);
      for (const [name, st] of Object.entries({ exitJoin: r.exitJoin, entryJoin: r.entryJoin, exitBody: r.exitBody, entryBody: r.entryBody })) {
        console.log(`${name}: lateral ${st.lateral.toFixed(3)} m, vertical ${st.vertical.toFixed(3)} m, step ${st.step.toFixed(3)} m, coplanar ${st.coplanar}, grass over ${st.grassOver} (${st.where})`);
        expect(st.lateral, `${name} ${st.where}`).toBeLessThanOrEqual(0.02 + 1e-6);
        expect(st.vertical, name).toBeLessThanOrEqual(0.02 + 1e-6);
        expect(st.step, name).toBeLessThanOrEqual(0.02 + 1e-6);
        expect(st.coplanar, name).toBe(0);
        expect(st.grassOver, name).toBe(0);
      }
      for (const [name, d] of Object.entries({ exitDeck: r.exitDeck, entryDeck: r.entryDeck })) {
        console.log(`${name}: step ${d.step.toFixed(3)} m, holes ${d.holes}, vertical ${d.vertical.toFixed(3)} m`);
        expect(d.holes, name).toBe(0);
        expect(d.step, name).toBeLessThanOrEqual(0.02 + 1e-6);
        expect(d.vertical, name).toBeLessThanOrEqual(0.02 + 1e-6);
      }
    });
  }

  it('opens the barrier, the edge line and the pavement exactly where the slip roads are', () => {
    const { j, layout, drawnBeyond, physicsBeyond } = survey(256 / 48);
    const edges = (f: (s: number) => boolean) => {
      const out: number[] = [];
      let was = f(j.s - EXIT_FROM - 20);
      for (let s = j.s - EXIT_FROM - 20; s <= j.s + ENTRY_TO + 20; s += 0.05) {
        const now = f(s);
        if (now !== was) out.push(s - j.s);
        was = now;
      }
      return out;
    };
    const beyond = edges(drawnBeyond);
    console.log('pavement beyond the hard shoulder (s − j):', beyond.map((s) => s.toFixed(2)).join(', '));
    console.log('barrier gap (s − j):', edges((s) => layout.railGap(s)).map((s) => s.toFixed(2)).join(', '));
    console.log('dashed edge line (s − j):', edges((s) => layout.slipLane(s)).map((s) => s.toFixed(2)).join(', '));
    // Same edges (within a few cm along s: the slip road's edge leaves the shoulder's at a grazing angle).
    const physical = edges(physicsBeyond);
    expect(physical.length).toBe(beyond.length);
    physical.forEach((s, k) => expect(Math.abs(s - beyond[k])).toBeLessThan(0.25));
    // The barrier opens on the 2 m segment where the exit starts to leave the shoulder and closes on
    // the one where the entry is back on it; the dashed edge line runs while a slip road touches the shoulder.
    const breaks = layout.rampBreaks(j).map((s) => s - j.s);
    expect(breaks.length).toBe(4);
    const [split, leave, join, merge] = breaks;
    const gap = edges((s) => layout.railGap(s));
    expect(gap.length).toBe(4);
    expect(split - gap[0]).toBeGreaterThanOrEqual(0);
    expect(split - gap[0]).toBeLessThan(DS + 0.1);
    expect(gap[3] - merge).toBeGreaterThanOrEqual(0);
    expect(gap[3] - merge).toBeLessThan(DS + 0.1);
    const dashed = edges((s) => layout.slipLane(s));
    expect(Math.abs(dashed[1] - leave)).toBeLessThan(0.1);
    expect(Math.abs(dashed[2] - join)).toBeLessThan(0.1);
  });

  it('can be driven: off at the exit, over the overpass and back on at the entry, on the ground all the way', () => {
    const seed = hashString('mellow:highway');
    const road = new RoadPath(seed, highway.road);
    road.ensure(4000);
    const terrain = new Terrain(road, seed);
    const mat = new THREE.MeshBasicMaterial();
    const L = new Highway(road, terrain, seed, { surface: mat, lamp: mat, ground: mat }, false).layout;
    terrain.shape = (p, v) => L.shape(p, v);
    terrain.extraReach = 80;
    // Just what Player.step reads of a World.
    const world = { road, terrain, trackside: null, barriers: null, quality: { viewDist: 700, tileRes: 36, treeScale: 1, shadows: false }, highway: { layout: L } } as unknown as World;
    const j = L.junctionNear(1560)!;
    const lane0 = -highway.road.width / 2 + highway.road.width / highway.road.lanes / 2;
    // The line to follow: the exit, straight over the deck, the entry, then lane 0.
    const line = (s: number) => {
      if (s <= j.s - EXIT_TO) return L.exitAt(j, Math.max(s, j.s - EXIT_FROM))!.u;
      if (s < j.s + EXIT_TO) return L.exitAt(j, j.s - EXIT_TO)!.u;
      const q = L.entryAt(j, Math.min(s, j.s + ENTRY_TO));
      return q && q.t < 0.75 ? q.u : lane0;
    };
    const p = new Player(highway, createCarMaterials());
    p.place(world, j.s - EXIT_FROM + 5, line(j.s - EXIT_FROM + 5), 60 / 3.6);
    const dt = 1 / 120;
    const ctl = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
    let top = -Infinity;
    let worst = 0;
    let hits = 0;
    for (let k = 0; k < 120 * 60 && p.proj.s < j.s + ENTRY_TO + 40; k++) {
      const ph = p.phys;
      const look = p.proj.s + 8 + ph.speed * 0.4;
      const target = road.toWorld(look, line(look));
      const err = wrapAngle(Math.atan2(target.x - ph.x, target.z - ph.z) - ph.heading);
      ctl.steer = clamp(-err * 4, -1, 1);
      ctl.throttle = ph.speed < 60 / 3.6 ? 0.6 : 0;
      ctl.brake = ph.speed > 64 / 3.6 ? 0.3 : 0;
      if (p.step(dt, ctl, { abs: true, autoGear: true, help: 0 }, world, 1) > 0) hits++;
      const { s, u } = p.proj;
      // The ground under the car's centre, as drawn (the survey above checks drawn = physics).
      const ground = Math.abs(u) > road.halfWidth ? L.pavedHeight(s, u, p.y) : road.sample(s).y + road.surfaceDy(s, u);
      expect(ground, `nothing under the car at s = j${(s - j.s).toFixed(1)}, u = ${u.toFixed(2)}`).not.toBeNull();
      // (The first steps only find where the wheels are.)
      if (k > 2) worst = Math.max(worst, Math.abs(p.y - ground!));
      top = Math.max(top, p.y - road.sample(s).y);
    }
    console.log(`slip road loop: highest ${top.toFixed(2)} m over the motorway, car off its ground by ${worst.toFixed(3)} m at most, ${hits} barrier hits`);
    expect(p.proj.s).toBeGreaterThan(j.s + ENTRY_TO);
    expect(Math.abs(p.proj.u - lane0)).toBeLessThan(1);
    expect(top).toBeGreaterThan(7);
    expect(hits).toBe(0);
    expect(worst).toBeLessThan(0.03);
  });
});

describe('side corridor join', () => {
  it('keeps a corridor beyond the road edge, flush with it, on either side', () => {
    const right = new CorridorJoin(-1, 10, -0.02);
    const left = new CorridorJoin(1, 8, 0.05);
    // Overlapping the road: only the part beyond its edge is the corridor.
    expect(right.visible({ u0: -12, u1: -9, y: 0 })).toEqual([-12, -10]);
    expect(left.visible({ u0: 7, u1: 11, y: 0 })).toEqual([8, 11]);
    expect(right.joined({ u0: -12, u1: -9, y: 0 })).toBe(true);
    // Inside the road, or clear of it.
    expect(right.visible({ u0: -9, u1: -7, y: 0 })).toBeNull();
    expect(right.joined({ u0: -9, u1: -7, y: 0 })).toBe(false);
    expect(right.joined({ u0: -15, u1: -11, y: 1 })).toBe(false);
    expect(right.clamp(-9, -7)).toEqual([-10, -10]);
    // Its surface sits at its height plus the edge strip's.
    expect(right.surfaceAt({ u0: -12, u1: -9, y: 0 }, -11)).toBeCloseTo(-0.02);
    expect(right.surfaceAt({ u0: -12, u1: -9, y: 0 }, -9.5)).toBeNull();
    expect(left.surfaceAt({ u0: 9, u1: 12, y: 1 }, 10)).toBeCloseTo(1.05);
    // Where a corridor swinging out from the edge starts to reach beyond it, then comes off it.
    const swing = (s: number) => (s < 0 || s > 100 ? null : { u0: 8 - 3 + s * 0.1, u1: 8 + s * 0.1, y: 0 });
    const [start, off] = left.breaks(swing, 0, 100);
    expect(start).toBeCloseTo(0, 4);
    expect(off).toBeCloseTo(30, 4);
  });
});
