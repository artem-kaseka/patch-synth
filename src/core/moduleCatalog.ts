import { ModuleInstance, ModuleSpec, ModuleType, SignalDomain } from './types';

export const CABLE_PALETTE = [
  '#e3523b', // Vermilion
  '#e6a632', // Ochre Amber
  '#2eb69c', // Verdigris Teal
  '#3e83d8', // Cobalt Blue
  '#d97254', // Terracotta Copper
  '#d7d0c0', // Braided Ivory
  '#94b840', // Moss Brass
  '#8c6ee0', // Amethyst Slate
];

const fmtHz = (v: number): string =>
  v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${Math.round(v)} Hz`;
const fmtRate = (v: number): string =>
  v >= 10 ? `${v.toFixed(1)} Hz` : `${v.toFixed(2)} Hz`;
const fmtPct = (v: number): string => `${Math.round(v * 100)}%`;
const fmtMs = (v: number): string =>
  v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`;
const fmtSec = (v: number): string =>
  v < 0.1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;
const fmtSemi = (v: number): string => {
  const r = Math.round(v);
  return `${r > 0 ? '+' : ''}${r} st`;
};
const fmtCents = (v: number): string => {
  const r = Math.round(v);
  return `${r > 0 ? '+' : ''}${r} ct`;
};

export const MODULE_CATALOG: Record<ModuleType, ModuleSpec> = {
  seq: {
    type: 'seq',
    code: 'SEQ-8',
    name: 'STEPPER',
    subtitle: '8-STEP CLOCKED SEQUENCER',
    widthUnits: 6,
    finish: 'graphite',
    accent: '#e8a238',
    params: [
      {
        id: 'bpm',
        label: 'TEMPO',
        kind: 'knob',
        min: 60,
        max: 180,
        defaultValue: 120,
        step: 1,
        format: (v) => `${Math.round(v)} BPM`,
      },
      {
        id: 'gateLen',
        label: 'GATE',
        kind: 'knob',
        min: 0.15,
        max: 0.92,
        defaultValue: 0.56,
        format: fmtPct,
      },
      {
        id: 'scale',
        label: 'SCALE',
        kind: 'select',
        min: 0,
        max: 3,
        defaultValue: 0,
        options: ['MIN', 'DOR', 'PENTA', 'CHROM'],
      },
      {
        id: 'running',
        label: 'RUN',
        kind: 'toggle',
        min: 0,
        max: 1,
        defaultValue: 0,
      },
    ],
    jacks: [
      { id: 'clk', label: 'CLK', direction: 'out', domain: 'gate' },
      { id: 'gate', label: 'GATE', direction: 'out', domain: 'gate' },
      { id: 'pitch', label: 'PITCH', direction: 'out', domain: 'cv' },
    ],
  },

  vco: {
    type: 'vco',
    code: 'VCO-1',
    name: 'CARRIER',
    subtitle: 'ANALOG CORE OSCILLATOR',
    widthUnits: 5,
    finish: 'titanium',
    accent: '#d95338',
    params: [
      {
        id: 'coarse',
        label: 'TUNE',
        kind: 'knob',
        min: -24,
        max: 24,
        defaultValue: 0,
        step: 1,
        format: fmtSemi,
      },
      {
        id: 'fine',
        label: 'FINE',
        kind: 'knob',
        min: -50,
        max: 50,
        defaultValue: 0,
        format: fmtCents,
      },
      {
        id: 'sub',
        label: 'SUB',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.52,
        format: fmtPct,
      },
      {
        id: 'fmAmt',
        label: 'FM AMT',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.12,
        format: fmtPct,
      },
      {
        id: 'wave',
        label: 'WAVE',
        kind: 'select',
        min: 0,
        max: 3,
        defaultValue: 0,
        options: ['SAW', 'SQR', 'TRI', 'SINE'],
      },
    ],
    jacks: [
      { id: 'voct', label: '1V/OCT', direction: 'in', domain: 'cv' },
      { id: 'fm', label: 'FM IN', direction: 'in', domain: 'cv' },
      { id: 'out', label: 'OUT', direction: 'out', domain: 'audio' },
      { id: 'subOut', label: 'SUB', direction: 'out', domain: 'audio' },
    ],
  },

  lfo: {
    type: 'lfo',
    code: 'LFO-1',
    name: 'TIDE',
    subtitle: 'LOW FREQ MODULATOR',
    widthUnits: 4,
    finish: 'slate',
    accent: '#e6b23c',
    params: [
      {
        id: 'rate',
        label: 'RATE',
        kind: 'knob',
        min: 0.08,
        max: 14,
        defaultValue: 0.55,
        curve: 'exp',
        format: fmtRate,
      },
      {
        id: 'depth',
        label: 'DEPTH',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.65,
        format: fmtPct,
      },
      {
        id: 'wave',
        label: 'SHAPE',
        kind: 'select',
        min: 0,
        max: 3,
        defaultValue: 0,
        options: ['SINE', 'TRI', 'RAMP', 'S&H'],
      },
    ],
    jacks: [
      { id: 'out', label: 'OUT', direction: 'out', domain: 'cv' },
      { id: 'inv', label: 'INV', direction: 'out', domain: 'cv' },
    ],
  },

  env: {
    type: 'env',
    code: 'ENV-1',
    name: 'CONTOUR',
    subtitle: 'ADSR FUNCTION GENERATOR',
    widthUnits: 4,
    finish: 'graphite',
    accent: '#2fb89a',
    params: [
      {
        id: 'attack',
        label: 'ATT',
        kind: 'knob',
        min: 0.004,
        max: 1.5,
        defaultValue: 0.012,
        curve: 'exp',
        format: fmtSec,
      },
      {
        id: 'decay',
        label: 'DEC',
        kind: 'knob',
        min: 0.03,
        max: 2.0,
        defaultValue: 0.24,
        curve: 'exp',
        format: fmtSec,
      },
      {
        id: 'sustain',
        label: 'SUS',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.28,
        format: fmtPct,
      },
      {
        id: 'release',
        label: 'REL',
        kind: 'knob',
        min: 0.02,
        max: 2.5,
        defaultValue: 0.18,
        curve: 'exp',
        format: fmtSec,
      },
    ],
    jacks: [
      { id: 'gate', label: 'GATE', direction: 'in', domain: 'gate' },
      { id: 'out', label: 'ENV', direction: 'out', domain: 'cv' },
    ],
  },

  vcf: {
    type: 'vcf',
    code: 'VCF-1',
    name: 'RESONATOR',
    subtitle: '24DB STATE FILTER',
    widthUnits: 4,
    finish: 'titanium',
    accent: '#3b82d6',
    params: [
      {
        id: 'cutoff',
        label: 'CUTOFF',
        kind: 'knob',
        min: 55,
        max: 12000,
        defaultValue: 520,
        curve: 'exp',
        format: fmtHz,
      },
      {
        id: 'reso',
        label: 'RESO',
        kind: 'knob',
        min: 0,
        max: 0.95,
        defaultValue: 0.36,
        format: fmtPct,
      },
      {
        id: 'cvAmt',
        label: 'CV AMT',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.68,
        format: fmtPct,
      },
      {
        id: 'drive',
        label: 'DRIVE',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.28,
        format: fmtPct,
      },
      {
        id: 'mode',
        label: 'MODE',
        kind: 'select',
        min: 0,
        max: 2,
        defaultValue: 0,
        options: ['LP24', 'BP12', 'HP12'],
      },
    ],
    jacks: [
      { id: 'in', label: 'IN', direction: 'in', domain: 'audio' },
      { id: 'cv', label: 'CV IN', direction: 'in', domain: 'cv' },
      { id: 'out', label: 'OUT', direction: 'out', domain: 'audio' },
    ],
  },

  drm: {
    type: 'drm',
    code: 'DRM-1',
    name: 'PULSE',
    subtitle: 'ANALOG DRUM ENGINE',
    widthUnits: 3,
    finish: 'crimson',
    accent: '#f05a46',
    params: [
      {
        id: 'punch',
        label: 'KICK',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.78,
        format: fmtPct,
      },
      {
        id: 'snare',
        label: 'SNARE',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.74,
        format: fmtPct,
      },
      {
        id: 'hats',
        label: 'HATS',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.70,
        format: fmtPct,
      },
      {
        id: 'pattern',
        label: 'GROOVE',
        kind: 'select',
        min: 0,
        max: 3,
        defaultValue: 0,
        options: ['4/4', 'TECH', 'BRK', 'DUB'],
      },
    ],
    jacks: [
      { id: 'clk', label: 'CLK IN', direction: 'in', domain: 'gate' },
      { id: 'out', label: 'OUT', direction: 'out', domain: 'audio' },
    ],
  },

  dly: {
    type: 'dly',
    code: 'DLY-1',
    name: 'ECHO',
    subtitle: 'ANALOG TAPE DELAY',
    widthUnits: 3,
    finish: 'slate',
    accent: '#4da3ff',
    params: [
      {
        id: 'time',
        label: 'TIME',
        kind: 'knob',
        min: 60,
        max: 650,
        defaultValue: 375,
        format: fmtMs,
      },
      {
        id: 'feedback',
        label: 'FDBK',
        kind: 'knob',
        min: 0,
        max: 0.85,
        defaultValue: 0.44,
        format: fmtPct,
      },
      {
        id: 'tone',
        label: 'TONE',
        kind: 'knob',
        min: 500,
        max: 9000,
        defaultValue: 3100,
        curve: 'exp',
        format: fmtHz,
      },
      {
        id: 'mix',
        label: 'MIX',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.85,
        format: fmtPct,
      },
    ],
    jacks: [
      { id: 'in', label: 'IN', direction: 'in', domain: 'audio' },
      { id: 'timeCv', label: 'TIME CV', direction: 'in', domain: 'cv' },
      { id: 'out', label: 'OUT', direction: 'out', domain: 'audio' },
    ],
  },

  rev: {
    type: 'rev',
    code: 'REV-1',
    name: 'CHAMBER',
    subtitle: 'IMPULSE REVERB',
    widthUnits: 3,
    finish: 'bronze',
    accent: '#d99b52',
    params: [
      {
        id: 'size',
        label: 'SIZE',
        kind: 'knob',
        min: 0.4,
        max: 4.0,
        defaultValue: 2.1,
        format: (v) => `${v.toFixed(1)} s`,
      },
      {
        id: 'damp',
        label: 'DAMP',
        kind: 'knob',
        min: 800,
        max: 11000,
        defaultValue: 4200,
        curve: 'exp',
        format: fmtHz,
      },
      {
        id: 'mix',
        label: 'MIX',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.82,
        format: fmtPct,
      },
    ],
    jacks: [
      { id: 'in', label: 'IN', direction: 'in', domain: 'audio' },
      { id: 'out', label: 'OUT', direction: 'out', domain: 'audio' },
    ],
  },

  mix: {
    type: 'mix',
    code: 'MIX-4',
    name: 'SUM',
    subtitle: '4-CH CONSOLE MIXER',
    widthUnits: 3,
    finish: 'graphite',
    accent: '#54c98e',
    params: [
      { id: 'ch1', label: 'CH 1', kind: 'knob', min: 0, max: 1, defaultValue: 0.84, format: fmtPct },
      { id: 'ch2', label: 'CH 2', kind: 'knob', min: 0, max: 1, defaultValue: 0.56, format: fmtPct },
      { id: 'ch3', label: 'CH 3', kind: 'knob', min: 0, max: 1, defaultValue: 0.42, format: fmtPct },
      { id: 'ch4', label: 'CH 4', kind: 'knob', min: 0, max: 1, defaultValue: 0.5, format: fmtPct },
    ],
    jacks: [
      { id: 'ch1', label: 'CH 1', direction: 'in', domain: 'audio' },
      { id: 'ch2', label: 'CH 2', direction: 'in', domain: 'audio' },
      { id: 'ch3', label: 'CH 3', direction: 'in', domain: 'audio' },
      { id: 'ch4', label: 'CH 4', direction: 'in', domain: 'audio' },
      { id: 'out', label: 'MIX', direction: 'out', domain: 'audio' },
    ],
  },

  out: {
    type: 'out',
    code: 'OUT-1',
    name: 'MONITOR',
    subtitle: 'OUTPUT · SCOPE · SPECTRUM',
    widthUnits: 5,
    finish: 'obsidian',
    accent: '#39d5b0',
    params: [
      {
        id: 'volume',
        label: 'MASTER',
        kind: 'knob',
        min: 0,
        max: 1,
        defaultValue: 0.82,
        format: fmtPct,
      },
    ],
    jacks: [
      { id: 'inL', label: 'MAIN IN', direction: 'in', domain: 'audio' },
      { id: 'inR', label: 'AUX IN', direction: 'in', domain: 'audio' },
    ],
  },
};

export const MODULE_ORDER: ModuleType[] = [
  'seq',
  'vco',
  'lfo',
  'env',
  'vcf',
  'drm',
  'dly',
  'rev',
  'mix',
  'out',
];

export function createDefaultModule(
  type: ModuleType,
  id: string,
  row: 0 | 1,
  col: number
): ModuleInstance {
  const spec = MODULE_CATALOG[type];
  const params: Record<string, number> = {};
  for (const p of spec.params) {
    params[p.id] = p.defaultValue;
  }
  const inst: ModuleInstance = { id, type, row, col, params };
  if (type === 'seq') {
    // Deep hypnotic D-minor bass pulse: D2, D2, F2, A2, D2, C2, G2, A1
    inst.seqNotes = [0, 0, 3, 7, 0, -2, 5, -5];
    inst.seqGates = [1, 1, 1, 1, 1, 1, 1, 1];
  }
  return inst;
}

/** Normalized 0..1 <-> actual param value respecting exp curve */
export function paramToNorm(spec: { min: number; max: number; curve?: 'linear' | 'exp' }, value: number): number {
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  if (spec.curve === 'exp' && spec.min > 0) {
    return Math.log(clamped / spec.min) / Math.log(spec.max / spec.min);
  }
  return (clamped - spec.min) / (spec.max - spec.min);
}

export function normToParam(
  spec: { min: number; max: number; curve?: 'linear' | 'exp'; step?: number },
  norm: number
): number {
  const t = Math.min(1, Math.max(0, norm));
  let val =
    spec.curve === 'exp' && spec.min > 0
      ? spec.min * Math.pow(spec.max / spec.min, t)
      : spec.min + (spec.max - spec.min) * t;
  if (spec.step) {
    val = Math.round(val / spec.step) * spec.step;
  }
  return Math.min(spec.max, Math.max(spec.min, val));
}

export function getJackDomain(type: ModuleType, jackId: string): SignalDomain {
  const jack = MODULE_CATALOG[type]?.jacks.find((j) => j.id === jackId);
  return jack?.domain ?? 'audio';
}
