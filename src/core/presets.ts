import { createDefaultModule } from './moduleCatalog';
import { CableConnection, ModuleInstance, PatchData } from './types';

function makeFullRack(
  overrides: Partial<Record<string, Record<string, number>>>,
  seqNotes: number[],
  seqGates: number[]
): ModuleInstance[] {
  const layout: { id: string; type: ModuleInstance['type']; row: 0 | 1; col: number }[] = [
    // Row 0 (20U): SEQ-8 (6u) + VCO-1 (5u) + LFO-1 (4u) + OUT-1 (5u)
    { id: 'seq-1', type: 'seq', row: 0, col: 0 },
    { id: 'vco-1', type: 'vco', row: 0, col: 6 },
    { id: 'lfo-1', type: 'lfo', row: 0, col: 11 },
    { id: 'out-1', type: 'out', row: 0, col: 15 },
    // Row 1 (20U): ENV-1 (4u) + VCF-1 (4u) + DRM-1 (3u) + DLY-1 (3u) + REV-1 (3u) + MIX-4 (3u)
    { id: 'env-1', type: 'env', row: 1, col: 0 },
    { id: 'vcf-1', type: 'vcf', row: 1, col: 4 },
    { id: 'drm-1', type: 'drm', row: 1, col: 8 },
    { id: 'dly-1', type: 'dly', row: 1, col: 11 },
    { id: 'rev-1', type: 'rev', row: 1, col: 14 },
    { id: 'mix-1', type: 'mix', row: 1, col: 17 },
  ];

  return layout.map((item) => {
    const mod = createDefaultModule(item.type, item.id, item.row, item.col);
    const patch = overrides[item.id];
    if (patch) {
      Object.assign(mod.params, patch);
    }
    if (item.type === 'seq') {
      mod.seqNotes = [...seqNotes];
      mod.seqGates = [...seqGates];
    }
    return mod;
  });
}

const STANDARD_CABLES: CableConnection[] = [
  { id: 'c1', fromModuleId: 'seq-1', fromJackId: 'pitch', toModuleId: 'vco-1', toJackId: 'voct', color: '#e3523b' },
  { id: 'c2', fromModuleId: 'seq-1', fromJackId: 'gate', toModuleId: 'env-1', toJackId: 'gate', color: '#e6a632' },
  { id: 'c3', fromModuleId: 'vco-1', fromJackId: 'out', toModuleId: 'vcf-1', toJackId: 'in', color: '#2eb69c' },
  { id: 'c4', fromModuleId: 'env-1', fromJackId: 'out', toModuleId: 'vcf-1', toJackId: 'cv', color: '#d97254' },
  { id: 'c5', fromModuleId: 'lfo-1', fromJackId: 'out', toModuleId: 'vcf-1', toJackId: 'cv', color: '#94b840' },
  { id: 'c6', fromModuleId: 'vcf-1', fromJackId: 'out', toModuleId: 'mix-1', toJackId: 'ch1', color: '#3e83d8' },
  { id: 'c7', fromModuleId: 'vcf-1', fromJackId: 'out', toModuleId: 'dly-1', toJackId: 'in', color: '#8c6ee0' },
  { id: 'c8', fromModuleId: 'dly-1', fromJackId: 'out', toModuleId: 'mix-1', toJackId: 'ch2', color: '#4da3ff' },
  { id: 'c9', fromModuleId: 'dly-1', fromJackId: 'out', toModuleId: 'rev-1', toJackId: 'in', color: '#e89c4a' },
  { id: 'c10', fromModuleId: 'rev-1', fromJackId: 'out', toModuleId: 'mix-1', toJackId: 'ch3', color: '#54c98e' },
  { id: 'c11', fromModuleId: 'mix-1', fromJackId: 'out', toModuleId: 'out-1', toJackId: 'inL', color: '#d7d0c0' },
  { id: 'c12', fromModuleId: 'seq-1', fromJackId: 'clk', toModuleId: 'drm-1', toJackId: 'clk', color: '#f59e0b' },
  { id: 'c13', fromModuleId: 'drm-1', fromJackId: 'out', toModuleId: 'mix-1', toJackId: 'ch4', color: '#f05a46' },
];

export const BUILTIN_PRESETS: PatchData[] = [
  {
    version: 1,
    name: 'Pulse Meridian',
    modules: makeFullRack(
      {
        'seq-1': { bpm: 120, gateLen: 0.56, scale: 0, running: 1 },
        'vco-1': { coarse: 0, fine: 0, sub: 0.64, fmAmt: 0.14, wave: 0 },
        'lfo-1': { rate: 1.45, depth: 0.88, wave: 0 },
        'env-1': { attack: 0.008, decay: 0.21, sustain: 0.24, release: 0.16 },
        'vcf-1': { cutoff: 860, reso: 0.62, cvAmt: 0.72, drive: 0.36, mode: 0 },
        'drm-1': { punch: 0.82, snare: 0.78, hats: 0.80, pattern: 0 },
        'dly-1': { time: 375, feedback: 0.58, tone: 2900, mix: 0.92 },
        'rev-1': { size: 2.4, damp: 4400, mix: 0.88 },
        'mix-1': { ch1: 0.88, ch2: 0.60, ch3: 0.42, ch4: 0.88 },
        'out-1': { volume: 0.86 },
      },
      [0, 0, 12, 7, 0, 3, 7, 5],
      [1, 1, 1, 1, 1, 1, 1, 1]
    ),
    cables: STANDARD_CABLES.map((c) => ({ ...c })),
  },
  {
    version: 1,
    name: 'Glass Cathedral',
    modules: makeFullRack(
      {
        'seq-1': { bpm: 90, gateLen: 0.72, scale: 2, running: 1 },
        'vco-1': { coarse: 12, fine: 4, sub: 0.24, fmAmt: 0.14, wave: 2 },
        'lfo-1': { rate: 0.26, depth: 0.72, wave: 1 },
        'env-1': { attack: 0.042, decay: 0.72, sustain: 0.36, release: 0.92 },
        'vcf-1': { cutoff: 1580, reso: 0.32, cvAmt: 0.56, drive: 0.12, mode: 0 },
        'drm-1': { punch: 0.68, snare: 0.64, hats: 0.72, pattern: 3 },
        'dly-1': { time: 500, feedback: 0.65, tone: 4900, mix: 0.94 },
        'rev-1': { size: 3.7, damp: 6400, mix: 0.96 },
        'mix-1': { ch1: 0.62, ch2: 0.68, ch3: 0.84, ch4: 0.88 },
        'out-1': { volume: 0.84 },
      },
      [0, 7, 10, 12, 15, 12, 7, 3],
      [1, 1, 0, 1, 1, 0, 1, 1]
    ),
    cables: [
      ...STANDARD_CABLES.map((c) => ({ ...c })),
      { id: 'c14', fromModuleId: 'lfo-1', fromJackId: 'inv', toModuleId: 'vco-1', toJackId: 'fm', color: '#e85d75' },
    ],
  },
  {
    version: 1,
    name: 'Acid Foundry',
    modules: makeFullRack(
      {
        'seq-1': { bpm: 134, gateLen: 0.42, scale: 1, running: 1 },
        'vco-1': { coarse: -5, fine: 0, sub: 0.74, fmAmt: 0.08, wave: 1 },
        'lfo-1': { rate: 2.8, depth: 0.58, wave: 2 },
        'env-1': { attack: 0.005, decay: 0.15, sustain: 0.10, release: 0.09 },
        'vcf-1': { cutoff: 410, reso: 0.84, cvAmt: 0.92, drive: 0.70, mode: 0 },
        'drm-1': { punch: 0.88, snare: 0.84, hats: 0.86, pattern: 1 },
        'dly-1': { time: 224, feedback: 0.48, tone: 2400, mix: 0.86 },
        'rev-1': { size: 1.2, damp: 3200, mix: 0.66 },
        'mix-1': { ch1: 0.90, ch2: 0.54, ch3: 0.26, ch4: 0.88 },
        'out-1': { volume: 0.84 },
      },
      [0, 0, 12, 0, 3, 7, 10, 0],
      [1, 1, 1, 0, 1, 1, 1, 1]
    ),
    cables: STANDARD_CABLES.map((c) => ({ ...c })),
  },
  {
    version: 1,
    name: 'Solaris Drift',
    modules: makeFullRack(
      {
        'seq-1': { bpm: 84, gateLen: 0.82, scale: 0, running: 1 },
        'vco-1': { coarse: 0, fine: -6, sub: 0.56, fmAmt: 0.10, wave: 0 },
        'lfo-1': { rate: 0.21, depth: 0.78, wave: 0 },
        'env-1': { attack: 0.085, decay: 0.82, sustain: 0.46, release: 1.10 },
        'vcf-1': { cutoff: 720, reso: 0.50, cvAmt: 0.64, drive: 0.28, mode: 0 },
        'drm-1': { punch: 0.74, snare: 0.70, hats: 0.76, pattern: 2 },
        'dly-1': { time: 536, feedback: 0.68, tone: 2650, mix: 0.94 },
        'rev-1': { size: 3.5, damp: 4100, mix: 0.94 },
        'mix-1': { ch1: 0.72, ch2: 0.74, ch3: 0.82, ch4: 0.88 },
        'out-1': { volume: 0.85 },
      },
      [0, 7, 3, 10, 5, 12, 8, 7],
      [1, 0, 1, 1, 0, 1, 1, 0]
    ),
    cables: STANDARD_CABLES.map((c) => ({ ...c })),
  },
  {
    version: 1,
    name: 'Subterranean Dub',
    modules: makeFullRack(
      {
        'seq-1': { bpm: 112, gateLen: 0.38, scale: 0, running: 1 },
        'vco-1': { coarse: 0, fine: 3, sub: 0.86, fmAmt: 0.16, wave: 1 },
        'lfo-1': { rate: 0.74, depth: 0.66, wave: 3 },
        'env-1': { attack: 0.006, decay: 0.17, sustain: 0.14, release: 0.22 },
        'vcf-1': { cutoff: 320, reso: 0.74, cvAmt: 0.84, drive: 0.54, mode: 0 },
        'drm-1': { punch: 0.86, snare: 0.76, hats: 0.74, pattern: 3 },
        'dly-1': { time: 402, feedback: 0.74, tone: 1850, mix: 0.95 },
        'rev-1': { size: 3.1, damp: 2450, mix: 0.92 },
        'mix-1': { ch1: 0.82, ch2: 0.80, ch3: 0.70, ch4: 0.88 },
        'out-1': { volume: 0.86 },
      },
      [0, -5, 0, 3, 0, 7, 5, 3],
      [1, 0, 1, 0, 1, 1, 0, 1]
    ),
    cables: STANDARD_CABLES.map((c) => ({ ...c })),
  },
];

const STORAGE_KEY = 'patch-synth:saved-patches:v1';

export function loadSavedPatches(): PatchData[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidPatchData);
  } catch {
    return [];
  }
}

export function savePatchToLocalStorage(patch: PatchData): PatchData[] {
  const existing = loadSavedPatches().filter((p) => p.name !== patch.name);
  const next = [clonePatch(patch), ...existing].slice(0, 16);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}

export function isValidPatchData(obj: unknown): obj is PatchData {
  if (!obj || typeof obj !== 'object') return false;
  const p = obj as Record<string, unknown>;
  return (
    p.version === 1 &&
    typeof p.name === 'string' &&
    Array.isArray(p.modules) &&
    Array.isArray(p.cables)
  );
}

export function clonePatch(patch: PatchData): PatchData {
  return JSON.parse(JSON.stringify(patch)) as PatchData;
}
