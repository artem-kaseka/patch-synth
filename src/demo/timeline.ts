import { createDefaultModule } from '../core/moduleCatalog';
import { clamp, easeInOutCubic, easeOutCubic, lerp } from '../core/prng';
import { CableConnection, ModuleInstance, ModuleType } from '../core/types';

export const DEMO_DURATION = 60.0;
export const DEMO_FPS = 60;
export const DEMO_BPM = 120;
export const DEMO_SEQ_START = 12.0;
export const DEMO_BEAT_DROP = 18.0;
/** 8th-note steps at 120 BPM = 0.25 s per step */
export const DEMO_STEP_DURATION = 60 / DEMO_BPM / 2;
/** Initial D minor bass pulse: D2, D2, D3, A2, D2, F2, A2, G2 (offsets in semitones from D2=38) */
export const DEMO_SEQ_NOTES = [0, 0, 12, 7, 0, 3, 7, 5];
export const DEMO_SEQ_GATES = [1, 1, 1, 1, 1, 1, 1, 1];

export interface ModuleDropEvent {
  id: string;
  type: ModuleType;
  row: 0 | 1;
  col: number;
  startTime: number;
  dropTime: number; // moment it snaps into the rail
  initialParams?: Record<string, number>;
}

export interface CablePatchEvent {
  id: string;
  fromModuleId: string;
  fromJackId: string;
  toModuleId: string;
  toJackId: string;
  color: string;
  pickupTime: number;
  plugTime: number; // exact moment audio/CV connects & plug clicks in
}

export interface KnobAutomationEvent {
  moduleId: string;
  paramId: string;
  startTime: number;
  endTime: number;
  fromValue: number;
  toValue: number;
}

export interface PatternChangeEvent {
  time: number;
  pattern: number; // 0 = 4/4, 1 = TECH, 2 = BRK, 3 = DUB
}

export interface SeqNoteChangeEvent {
  stepIdx: number;
  startTime: number;
  endTime: number;
  fromNote: number;
  toNote: number;
}

/** Live drum pattern switches performed on DRM-1 across the 60s 5-Act performance */
export const DEMO_PATTERN_CHANGES: PatternChangeEvent[] = [
  { time: 31.00, pattern: 1 }, // TECH (Act 3 live groove lift)
  { time: 41.00, pattern: 3 }, // DUB (Act 4 spacious half-time breakdown)
  { time: 46.00, pattern: 0 }, // 4/4 (Act 5 peak club drop return)
];

/** Live sequencer melody bar drags performed on SEQ-8 during Act 3 */
export const DEMO_SEQ_NOTE_CHANGES: SeqNoteChangeEvent[] = [
  { stepIdx: 3, startTime: 32.40, endTime: 33.40, fromNote: 7, toNote: 10 }, // Step 4: A2 -> C3
  { stepIdx: 6, startTime: 34.00, endTime: 35.00, fromNote: 7, toNote: 12 }, // Step 7: A2 -> D3
];

export function getDemoDrumPatternAtTime(t: number): number {
  let pat = 0; // initial 4/4
  for (const ch of DEMO_PATTERN_CHANGES) {
    if (t >= ch.time) {
      pat = ch.pattern;
    }
  }
  return pat;
}

export function getDemoSeqNotesAtTime(t: number): number[] {
  const notes = [...DEMO_SEQ_NOTES];
  for (const ch of DEMO_SEQ_NOTE_CHANGES) {
    if (t >= ch.endTime) {
      notes[ch.stepIdx] = ch.toNote;
    } else if (t > ch.startTime) {
      const u = easeInOutCubic((t - ch.startTime) / Math.max(0.0001, ch.endTime - ch.startTime));
      notes[ch.stepIdx] = lerp(ch.fromNote, ch.toNote, u);
    }
  }
  return notes;
}

/** Act 1b (1.00s – 6.12s): Unhurried tactile drops of all 10 studio modules across 20U x 2 rows */
export const DEMO_MODULES: ModuleDropEvent[] = [
  // Row 0 (20U): SEQ-8 (6u), VCO-1 (5u), LFO-1 (4u), OUT-1 (5u)
  {
    id: 'seq-1',
    type: 'seq',
    row: 0,
    col: 0,
    startTime: 1.00,
    dropTime: 1.40,
    initialParams: { bpm: DEMO_BPM, gateLen: 0.56, scale: 0, running: 0 },
  },
  {
    id: 'vco-1',
    type: 'vco',
    row: 0,
    col: 6,
    startTime: 1.52,
    dropTime: 1.92,
    initialParams: { coarse: 0, fine: 0, sub: 0.62, fmAmt: 0.10, wave: 0 },
  },
  {
    id: 'lfo-1',
    type: 'lfo',
    row: 0,
    col: 11,
    startTime: 2.04,
    dropTime: 2.44,
    initialParams: { rate: 0.42, depth: 0.48, wave: 0 },
  },
  {
    id: 'out-1',
    type: 'out',
    row: 0,
    col: 15,
    startTime: 2.56,
    dropTime: 2.96,
    initialParams: { volume: 0.86 },
  },
  // Row 1 (20U): ENV-1 (4u), VCF-1 (4u), DRM-1 (3u), DLY-1 (3u), REV-1 (3u), MIX-4 (3u)
  {
    id: 'env-1',
    type: 'env',
    row: 1,
    col: 0,
    startTime: 3.10,
    dropTime: 3.50,
    initialParams: { attack: 0.008, decay: 0.21, sustain: 0.24, release: 0.16 },
  },
  {
    id: 'vcf-1',
    type: 'vcf',
    row: 1,
    col: 4,
    startTime: 3.62,
    dropTime: 4.02,
    initialParams: { cutoff: 300, reso: 0.42, cvAmt: 0.72, drive: 0.34, mode: 0 },
  },
  {
    id: 'drm-1',
    type: 'drm',
    row: 1,
    col: 8,
    startTime: 4.14,
    dropTime: 4.54,
    initialParams: { punch: 0.76, snare: 0.76, hats: 0.58, pattern: 0 },
  },
  {
    id: 'dly-1',
    type: 'dly',
    row: 1,
    col: 11,
    startTime: 4.66,
    dropTime: 5.06,
    initialParams: { time: 375, feedback: 0.42, tone: 2900, mix: 0.92 },
  },
  {
    id: 'rev-1',
    type: 'rev',
    row: 1,
    col: 14,
    startTime: 5.18,
    dropTime: 5.58,
    initialParams: { size: 2.4, damp: 4400, mix: 0.88 },
  },
  {
    id: 'mix-1',
    type: 'mix',
    row: 1,
    col: 17,
    startTime: 5.70,
    dropTime: 6.12,
    initialParams: { ch1: 0.88, ch2: 0.60, ch3: 0.42, ch4: 0.90 },
  },
];

export const DEMO_CABLES: CablePatchEvent[] = [
  // Act 1c: Core bass voice patching (6.30s – 11.65s)
  {
    id: 'c-pitch',
    fromModuleId: 'seq-1',
    fromJackId: 'pitch',
    toModuleId: 'vco-1',
    toJackId: 'voct',
    color: '#e3523b', // Vermilion
    pickupTime: 6.30,
    plugTime: 7.05,
  },
  {
    id: 'c-gate',
    fromModuleId: 'seq-1',
    fromJackId: 'gate',
    toModuleId: 'env-1',
    toJackId: 'gate',
    color: '#e6a632', // Ochre
    pickupTime: 7.20,
    plugTime: 7.95,
  },
  {
    id: 'c-vco-vcf',
    fromModuleId: 'vco-1',
    fromJackId: 'out',
    toModuleId: 'vcf-1',
    toJackId: 'in',
    color: '#2eb69c', // Verdigris Teal
    pickupTime: 8.10,
    plugTime: 8.85,
  },
  {
    id: 'c-env-vcf',
    fromModuleId: 'env-1',
    fromJackId: 'out',
    toModuleId: 'vcf-1',
    toJackId: 'cv',
    color: '#d97254', // Terracotta
    pickupTime: 9.00,
    plugTime: 9.75,
  },
  {
    id: 'c-vcf-mix',
    fromModuleId: 'vcf-1',
    fromJackId: 'out',
    toModuleId: 'mix-1',
    toJackId: 'ch1',
    color: '#3e83d8', // Cobalt Blue
    pickupTime: 9.90,
    plugTime: 10.65,
  },
  {
    id: 'c-mix-out',
    fromModuleId: 'mix-1',
    fromJackId: 'out',
    toModuleId: 'out-1',
    toJackId: 'inL',
    color: '#d7d0c0', // Braided Ivory
    pickupTime: 10.80,
    plugTime: 11.65,
  },
  // Act 2: BEAT DROP #1 cables (16.05s – 17.94s -> Bar 10 downbeat t = 18.00 s!)
  {
    id: 'c-seq-drm',
    fromModuleId: 'seq-1',
    fromJackId: 'clk',
    toModuleId: 'drm-1',
    toJackId: 'clk',
    color: '#f59e0b', // Amber Clock
    pickupTime: 16.05,
    plugTime: 16.95,
  },
  {
    id: 'c-drm-mix',
    fromModuleId: 'drm-1',
    fromJackId: 'out',
    toModuleId: 'mix-1',
    toJackId: 'ch4',
    color: '#f05a46', // Crimson Pulse
    pickupTime: 17.05,
    plugTime: 17.94,
  },
  // Act 3: LFO filter sweep cable (22.20s – 23.85s)
  {
    id: 'c-lfo-vcf',
    fromModuleId: 'lfo-1',
    fromJackId: 'out',
    toModuleId: 'vcf-1',
    toJackId: 'cv',
    color: '#94b840', // Moss Brass
    pickupTime: 22.20,
    plugTime: 23.85,
  },
  // Act 4: Stereo Tape Delay & Chamber Reverb cables (36.10s – 39.90s)
  {
    id: 'c-vcf-dly',
    fromModuleId: 'vcf-1',
    fromJackId: 'out',
    toModuleId: 'dly-1',
    toJackId: 'in',
    color: '#8c6ee0', // Amethyst
    pickupTime: 36.10,
    plugTime: 36.95,
  },
  {
    id: 'c-dly-mix',
    fromModuleId: 'dly-1',
    fromJackId: 'out',
    toModuleId: 'mix-1',
    toJackId: 'ch2',
    color: '#4da3ff', // Bright Sky Cobalt
    pickupTime: 37.10,
    plugTime: 37.90,
  },
  {
    id: 'c-dly-rev',
    fromModuleId: 'dly-1',
    fromJackId: 'out',
    toModuleId: 'rev-1',
    toJackId: 'in',
    color: '#e89c4a', // Warm Gold
    pickupTime: 38.10,
    plugTime: 38.95,
  },
  {
    id: 'c-rev-mix',
    fromModuleId: 'rev-1',
    fromJackId: 'out',
    toModuleId: 'mix-1',
    toJackId: 'ch3',
    color: '#54c98e', // Studio Emerald
    pickupTime: 39.10,
    plugTime: 39.90,
  },
  // Act 5: Harmonic FM Climax 14th cable (46.50s – 47.50s)
  {
    id: 'c-lfo-fm',
    fromModuleId: 'lfo-1',
    fromJackId: 'inv',
    toModuleId: 'vco-1',
    toJackId: 'fm',
    color: '#e85d75', // Crimson-Rose Shimmer
    pickupTime: 46.50,
    plugTime: 47.50,
  },
];

export const DEMO_KNOB_AUTOMATIONS: KnobAutomationEvent[] = [
  // Act 2: Open bass filter during initial bass pulse
  {
    moduleId: 'vcf-1',
    paramId: 'cutoff',
    startTime: 13.20,
    endTime: 15.60,
    fromValue: 300,
    toValue: 760,
  },
  // Act 2: Open sizzling metallic hi-hats right after the 18.00s beat drop
  {
    moduleId: 'drm-1',
    paramId: 'hats',
    startTime: 18.60,
    endTime: 20.20,
    fromValue: 0.58,
    toValue: 0.88,
  },
  // Act 2: Drive analog kick punch higher
  {
    moduleId: 'drm-1',
    paramId: 'punch',
    startTime: 20.40,
    endTime: 21.80,
    fromValue: 0.76,
    toValue: 0.92,
  },
  // Act 3: Accelerate LFO rate over the beat
  {
    moduleId: 'lfo-1',
    paramId: 'rate',
    startTime: 24.40,
    endTime: 26.40,
    fromValue: 0.42,
    toValue: 1.55,
  },
  // Act 3: Push LFO depth up for dramatic resonant filter sweep
  {
    moduleId: 'lfo-1',
    paramId: 'depth',
    startTime: 26.80,
    endTime: 28.30,
    fromValue: 0.48,
    toValue: 0.92,
  },
  // Act 3: Accentuate VCF-1 resonance peak
  {
    moduleId: 'vcf-1',
    paramId: 'reso',
    startTime: 28.60,
    endTime: 30.20,
    fromValue: 0.42,
    toValue: 0.72,
  },
  // Act 4: Boost stereo tape delay feedback during half-time DUB breakdown
  {
    moduleId: 'dly-1',
    paramId: 'feedback',
    startTime: 41.60,
    endTime: 43.20,
    fromValue: 0.42,
    toValue: 0.66,
  },
  // Act 4: Pull VCF-1 cutoff dark for deep dub tension
  {
    moduleId: 'vcf-1',
    paramId: 'cutoff',
    startTime: 43.40,
    endTime: 44.75,
    fromValue: 760,
    toValue: 260,
  },
  // Act 4: Slingshot VCF-1 cutoff WIDE OPEN into the 46.00s 4/4 peak drop!
  {
    moduleId: 'vcf-1',
    paramId: 'cutoff',
    startTime: 44.90,
    endTime: 45.95,
    fromValue: 260,
    toValue: 1650,
  },
  // Act 5: Dial in harmonic FM shimmer via c-lfo-fm
  {
    moduleId: 'vco-1',
    paramId: 'fmAmt',
    startTime: 48.00,
    endTime: 49.80,
    fromValue: 0.10,
    toValue: 0.40,
  },
  // Act 5: Push LFO rate into high-energy climax shimmer
  {
    moduleId: 'lfo-1',
    paramId: 'rate',
    startTime: 50.20,
    endTime: 51.50,
    fromValue: 1.55,
    toValue: 2.10,
  },
  // Act 5: Settle VCF-1 resonance smoothly for lush full-patch wide hold
  {
    moduleId: 'vcf-1',
    paramId: 'reso',
    startTime: 51.80,
    endTime: 52.80,
    fromValue: 0.72,
    toValue: 0.64,
  },
];

export function getDemoParamValue(moduleId: string, paramId: string, t: number): number {
  const drop = DEMO_MODULES.find((m) => m.id === moduleId);
  let val = drop?.initialParams?.[paramId] ?? 0;
  if (moduleId === 'seq-1' && paramId === 'running') {
    return t >= DEMO_SEQ_START ? 1 : 0;
  }
  if (moduleId === 'drm-1' && paramId === 'pattern') {
    return getDemoDrumPatternAtTime(t);
  }
  for (const auto of DEMO_KNOB_AUTOMATIONS) {
    if (auto.moduleId !== moduleId || auto.paramId !== paramId) continue;
    if (t >= auto.endTime) {
      val = auto.toValue;
    } else if (t > auto.startTime) {
      const u = easeInOutCubic((t - auto.startTime) / (auto.endTime - auto.startTime));
      val = lerp(auto.fromValue, auto.toValue, u);
    }
  }
  return val;
}

export function buildDemoModulesAtTime(t: number): {
  modules: ModuleInstance[];
  dropping: { id: string; progress: number; startX: number; startY: number } | null;
} {
  const modules: ModuleInstance[] = [];
  let dropping: { id: string; progress: number; startX: number; startY: number } | null = null;

  for (const ev of DEMO_MODULES) {
    if (t < ev.startTime) continue;
    const mod = createDefaultModule(ev.type, ev.id, ev.row, ev.col);
    if (ev.type === 'seq') {
      mod.seqNotes = getDemoSeqNotesAtTime(t);
      mod.seqGates = [...DEMO_SEQ_GATES];
    }
    for (const key of Object.keys(mod.params)) {
      mod.params[key] = getDemoParamValue(ev.id, key, t);
    }
    modules.push(mod);

    if (t < ev.dropTime) {
      const p = clamp((t - ev.startTime) / (ev.dropTime - ev.startTime), 0, 1);
      dropping = {
        id: ev.id,
        progress: easeOutCubic(p),
        startX: 960,
        startY: 56,
      };
    }
  }
  return { modules, dropping };
}

export function buildDemoCablesAtTime(t: number): {
  connected: CableConnection[];
  dragging: {
    event: CablePatchEvent;
    progress: number;
  } | null;
} {
  const connected: CableConnection[] = [];
  let dragging: { event: CablePatchEvent; progress: number } | null = null;

  for (const ev of DEMO_CABLES) {
    if (t >= ev.plugTime) {
      connected.push({
        id: ev.id,
        fromModuleId: ev.fromModuleId,
        fromJackId: ev.fromJackId,
        toModuleId: ev.toModuleId,
        toJackId: ev.toJackId,
        color: ev.color,
      });
    } else if (t >= ev.pickupTime) {
      const p = clamp((t - ev.pickupTime) / (ev.plugTime - ev.pickupTime), 0, 1);
      dragging = { event: ev, progress: easeInOutCubic(p) };
    }
  }
  return { connected, dragging };
}

export interface DemoCameraState {
  scale: number;
  tx: number; // pixel shift in 1920x1080 space
  ty: number;
}

/**
 * Smooth, phone-friendly gentle studio camera framing across the 60.0s 5-Act performance:
 * keeps every module, walnut cheek, topbar clearance (top >= 72px), and bottom hanging cable
 * (y <= 1038) 100% uncropped within 1920x1080 on every frame, settling into a rock-steady
 * 4.4-second full-rack wide hold from 55.60s..60.00s.
 */
export function getDemoCameraAtTime(t: number): DemoCameraState {
  interface Keyframe {
    t: number;
    scale: number;
    tx: number;
    ty: number;
  }
  const keys: Keyframe[] = [
    { t: 0.0, scale: 1.0, tx: 0, ty: 0 },       // Empty rack reveal
    { t: 6.15, scale: 1.0, tx: 0, ty: 0 },      // All 10 modules load cleanly in full view
    { t: 7.60, scale: 1.024, tx: 14, ty: 6 },   // Core bass voice patching
    { t: 12.00, scale: 1.024, tx: 14, ty: 5 },  // SEQ-8 RUN & bass pulse
    { t: 14.80, scale: 1.026, tx: 8, ty: 4 },   // VCF-1 cutoff opening
    { t: 18.00, scale: 1.026, tx: 0, ty: 3 },   // BEAT DROP #1: DRM-1 centered + full rack clear
    { t: 25.00, scale: 1.026, tx: -4, ty: 5 },  // LFO-1 sweep + VCF-1 resonance peak
    { t: 31.00, scale: 1.024, tx: 4, ty: 4 },   // Live TECH groove switch
    { t: 34.00, scale: 1.024, tx: 12, ty: 5 },  // Live SEQ-8 melody step bar drags
    { t: 38.00, scale: 1.024, tx: -12, ty: 2 }, // DLY-1 & REV-1 patching (zero topbar overlap)
    { t: 42.50, scale: 1.026, tx: -4, ty: 3 },  // DUB breakdown + feedback & filter dive
    { t: 46.20, scale: 1.026, tx: 2, ty: 5 },   // Peak 4/4 drop + Harmonic FM climax
    { t: 52.80, scale: 1.020, tx: 0, ty: 3 },   // Climax flourish before wide pullback
    { t: 55.60, scale: 1.0, tx: 0, ty: 0 },     // Centered 1.00x wide shot begins
    { t: 60.00, scale: 1.0, tx: 0, ty: 0 },     // 4.4s rock-steady full-rack wide hold
  ];

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a.t && t <= b.t) {
      const u = easeInOutCubic((t - a.t) / Math.max(0.0001, b.t - a.t));
      return {
        scale: lerp(a.scale, b.scale, u),
        tx: lerp(a.tx, b.tx, u),
        ty: lerp(a.ty, b.ty, u),
      };
    }
  }
  return { scale: 1.0, tx: 0, ty: 0 };
}

export interface DemoRippleEvent {
  time: number;
  duration: number;
  targetKey: string;
  kind: 'drop' | 'plug' | 'run' | 'knob' | 'pattern' | 'seq';
}

/** Returns any active click ripple events around time t (drops, plugs, RUN, knobs, pattern clicks, and SEQ bar grabs) */
export function getDemoRipples(t: number): DemoRippleEvent[] {
  const ripples: DemoRippleEvent[] = [];
  for (const m of DEMO_MODULES) {
    if (t >= m.dropTime && t <= m.dropTime + 0.42) {
      ripples.push({ time: m.dropTime, duration: 0.42, targetKey: `module:${m.id}`, kind: 'drop' });
    }
  }
  for (const c of DEMO_CABLES) {
    if (t >= c.plugTime && t <= c.plugTime + 0.42) {
      ripples.push({
        time: c.plugTime,
        duration: 0.42,
        targetKey: `jack:${c.toModuleId}:${c.toJackId}`,
        kind: 'plug',
      });
    }
  }
  if (t >= DEMO_SEQ_START && t <= DEMO_SEQ_START + 0.48) {
    ripples.push({
      time: DEMO_SEQ_START,
      duration: 0.48,
      targetKey: 'control:seq-1:running',
      kind: 'run',
    });
  }
  for (const auto of DEMO_KNOB_AUTOMATIONS) {
    if (t >= auto.startTime && t <= auto.startTime + 0.36) {
      ripples.push({
        time: auto.startTime,
        duration: 0.36,
        targetKey: `control:${auto.moduleId}:${auto.paramId}`,
        kind: 'knob',
      });
    }
  }
  for (const pat of DEMO_PATTERN_CHANGES) {
    if (t >= pat.time && t <= pat.time + 0.46) {
      ripples.push({
        time: pat.time,
        duration: 0.46,
        targetKey: `pattern:drm-1:${pat.pattern}`,
        kind: 'pattern',
      });
    }
  }
  for (const seqCh of DEMO_SEQ_NOTE_CHANGES) {
    if (t >= seqCh.startTime && t <= seqCh.startTime + 0.38) {
      ripples.push({
        time: seqCh.startTime,
        duration: 0.38,
        targetKey: `seqstep:seq-1:${seqCh.stepIdx}`,
        kind: 'seq',
      });
    }
  }
  return ripples;
}
