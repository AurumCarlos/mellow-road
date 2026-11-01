import { describe, expect, it } from 'vitest';
import { padPulseHz, padRumble, PadRumble } from '../src/core/padRumble';
import { rollingLevels, rumbleHz, SILENT, wheelLock, wheelScrub, type WheelRoll } from '../src/core/rollingLevels';
import { f1 } from '../src/modes/f1';
import { highway } from '../src/modes/highway';
import type { ModeConfig } from '../src/modes/types';
import { CarPhysics, type WheelInfo } from '../src/vehicle/carPhysics';
import { createCarMaterials } from '../src/vehicle/carModel';
import { Player } from '../src/vehicle/player';
import { buildLap, circuitRoad } from '../src/world/circuit';
import { CIRCUITS } from '../src/world/circuitData';
import { kerbPitch } from '../src/world/kerbs';
import { DS, RoadPath } from '../src/world/road';
import { Terrain } from '../src/world/terrain';
import { loadTrackside, type TracksideData } from '../src/world/tracksideData';
import type { World } from '../src/world/world';

const KMH = 1 / 3.6;
const DT = 1 / 240;
const IDLE = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
const ASSISTS = { abs: true, autoGear: true, help: 0 };

const wheel = (over: Partial<WheelRoll> = {}): WheelRoll => ({ ground: 'asphalt', ridgePitch: 0, ridgeLevel: 0, load: 2000, slipRatio: 0, locked: false, usage: 0.3, ...over });
const kerb = (over: Partial<WheelRoll> = {}) => wheel({ ground: 'kerb', ridgePitch: 0.3, ridgeLevel: 1, ...over });
const fromPhysics = (w: WheelInfo): WheelRoll => wheel({ load: w.fz, slipRatio: w.slipRatio, locked: w.locked, usage: w.usage });

function circuitWorld(id: string, trackside: TracksideData | null): World {
  const c = CIRCUITS.find((x) => x.id === id)!;
  const road = new RoadPath(1, circuitRoad(f1.road, c), buildLap(c));
  return { road, terrain: new Terrain(road, 1), trackside, barriers: null, quality: { viewDist: 700, tileRes: 36, treeScale: 1, shadows: false }, highway: null } as unknown as World;
}

/** A car of a mode placed at (s, u), left a few steps to find its wheels' ground. */
function standAt(world: World, s: number, u: number, mode: ModeConfig = f1): Player {
  const p = new Player(mode, createCarMaterials());
  p.place(world, s, u, 0);
  for (let k = 0; k < 3; k++) p.step(1 / 120, IDLE, ASSISTS, world, 1);
  return p;
}

describe('rolling sounds: what is under each wheel', () => {
  it('rumbles at the speed over the ridge pitch, on the side of the wheels on the kerb', () => {
    expect(rumbleHz(60, 0.3)).toBeCloseTo(200);
    expect(rumbleHz(-60, 0.3)).toBeCloseTo(200);
    expect(rumbleHz(60, 0)).toBe(0);
    const v = 200 * KMH;
    // Front left and rear left on a standard kerb.
    const l = rollingLevels({ speed: v, wheels: [kerb(), wheel(), kerb(), wheel()], plank: 0 });
    expect(l.kerbLeft).toBeCloseTo(1);
    expect(l.kerbRight).toBe(0);
    expect(l.kerbHz).toBeCloseTo(v / 0.3);
    // One wheel: half as loud. A wheel in the air: silent.
    expect(rollingLevels({ speed: v, wheels: [wheel(), kerb(), wheel(), wheel()], plank: 0 }).kerbRight).toBeCloseTo(0.5);
    expect(rollingLevels({ speed: v, wheels: [wheel(), kerb({ load: 0 }), wheel(), wheel()], plank: 0 }).kerbRight).toBe(0);
    // Standing still: nothing.
    expect(rollingLevels({ speed: 0, wheels: [kerb(), kerb(), kerb(), kerb()], plank: 1 })).toEqual(SILENT);
  });

  it('crunches in gravel, rustles in grass, on the side of the wheels in it', () => {
    const l = rollingLevels({ speed: 40, wheels: [wheel(), wheel({ ground: 'gravel' }), wheel(), wheel({ ground: 'gravel' })], plank: 0 });
    expect(l.gravel).toBeCloseTo(0.5);
    expect(l.grass).toBe(0);
    expect(l.loosePan).toBe(-1);
    const all = rollingLevels({ speed: 40, wheels: [wheel({ ground: 'grass' }), wheel({ ground: 'grass' }), wheel({ ground: 'sand' }), wheel({ ground: 'sand' })], plank: 0 });
    expect(all.grass).toBeCloseTo(0.5);
    expect(all.sand).toBeCloseTo(0.5);
    expect(all.loosePan).toBe(0);
  });

  it("tells, from the Player, which wheels are on the kerb, the asphalt, the circuit's gravel or grass", async () => {
    const data = await loadTrackside('it-1922')!;
    const world = circuitWorld('it-1922', data);
    const road = world.road;
    const W = road.params.width / 2;
    let i = 0;
    while (road.kerbAt(i, 1) !== 'standard' || road.kerbAt(i + 8, 1) !== 'standard') i++;
    const p = standAt(world, (i + 4) * DS, W + 0.6 - f1.car.track / 2);
    expect(p.roll.map((r) => r.ground)).toEqual(['kerb', 'asphalt', 'kerb', 'asphalt']);
    expect(p.roll[0].ridgePitch).toBe(kerbPitch('standard'));
    expect(p.roll[0].load).toBeGreaterThan(0);
    // Deep in the Lesmo 1 gravel trap: gravel all round, and an F1's plank in it; grass where the data says nothing.
    const g = standAt(world, 2582, 20);
    expect(g.roll.every((r) => r.ground === 'gravel')).toBe(true);
    expect(g.plank).toBeGreaterThan(0.9);
    expect(standAt(circuitWorld('it-1922', null), 2582, 20).roll.every((r) => r.ground === 'grass')).toBe(true);
    // A road car rides higher: its floor clears the gravel.
    expect(standAt(world, 2582, 20, highway).plank).toBe(0);
  });
});

describe('rolling sounds: the tyres', () => {
  it('hears a wheel locking from its spin, not a hard stop at the peak', () => {
    const v = 30;
    expect(wheelLock(wheel({ locked: true, slipRatio: -1 }), v)).toBe(1);
    expect(wheelLock(wheel({ slipRatio: -0.12 }), v)).toBe(0);
    expect(wheelLock(wheel({ slipRatio: -0.6 }), v)).toBeGreaterThan(0.5);
    // Not at walking pace, not in the air.
    expect(wheelLock(wheel({ locked: true }), 1)).toBe(0);
    expect(wheelLock(wheel({ locked: true, load: 0 }), v)).toBe(0);
  });

  it('locks the wheels of an F1 stamping on the brakes at 150 km/h without ABS, not with it', () => {
    for (const abs of [false, true]) {
      const car = new CarPhysics(f1.car);
      car.reset(0, 0, 0, 150 * KMH);
      let lock = 0;
      for (let k = 0; k < 120; k++) {
        car.step(DT, { ...IDLE, brake: 1 }, { ...ASSISTS, abs });
        lock = Math.max(lock, rollingLevels({ speed: car.speed, wheels: car.wheels.map(fromPhysics), plank: 0 }).lock);
      }
      if (abs) expect(lock).toBeLessThan(0.2);
      else expect(lock).toBeGreaterThan(0.9);
    }
  });

  it('groans at the limit of grip, gives way to the squeal in a slide, and never on loose ground', () => {
    const v = 40;
    expect(wheelScrub(wheel({ usage: 0.5 }), v)).toBe(0);
    expect(wheelScrub(wheel({ usage: 0.97 }), v)).toBeGreaterThan(0.8);
    expect(wheelScrub(wheel({ usage: 1.6 }), v)).toBe(0);
    expect(wheelScrub(wheel({ usage: 0.97, ground: 'grass' }), v)).toBe(0);
    // An F1 cornering hard on the limit (assisted steering aims at the peak) groans; cruising straight it does not.
    const car = new CarPhysics(f1.car);
    car.reset(0, 0, 0, 120 * KMH);
    let scrub = 0;
    for (let k = 0; k < 480; k++) {
      car.step(DT, { ...IDLE, steer: k < 30 ? 0 : 1, throttle: car.vx < 120 * KMH ? 0.6 : 0 }, { ...ASSISTS, help: 1 });
      if (k > 240) scrub = Math.max(scrub, rollingLevels({ speed: car.speed, wheels: car.wheels.map(fromPhysics), plank: 0 }).scrub);
    }
    expect(scrub).toBeGreaterThan(0.3);
    const straight = new CarPhysics(f1.car);
    straight.reset(0, 0, 0, 120 * KMH);
    for (let k = 0; k < 120; k++) straight.step(DT, { ...IDLE, throttle: 0.3 }, ASSISTS);
    expect(rollingLevels({ speed: straight.speed, wheels: straight.wheels.map(fromPhysics), plank: 0 }).scrub).toBe(0);
  });
});

describe('gamepad rumble', () => {
  it("folds the kerb's rhythm into what a motor can pulse, keeping it faster with speed", () => {
    expect(padPulseHz(0)).toBe(0);
    for (const hz of [30, 90, 185, 280, 400]) {
      expect(padPulseHz(hz)).toBeGreaterThanOrEqual(7);
      expect(padPulseHz(hz)).toBeLessThanOrEqual(14);
    }
    expect(padPulseHz(200)).toBeGreaterThan(padPulseHz(180));
  });

  it('pulses the light motor on kerbs, shakes both in gravel, jolts the heavy one on a wall', () => {
    const onKerb = { ...SILENT, kerbLeft: 1, kerbHz: 185 };
    const r = padRumble(onKerb, 0, 0.01);
    expect(r.weak).toBeGreaterThan(r.strong);
    // Its rhythm: half a pulse later the motor is down.
    const off = padRumble(onKerb, 0, 0.01 + 0.5 / padPulseHz(185));
    expect(off.weak).toBeLessThan(r.weak * 0.5);
    const gravel = padRumble({ ...SILENT, gravel: 0.8 }, 0, 0);
    expect(gravel.strong).toBeGreaterThan(0.3);
    expect(gravel.weak).toBeGreaterThan(0.3);
    expect(padRumble(SILENT, 1, 0).strong).toBe(1);
    expect(padRumble(SILENT, 0, 0)).toEqual({ strong: 0, weak: 0 });
  });

  it('paces its commands, lets an impact fade, and stops the motors once', () => {
    const pad = new PadRumble();
    expect(pad.update(1 / 60, SILENT)).toBeNull();
    pad.hit(0.8);
    const first = pad.update(1 / 60, SILENT);
    expect(first!.strong).toBeGreaterThan(0.7);
    // The next frame is too soon for a new command.
    expect(pad.update(1 / 60, SILENT)).toBeNull();
    let sent = 0, stops = 0;
    for (let k = 0; k < 60; k++) {
      const c = pad.update(1 / 60, SILENT);
      if (!c) continue;
      sent++;
      if (c.strong === 0 && c.weak === 0) stops++;
    }
    expect(sent).toBeGreaterThan(2);
    expect(stops).toBe(1);
    expect(pad.stop()).toBe(false);
  });
});
