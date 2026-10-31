import { describe, expect, it } from 'vitest';
import {
  stepTyre,
  temperatureFactor,
  tyreGrip,
  TyreSet,
  TYRE_COMPOUNDS,
  DEFAULT_AMBIENT,
  wearFactor,
  type TyreState,
  type TyreWorkload,
} from '../src/vehicle/tyreWear';

const { soft, medium, hard, road } = TYRE_COMPOUNDS;
const DT = 1 / 240;

const run = (s: TyreState, w: TyreWorkload, seconds: number, c = soft): TyreState => {
  for (let t = 0; t < seconds; t += DT) stepTyre(s, w, c, DEFAULT_AMBIENT, 1, DT);
  return s;
};

describe('tyre model (pure functions)', () => {
  it('heats a sliding tyre', () => {
    const s = { surface: 70, carcass: 70, wear: 0 };
    // Cornering at 150 km/h, 6° of slip, 9 kN of lateral force.
    const v = 150 / 3.6;
    run(s, { fx: 0, fy: 9000, slipX: 0, slipY: v * Math.sin(0.1), load: 5000, speed: v, width: 0.3 }, 3);
    expect(s.surface).toBeGreaterThan(85);
    expect(s.carcass).toBeGreaterThan(72);
    expect(s.wear).toBeGreaterThan(0);
  });

  it('cools a hot tyre rolling straight without slip at 300 km/h', () => {
    const v = 300 / 3.6;
    // Downforce: about 6.5 kN per tyre at that speed.
    const s = run({ surface: 105, carcass: 105, wear: 0 }, { fx: 0, fy: 0, slipX: 0, slipY: 0, load: 6500, speed: v, width: 0.3 }, 10);
    expect(s.surface).toBeLessThan(100);
    expect(s.carcass).toBeLessThan(105);
    expect(s.wear).toBe(0);
  });

  it('puts the soft in its window at a temperature where the hard is still cold', () => {
    const t = 95;
    expect(temperatureFactor(t, soft)).toBe(1);
    expect(temperatureFactor(t, hard)).toBeLessThan(1);
    // Window edges are reached in the softest-first order.
    expect(soft.window[0]).toBeLessThan(medium.window[0]);
    expect(medium.window[0]).toBeLessThan(hard.window[0]);
  });

  it('gives full grip to a new tyre in its window', () => {
    expect(tyreGrip({ surface: 100, carcass: 100, wear: 0 }, soft)).toBe(1);
    expect(tyreGrip({ surface: 105, carcass: 105, wear: 0 }, medium)).toBeCloseTo(medium.grip, 12);
  });

  it('loses grip smoothly out of the window, and falls off a cliff at the end of its life', () => {
    expect(1 - temperatureFactor(soft.window[0] - 40, soft)).toBeCloseTo(0.1, 2);
    expect(1 - temperatureFactor(soft.window[1] + 25, soft)).toBeCloseTo(0.08, 2);
    expect(temperatureFactor(-200, soft)).toBeGreaterThanOrEqual(0.75);
    expect(1 - wearFactor(soft.cliff, soft)).toBeCloseTo(0.04, 6);
    expect(1 - wearFactor(1, soft)).toBeCloseTo(0.2, 6);
    // The loss per unit of wear is far steeper past the cliff.
    const before = wearFactor(0.6, soft) - wearFactor(0.65, soft);
    const after = wearFactor(0.9, soft) - wearFactor(0.95, soft);
    expect(after).toBeGreaterThan(before * 5);
  });

  it('wears faster when overheating', () => {
    const w: TyreWorkload = { fx: 0, fy: 5000, slipX: 0, slipY: 2, load: 4000, speed: 50, width: 0.3 };
    const cool = { surface: 100, carcass: 100, wear: 0 };
    const hot = { surface: 130, carcass: 130, wear: 0 };
    stepTyre(cool, w, soft, DEFAULT_AMBIENT, 1, DT);
    stepTyre(hot, w, soft, DEFAULT_AMBIENT, 1, DT);
    expect(hot.wear / cool.wear).toBeCloseTo(2, 1);
  });

  it('keeps the road compound at full grip and unworn, whatever the abuse', () => {
    const s = run({ surface: 25, carcass: 25, wear: 0 }, { fx: 6000, fy: 6000, slipX: 20, slipY: 10, load: 5000, speed: 20, width: 0.3 }, 10, road);
    expect(s.wear).toBe(0);
    expect(tyreGrip(s, road)).toBe(1);
  });

  it('scales wear with the race wear level, and stops it when off', () => {
    const w: TyreWorkload = { fx: 0, fy: 5000, slipX: 0, slipY: 2, load: 4000, speed: 50, width: 0.3 };
    const at = (scale: number) => {
      const s = { surface: 100, carcass: 100, wear: 0 };
      stepTyre(s, w, soft, DEFAULT_AMBIENT, scale, DT);
      return s.wear;
    };
    expect(at(0)).toBe(0);
    expect(at(3) / at(1)).toBeCloseTo(3, 6);
  });
});

describe('tyre set', () => {
  it('starts out of the blankets below the window', () => {
    const set = new TyreSet(soft);
    for (const s of set.tyres) expect(s.surface).toBe(70);
    expect(set.grip[0]).toBeLessThan(1);
  });

  it('round-trips through serialize / deserialize', () => {
    const set = new TyreSet(medium, 2);
    set.step(1, { fx: 3000, fy: 8000, slipX: 1, slipY: 3, load: 5000, speed: 60, width: 0.3 }, 0.5);
    const data = set.serialize();
    expect(JSON.stringify(data).length).toBeLessThan(400);
    const copy = TyreSet.deserialize(JSON.parse(JSON.stringify(data)));
    expect(copy.compound).toBe(medium);
    expect(copy.wearScale).toBe(2);
    expect(copy.tyres).toEqual(set.tyres);
    expect(copy.grip).toEqual(set.grip);
    expect(() => TyreSet.deserialize({ ...data, tyres: [1, 2] })).toThrow();
  });

  it('records one history entry per lap', () => {
    const set = new TyreSet(hard);
    const w: TyreWorkload = { fx: 0, fy: 8000, slipX: 0, slipY: 3, load: 5000, speed: 60, width: 0.3 };
    for (let i = 0; i < 240; i++) for (let k = 0; k < 4; k++) set.step(k, w, DT);
    const lap = set.recordLap();
    expect(set.history).toHaveLength(1);
    expect(lap.temperature).toBeGreaterThan(70);
    expect(lap.wear[0]).toBeGreaterThan(0);
  });
});
