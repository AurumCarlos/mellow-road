/**
 * Rules of a race, set by its host: everyone in a session drives under the
 * same ones (unlike Settings, the local preferences of one player). Solo, the
 * player is the host and picks them in the menu before driving.
 *
 * Plain data, no DOM: it travels as JSON, and the weather will join it later.
 */

export type TyreWearLevel = 'off' | 'low' | 'medium' | 'high' | 'extreme';

/** Wear levels, mildest first; `scale` multiplies the tyres' wear rate (medium gives the planned stint lengths). */
export const TYRE_WEAR_LEVELS: readonly { id: TyreWearLevel; label: string; scale: number }[] = [
  { id: 'off', label: 'Off', scale: 0 },
  { id: 'low', label: 'Low ×0.5', scale: 0.5 },
  { id: 'medium', label: 'Medium ×1', scale: 1 },
  { id: 'high', label: 'High ×2', scale: 2 },
  { id: 'extreme', label: 'Very high ×3', scale: 3 },
];

export interface RaceRules {
  tyreWear: TyreWearLevel;
}

export const DEFAULT_RACE_RULES: Readonly<RaceRules> = { tyreWear: 'medium' };

/** Multiplier of the tyres' wear rate under these rules. */
export function tyreWearScale(rules: RaceRules): number {
  return TYRE_WEAR_LEVELS.find((l) => l.id === rules.tyreWear)?.scale ?? 1;
}

/** Reads rules received as JSON (from storage or a host): unknown or missing fields fall back to the defaults. */
export function parseRaceRules(data: unknown): RaceRules {
  const rules: RaceRules = { ...DEFAULT_RACE_RULES };
  if (typeof data !== 'object' || data === null) return rules;
  const wear = (data as Partial<Record<keyof RaceRules, unknown>>).tyreWear;
  if (TYRE_WEAR_LEVELS.some((l) => l.id === wear)) rules.tyreWear = wear as TyreWearLevel;
  return rules;
}
