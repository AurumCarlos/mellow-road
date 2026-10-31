import { describe, expect, it } from 'vitest';
import { f1 } from '../src/modes/f1';
import { CarPhysics } from '../src/vehicle/carPhysics';
import { TyreSet, TYRE_COMPOUNDS, type CompoundId } from '../src/vehicle/tyreWear';
import { stint, track, type LapRecord } from './lapBot';

/**
 * Long runs at Silverstone with the tidy bot of lapBot.ts (ideal line, 95 %
 * of its speeds, slowing down as the tyres lose grip), at the default
 * (medium) wear level: the targets of docs/specs/pneus.md §4 and §6.
 */
const TRACK = 'gb-1948';
const TARGETS: Record<Exclude<CompoundId, 'road'>, { laps: number; warmup: number; cliff: [number, number] }> = {
  soft: { laps: 22, warmup: 1, cliff: [15, 20] },
  medium: { laps: 33, warmup: 1.5, cliff: [25, 30] },
  hard: { laps: 46, warmup: 2, cliff: [35, 45] },
};

interface Run {
  laps: LapRecord[];
  /** Laps driven before the tyres' 10 s average temperature reached the window. */
  warmup: number;
  /** First lap that ends with a tyre past the start of the cliff. */
  cliff: number;
}

const runs = new Map<CompoundId, Run>();
function run(id: keyof typeof TARGETS): Run {
  let r = runs.get(id);
  if (!r) {
    const tyres = new TyreSet(TYRE_COMPOUNDS[id]);
    const lapLength = track(TRACK).road.lapLength;
    // What the driver feels: the four tyres' mean temperature, over the last 10 seconds or so.
    let felt = tyres.temperature;
    let warmup = Infinity;
    const laps = stint(TRACK, tyres, {
      laps: TARGETS[id].laps,
      onStep: (t, s, set) => {
        felt += (set.temperature - felt) / (240 * 10);
        if (warmup === Infinity && felt >= set.compound.window[0]) warmup = s / lapLength;
      },
    });
    r = { laps, warmup, cliff: laps.findIndex((l) => l.wear >= tyres.compound.cliff) + 1 };
    runs.set(id, r);
    const fmt = (l: LapRecord, i: number) => `${i + 1}: ${l.time.toFixed(2)} s, ${l.temperature.toFixed(0)} °C, ${(l.wear * 100).toFixed(0)} %`;
    console.log(`${id}: in the window after ${warmup.toFixed(2)} laps, cliff on lap ${r.cliff}\n  ${laps.map(fmt).join('\n  ')}`);
  }
  return r;
}

const COMPOUNDS = Object.keys(TARGETS) as (keyof typeof TARGETS)[];

describe('tyres on a long run (Silverstone)', () => {
  it('bring the soft into its window within a lap, the hard within two', () => {
    for (const id of COMPOUNDS) expect(run(id).warmup, id).toBeLessThan(TARGETS[id].warmup);
    expect(run('soft').warmup).toBeLessThan(run('medium').warmup);
    expect(run('medium').warmup).toBeLessThan(run('hard').warmup);
  }, 120000);

  it('never take a tyre surface past 140 °C in normal driving', () => {
    for (const id of COMPOUNDS) {
      // Up to the end of the tyres' useful life (past the cliff, a worn-out tyre slides more and runs hotter).
      const healthy = run(id).laps.slice(0, run(id).cliff);
      for (const l of healthy) expect(l.peakSurface, id).toBeLessThan(140);
      for (const l of run(id).laps) expect(l.off, id).toBe(0);
    }
  }, 120000);

  it('get slower lap after lap, fall off the cliff in the planned window, softest fastest at first', () => {
    for (const id of COMPOUNDS) {
      const { laps, warmup, cliff } = run(id);
      // From the first lap started with the tyres in their window.
      for (let i = Math.ceil(warmup) + 1; i < laps.length; i++) expect(laps[i].time, `${id} lap ${i + 1}`).toBeGreaterThan(laps[i - 1].time - 0.1);
      expect(cliff, id).toBeGreaterThanOrEqual(TARGETS[id].cliff[0]);
      expect(cliff, id).toBeLessThanOrEqual(TARGETS[id].cliff[1]);
      // Past the cliff the lap time collapses: 2 s and more off the pace of the stint's best lap.
      const best = Math.min(...laps.map((l) => l.time));
      expect(laps[Math.min(laps.length, cliff + 5) - 1].time - best, id).toBeGreaterThan(2);
    }
    // Start of the stint: laps 3 to 5, every compound in (or at the edge of) its window.
    const early = (id: keyof typeof TARGETS) => run(id).laps.slice(2, 5).reduce((a, l) => a + l.time, 0) / 3;
    const softGap = early('medium') - early('soft');
    const mediumGap = early('hard') - early('medium');
    console.log(`early-stint gaps: soft → medium ${softGap.toFixed(2)} s, medium → hard ${mediumGap.toFixed(2)} s`);
    expect(softGap).toBeGreaterThan(0.5);
    expect(softGap).toBeLessThan(0.8);
    expect(mediumGap).toBeGreaterThan(0.4);
    expect(mediumGap).toBeLessThan(0.6);
  }, 120000);
});

describe('tyre surface under a lock-up', () => {
  it('shoots up while a wheel is locked, then comes back down', () => {
    const car = new CarPhysics(f1.car);
    const tyres = new TyreSet(TYRE_COMPOUNDS.medium, 1, 100);
    car.tyres = tyres;
    car.reset(0, 0, 0, 180 / 3.6);
    car.gearbox.gear = 6;
    const dt = 1 / 240;
    const drive = (seconds: number, brake: number) => {
      for (let i = 0; i < seconds * 240; i++) car.step(dt, { steer: 0, throttle: brake > 0 ? 0 : 0.6, brake, handbrake: 0 }, { abs: false, autoGear: true, help: 0 });
    };
    // Stamp on the brakes without ABS: the front wheels lock.
    let peak = 0;
    let locked = 0;
    for (let i = 0; i < 240; i++) {
      drive(1 / 240, 1);
      peak = Math.max(peak, tyres.tyres[0].surface);
      if (car.wheels[0].locked) locked += dt;
    }
    expect(locked).toBeGreaterThan(0.3);
    // Hotter in a second than any tyre gets in a whole stint of normal driving.
    expect(peak).toBeGreaterThan(140);
    // Then drive on gently: the surface cools back towards the carcass.
    drive(15, 0);
    expect(tyres.tyres[0].surface).toBeLessThan(120);
  });
});
