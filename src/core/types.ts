export type ModuleType =
  | 'seq'
  | 'vco'
  | 'lfo'
  | 'env'
  | 'vcf'
  | 'drm'
  | 'dly'
  | 'rev'
  | 'mix'
  | 'out';

export type JackDirection = 'in' | 'out';
export type SignalDomain = 'audio' | 'cv' | 'gate';

export interface JackSpec {
  id: string;
  label: string;
  direction: JackDirection;
  domain: SignalDomain;
}

export type ControlKind = 'knob' | 'select' | 'toggle';

export interface ParamSpec {
  id: string;
  label: string;
  kind: ControlKind;
  min: number;
  max: number;
  defaultValue: number;
  step?: number;
  curve?: 'linear' | 'exp';
  options?: string[];
  unit?: string;
  format?: (val: number) => string;
}

export type PanelFinish = 'graphite' | 'titanium' | 'slate' | 'bronze' | 'obsidian' | 'crimson';

export interface ModuleSpec {
  type: ModuleType;
  code: string;
  name: string;
  subtitle: string;
  widthUnits: number; // in 80px rack units (total row = 20 units = 1600px)
  finish: PanelFinish;
  accent: string;
  params: ParamSpec[];
  jacks: JackSpec[];
}

export interface ModuleInstance {
  id: string;
  type: ModuleType;
  row: 0 | 1;
  col: number; // 0..(20 - widthUnits)
  params: Record<string, number>;
  /** Extra step arrays for SEQ-8 */
  seqNotes?: number[]; // MIDI note offsets (0..24 semitones from C1=36 or base)
  seqGates?: number[]; // 1 = active, 0 = muted
}

export interface CableConnection {
  id: string;
  fromModuleId: string;
  fromJackId: string;
  toModuleId: string;
  toJackId: string;
  color: string;
}

export interface PatchData {
  version: 1;
  name: string;
  modules: ModuleInstance[];
  cables: CableConnection[];
}

export interface TelemetryFrame {
  /** -1..1 oscilloscope samples (256 points, zero-crossing triggered) */
  scope: Float32Array;
  /** 0..1 normalized logarithmic spectrum magnitudes (40 bins) */
  spectrum: Float32Array;
  /** 0..1 stereo output meter levels */
  levelL: number;
  levelR: number;
  peakL: number;
  peakR: number;
  /** Current sequencer step index (0..7) or -1 if stopped */
  seqStep: number;
  /** 0..1 glow level per jack key `${moduleId}:${jackId}` */
  jackLevels: Record<string, number>;
  /** Live envelope output 0..1 per ENV module */
  envValues: Record<string, number>;
  /** Live LFO output -1..1 per LFO module */
  lfoValues: Record<string, number>;
  /** Live analog drum trigger envelopes 0..1 for DRM-1 BD / SD / HH pads */
  drumHits?: { kick: number; snare: number; hat: number };
}
