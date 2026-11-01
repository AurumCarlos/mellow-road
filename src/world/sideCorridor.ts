/**
 * Side corridors: a drivable band beside a main road (a motorway slip road,
 * a pit lane), described in the main road's coordinates (s along, u across,
 * u > 0 to the left) rather than as a second road. Physics, rendering and
 * timing keep locating everything on the main road.
 *
 * Where a corridor meets the road, the two must join exactly: the corridor
 * only exists beyond the road's paved edge (nothing is drawn twice, so
 * nothing flickers and no strip floats over another), its surface is flush
 * with the road's outermost strip, and the same clipped band is what the
 * wheels feel and what is drawn. Pure: no rendering, no DOM.
 */

/** Which side of the main road a corridor runs on: 1 left, −1 right. */
export type Side = 1 | -1;

/** One cross-section of a corridor at an arc length of the main road. */
export interface CorridorSection {
  /** Lateral band it covers, u0 < u1. */
  u0: number;
  u1: number;
  /** Height of its surface above the main road's centreline at that s, before the edge strip's offset. */
  y: number;
}

const EPS = 1e-6;

export class CorridorJoin {
  /**
   * @param side side of the road the corridor runs on
   * @param edge distance from the road centreline to the outer edge of its paved band on that side
   * @param edgeDy height of the road's outermost strip above its centreline plane (the corridor is flush with it)
   */
  constructor(
    readonly side: Side,
    readonly edge: number,
    readonly edgeDy: number,
  ) {}

  /**
   * [u0, u1] pushed out of the road's paved band: the part beyond the edge,
   * possibly empty (u0 = u1 on the edge). Meshes clip with this, so a strip
   * that leaves the road grows from nothing instead of popping in.
   */
  clamp(u0: number, u1: number): [number, number] {
    if (this.side < 0) {
      const e = -this.edge;
      return [Math.min(u0, e), Math.min(u1, e)];
    }
    return [Math.max(u0, this.edge), Math.max(u1, this.edge)];
  }

  /** The part of [u0, u1] beyond the road edge, or null if none. */
  beyond(u0: number, u1: number): [number, number] | null {
    const [a, b] = this.clamp(u0, u1);
    return b - a > EPS ? [a, b] : null;
  }

  /** What of a section is drawn and driven on: its band beyond the road edge. */
  visible(c: CorridorSection): [number, number] | null {
    return this.beyond(c.u0, c.u1);
  }

  /** Distance of the section's inner edge (the one towards the road) from the road centreline. */
  near(c: CorridorSection): number {
    return this.side < 0 ? -c.u1 : c.u0;
  }

  /** Distance of the section's outer edge from the road centreline. */
  far(c: CorridorSection): number {
    return this.side < 0 ? -c.u0 : c.u1;
  }

  /**
   * Whether the corridor is joined to the road here: it reaches beyond the
   * road edge and touches it, so the edge must stay open (no barrier).
   */
  joined(c: CorridorSection): boolean {
    return this.far(c) > this.edge + EPS && this.near(c) <= this.edge + EPS;
  }

  /** Surface height of a section above the road centreline. */
  surfaceY(c: CorridorSection): number {
    return c.y + this.edgeDy;
  }

  /** Surface height above the road centreline at u, or null where u is not on the visible band. */
  surfaceAt(c: CorridorSection, u: number): number | null {
    const v = this.visible(c);
    return v && u >= v[0] && u <= v[1] ? this.surfaceY(c) : null;
  }

  /**
   * Arc lengths in [s0, s1] where the visible band changes shape: the
   * corridor starts or stops reaching beyond the road edge, or comes off or
   * onto it. A mesh needs a row at each, or its linear interpolation cuts
   * the corner (a sliver of hole, or of overlap, at the join).
   */
  breaks(sectionAt: (s: number) => CorridorSection | null, s0: number, s1: number, step = 1): number[] {
    const out: number[] = [];
    for (const f of [(c: CorridorSection) => this.far(c) - this.edge - EPS, (c: CorridorSection) => this.near(c) - this.edge - EPS]) {
      const g = (s: number) => {
        const c = sectionAt(s);
        return c ? f(c) : NaN;
      };
      let a = s0;
      let ga = g(a);
      for (let b = Math.min(s0 + step, s1); a < s1; b = Math.min(b + step, s1)) {
        const gb = g(b);
        if (Number.isFinite(ga) && Number.isFinite(gb) && ga > 0 !== gb > 0) {
          let lo = a, hi = b, glo = ga;
          for (let k = 0; k < 60; k++) {
            const m = (lo + hi) / 2;
            const gm = g(m);
            if (gm > 0 === glo > 0) [lo, glo] = [m, gm];
            else hi = m;
          }
          out.push(hi);
        }
        a = b;
        ga = gb;
      }
    }
    return out.sort((x, y) => x - y);
  }
}
