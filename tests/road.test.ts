import { describe, expect, it } from 'vitest';
import { RoadPath } from '../src/world/road';
import { highway } from '../src/modes/highway';
import { drift } from '../src/modes/drift';
import { hashString } from '../src/core/rng';

describe('procedural road', () => {
  it('is deterministic for a given seed', () => {
    const a = new RoadPath(hashString('douce'), drift.road);
    const b = new RoadPath(hashString('douce'), drift.road);
    a.ensure(5000);
    b.ensure(5000);
    for (const s of [100, 1234, 4999]) {
      expect(a.sample(s).x).toBe(b.sample(s).x);
      expect(a.sample(s).z).toBe(b.sample(s).z);
      expect(a.sample(s).y).toBe(b.sample(s).y);
    }
    const c = new RoadPath(hashString('autre'), drift.road);
    c.ensure(5000);
    expect(c.sample(4000).x).not.toBeCloseTo(a.sample(4000).x, 1);
  });

  it('projects world points back to road coordinates', () => {
    const r = new RoadPath(hashString('x'), drift.road);
    r.ensure(3000);
    for (const [s, u] of [
      [300, 2],
      [1500, -3.5],
      [2700, 0.5],
    ]) {
      const p = r.toWorld(s, u);
      const pr = r.project(p.x, p.z, Math.floor(s / 2) + 5);
      expect(pr.s).toBeCloseTo(s, 0);
      expect(pr.u).toBeCloseTo(u, 1);
      const near = r.nearest(p.x, p.z, 50)!;
      expect(near.s).toBeCloseTo(s, 0);
    }
  });

  it('keeps heading bounded and prunes old samples', () => {
    const r = new RoadPath(hashString('long'), highway.road);
    let maxH = 0;
    for (let s = 2000; s <= 60000; s += 2000) {
      r.ensure(s);
      for (let i = r.firstIndex; i <= r.lastIndex; i += 50) maxH = Math.max(maxH, Math.abs(r.h(i)));
      r.prune(s - 4000);
    }
    expect(maxH).toBeLessThan(highway.road.headingLimit + 0.05);
    expect(r.lastIndex - r.firstIndex).toBeLessThan(4000);
  });
});
