import { describe, expect, it } from 'vitest';
import { CarPhysics, type Assists, type Controls } from '../src/vehicle/carPhysics';
import { combinedSlip, pacejka, peakSlipAngle } from '../src/vehicle/tyre';
import { Gearbox, torqueAt } from '../src/vehicle/gearbox';
import { highway } from '../src/modes/highway';
import { f1 } from '../src/modes/f1';
import { drift } from '../src/modes/drift';
import { approach, clamp } from '../src/core/math';

const DT = 1 / 240;
const deg = (r: number) => (r * 180) / Math.PI;

function run(car: CarPhysics, seconds: number, ctl: (t: number) => Partial<Controls>, assists: Partial<Assists> = {}, each?: (t: number) => void) {
  const a: Assists = { abs: true, autoGear: true, help: 0, ...assists };
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    const t = i * DT;
    car.step(DT, { steer: 0, throttle: 0, brake: 0, handbrake: 0, ...ctl(t) }, a);
    each?.(t);
  }
}

/** Throttle that holds a target speed. */
const cruise = (car: CarPhysics, v: number) => clamp((v - car.vx) * 0.5 + 0.25, 0, 1);

describe('tyre model', () => {
  const t = highway.car.rear;

  it('pacejka is odd, peaks near 1 and falls off', () => {
    expect(pacejka(0.1, 10, 1.9, 0)).toBeCloseTo(-pacejka(-0.1, 10, 1.9, 0));
    let peak = 0;
    for (let a = 0; a < 0.5; a += 0.001) peak = Math.max(peak, pacejka(a, 10, 1.9, 0));
    expect(peak).toBeGreaterThan(0.99);
    expect(pacejka(0.6, 10, 1.9, 0)).toBeLessThan(0.8);
  });

  it('pure cornering is exactly the lateral curve', () => {
    for (const a of [0.02, 0.08, 0.2, 0.5]) {
      const f = combinedSlip(0, a, 4000, t);
      expect(f.fx).toBeCloseTo(0);
      expect(f.fy).toBeCloseTo(-4000 * Math.max(pacejka(a, t.B, t.C, t.E), a > peakSlipAngle(t) ? t.slideFloor : 0), 3);
    }
  });

  it('longitudinal force peaks at the peak slip ratio', () => {
    let best = 0;
    let at = 0;
    for (let k = 0; k < 0.5; k += 0.002) {
      const f = combinedSlip(k, 0, 4000, t).fx;
      if (f > best) {
        best = f;
        at = k;
      }
    }
    expect(best).toBeGreaterThan(3950);
    expect(at).toBeCloseTo(t.kappaPeak, 2);
  });

  it('never exceeds the friction circle and wheelspin kills lateral grip', () => {
    for (const k of [-1, -0.2, 0, 0.05, 0.3, 2]) {
      for (const a of [-0.4, -0.05, 0, 0.1, 0.3]) {
        const f = combinedSlip(k, a, 4000, t);
        expect(Math.hypot(f.fx, f.fy)).toBeLessThanOrEqual(4000 + 1e-6);
      }
    }
    const grip = Math.abs(combinedSlip(0, 0.08, 4000, t).fy);
    const spinning = Math.abs(combinedSlip(0.8, 0.08, 4000, t).fy);
    expect(spinning).toBeLessThan(grip * 0.3);
  });

  it('a locked wheel slides at its sliding friction', () => {
    const f = combinedSlip(-1, 0, 4000, t);
    expect(f.fx).toBeLessThan(0);
    expect(Math.abs(f.fx)).toBeCloseTo(4000 * t.slideFloor, -1);
  });
});

describe('gearbox', () => {
  it('interpolates torque', () => {
    expect(torqueAt([[1000, 100], [2000, 200]], 1500)).toBe(150);
  });
  it('upshifts when revving high', () => {
    const gb = new Gearbox(highway.car);
    gb.update(0.01, 30, 1, 0, true);
    expect(gb.gear).toBe(2);
  });

  it('the F1 automatic upshifts before the rev limiter, even on short gears', () => {
    // Full throttle from 60 km/h up to sixth: the anti-hunting delay must not
    // hold the car on the limiter in the short low gears.
    const car = new CarPhysics(f1.car);
    car.reset(0, 0, 0, 60 / 3.6);
    car.gearbox.gear = 1;
    const limit = f1.car.engine.redlineRpm * 0.99;
    let onLimiter = 0;
    let t6 = -1;
    run(car, 15, () => ({ throttle: 1 }), {}, (t) => {
      const gb = car.gearbox;
      if (t6 >= 0) return;
      if (gb.gear >= 6) t6 = t;
      const driven = ((car.wheels[2].omega + car.wheels[3].omega) / 2) * f1.car.wheelRadius;
      if (gb.gear < gb.count && gb.wheelRpm(driven) >= limit) onLimiter += DT;
    });
    console.log('F1 60 km/h to 6th gear:', t6.toFixed(2), 's, time on the limiter', onLimiter.toFixed(2), 's');
    expect(t6).toBeGreaterThan(0);
    expect(onLimiter).toBeLessThan(0.05);
  });

  it('the F1 automatic chains its downshifts under full braking', () => {
    // Full braking from 300 to 90 km/h: each downshift comes as soon as the
    // revs drop below downshiftRpm, so the engine stays high in its range
    // instead of sagging towards idle while the anti-hunting delay runs.
    const p = f1.car;
    const car = new CarPhysics(p);
    car.reset(0, 0, 0, 300 / 3.6);
    car.gearbox.gear = 8;
    car.rpm = car.gearbox.wheelRpm(car.vx);
    const shifts: string[] = [];
    let prev = car.gearbox.gear;
    let lowest = Infinity;
    let late = 0;
    let t90 = -1;
    run(car, 4, () => ({ brake: t90 < 0 ? 1 : 0 }), {}, (t) => {
      if (t90 >= 0) return;
      const gb = car.gearbox;
      if (gb.gear !== prev) shifts.push(`${gb.gear}@${t.toFixed(2)}s`);
      prev = gb.gear;
      if (car.vx * 3.6 <= 90) t90 = t;
      const driven = ((car.wheels[2].omega + car.wheels[3].omega) / 2) * p.wheelRadius;
      const rpm = gb.wheelRpm(driven);
      // Last useful gear: no lower gear left that stays under the redline.
      const canDown = gb.gear > 1 && gb.rpmInGear(driven, gb.gear - 1) < p.engine.redlineRpm;
      if (canDown && !gb.shifting) {
        lowest = Math.min(lowest, car.rpm);
        if (rpm < p.downshiftRpm) late += DT;
      }
    });
    console.log('F1 braking 300 to 90 km/h:', t90.toFixed(2), 's, gears', shifts.join(' '), '| lowest rpm', lowest.toFixed(0), '| late', late.toFixed(3), 's');
    expect(t90).toBeGreaterThan(0);
    expect(shifts.length).toBeGreaterThanOrEqual(5);
    expect(lowest).toBeGreaterThan(7500);
    // Each downshift is taken within a couple of physics steps of becoming due.
    expect(late).toBeLessThan(0.05);
  });

  it('the drift car does not hunt between gears on a wheelspinning launch', () => {
    const car = new CarPhysics(drift.car);
    car.reset(0, 0, 0, 0);
    const shifts: { t: number; up: boolean }[] = [];
    let prev = car.gearbox.gear;
    run(car, 6, () => ({ throttle: 1 }), {}, (t) => {
      const g = car.gearbox.gear;
      if (g !== prev) shifts.push({ t, up: g > prev });
      prev = g;
    });
    // A round trip is a shift that undoes the previous one.
    const reversals = shifts.filter((s, i) => i > 0 && s.up !== shifts[i - 1].up).map((s) => s.t);
    console.log('drift launch shifts:', shifts.map((s) => `${s.up ? '+' : '-'}${s.t.toFixed(2)}`).join(' '));
    for (let i = 1; i < reversals.length; i++) expect(reversals[i] - reversals[i - 1]).toBeGreaterThan(1);
  });
});

describe('highway car', () => {
  it('reaches 180 km/h', () => {
    const car = new CarPhysics(highway.car);
    let t180 = -1;
    run(car, 40, () => ({ throttle: 1 }), {}, (t) => {
      if (t180 < 0 && car.vx > 50) t180 = t;
    });
    expect(t180).toBeGreaterThan(0);
    console.log('highway 0-180', t180.toFixed(1), 's, top', (car.vx * 3.6).toFixed(0));
  });

  /** Sharp left-right lane change with keyboard-like ramping. */
  function laneChange(speedKmh: number): number {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, speedKmh / 3.6);
    car.gearbox.gear = 5;
    let s = 0;
    let maxBeta = 0;
    run(
      car,
      4,
      (t) => {
        const target = t < 0.45 ? 1 : t < 0.9 ? -1 : 0;
        s = approach(s, target, 6 * DT);
        return { steer: s, throttle: 0.2 };
      },
      {},
      () => {
        maxBeta = Math.max(maxBeta, Math.abs(car.slipAngle));
      },
    );
    return deg(maxBeta);
  }

  it('a violent lane change at 180 km/h makes the rear step out, not at 90', () => {
    const fast = laneChange(180);
    const slow = laneChange(90);
    console.log('lane change max slip: 180 km/h', fast.toFixed(1), '° | 90 km/h', slow.toFixed(1), '°');
    expect(fast).toBeGreaterThan(20);
    expect(slow).toBeLessThan(7);
  });

  it('a slide at 165 km/h can be caught by quick counter-steer', () => {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 165 / 3.6);
    car.gearbox.gear = 5;
    let s = 0;
    let maxBeta = 0;
    const yaw: number[] = [];
    run(
      car,
      5,
      (t) => {
        // Violent flick, then a driver who damps the yaw with 0.2 s of reaction time.
        const target = t < 0.45 ? 1 : t < 0.9 ? -1 : clamp(1.5 * (yaw[yaw.length - 48] ?? 0), -1, 1);
        s = approach(s, target, 6 * DT);
        return { steer: s, throttle: 0.15 };
      },
      {},
      () => {
        yaw.push(car.r);
        maxBeta = Math.max(maxBeta, Math.abs(car.slipAngle));
      },
    );
    console.log('caught slide at 165 km/h: max', deg(maxBeta).toFixed(1), '°, final', deg(Math.abs(car.slipAngle)).toFixed(1), '°');
    expect(deg(Math.abs(car.slipAngle))).toBeLessThan(3);
    expect(deg(maxBeta)).toBeLessThan(60);
  });

  it('a calm lane change at 180 km/h stays stable', () => {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 50);
    car.gearbox.gear = 5;
    let s = 0;
    let maxBeta = 0;
    run(
      car,
      5,
      (t) => {
        s = approach(s, t < 0.8 ? 0.15 : t < 1.6 ? -0.15 : 0, 1.5 * DT);
        return { steer: s, throttle: 0.3 };
      },
      {},
      () => {
        maxBeta = Math.max(maxBeta, Math.abs(car.slipAngle));
      },
    );
    console.log('calm lane change 180: max slip', deg(maxBeta).toFixed(2), '°, lateral move', car.x.toFixed(1), 'm');
    expect(deg(maxBeta)).toBeLessThan(2.5);
  });

  it('understeers in a steady corner', () => {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 25);
    let s = 0;
    run(car, 8, (t) => {
      s = Math.min(1, t * 0.15);
      return { steer: s, throttle: cruise(car, 25) };
    });
    // Front slip angle larger than rear slip angle -> understeer.
    const front = Math.abs(car.wheels[0].slipAngle + car.wheels[1].slipAngle) / 2;
    const rear = Math.abs(car.wheels[2].slipAngle + car.wheels[3].slipAngle) / 2;
    console.log('steady corner: front', deg(front).toFixed(1), 'rear', deg(rear).toFixed(1), 'ay', (car.ayF / 9.81).toFixed(2), 'g');
    expect(front).toBeGreaterThan(rear);
  });

  it('brakes from 100 km/h in a sane distance', () => {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 100 / 3.6);
    let dist = -1;
    run(car, 6, () => ({ brake: 1 }), {}, () => {
      if (dist < 0 && car.speed < 0.3) dist = car.z;
    });
    console.log('braking 100-0 distance', dist.toFixed(1), 'm');
    expect(dist).toBeGreaterThan(30);
    expect(dist).toBeLessThan(50);
  });
});

describe('F1 car', () => {
  function maxLateral(speedKmh: number): number {
    const car = new CarPhysics(f1.car);
    const v = speedKmh / 3.6;
    car.reset(0, 0, 0, v);
    car.gearbox.gear = 8;
    let best = 0;
    let s = 0;
    run(
      car,
      8,
      (t) => {
        s = Math.min(1, t * 0.12);
        return { steer: s, throttle: cruise(car, v) };
      },
      {},
      () => {
        if (Math.abs(car.slipAngle) < 0.08 && car.vx > v * 0.9) best = Math.max(best, Math.abs(car.ayF));
      },
    );
    return best / 9.81;
  }

  it('reaches ~330 km/h', () => {
    const car = new CarPhysics(f1.car);
    run(car, 60, () => ({ throttle: 1 }));
    console.log('F1 top speed', (car.vx * 3.6).toFixed(0));
    expect(car.vx * 3.6).toBeGreaterThan(310);
    expect(car.vx * 3.6).toBeLessThan(350);
  });

  it('pulls far more lateral g at high speed thanks to downforce', () => {
    const slow = maxLateral(100);
    const fast = maxLateral(250);
    console.log('F1 max lateral: 100 km/h', slow.toFixed(2), 'g | 250 km/h', fast.toFixed(2), 'g');
    expect(fast).toBeGreaterThan(3);
    expect(fast).toBeGreaterThan(slow * 1.4);
  });
});

describe('drift car', () => {
  it('holds a long controlled slide with throttle and counter-steer', () => {
    const car = new CarPhysics(drift.car);
    car.reset(0, 0, 0, 60 / 3.6);
    car.gearbox.gear = 2;
    let sliding = 0;
    let spun = false;
    let minSpeed = Infinity;
    let minBeta = Infinity;
    let prevB = 0;
    const target = -0.45;
    run(
      car,
      10,
      (t) => {
        const b = car.slipAngle;
        const db = (b - prevB) / DT;
        prevB = b;
        // Initiate with a flick of handbrake, then a driver-like loop:
        // steering holds the angle, throttle trades rear grip and speed.
        if (t < 0.5) return { steer: -1, handbrake: t < 0.25 ? 1 : 0, throttle: 0.7 };
        return {
          steer: clamp(-1.5 * (b - target) - 0.3 * db, -1, 1),
          throttle: clamp(0.55 + 0.08 * (14 - car.speed) + 2 * (b - target), 0, 1),
        };
      },
      // Raw physics, no aid: an expert with analog controls can hold the slide.
      { help: 0 },
      (t) => {
        const b = Math.abs(car.slipAngle);
        if (t > 1.5 && b > 0.26) sliding += DT;
        if (b > 1.4) spun = true;
        if (t > 2) minSpeed = Math.min(minSpeed, car.speed);
        if (t > 2) minBeta = Math.min(minBeta, b);
      },
    );
    console.log('drift: time sliding >15°', sliding.toFixed(1), 's, min angle', deg(minBeta).toFixed(0), '°, min speed', (minSpeed * 3.6).toFixed(0), 'km/h');
    expect(spun).toBe(false);
    expect(sliding).toBeGreaterThan(8);
    expect(deg(minBeta)).toBeGreaterThan(15);
    expect(minSpeed * 3.6).toBeGreaterThan(30);
    expect(minSpeed * 3.6).toBeGreaterThan(30);
  });
});

describe('rear-heavy drift car', () => {
  it('swings its tail out when lifting off mid-corner (pendulum effect)', () => {
    // Same steady corner on throttle, then lift: the 60 % rear mass keeps going.
    const liftOff = (cgToFront: number) => {
      const car = new CarPhysics({ ...drift.car, cgToFront });
      car.reset(0, 0, 0, 60 / 3.6);
      car.gearbox.gear = 2;
      let max = 0;
      run(car, 4, (t) => ({ steer: -0.35, throttle: t < 2.5 ? 0.35 : 0 }), {}, (t) => {
        if (t > 2.5) max = Math.max(max, Math.abs(car.slipAngle));
      });
      return deg(max);
    };
    const rearHeavy = liftOff(drift.car.cgToFront);
    const balanced = liftOff(drift.car.wheelbase * 0.48);
    console.log('lift-off oversteer: rear-heavy', rearHeavy.toFixed(0), '° vs 52/48 balance', balanced.toFixed(0), '°');
    expect(drift.car.cgToFront / drift.car.wheelbase).toBeCloseTo(0.6, 2);
    expect(rearHeavy).toBeGreaterThan(balanced * 2);
  });
});

describe('wheel spin, traction control and differential', () => {
  it('the drift car spins its rear wheels on a full-throttle launch, and the revs flare', () => {
    const car = new CarPhysics(drift.car);
    car.reset(0, 0, 0, 20 / 3.6);
    car.gearbox.gear = 1;
    let maxKappa = 0;
    let maxRpm = 0;
    run(car, 1.2, () => ({ throttle: 1 }), {}, () => {
      maxKappa = Math.max(maxKappa, car.wheels[2].slipRatio, car.wheels[3].slipRatio);
      maxRpm = Math.max(maxRpm, car.rpm - car.gearbox.rpmInGear(car.vx, car.gearbox.gear));
    });
    console.log('drift launch: max rear slip ratio', maxKappa.toFixed(2), ', rpm above road speed', maxRpm.toFixed(0));
    expect(maxKappa).toBeGreaterThan(0.3);
    expect(maxRpm).toBeGreaterThan(800);
  });

  it('traction control keeps the F1 rear tyres near their peak slip', () => {
    const slipWith = (tc: boolean) => {
      const car = new CarPhysics({ ...f1.car, tractionControl: tc });
      car.reset(0, 0, 0, 30 / 3.6);
      car.gearbox.gear = 1;
      let sum = 0;
      let n = 0;
      run(car, 1.5, () => ({ throttle: 1 }), {}, (t) => {
        if (t > 0.3) {
          sum += Math.max(car.wheels[2].slipRatio, car.wheels[3].slipRatio);
          n++;
        }
      });
      return { slip: sum / n, v: car.vx };
    };
    const on = slipWith(true);
    const off = slipWith(false);
    console.log('F1 launch slip ratio: TC on', on.slip.toFixed(2), 'off', off.slip.toFixed(2), '| speed after 1.5 s on', (on.v * 3.6).toFixed(0), 'off', (off.v * 3.6).toFixed(0));
    expect(on.slip).toBeLessThan(0.2);
    expect(off.slip).toBeGreaterThan(on.slip * 2);
    expect(on.v).toBeGreaterThan(off.v);
  });

  it('an open differential lets the unloaded inner wheel spin, a limited slip does not', () => {
    // Inner minus outer rear wheel speed while powering out of a tight corner.
    const spinGap = (type: 'open' | 'lsd') => {
      const car = new CarPhysics({ ...drift.car, diff: { ...drift.car.diff, type } });
      car.reset(0, 0, 0, 25 / 3.6);
      car.gearbox.gear = 1;
      let gap = 0;
      let n = 0;
      run(car, 1.4, (t) => ({ steer: -0.5, throttle: t > 1 ? 0.8 : 0.15 }), {}, (t) => {
        if (t > 1.05) {
          gap += car.wheels[2].omega - car.wheels[3].omega;
          n++;
        }
      });
      return gap / n;
    };
    const open = spinGap('open');
    const lsd = spinGap('lsd');
    console.log('inner minus outer rear wheel speed (rad/s): open', open.toFixed(1), 'lsd', lsd.toFixed(1));
    expect(open).toBeGreaterThan(3);
    expect(Math.abs(lsd)).toBeLessThan(open / 3);
  });
});

describe('brakes and ABS', () => {
  function brakeTest(abs: boolean) {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 100 / 3.6);
    let locked = 0;
    let dist = -1;
    let heading = 0;
    run(car, 6, (t) => ({ brake: 1, steer: t > 0.5 ? 0.6 : 0 }), { abs }, () => {
      if (dist < 0 && car.wheels[0].locked) locked += DT;
      // Holding the brake at a standstill selects reverse: stop measuring there.
      if (dist < 0 && car.speed < 0.3) dist = Math.hypot(car.x, car.z);
      // Steering response while still fast (a stopped car can always turn its wheels).
      if (dist < 0 && car.speed > 8) heading = deg(Math.abs(car.heading));
    });
    return { locked, dist, heading };
  }

  it('without ABS the fronts lock and the car will not turn; with ABS it steers', () => {
    const off = brakeTest(false);
    const on = brakeTest(true);
    console.log('panic stop 100 km/h + steer: no ABS locked', off.locked.toFixed(1), 's, turned', off.heading.toFixed(0), '°, dist', off.dist.toFixed(1), '| ABS locked', on.locked.toFixed(1), 's, turned', on.heading.toFixed(0), '°, dist', on.dist.toFixed(1));
    expect(off.locked).toBeGreaterThan(1);
    expect(on.locked).toBeLessThan(0.3);
    expect(on.heading).toBeGreaterThan(off.heading + 5);
    expect(on.dist).toBeLessThan(50);
  });
});

describe('suspension and load transfer', () => {
  it('rolls by about rollPerG in a steady corner', () => {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 20);
    run(car, 6, () => ({ steer: 0.5, throttle: cruise(car, 20) }));
    const expected = (Math.abs(car.ayF) / 9.81) * highway.car.rollPerG;
    console.log('roll', deg(car.roll).toFixed(2), '° expected', expected.toFixed(2), '° at', (car.ayF / 9.81).toFixed(2), 'g');
    expect(Math.abs(deg(car.roll))).toBeGreaterThan(expected * 0.75);
    expect(Math.abs(deg(car.roll))).toBeLessThan(expected * 1.25);
  });

  it('load moves to the front progressively when braking, not instantly', () => {
    const car = new CarPhysics(highway.car);
    car.reset(0, 0, 0, 30);
    const f0 = (highway.car.mass * 9.81 * (1 - highway.car.cgToFront / highway.car.wheelbase)) / 2;
    const front: number[] = [];
    run(car, 1, () => ({ brake: 1 }), {}, () => front.push(car.wheels[0].fz));
    const final = front[front.length - 1] - f0;
    const early = front[Math.round(0.04 / DT)] - f0;
    console.log('front wheel load gain: after 40 ms', early.toFixed(0), 'N, after 1 s', final.toFixed(0), 'N');
    expect(final).toBeGreaterThan(400);
    expect(early).toBeLessThan(final * 0.6);
  });

  it('a dip presses the car down and a crest lightens it', () => {
    const totalLoad = (curv: number) => {
      const car = new CarPhysics(highway.car);
      car.reset(0, 0, 0, 30);
      car.vertCurv = curv;
      run(car, 2, () => ({ throttle: cruise(car, 30) }));
      return car.wheels.reduce((sum, w) => sum + w.fz, 0) / (highway.car.mass * 9.81);
    };
    const dip = totalLoad(1 / 200);
    const flat = totalLoad(0);
    const crest = totalLoad(-1 / 200);
    console.log('load in g at 108 km/h: dip', dip.toFixed(2), 'flat', flat.toFixed(2), 'crest', crest.toFixed(2));
    expect(flat).toBeCloseTo(1, 1);
    expect(dip).toBeGreaterThan(1.35);
    expect(crest).toBeLessThan(0.65);
  });
});
