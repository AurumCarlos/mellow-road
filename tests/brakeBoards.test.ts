import { describe, expect, it } from 'vitest';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { DS, RoadPath } from '../src/world/road';
import { f1 } from '../src/modes/f1';
import { computeRacingLine } from '../src/world/racingLine';
import { BOARD_WIDTH, boardOffset, brakeBoards, type BrakeBoard } from '../src/world/brakeBoards';
import { railOffset } from '../src/world/trackside';

const circuit = (id: string) => {
  const c = CIRCUITS.find((x) => x.id === id)!;
  return new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
};

/** Boards of one braking zone: consecutive along the lap, counting down. */
function groups(boards: BrakeBoard[]): BrakeBoard[][] {
  const out: BrakeBoard[][] = [];
  for (const b of boards) {
    const zone = out[out.length - 1];
    const last = zone?.[zone.length - 1];
    if (last && b.distance < last.distance && b.s - last.s < 110) zone.push(b);
    else out.push([b]);
  }
  return out;
}

describe('brake marker boards', () => {
  it('stand before the heavy braking zones of every circuit, off every part of the track', () => {
    const counts: Record<string, number> = {};
    for (const c of CIRCUITS) {
      const r = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
      const n = r.loop!.n;
      const boards = brakeBoards(r, computeRacingLine(r, f1.car));
      const zones = groups(boards);
      counts[c.id] = zones.length;
      expect(zones.length, c.id).toBeGreaterThanOrEqual(3);
      for (const z of zones) {
        // One side per zone, and 150 / 100 / 50 m apart along the lap.
        expect(new Set(z.map((b) => b.side)).size, c.id).toBe(1);
        for (let j = 1; j < z.length; j++) expect(Math.abs(z[j].s - z[j - 1].s - (z[j - 1].distance - z[j].distance)), `${c.id} @${z[j].s}`).toBeLessThanOrEqual(2);
      }
      for (const b of boards) {
        const q = r.toWorld(b.s, boardOffset(r, b.side));
        const own = Math.round(b.s / DS);
        // Inner edge of the panel against the centreline of every part of the lap.
        let nearOwn = Infinity, nearOther = Infinity;
        for (let i = 0; i < n; i++) {
          const d = Math.hypot(r.x(i) - q.x, r.z(i) - q.z) - BOARD_WIDTH / 2;
          if (r.separate(i, own)) nearOther = Math.min(nearOther, d);
          else nearOwn = Math.min(nearOwn, d);
        }
        expect(nearOther, `${c.id} @${b.s}`).toBeGreaterThanOrEqual(r.halfWidth + 1);
        // Street circuits: fixed to the barrier, never in front of it; elsewhere past the shoulder.
        const ownMin = r.params.rails ? railOffset(r, b.side) : r.halfWidth + 1;
        expect(nearOwn, `${c.id} @${b.s}`).toBeGreaterThanOrEqual(ownMin - 0.05);
      }
    }
    const values = Object.values(counts);
    console.log(`brake board zones: min ${Math.min(...values)}, max ${Math.max(...values)}, Monza ${counts['it-1922']}`, counts);
  }, 120000);

  it('has the full countdown before Monza T1, on the outside (left) of the right-hander', () => {
    const r = circuit('it-1922');
    const line = computeRacingLine(r, f1.car);
    const first = groups(brakeBoards(r, line))[0];
    expect(first.map((b) => b.distance)).toEqual([150, 100, 50]);
    expect(first.every((b) => b.side === 1)).toBe(true);
    // The Rettifilo is about 600 m after the line, taken at well under 100 km/h.
    const turnIn = first[0].s + 150;
    expect(turnIn).toBeGreaterThan(450);
    expect(turnIn).toBeLessThan(750);
    expect(line.v[Math.round(turnIn / DS)] * 3.6).toBeLessThan(100);
    expect(line.v[Math.round(first[0].s / DS)] * 3.6).toBeGreaterThan(300);
  }, 30000);

  it('puts boards before the big stops of Monza', () => {
    const r = circuit('it-1922');
    const zones = groups(brakeBoards(r, computeRacingLine(r, f1.car)));
    // T1, Roggia, Lesmo 1 and 2, Ascari, Parabolica.
    expect(zones.length).toBe(6);
  }, 30000);
});
