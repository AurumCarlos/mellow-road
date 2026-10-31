import { describe, expect, it } from 'vitest';
import { approach } from '../src/core/math';
import { drift } from '../src/modes/drift';
import { f1 } from '../src/modes/f1';
import { highway } from '../src/modes/highway';
import { MODES } from '../src/modes';
import type { ModeConfig } from '../src/modes/types';
import { CarPhysics } from '../src/vehicle/carPhysics';
import { TyreSet, TYRE_COMPOUNDS } from '../src/vehicle/tyreWear';

const DT = 1 / 240;

/** Scripted abuse: launch, flick, handbrake, lock-up. Returns the final state. */
function abuse(mode: ModeConfig, tyres: TyreSet | null): number[] {
  const car = new CarPhysics(mode.car);
  car.tyres = tyres;
  car.reset(0, 0, 0, 20);
  car.gearbox.gear = 2;
  let steer = 0;
  for (let i = 0; i < 240 * 12; i++) {
    const t = i * DT;
    steer = approach(steer, t % 3 < 1 ? 1 : t % 3 < 2 ? -1 : 0, 4 * DT);
    car.step(DT, { steer, throttle: t < 9 ? 1 : 0, brake: t > 10 ? 1 : 0, handbrake: t > 4 && t < 5 ? 1 : 0 }, { abs: t < 10.5, autoGear: true, help: 0.5 });
  }
  return [car.x, car.z, car.heading, car.vx, car.vy, car.r, ...car.wheels.map((w) => w.omega)];
}

describe('tyres in the car physics', () => {
  it('leaves highway and drift cars exactly as they were (road tyres)', () => {
    for (const mode of [highway, drift]) {
      expect(mode.compounds).toEqual(['road']);
      const set = new TyreSet(TYRE_COMPOUNDS.road, 1, 25);
      expect(abuse(mode, set)).toEqual(abuse(mode, null));
      for (const s of set.tyres) expect(s.wear).toBe(0);
      expect(set.grip).toEqual([1, 1, 1, 1]);
    }
  });

  it('offers the three dry compounds in F1, and a single road compound elsewhere', () => {
    expect([...f1.compounds].sort()).toEqual(['hard', 'medium', 'soft']);
    for (const m of Object.values(MODES)) expect(m.compounds.length).toBeGreaterThan(0);
  });

  it('grips less on cold tyres than on tyres in their window', () => {
    // Steady circle at 120 km/h, full lock: peak lateral acceleration.
    const skidpad = (temp: number) => {
      const car = new CarPhysics(f1.car);
      car.tyres = new TyreSet(TYRE_COMPOUNDS.soft, 0, temp);
      car.reset(0, 0, 0, 120 / 3.6);
      car.gearbox.gear = 3;
      let ay = 0;
      for (let i = 0; i < 240 * 1.5; i++) {
        car.step(DT, { steer: 1, throttle: 0.4, brake: 0, handbrake: 0 }, { abs: true, autoGear: true, help: 0 });
        ay = Math.max(ay, Math.abs(car.ayF));
      }
      return ay;
    };
    expect(skidpad(25)).toBeLessThan(skidpad(100) * 0.97);
  });

  it('heats and wears the driven rears more than the fronts on a hard launch', () => {
    const car = new CarPhysics(f1.car);
    const set = new TyreSet(TYRE_COMPOUNDS.medium);
    car.tyres = set;
    car.reset(0, 0, 0, 5);
    car.gearbox.gear = 1;
    for (let i = 0; i < 240 * 2; i++) car.step(DT, { steer: 0, throttle: 1, brake: 0, handbrake: 0 }, { abs: true, autoGear: true, help: 0 });
    const [fl, , rl] = set.tyres;
    expect(rl.surface).toBeGreaterThan(fl.surface);
    expect(rl.wear).toBeGreaterThan(fl.wear);
  });
});
