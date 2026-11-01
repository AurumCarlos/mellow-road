import type { ModeId } from '../modes/types';
import type { CompoundId } from '../vehicle/tyreWear';
import { parseRaceRules, type RaceRules } from './raceRules';
import type { CamView } from '../vehicle/chaseCamera';
import type { Weather } from '../world/sky';

export type Quality = 'low' | 'medium' | 'high';

export interface Settings {
  seed: string;
  timeMode: 'cycle' | 'fixed';
  /** Hour of day 0..24 (start hour when cycling). */
  hour: number;
  /** 0..1 extra fog. */
  fog: number;
  weather: Weather;
  /** Traffic density multiplier 0..2. */
  traffic: number;
  /** Driving aid strength 0..1 (assisted steering, stability, drift throttle). */
  assist: number;
  abs: boolean;
  autoGear: boolean;
  /** Master volume 0..1. */
  volume: number;
  music: boolean;
  /** The gamepad vibrates on kerbs, loose ground, locked wheels and impacts. */
  padRumble: boolean;
  quality: Quality;
  view: CamView;
  /** Near-miss and distance counters. */
  showStats: boolean;
  showDriftScore: boolean;
  /** Small map of the road just ahead, top right. */
  showMinimap: boolean;
  /** Tyre temperatures, wear and compound, bottom right (F1 on a circuit). */
  showTyres: boolean;
  /** Compound the player starts on, when the car offers it. */
  compound: CompoundId;
  /** Translucent car replaying the best lap on circuits. */
  showGhost: boolean;
  /** Ideal line drawn on circuits: off, through corners and braking zones only, or all round. */
  racingLine: 'off' | 'corners' | 'full';
  lastMode: ModeId;
  /** Circuit id, or '' for the endless procedural road. */
  track: string;
}

export const DEFAULT_SETTINGS: Settings = {
  seed: 'mellow',
  timeMode: 'cycle',
  hour: 17.2,
  fog: 0.15,
  weather: 'clear',
  traffic: 1,
  assist: 0.7,
  abs: true,
  autoGear: true,
  volume: 0.7,
  music: true,
  padRumble: true,
  quality: 'medium',
  view: 'chase',
  showStats: false,
  showDriftScore: false,
  showMinimap: true,
  showTyres: true,
  compound: 'medium',
  showGhost: true,
  racingLine: 'off',
  lastMode: 'highway',
  track: '',
};

const KEY = 'route-douce-settings-v1';

/** Reads settings, falling back to defaults when storage is unavailable or corrupt. */
export function loadSettings(): Settings {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const out = { ...DEFAULT_SETTINGS };
    for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      if (parsed[k] !== undefined && typeof parsed[k] === typeof DEFAULT_SETTINGS[k]) (out as Record<string, unknown>)[k] = parsed[k];
    }
    return out;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Returns false when the settings could not be persisted. */
export function saveSettings(s: Settings): boolean {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export const QUALITY_PRESETS: Record<Quality, { viewDist: number; tileRes: number; treeScale: number; shadows: boolean; shadowSize: number; pixelRatio: number }> = {
  low: { viewDist: 480, tileRes: 24, treeScale: 0.5, shadows: false, shadowSize: 0, pixelRatio: 0.85 },
  medium: { viewDist: 700, tileRes: 36, treeScale: 0.8, shadows: true, shadowSize: 1024, pixelRatio: 1.25 },
  high: { viewDist: 950, tileRes: 48, treeScale: 1, shadows: true, shadowSize: 2048, pixelRatio: 2 },
};

const RULES_KEY = 'route-douce-rules-v1';

/** The rules this player last hosted with (solo, the player is the host). */
export function loadRaceRules(): RaceRules {
  try {
    return parseRaceRules(JSON.parse(window.localStorage.getItem(RULES_KEY) ?? 'null'));
  } catch {
    return parseRaceRules(null);
  }
}

export function saveRaceRules(rules: RaceRules): void {
  try {
    window.localStorage.setItem(RULES_KEY, JSON.stringify(rules));
  } catch {
    // Storage unavailable: the rules just last for this session.
  }
}

const LAPS_KEY = 'route-douce-laps-v1';

/** Best lap (s) for a circuit and car, or null. */
export function loadBestLap(track: string, mode: ModeId): number | null {
  try {
    const all = JSON.parse(window.localStorage.getItem(LAPS_KEY) ?? '{}') as Record<string, number>;
    const t = all[`${track}:${mode}`];
    return typeof t === 'number' && t > 0 ? t : null;
  } catch {
    return null;
  }
}

export function saveBestLap(track: string, mode: ModeId, t: number): void {
  try {
    const all = JSON.parse(window.localStorage.getItem(LAPS_KEY) ?? '{}') as Record<string, number>;
    all[`${track}:${mode}`] = t;
    window.localStorage.setItem(LAPS_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the record just lasts for this session.
  }
}

const SECTORS_KEY = 'route-douce-sectors-v1';

/** Best time of each sector (s) for a circuit and car, or null. */
export function loadSectorBests(track: string, mode: ModeId): (number | null)[] | null {
  try {
    const all = JSON.parse(window.localStorage.getItem(SECTORS_KEY) ?? '{}') as Record<string, unknown>;
    const t = all[`${track}:${mode}`];
    return Array.isArray(t) ? t.map((v) => (typeof v === 'number' && v > 0 ? v : null)) : null;
  } catch {
    return null;
  }
}

export function saveSectorBests(track: string, mode: ModeId, times: readonly (number | null)[]): void {
  try {
    const all = JSON.parse(window.localStorage.getItem(SECTORS_KEY) ?? '{}') as Record<string, unknown>;
    all[`${track}:${mode}`] = times;
    window.localStorage.setItem(SECTORS_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the records just last for this session.
  }
}

/** One entry per circuit and car: a ghost weighs a few tens of kB. */
const ghostKey = (track: string, mode: ModeId) => `route-douce-ghost-v1:${track}:${mode}`;

/** Stored ghost of the best lap (see world/ghost.ts for its format), or null. */
export function loadGhost(track: string, mode: ModeId): string | null {
  try {
    return window.localStorage.getItem(ghostKey(track, mode));
  } catch {
    return null;
  }
}

export function saveGhost(track: string, mode: ModeId, data: string): void {
  try {
    window.localStorage.setItem(ghostKey(track, mode), data);
  } catch {
    // Storage unavailable or full: the ghost just lasts for this session.
  }
}
