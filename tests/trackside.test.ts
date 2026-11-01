import { describe, expect, it } from 'vitest';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { DS, RoadPath } from '../src/world/road';
import { f1 } from '../src/modes/f1';
import { barriersNear, loadTrackside, surfaceAt, type PitLane, type TracksideData } from '../src/world/tracksideData';
import { isPitLaneLine } from '../scripts/pitLane';

const roadOf = (id: string) => {
  const c = CIRCUITS.find((x) => x.id === id)!;
  return new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
};
const load = (id: string) => loadTrackside(id)!;
/** The generated files, as text. */
const FILES = import.meta.glob<string>('../src/world/tracksides/*.ts', { query: '?raw', import: 'default', eager: true });
/** Monza's OpenStreetMap cache. */
const MONZA_OSM = Object.values(import.meta.glob('../scripts/trackside/osm/it-1922.json', { import: 'default', eager: true }))[0] as {
  elements: { type: string; tags: Record<string, string>; geometry: [number, number][] }[];
};
const gzipSize = async (text: string) => (await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).byteLength;
/** a, a + d, a + 2d… and b. */
const steps = (a: number, b: number, d: number) => {
  const out: number[] = [];
  for (let v = a; v < b; v += d) out.push(v);
  out.push(b);
  return out;
};
/** Outer edge of the kerbs: the drivable surface. */
const edgeOf = (r: RoadPath) => r.params.width / 2 + (r.params.kerbs ? 1.2 : 0);

/**
 * Distance from (x, z) to the nearest centreline sample of the parts of the
 * track other than the few metres around sample `own` (Infinity beyond `reach`).
 */
function otherTrack(r: RoadPath, x: number, z: number, own: number, reach: number, tmp: number[]): number {
  const n = r.loop!.n;
  let best = Infinity;
  for (const i of r.samplesInBox(x - reach, z - reach, x + reach, z + reach, tmp)) {
    const d = Math.abs(i - (((own % n) + n) % n)) % n;
    if (Math.min(d, n - d) <= 4) continue;
    best = Math.min(best, Math.hypot(r.x(i) - x, r.z(i) - z));
  }
  return best;
}

describe('trackside data', () => {
  it('exists for every circuit, on the current centreline, off every drivable surface', async () => {
    const tmp: number[] = [];
    const pt = { x: 0, z: 0, y: 0, h: 0 };
    for (const c of CIRCUITS) {
      const r = roadOf(c.id);
      const data = await load(c.id);
      const edge = edgeOf(r);
      // Regenerate (scripts/build-trackside.ts) when the centreline changes.
      expect(data.length, c.id).toBe(r.lapLength);
      expect(data.style === 'street', c.id).toBe(r.params.rails);

      for (const z of data.zones) {
        expect(z.s0 < z.s1 && z.s0 >= 0 && z.s1 <= data.length, `${c.id} zone ${JSON.stringify(z)}`).toBe(true);
        expect(z.u0, `${c.id} zone ${JSON.stringify(z)}`).toBeGreaterThanOrEqual(edge);
        expect(z.u1, `${c.id} zone ${JSON.stringify(z)}`).toBeGreaterThan(z.u0);
        expect(z.u1, `${c.id} zone ${JSON.stringify(z)}`).toBeLessThanOrEqual(120);
        // Every 2 m, edges included: never on another part of the track's tarmac or kerbs.
        for (const s of steps(z.s0, z.s1, DS)) {
          for (const u of steps(z.u0, z.u1, 2)) {
            r.toWorld(s, z.side * u, pt);
            const d = otherTrack(r, pt.x, pt.z, Math.round(s / DS), edge, tmp);
            if (d < edge - 0.1) expect.fail(`${c.id}: zone ${JSON.stringify(z)} at s ${s}, u ${u} is ${d.toFixed(1)} m from another part of the track`);
          }
        }
      }
      // Zones never overlap.
      const bySide = [1, -1].map((sd) => data.zones.filter((z) => z.side === sd));
      for (const zs of bySide) {
        for (let a = 0; a < zs.length; a++) {
          for (let b = a + 1; b < zs.length && zs[b].s0 < zs[a].s1; b++) {
            const o = zs[a], q = zs[b];
            if (q.s0 < o.s1 && o.s0 < q.s1 && q.u0 < o.u1 && o.u0 < q.u1) expect.fail(`${c.id}: zones overlap ${JSON.stringify(o)} ${JSON.stringify(q)}`);
          }
        }
      }

      // Barriers stand off the tarmac, and never cross another part of the track.
      for (const b of data.barriers) {
        expect(b.s0 < b.s1 && b.s0 >= 0 && b.s1 <= data.length, `${c.id} barrier ${JSON.stringify(b)}`).toBe(true);
        expect(b.u, `${c.id} barrier ${JSON.stringify(b)}`).toBeGreaterThanOrEqual(edge);
        for (const s of steps(b.s0, b.s1, 1)) {
          r.toWorld(s, b.side * b.u, pt);
          const d = otherTrack(r, pt.x, pt.z, Math.round(s / DS), edge, tmp);
          if (d < edge - 0.1) expect.fail(`${c.id}: barrier ${JSON.stringify(b)} at s ${s} is ${d.toFixed(1)} m from another part of the track`);
        }
      }

      // Every permanent circuit has gravel traps or run-off areas.
      if (data.style !== 'street') expect(data.zones.some((z) => z.surface === 'gravel' || z.surface === 'tarmacRunoff'), c.id).toBe(true);
    }
  }, 300000);

  it('fits in a small chunk per circuit', async () => {
    for (const c of CIRCUITS) {
      const text = FILES[`../src/world/tracksides/${c.id}.ts`];
      expect(text, c.id).toBeDefined();
      expect(await gzipSize(text), c.id).toBeLessThan(50 * 1024);
    }
  });

  it('finds the surface at known points', async () => {
    const r = roadOf('it-1922');
    const data = await load('it-1922');
    const edge = edgeOf(r);
    // On the track and kerbs: no zone.
    for (let s = 0; s < data.length; s += 37) {
      for (const u of [0, 3, -5, edge - 0.1, -(edge - 0.1)]) expect(surfaceAt(data, s, u)).toBeNull();
    }
    // Laps wrap.
    const z = data.zones[Math.floor(data.zones.length / 2)];
    const sm = (z.s0 + z.s1) / 2, um = z.side * (z.u0 + z.u1) / 2;
    expect(surfaceAt(data, sm + 3 * data.length, um)).toBe(z.surface);
    expect(surfaceAt(data, sm - data.length, um)).toBe(z.surface);

    // Inside Monza's OpenStreetMap gravel traps (natural=sand), away from their edges: gravel.
    const c = CIRCUITS.find((x) => x.id === 'it-1922')!;
    const [lon0, lat0] = c.origin;
    const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110540;
    let tried = 0, gravel = 0;
    for (const e of MONZA_OSM.elements) {
      if (e.type !== 'way' || e.tags.natural !== 'sand') continue;
      const ring = e.geometry.map(([lat, lon]) => [(lon - lon0) * kx, -(lat - lat0) * kz]);
      const inside = (x: number, z: number) => {
        let k = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, zi] = ring[i], [xj, zj] = ring[j];
          if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) k = !k;
        }
        return k;
      };
      // Points of the polygon at least 3 m inside it, on a 2 m grid.
      const xs = ring.map((q) => q[0]), zs = ring.map((q) => q[1]);
      for (let x = Math.min(...xs); x <= Math.max(...xs); x += 2) {
        for (let zz = Math.min(...zs); zz <= Math.max(...zs); zz += 2) {
          if (![[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].every(([a, b]) => inside(x + a, zz + b))) continue;
          const p = r.nearest(x, zz, 100);
          if (!p || Math.abs(p.u) < edge + 3) continue;
          tried++;
          if (surfaceAt(data, p.s, p.u) === 'gravel') gravel++;
        }
      }
    }
    expect(tried).toBeGreaterThan(200);
    expect(gravel / tried).toBeGreaterThan(0.9);
  });

  it('finds the barriers near a point of the lap', async () => {
    const data = await load('gb-1948');
    expect(data.barriers.length).toBeGreaterThan(100);
    for (let s = -50; s < data.length + 50; s += 13) {
      const near = barriersNear(data, s, 10);
      const w = ((s % data.length) + data.length) % data.length;
      const want = data.barriers.filter((b) => [w - data.length, w, w + data.length].some((x) => x + 10 >= b.s0 && x - 10 <= b.s1));
      expect(new Set(near)).toEqual(new Set(want));
    }
  });

  it('has the pit lanes of Silverstone and Sakhir, from entry to exit', async () => {
    for (const id of ['gb-1948', 'bh-2002']) {
      const r = roadOf(id);
      const data: TracksideData = await load(id);
      const pit = data.pitLane!;
      expect(pit, id).toBeDefined();
      const L = data.length;
      // Exit after the entry, past the start/finish line, a few hundred metres along the lap.
      const span = (((pit.exitS - pit.entryS) % L) + L) % L;
      expect(span, id).toBeGreaterThan(250);
      expect(span, id).toBeLessThan(L / 4);
      expect((((0 - pit.entryS) % L) + L) % L, id).toBeLessThanOrEqual(span);
      // Length of the lane itself (Silverstone's runs from before Club to after Abbey, ≈ 1 km).
      let len = 0;
      for (let k = 1; k < pit.centreline.length; k++) len += Math.hypot(pit.centreline[k][0] - pit.centreline[k - 1][0], pit.centreline[k][1] - pit.centreline[k - 1][1]);
      expect(len, id).toBeGreaterThan(300);
      expect(len, id).toBeLessThan(1100);
      expect(len / span, id).toBeGreaterThan(0.7);
      expect(len / span, id).toBeLessThan(1.4);
      // Both ends at the track, the middle on its side.
      const [x0, z0] = pit.centreline[0], [x1, z1] = pit.centreline[pit.centreline.length - 1];
      expect(Math.abs(r.nearest(x0, z0, 100)!.u), id).toBeLessThan(25);
      expect(Math.abs(r.nearest(x1, z1, 100)!.u), id).toBeLessThan(25);
      const [xm, zm] = pit.centreline[Math.floor(pit.centreline.length / 2)];
      expect(Math.sign(r.nearest(xm, zm, 100)!.u), id).toBe(pit.side);
    }
  });

  it('recognises the pit lane names of every language, not the straights or the stands', () => {
    const named = (name: string) => isPitLaneLine({ highway: 'raceway', name });
    for (const name of ['Pit Lane', 'Pitlane', 'Pits', 'Pit Road', 'Boxes', 'Boxen', 'Boxengasse', 'Boxenstraße', 'Corsia Box', 'Calle de boxes', 'Stand', 'Stands', 'Voie des stands', 'Sortie des stands', 'Entrée des stands', 'Bokszutca']) {
      expect(named(name), name).toBe(true);
    }
    for (const name of ['Ligne droite des stands', 'Pit Straight', 'Spitzkehre', 'Grandstand', 'Circuit de Monaco', 'IMS Oval - Pit Entry', 'Warmup Lane']) {
      expect(named(name), name).toBe(false);
    }
    expect(isPitLaneLine({ highway: 'raceway', raceway: 'pit_lane' })).toBe(true);
    expect(isPitLaneLine({ highway: 'service', service: 'pit_lane' })).toBe(true);
    expect(isPitLaneLine({ highway: 'raceway', pitlane: 'yes' })).toBe(true);
    // Not a line: a building or an area named like the pits.
    expect(isPitLaneLine({ building: 'yes', name: 'Boxes' })).toBe(false);
    expect(isPitLaneLine({ highway: 'raceway', area: 'yes', name: 'Pit Lane' })).toBe(false);
  });

  it('has a pit lane wherever OpenStreetMap shows one', async () => {
    const named = ['mc-1929', 'it-1922', 'be-1925', 'gb-1948', 'jp-1962', 'br-1940', 'nl-1948', 'at-1969', 'hu-1986', 'es-1991', 'us-2012', 'bh-2002', 'us-2022', 'az-2016', 'sg-2008', 'mx-1962', 'us-2023', 'qa-2004', 'ae-2009', 'fr-1969', 'fr-1960', 'it-1953', 'de-1932', 'de-1927', 'pt-2008', 'it-1914', 'tr-2005', 'my-1999', 'pt-1972', 'us-1909', 'ar-1952', 'za-1961', 'us-1956'];
    // Unnamed, recognised by their shape alone.
    const shaped = ['ca-1978', 'cn-2004', 'sa-2021'];
    for (const c of CIRCUITS) {
      const pit = (await load(c.id)).pitLane;
      expect(pit?.source, c.id).toBe(named.includes(c.id) ? 'osm' : shaped.includes(c.id) ? 'osm-shape' : undefined);
    }
  });

  it('keeps every pit lane beside the start straight, from its entry to its exit', async () => {
    const proj = { s: 0, u: 0, y: 0, h: 0, i: 0 };
    for (const c of CIRCUITS) {
      const data = await load(c.id);
      const pit: PitLane | undefined = data.pitLane;
      if (!pit) continue;
      const r = roadOf(c.id);
      const L = data.length;
      const wrap = (s: number) => ((s % L) + L) % L;
      // Exit after the entry, past the start/finish line, less than a third of a lap later.
      const span = wrap(pit.exitS - pit.entryS);
      const toLine = wrap(-pit.entryS);
      expect(span, c.id).toBeGreaterThan(100);
      expect(span, c.id).toBeLessThan(L / 3);
      expect(toLine, c.id).toBeLessThanOrEqual(span);
      // A plausible length, close to the lap distance it covers.
      let len = 0;
      for (let k = 1; k < pit.centreline.length; k++) len += Math.hypot(pit.centreline[k][0] - pit.centreline[k - 1][0], pit.centreline[k][1] - pit.centreline[k - 1][1]);
      expect(len, c.id).toBeGreaterThan(pit.source === 'osm-shape' ? 250 : 200);
      expect(len, c.id).toBeLessThan(pit.source === 'osm-shape' ? 900 : 1500);
      expect(len / span, c.id).toBeGreaterThan(0.7);
      expect(len / span, c.id).toBeLessThan(1.4);
      // Both ends at the track.
      for (const [x, z] of [pit.centreline[0], pit.centreline[pit.centreline.length - 1]]) expect(Math.abs(r.nearest(x, z, 100)!.u), c.id).toBeLessThan(40);
      // Every 2 m along the lane, projected on the lap between its entry and its exit: s moves forwards (15 m back
      // at most, where the lane leaves the track at an angle), and where it passes the line, the lane runs beside
      // the start straight on its side.
      const i0 = Math.round(pit.entryS / DS), spanN = Math.round(span / DS);
      let top = -Infinity, atLine: number | null = null;
      for (let k = 0; k + 1 < pit.centreline.length; k++) {
        const [ax, az] = pit.centreline[k], [bx, bz] = pit.centreline[k + 1];
        const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 2));
        for (let t = 0; t < m; t++) {
          const x = ax + ((bx - ax) * t) / m, z = az + ((bz - az) * t) / m;
          let best = 0, bestD = Infinity;
          for (let j = i0 - 10; j <= i0 + spanN + 10; j++) {
            const d = (r.x(j) - x) ** 2 + (r.z(j) - z) ** 2;
            if (d < bestD) [best, bestD] = [j, d];
          }
          r.refine(x, z, best, proj);
          const d = proj.s - pit.entryS;
          expect(d, `${c.id} at ${x.toFixed(0)}, ${z.toFixed(0)}`).toBeGreaterThan(top - 15);
          top = Math.max(top, d);
          if (atLine === null && d >= toLine) atLine = proj.u;
        }
      }
      expect(top, c.id).toBeGreaterThan(span - 30);
      expect(atLine, c.id).not.toBeNull();
      expect(Math.abs(atLine!), c.id).toBeGreaterThan(5);
      expect(Math.abs(atLine!), c.id).toBeLessThan(60);
      expect(Math.sign(atLine!), c.id).toBe(pit.side);
      // Only Yas Marina's lane crosses the track away from its ends (its exit passes under it): the drivable pit
      // lane will have to leave that one out.
      const turn = (o: number[], a: number[], b: number[]) => Math.sign((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]));
      let crosses = false;
      for (let k = 0, run = 0; k + 1 < pit.centreline.length; k++) {
        const p = pit.centreline[k], q = pit.centreline[k + 1];
        const seg = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (run > 100 && run + seg < len - 100) {
          for (const j of r.samplesInBox(Math.min(p[0], q[0]) - 3, Math.min(p[1], q[1]) - 3, Math.max(p[0], q[0]) + 3, Math.max(p[1], q[1]) + 3)) {
            const u = [r.x(j), r.z(j)], v = [r.x(j + 1), r.z(j + 1)];
            if (turn(u, v, p) * turn(u, v, q) < 0 && turn(p, q, u) * turn(p, q, v) < 0) crosses = true;
          }
        }
        run += seg;
      }
      expect(crosses, c.id).toBe(c.id === 'ae-2009');
    }
  }, 300000);

  it('has the pit lane of Monaco by the harbour, from after La Rascasse to before Sainte-Dévote', async () => {
    const r = roadOf('mc-1929');
    const pit = (await load('mc-1929')).pitLane!;
    const n = r.loop!.n, kappa = r.loop!.kappa;
    // The corners of the lap (tighter than 40 m), in order: Sainte-Dévote first, La Rascasse and Antony Noghes last.
    const corners: [number, number][] = [];
    for (let i = 0; i < n; ) {
      let j = i;
      while (j < n && Math.abs(kappa[j]) >= 1 / 40 && Math.sign(kappa[j]) === Math.sign(kappa[i])) j++;
      if (j > i) corners.push([i * DS, j * DS]);
      i = Math.max(j, i + 1);
    }
    const [steDevote, rascasse, noghes] = [corners[0], corners[corners.length - 2], corners[corners.length - 1]];
    expect(pit.source).toBe('osm');
    expect(pit.entryS).toBeGreaterThan(rascasse[1]);
    expect(pit.entryS).toBeLessThan(noghes[0]);
    expect(pit.exitS).toBeLessThan(steDevote[1]);
    // The harbour lies east of the start/finish line (x grows eastwards).
    expect(r.toWorld(0, pit.side * 30).x).toBeGreaterThan(r.toWorld(0, -pit.side * 30).x);
  });
});
