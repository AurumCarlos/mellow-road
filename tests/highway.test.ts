import { describe, expect, it } from 'vitest';
import { hashString } from '../src/core/rng';
import { highway } from '../src/modes/highway';
import { DECK_H, ENTRY_TO, EXIT_FROM, EXIT_TO, HighwayLayout } from '../src/world/highway';
import { RoadPath } from '../src/world/road';
import { Terrain } from '../src/world/terrain';

const make = (seedText = 'mellow') => {
  const seed = hashString(seedText + ':highway');
  const road = new RoadPath(seed, highway.road);
  road.ensure(60000);
  return { seed, road, layout: new HighwayLayout(road, seed) };
};

describe('motorway layout', () => {
  it('is deterministic for a seed and varies between seeds', () => {
    const a = make().layout;
    const b = make().layout;
    const c = make('other').layout;
    const sig = (l: HighwayLayout) => JSON.stringify(Array.from({ length: 40 }, (_, k) => (l as unknown as { block(k: number): unknown }).block(k)));
    expect(sig(a)).toBe(sig(b));
    expect(sig(a)).not.toBe(sig(c));
  });

  it('mixes tunnels, junctions, overpasses and breakdowns, never overlapping', () => {
    const { layout } = make();
    const counts = { tunnel: 0, junction: 0, bridge: 0, breakdown: 0 };
    for (let k = 1; k < 200; k++) {
      const b = (layout as unknown as { block(k: number): { tunnel: unknown; junction: unknown; bridge: unknown; breakdown: unknown } }).block(k);
      if (b.tunnel) counts.tunnel++;
      if (b.junction) counts.junction++;
      if (b.bridge) counts.bridge++;
      if (b.breakdown !== null) counts.breakdown++;
      expect([b.tunnel, b.junction, b.bridge].filter(Boolean).length).toBeLessThanOrEqual(1);
    }
    console.log('features over 200 km:', JSON.stringify(counts));
    expect(counts.tunnel).toBeGreaterThan(20);
    expect(counts.junction).toBeGreaterThan(30);
    expect(counts.bridge).toBeGreaterThan(20);
    expect(counts.breakdown).toBeGreaterThan(10);
  });

  it('slip roads leave from the hard shoulder and meet the overpass deck', () => {
    const { layout } = make();
    const j = layout.junctionNear(1560)!;
    expect(j).not.toBeNull();
    const startExit = layout.exitAt(j, j.s - EXIT_FROM)!;
    const endExit = layout.exitAt(j, j.s - EXIT_TO)!;
    const hardShoulder = -(layout.W + 1.5);
    expect(startExit.u).toBeCloseTo(hardShoulder, 3);
    expect(startExit.y).toBeCloseTo(0, 3);
    expect(endExit.y).toBeCloseTo(DECK_H, 3);
    // The slip road ends on the deck's span.
    expect(endExit.u).toBeGreaterThan(layout.deckR);
    const entryStart = layout.entryAt(j, j.s + EXIT_TO)!;
    const entryEnd = layout.entryAt(j, j.s + ENTRY_TO)!;
    expect(entryStart.y).toBeCloseTo(DECK_H, 3);
    expect(entryEnd.y).toBeCloseTo(0, 3);
    expect(entryEnd.w).toBeCloseTo(0, 3);
    // Smooth: no jumps along the slip roads.
    for (let s = j.s - EXIT_FROM; s < j.s - EXIT_TO - 2; s += 2) {
      const a = layout.exitAt(j, s)!, b = layout.exitAt(j, s + 2)!;
      expect(Math.abs(b.u - a.u)).toBeLessThan(1);
      expect(Math.abs(b.y - a.y)).toBeLessThan(0.2);
    }
  });

  it('opens the right barrier only where slip roads leave or join', () => {
    const { layout } = make();
    const j = layout.junctionNear(1560)!;
    expect(layout.railGap(j.s - 200)).toBe(true);
    expect(layout.railGap(j.s + 100)).toBe(true);
    expect(layout.railGap(j.s - EXIT_FROM - 50)).toBe(false);
    expect(layout.railGap(j.s + ENTRY_TO + 30)).toBe(false);
    expect(layout.slipLane(j.s - EXIT_FROM + 20)).toBe(true);
  });

  it('shapes the ground: flat under the oncoming carriageway, embankments under raised slip roads', () => {
    const { seed, road, layout } = make();
    const t = new Terrain(road, seed);
    t.shape = (p, v) => layout.shape(p, v);
    t.extraReach = 80;
    const j = layout.junctionNear(1560)!;
    for (const s of [800, 1000, 3300]) {
      const p = road.toWorld(s, (layout.oppLanes0 + layout.oppLanes1) / 2);
      expect(Math.abs(t.heightAt(p.x, p.z) - (p.y - 0.3))).toBeLessThan(0.05);
    }
    const s = j.s - 60;
    const q = layout.exitAt(j, s)!;
    const p = road.toWorld(s, q.u);
    expect(t.heightAt(p.x, p.z)).toBeCloseTo(p.y + q.y - 0.25, 1);
  });
});
