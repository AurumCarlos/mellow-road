import type { RoadPath } from './road';

/**
 * Where a trackside object stands, in track coordinates: arc length `s`
 * along the lap and the side of the track (+1 left, −1 right). Kept apart
 * from any geometry so all the dressing (boards, gravel, walls, stands) can
 * share it.
 */
export interface TracksideSpot {
  /** Arc length along the lap (m), in [0, lapLength). */
  s: number;
  /** +1: left of the track, −1: right. */
  side: 1 | -1;
}

/** True when a point is clear of every part of the track except the one around sample `own`. */
export function clear(road: RoadPath, x: number, z: number, own: number, margin: number): boolean {
  const near = road.samplesInBox(x - margin, z - margin, x + margin, z + margin);
  for (const i of near) {
    if (!road.separate(i, own)) continue;
    if ((road.x(i) - x) ** 2 + (road.z(i) - z) ** 2 < margin * margin) return false;
  }
  return true;
}

/** Barrier line on a street circuit (m from the centreline), as drawn by the road mesh. */
export function railOffset(road: RoadPath, side: 1 | -1): number {
  const p = road.params;
  return p.width / 2 + (side > 0 ? (p.shoulderLeft ?? p.shoulder) : p.shoulder) - 0.4;
}
