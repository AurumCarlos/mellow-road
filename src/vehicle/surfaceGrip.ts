import type { Surface } from '../world/tracksideData';

/**
 * How a trackside surface holds a tyre: `grip` multiplies the tyre's
 * friction (before the rain), `drag` is a rolling resistance as a share of
 * the wheel's load, `sink` how far the wheel settles into loose ground (m).
 */
export interface SurfaceGrip {
  grip: number;
  drag: number;
  sink: number;
}

/**
 * Values from docs/specs/bord-de-piste.md §5. Gravel and sand drag far more
 * than the spec's starting figures: an F1 coasting into a gravel trap at
 * 150 km/h, wheels straight, stops within 60 to 80 m (tests/surfaces.test.ts).
 */
export const SURFACE_GRIP: Readonly<Record<Surface, SurfaceGrip>> = {
  tarmacRunoff: { grip: 0.92, drag: 0.005, sink: 0 },
  paintedStripes: { grip: 0.85, drag: 0.005, sink: 0 },
  grass: { grip: 0.55, drag: 0.04, sink: 0 },
  gravel: { grip: 0.45, drag: 0.8, sink: 0.05 },
  sand: { grip: 0.4, drag: 1, sink: 0.07 },
};
