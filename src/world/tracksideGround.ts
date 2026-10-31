import * as THREE from 'three';
import { hash2, noise2 } from '../core/rng';
import { GeomBuilder } from './geom';
import { DS, type RoadPath } from './road';
import type { Terrain } from './terrain';
import { railOffset } from './trackside';
import { baseSurface, type Surface, type SurfaceZone, type TracksideData } from './tracksideData';

/** Painted run-offs, by circuit: Paul Ricard's blue and red stripes, else the usual green paint. */
const STRIPES: Record<string, number[]> = { 'fr-1969': [0x1f4b9c, 0xb52a2a] };
const PAINT = [0x3d8a4f];

/** Base colour and how much it varies from one patch to the next (share of the colour). */
const LOOK: Record<Exclude<Surface, 'paintedStripes'>, { color: number; vary: number }> = {
  gravel: { color: 0xb9ab90, vary: 0.22 },
  sand: { color: 0xdcc79a, vary: 0.1 },
  grass: { color: 0x6f9a4c, vary: 0.12 },
  // A shade lighter than the track's asphalt.
  tarmacRunoff: { color: 0x5d6064, vary: 0.05 },
};

/** Cells across a zone on the terrain are at most this wide (m), so the patch follows the ground's facets. */
const U_STEP = 2.5;
/** Height above the ground (m): covers the terrain's facets between the patch's own vertices. */
const LIFT = 0.04;
/** The ledge from the road's shoulder down to the terrain is drawn as a slope this wide (m), over the road's skirt. */
const LEDGE = 0.5;

export interface TracksideGround {
  mesh: THREE.Mesh;
  dispose(): void;
}

/**
 * The trackside surfaces painted on the ground, from the same zones the
 * physics reads (Player.surface): exactly the [s0, s1] × [u0, u1] patch of
 * each zone, in 2 m rows along the lap like the road mesh. A patch lies on
 * the road's shoulder within the paved band and on the terrain's facets
 * beyond it, a few centimetres up and drawn with a polygon offset so it
 * never flickers against the ground below. Zones of the circuit's natural
 * ground (grass, desert sand) are left out: the landscape already shows it;
 * so is what lies beyond a street circuit's barriers, out of reach.
 * One mesh, one draw call, for the whole lap.
 *
 * Terrain heights depend on terrain.gridStep: rebuild when it changes.
 */
export function buildTracksideGround(road: RoadPath, terrain: Terrain, data: TracksideData, mat: THREE.Material, shadows: boolean): TracksideGround {
  const g = new GeomBuilder();
  const skip = baseSurface(data);
  const hw = road.halfWidth;
  const seed = road.seed;
  const c = new THREE.Color();
  const pt = { x: 0, z: 0, y: 0, h: 0 };
  /**
   * Ground point at (s, u) on `side` (u ≥ 0): shoulder level within the
   * paved band, terrain beyond, and a slope down the ledge in between.
   */
  const at = (s: number, side: number, u: number): number[] => {
    road.toWorld(s, side * u, pt);
    const x = pt.x, z = pt.z;
    if (u <= hw) return [x, pt.y, z];
    if (u >= hw + LEDGE) return [x, terrain.surfaceAt(x, z) + LIFT, z];
    const top = road.toWorld(s, side * hw, pt).y;
    road.toWorld(s, side * (hw + LEDGE), pt);
    const foot = terrain.surfaceAt(pt.x, pt.z) + LIFT;
    return [x, top + ((foot - top) * (u - hw)) / LEDGE, z];
  };
  const colorOf = (z: SurfaceZone, s: number, u: number, row: number): THREE.Color => {
    if (z.surface === 'paintedStripes') return c.setHex(stripeColor(data.id, row));
    const look = LOOK[z.surface];
    // Large blotches plus a grain from patch to patch.
    const x = s / 9, y = u / 9;
    const v = noise2(seed + 41, x, y) * 0.6 + (hash2(seed + 43, Math.floor(s / DS), Math.floor(u * 2)) - 0.5) * 0.8;
    return c.setHex(look.color).multiplyScalar(1 + v * look.vary);
  };

  /** First vertex of each ledge quad: lit as level ground, not as the steep slope it is. */
  const ledges: number[] = [];
  const reach = (side: 1 | -1) => (data.style === 'street' ? railOffset(road, side) : Infinity);
  for (const zone of data.zones) {
    if (zone.surface === skip || zone.u0 >= reach(zone.side)) continue;
    const z = { ...zone, u1: Math.min(zone.u1, reach(zone.side)) };
    // Across: one cell on the (flat) shoulder, one down the ledge, cells of at most U_STEP over the terrain.
    const across = [z.u0];
    for (const edge of [hw, hw + LEDGE, z.u1]) {
      const from = across[across.length - 1];
      const to = Math.min(edge, z.u1);
      const n = from >= hw + LEDGE ? Math.ceil((to - from) / U_STEP) : 1;
      for (let k = 1; k <= n && to > from; k++) across.push(from + ((to - from) * k) / n);
    }
    // Along: the lap's 2 m rows (zones start and end on them, manual ones may not).
    const along: number[] = [z.s0];
    for (let s = (Math.floor(z.s0 / DS) + 1) * DS; s < z.s1 - 1e-6; s += DS) along.push(s);
    along.push(z.s1);

    let prev = across.map((u) => at(along[0], z.side, u));
    for (let r = 1; r < along.length; r++) {
      const next = across.map((u) => at(along[r], z.side, u));
      const s = (along[r - 1] + along[r]) / 2;
      const row = Math.floor(along[r - 1] / DS + 0.5);
      for (let k = 0; k + 1 < across.length; k++) {
        const col = colorOf(z, s, (across[k] + across[k + 1]) / 2, row);
        const first = g.pos.length / 3;
        // Up-facing on both sides: the winding follows the side.
        if (z.side > 0) g.quad(prev[k], prev[k + 1], next[k], next[k + 1], col);
        else g.quad(prev[k + 1], prev[k], next[k + 1], next[k], col);
        if (across[k] >= hw && across[k + 1] <= hw + LEDGE) ledges.push(first);
      }
      prev = next;
    }
  }

  const geo = g.build();
  const normals = geo.getAttribute('normal');
  for (const v of ledges) for (let k = v; k < v + 6; k++) normals.setXYZ(k, 0, 1, 0);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = shadows;
  mesh.updateMatrixWorld(true);
  return { mesh, dispose: () => geo.dispose() };
}

/** Painted stripes alternate every 2 m row along the lap. */
function stripeColor(id: string, row: number): number {
  const colors = STRIPES[id] ?? PAINT;
  return colors[((row % colors.length) + colors.length) % colors.length];
}

/** Material for the trackside ground: drawn over the ground below it, never fighting it. */
export function tracksideGroundMaterial(): THREE.Material {
  return new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
}
