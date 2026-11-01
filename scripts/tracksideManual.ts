// Manual corrections of the trackside data (scripts/trackside/manual/<id>.json, format in the header of
// scripts/build-trackside.ts): what of them beats OpenStreetMap and the rules, kept apart from the build so the
// tests can check it. No side effects.
import { KERB_TYPES, type KerbType, type KerbZone } from '../src/world/kerbs';
import type { PitLane, Side } from '../src/world/tracksideData';
import type { PitLaneFind } from './pitLane';

/** A kerb laid by hand: [s0, s1) on one side (s0 > s1 wraps past the line), any type, the sausage included. */
export interface ManualKerb {
  s0: number;
  s1: number;
  side: Side;
  type: KerbType;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * The manual kerbs as the game reads them (TracksideData.kerbs): ranges that
 * wrap past the line cut in two, sorted by s0. They replace the rules' kerbs
 * over their stretch (RoadPath.kerbAt). Throws on an unknown type.
 */
export function manualKerbs(kerbs: readonly ManualKerb[] | undefined, length: number): KerbZone[] {
  const out: KerbZone[] = [];
  for (const k of kerbs ?? []) {
    if (!KERB_TYPES.includes(k.type)) throw new Error(`unknown kerb type "${k.type}" (${KERB_TYPES.join(', ')})`);
    const side: Side = k.side < 0 ? -1 : 1;
    const s0 = r1(((k.s0 % length) + length) % length), s1 = r1(((k.s1 % length) + length) % length);
    if (s0 < s1) out.push({ s0, s1, side, type: k.type });
    else {
      if (s0 < length) out.push({ s0, s1: length, side, type: k.type });
      if (s1 > 0) out.push({ s0: 0, s1, side, type: k.type });
    }
  }
  return out.sort((a, b) => a.s0 - b.s0 || a.side - b.side);
}

/**
 * The pit lane: one written by hand beats whatever OpenStreetMap shows (the
 * search is then not even run), and makes it 'manual', the only source the
 * game uses without question.
 */
export function choosePitLane(manual: Omit<PitLane, 'source'> | undefined, search: () => PitLaneFind, length: (pts: [number, number][]) => number): PitLaneFind {
  if (!manual) return search();
  return { lane: { ...manual, source: 'manual' }, length: length(manual.centreline), crossing: null, rejected: [] };
}
