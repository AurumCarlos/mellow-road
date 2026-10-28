import { drift } from './drift';
import { f1 } from './f1';
import { highway } from './highway';
import type { ModeConfig, ModeId } from './types';

export const MODES: Record<ModeId, ModeConfig> = { highway, f1, drift };
export const MODE_ORDER: ModeId[] = ['highway', 'f1', 'drift'];
