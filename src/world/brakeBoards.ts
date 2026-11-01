import { BARRIER_DEPTH, runOffsetAt, type BarrierSet } from './barriers';
import { DS, type RoadPath } from './road';
import type { RacingLine } from './racingLine';
import { clear, railOffset, type TracksideSpot } from './trackside';

/** A brake marker board: how far it stands before the turn-in point of the corner ahead. */
export interface BrakeBoard extends TracksideSpot {
  distance: 150 | 100 | 50;
  /** Signed offset of the panel's centre when it is not boardOffset's: moved behind a barrier (behindBarriers). */
  u?: number;
}

/** Board distances before the turn-in point (m). */
export const BOARD_DISTANCES = [150, 100, 50] as const;
/** Board panel size (m): it faces the oncoming cars, so its width runs across the track. */
export const BOARD_WIDTH = 1;
export const BOARD_HEIGHT = 1.2;
/**
 * A braking zone gets boards when the target speed drops by more than this
 * into the corner (m/s, ≈ 60 km/h): at Monza that is T1, Roggia, both Lesmos,
 * Ascari and Parabolica, but not the Curva Grande or the Ascari exit.
 */
const MIN_DROP = 60 / 3.6;
/** The braking zone ends (turn-in) once the speed is within this of the corner's minimum (m/s). */
const TURN_IN_TOLERANCE = 8 / 3.6;
/**
 * Below this curvature (1/m, a 250 m radius) the track counts as straight:
 * walking back from a braking zone, the first sample above it is the exit of
 * the corner before, and boards behind it would stand in that corner.
 */
const STRAIGHT_K = 1 / 250;

/**
 * Signed lateral offset of a board's centre: 1 m past the shoulder, or on
 * street circuits right behind the barrier, its inner edge flush with the
 * barrier's face (the panel stands above it, like boards fixed to the fence).
 */
export function boardOffset(road: RoadPath, side: 1 | -1): number {
  const inner = road.params.rails ? railOffset(road, side) : road.halfWidth + 1;
  return side * (inner + BOARD_WIDTH / 2);
}

/**
 * Brake marker boards for a circuit: 150, 100 and 50 m before the turn-in
 * point of every heavy braking zone, on the outside of the corner ahead.
 * Where corners come too close together (chicanes), only the boards that
 * stand past the exit of the previous corner are kept, and none is placed
 * where it would stand on another part of the track.
 *
 * The line should come from one reference car (the F1), so that the boards
 * stay put whatever car is driven.
 */
export function brakeBoards(road: RoadPath, line: RacingLine): BrakeBoard[] {
  const n = line.n;
  const v = line.v;
  const k = road.loop!.kappa;
  const at = (i: number) => ((i % n) + n) % n;
  const boards: BrakeBoard[] = [];

  // Start from the slowest point, so no braking zone is split by the wrap-around.
  let start = 0;
  for (let i = 1; i < n; i++) if (v[i] < v[start]) start = i;

  let i = start;
  while (i < start + n) {
    // Climb to the end of the acceleration (the braking point)...
    while (i < start + n && v[at(i + 1)] >= v[at(i)]) i++;
    const top = i;
    // ...then down to the corner's slowest point.
    while (i < start + n && v[at(i + 1)] <= v[at(i)]) i++;
    const bottom = i;
    if (v[at(top)] - v[at(bottom)] < MIN_DROP) continue;

    let turnIn = top;
    while (v[at(turnIn)] > v[at(bottom)] + TURN_IN_TOLERANCE) turnIn++;
    // Exit of the corner before: walking back from the braking point while the track is straight.
    let exit = top;
    while (exit > top - n / 2 && Math.abs(k[at(exit - 1)]) < STRAIGHT_K) exit--;

    // Outside of the corner ahead: its overall turn, from turn-in to the slowest point and a little beyond.
    let turn = 0;
    for (let j = turnIn; j <= bottom + 10; j++) turn += k[at(j)];
    const side = turn > 0 ? -1 : 1;

    for (const distance of BOARD_DISTANCES) {
      const s = turnIn * DS - distance;
      if (s < exit * DS) continue;
      const q = road.toWorld(s, boardOffset(road, side));
      if (!clear(road, q.x, q.z, Math.round(s / DS), road.halfWidth + 1 + BOARD_WIDTH / 2)) continue;
      boards.push({ s: ((s % road.lapLength) + road.lapLength) % road.lapLength, side, distance });
    }
  }
  return boards.sort((a, b) => a.s - b.s);
}

/**
 * Boards that a barrier of the circuit's data would cut through (a catch
 * fence, a wall under the post) move just behind it, their inner edge on
 * its back face, like the boards of the street circuits on their fences.
 * The others stay put.
 */
export function behindBarriers(road: RoadPath, boards: readonly BrakeBoard[], set: BarrierSet): BrakeBoard[] {
  return boards.map((b) => {
    let inner = Math.abs(b.u ?? boardOffset(road, b.side)) - BOARD_WIDTH / 2;
    // Barriers further out may now be in the way: look again until none is.
    for (let moved = true; moved; ) {
      moved = false;
      for (const run of set.runs) {
        if (run.side !== b.side) continue;
        const u = runOffsetAt(run, b.s);
        if (u === null) continue;
        const half = BARRIER_DEPTH[run.kind] / 2;
        const a = Math.abs(u);
        if (a + half > inner && a - half < inner + BOARD_WIDTH) {
          inner = a + half;
          moved = true;
        }
      }
    }
    const u = b.side * (inner + BOARD_WIDTH / 2);
    return u === (b.u ?? boardOffset(road, b.side)) ? b : { ...b, u };
  });
}
