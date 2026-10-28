import { approach, clamp, G, wrapAngle } from '../src/core/math';
import { hashString } from '../src/core/rng';
import type { ModeConfig } from '../src/modes/types';
import { CarPhysics, type Assists, type Controls } from '../src/vehicle/carPhysics';
import { RoadPath, type RoadProjection } from '../src/world/road';

/**
 * A "keyboard player" for tests: digital keys only, with the same ramps as
 * the game's Input class, following the real procedural road of a mode.
 * It drives like an average player: it brakes for corners it can see but
 * reacts to slides late and with full key presses.
 */
export interface BotStats {
  distance: number;
  spins: number;
  offroadTime: number;
  driftTime: number;
  maxBeta: number;
  avgSpeed: number;
}

export function keyboardBot(
  mode: ModeConfig,
  seconds: number,
  opts: { assists?: Partial<Assists>; drift?: boolean; aggression?: number; seed?: string; driftEntry?: number } = {},
): BotStats {
  const road = new RoadPath(hashString((opts.seed ?? 'douce') + ':' + mode.id), mode.road);
  road.ensure(30000);
  const car = new CarPhysics(mode.car);
  const start = road.toWorld(220, mode.startLane);
  car.reset(start.x, start.z, start.h, mode.startSpeedKmh / 3.6);
  car.gearbox.gear = 2;
  const assists: Assists = { abs: true, autoGear: true, help: 0, ...opts.assists };
  const proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  const ctl: Controls = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  const dt = 1 / 240;
  let hint = 110;
  const stats: BotStats = { distance: 0, spins: 0, offroadTime: 0, driftTime: 0, maxBeta: 0, avgSpeed: 0 };
  let spinning = false;
  let s0 = 0;
  let steer = 0;
  const aggr = opts.aggression ?? 1;
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    road.project(car.x, car.z, hint, proj);
    hint = proj.i;
    if (i === 0) s0 = proj.s;
    const v = car.speed;
    const beta = car.slipAngle;

    // Target speed from the tightest curvature in the next stretch of road.
    let kMax = 0;
    for (let d = 10; d < 40 + v * 3; d += 8) kMax = Math.max(kMax, Math.abs(road.curvature(proj.s + d)));
    const mu = mode.car.rear.mu;
    const vt = Math.min(90, Math.sqrt((mu * G * 0.85 * aggr) / Math.max(kMax, 1e-4)));

    // Lookahead heading error (pure pursuit on the lane) -> digital keys.
    const look = road.toWorld(proj.s + 6 + v * 0.5, mode.startLane);
    const err = wrapAngle(Math.atan2(look.x - car.x, look.z - car.z) - car.heading);
    let key = 0;
    if (opts.drift && Math.abs(beta) > 0.15 && v > 5) {
      // In a slide: counter-steer key when the angle grows too much, else steer into the turn.
      key = Math.abs(beta) > 0.6 ? -Math.sign(beta) : err > 0.05 ? -1 : err < -0.05 ? 1 : 0;
    } else key = err > 0.03 ? -1 : err < -0.03 ? 1 : 0;
    const returning = key === 0 || Math.sign(key) !== Math.sign(steer);
    steer = approach(steer, key, (returning ? 5 : 3.2 / (1 + v / 30)) * dt);

    let thr = 0;
    let brk = 0;
    let hand = 0;
    if (opts.drift) {
      // Drift player: enter fast, flick the handbrake on corner entry, keep the throttle pinned.
      thr = v < vt * (opts.driftEntry ?? 1.25) + 4 ? 1 : 0;
      // Like a player running wide: lift off when the car nears the road edge.
      if (Math.abs(proj.u - mode.startLane) > mode.road.width / 2) thr = 0;
      if (kMax > 0.012 && Math.abs(beta) < 0.1 && v > 10 && Math.abs(err) > 0.06) hand = 1;
    } else {
      if (v < vt - 1) thr = 1;
      if (v > vt + 2) brk = 1;
    }
    ctl.throttle = approach(ctl.throttle, thr, (thr > ctl.throttle ? 4 : 8) * dt);
    ctl.brake = approach(ctl.brake, brk, (brk > ctl.brake ? 5 : 9) * dt);
    ctl.handbrake = hand;
    ctl.steer = clamp(steer, -1, 1);
    car.step(dt, ctl, assists);

    const ab = Math.abs(car.slipAngle);
    stats.maxBeta = Math.max(stats.maxBeta, ab);
    if (ab > 1.2 && !spinning) {
      stats.spins++;
      spinning = true;
      // Put the car back on the road like the R key, and carry on.
      const p = road.toWorld(proj.s + 10, mode.startLane);
      car.reset(p.x, p.z, p.h, 12);
    } else if (ab < 0.3) spinning = false;
    if (Math.abs(proj.u) > road.halfWidth + 1) stats.offroadTime += dt;
    if (ab > 0.17 && ab < 0.9 && v > 8) stats.driftTime += dt;
    if (Math.abs(proj.u) > road.halfWidth + 25) {
      const p = road.toWorld(proj.s + 10, mode.startLane);
      car.reset(p.x, p.z, p.h, 12);
    }
  }
  road.project(car.x, car.z, hint, proj);
  stats.distance = proj.s - s0;
  stats.avgSpeed = (stats.distance / seconds) * 3.6;
  return stats;
}
