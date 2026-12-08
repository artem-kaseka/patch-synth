import { clamp, computeLogSpectrum, createPrng, lerp, midiToFreq, quantizeToScale } from '../core/prng';
import { CableConnection, ModuleInstance, TelemetryFrame } from '../core/types';
import { generateChamberImpulse, makeSaturationCurve, makeTapeFeedbackCurve } from './impulse';

const LIVE_SPECTRUM_BANDS = 48;

interface LiveVcoNodes {
  type: 'vco';
  oscA: OscillatorNode;
  oscB: OscillatorNode;
  oscC: OscillatorNode;
  driftOsc: OscillatorNode;
  oscSub: OscillatorNode;
  oscSubSine: OscillatorNode;
  oscSubSq: OscillatorNode;
  oscFundSine: OscillatorNode;
  oscFundTri: OscillatorNode;
  oscPunch: OscillatorNode;
  punchGain: GainNode;
  subGain: GainNode;
  subSineGain: GainNode;
  subSqGain: GainNode;
  fmGain: GainNode;
  fmSubGain: GainNode;
  vcaGain: GainNode;
  outNode: GainNode;
  subOutNode: GainNode;
  baseFreq: number;
}

interface LiveLfoNodes {
  type: 'lfo';
  osc: OscillatorNode;
  shSource: AudioBufferSourceNode;
  shGain: GainNode;
  oscGain: GainNode;
  depthGain: GainNode;
  invGain: GainNode;
  outNode: GainNode;
  invNode: GainNode;
  phase: number;
  lastVal: number;
}

interface LiveEnvNodes {
  type: 'env';
  cvSource: ConstantSourceNode;
  outNode: GainNode;
  level: number;
  gateHigh: boolean;
  lastTriggerTime: number;
  lastReleaseTime: number;
  lastAccent: number;
  releaseStartLevel: number;
}

interface LiveVcfNodes {
  type: 'vcf';
  inNode: GainNode;
  preDrive: GainNode;
  drive: WaveShaperNode;
  f1: BiquadFilterNode;
  interSat: WaveShaperNode;
  f2: BiquadFilterNode;
  ladderGain: GainNode;
  bassSat: WaveShaperNode;
  bassLp: BiquadFilterNode;
  bassGain: GainNode;
  rumbleHp: BiquadFilterNode;
  cvIn: GainNode;
  outNode: GainNode;
  lastDrive: number;
}

interface LiveDrmNodes {
  type: 'drm';
  kickBus: GainNode;
  topBus: GainNode;
  hatsGain: GainNode;
  snareRoomSend: GainNode;
  drivePre: GainNode;
  drive: WaveShaperNode;
  drivePost: GainNode;
  outNode: GainNode;
  lastKickTime: number;
  lastSnareTime: number;
  lastHatTime: number;
  lastKickVel: number;
  lastSnareVel: number;
  lastHatVel: number;
  lastHatOpen: boolean;
  openHatEnv: GainNode | null;
}

interface LiveDlyNodes {
  type: 'dly';
  inNode: GainNode;
  delayL: DelayNode;
  delayR: DelayNode;
  wowOsc: OscillatorNode;
  flutterOsc: OscillatorNode;
  hpL: BiquadFilterNode;
  hpR: BiquadFilterNode;
  toneL: BiquadFilterNode;
  toneR: BiquadFilterNode;
  satL: WaveShaperNode;
  satR: WaveShaperNode;
  fbL: GainNode;
  fbR: GainNode;
  dryGain: GainNode;
  wetGain: GainNode;
  timeCvGain: GainNode;
  outNode: GainNode;
}

interface LiveRevNodes {
  type: 'rev';
  inNode: GainNode;
  preHp: BiquadFilterNode;
  convolver: ConvolverNode;
  dryGain: GainNode;
  wetGain: GainNode;
  outNode: GainNode;
  lastSize: number;
  lastDamp: number;
}

interface LiveMixNodes {
  type: 'mix';
  chGains: [GainNode, GainNode, GainNode, GainNode];
  outNode: GainNode;
}

interface LiveOutNodes {
  type: 'out';
  inL: GainNode;
  inR: GainNode;
  masterGain: GainNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
}

type LiveModuleNodes =
  | LiveVcoNodes
  | LiveLfoNodes
  | LiveEnvNodes
  | LiveVcfNodes
  | LiveDrmNodes
  | LiveDlyNodes
  | LiveRevNodes
  | LiveMixNodes
  | LiveOutNodes;

interface DrumPattern {
  kick: readonly number[];
  snare: readonly number[];
  /** >0 closed hat vel, <0 open metallic hat vel (choked by next closed hat) */
  hat: readonly number[];
  rim: readonly number[];
}

/** 4 selectable 32-step (2-bar x 16th) analog drum grooves for DRM-1 · PULSE */
const LIVE_DRUM_PATTERNS: readonly DrumPattern[] = [
  // 0: 4/4 (Classic Analog House / Electro Club Groove — matches 30s demo)
  {
    kick: [
      1.0, 0, 0, 0, 0.94, 0, 0, 0, 0.98, 0, 0, 0, 0.94, 0, 0, 0.44,
      1.0, 0, 0, 0, 0.94, 0, 0, 0, 0.98, 0, 0, 0, 0.94, 0, 0.56, 0,
    ],
    snare: [
      0, 0, 0, 0, 0.98, 0, 0, 0, 0, 0, 0, 0, 1.0, 0, 0, 0,
      0, 0, 0, 0, 0.98, 0, 0, 0, 0, 0, 0, 0, 1.0, 0, 0, 0.34,
    ],
    hat: [
      0.54, 0.34, -0.92, 0.46, 0.50, 0.32, -0.94, 0.48, 0.56, 0.34, -0.92, 0.46, 0.50, 0.36, -0.96, 0.48,
      0.54, 0.34, -0.92, 0.46, 0.50, 0.32, -0.94, 0.48, 0.56, 0.34, -0.92, 0.46, 0.52, 0.38, -0.96, 0.50,
    ],
    rim: [
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.28, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.32, 0, 0, 0, 0,
    ],
  },
  // 1: TECH (Driving Berlin Acid Techno)
  {
    kick: [
      1.0, 0, 0, 0, 0.98, 0, 0, 0, 1.0, 0, 0, 0, 0.98, 0, 0.62, 0,
      1.0, 0, 0, 0, 0.98, 0, 0, 0, 1.0, 0, 0, 0, 0.98, 0, 0.68, 0,
    ],
    snare: [
      0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 0, 0, 0.96, 0, 0, 0,
      0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 0, 0.46, 0.96, 0, 0, 0,
    ],
    hat: [
      0.42, 0.52, -0.96, 0.54, 0.42, 0.52, -0.98, 0.56, 0.44, 0.54, -0.96, 0.54, 0.42, 0.54, -1.0, 0.60,
      0.42, 0.52, -0.96, 0.54, 0.42, 0.52, -0.98, 0.56, 0.44, 0.54, -0.96, 0.54, 0.44, 0.58, -1.0, 0.62,
    ],
    rim: [
      0, 0, 0, 0.35, 0, 0, 0, 0, 0, 0, 0, 0.35, 0, 0, 0, 0.25,
      0, 0, 0, 0.35, 0, 0, 0, 0, 0, 0, 0, 0.40, 0, 0, 0, 0.30,
    ],
  },
  // 2: BRK (Syncopated Electro Breakbeat)
  {
    kick: [
      1.0, 0, 0, 0, 0, 0, 0.88, 0, 0, 0, 0.96, 0, 0, 0, 0, 0,
      1.0, 0, 0, 0, 0, 0, 0.86, 0, 0, 0, 0.94, 0, 0, 0.62, 0, 0,
    ],
    snare: [
      0, 0, 0, 0, 1.0, 0, 0, 0, 0, 0, 0, 0, 0.98, 0, 0, 0.42,
      0, 0, 0, 0, 1.0, 0, 0, 0.38, 0, 0, 0, 0, 0.98, 0, 0, 0.48,
    ],
    hat: [
      0.72, 0, -0.88, 0.45, 0.68, 0.34, 0.62, 0.40, 0.72, 0, -0.88, 0.44, 0.68, 0.38, 0.64, 0.46,
      0.72, 0, -0.88, 0.45, 0.68, 0.34, 0.62, 0.40, 0.72, 0, 0.62, 0.44, 0.68, 0.38, -0.94, 0.50,
    ],
    rim: [
      0, 0, 0, 0, 0, 0, 0, 0.36, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.38, 0,
    ],
  },
  // 3: DUB (Spacious Dub Techno / Half-Time Pulse)
  {
    kick: [
      1.0, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 0.58, 0,
      1.0, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0.52, 0, 0, 0, 0, 0,
    ],
    snare: [
      0, 0, 0, 0, 0.72, 0, 0, 0.30, 0, 0, 0, 0, 0.92, 0, 0, 0,
      0, 0, 0, 0, 0.74, 0, 0, 0.34, 0, 0, 0, 0, 0.94, 0, 0, 0,
    ],
    hat: [
      0.50, 0, 0.42, 0.30, 0, 0, -0.82, 0.36, 0.52, 0, 0.42, 0.30, 0, 0, -0.86, 0.38,
      0.50, 0, 0.42, 0.30, 0, 0, -0.82, 0.36, 0.52, 0, 0.42, 0.32, 0, 0, -0.88, 0.40,
    ],
    rim: [
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.42, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.44, 0,
    ],
  },
];

const WAVE_TYPES: OscillatorType[] = ['sawtooth', 'square', 'triangle', 'sine'];
const FILTER_MODES: BiquadFilterType[] = ['lowpass', 'bandpass', 'highpass'];

/** Compute analytical ADSR height at elapsed time `dt` since note-on (for smooth release & telemetry). */
function computeEnvLevelAt(
  mod: ModuleInstance,
  node: LiveEnvNodes,
  ctxTime: number
): number {
  const a = Math.max(0.002, mod.params.attack ?? 0.01);
  const d = Math.max(0.01, mod.params.decay ?? 0.22);
  const s = clamp(mod.params.sustain ?? 0.28, 0.001, 1);
  const r = Math.max(0.01, mod.params.release ?? 0.18);
  const peak = clamp(node.lastAccent, 0.1, 1);
  const susLevel = Math.max(0.005, peak * s);

  const dtOn = ctxTime - node.lastTriggerTime;
  if (dtOn < 0) return 0;

  if (ctxTime < node.lastReleaseTime) {
    if (dtOn < a) {
      return lerp(0, peak, dtOn / a);
    }
    const decU = clamp((dtOn - a) / d, 0, 1);
    return peak * Math.pow(susLevel / peak, decU);
  }

  const dtOff = ctxTime - node.lastReleaseTime;
  const relU = clamp(dtOff / r, 0, 1);
  if (relU >= 1) return 0;
  return node.releaseStartLevel * Math.pow(0.001 / Math.max(0.001, node.releaseStartLevel), relU);
}

/**
 * Real-time interactive WebAudio modular synthesizer engine.
 * Only instantiates AudioContext on an explicit user gesture.
 */
export class LiveSynthEngine {
  private ctx: AudioContext | null = null;
  private nodes = new Map<string, LiveModuleNodes>();
  private cableGains = new Map<string, { gain: GainNode; from: AudioNode; to: AudioNode | AudioParam }>();
  private modules: ModuleInstance[] = [];
  private cables: CableConnection[] = [];
  private masterInput: GainNode | null = null;
  private masterComp: DynamicsCompressorNode | null = null;

  private seqTimer: number | null = null;
  private nextStepTime = 0;
  private currentStep16 = 0;
  private activeSeqStep = -1;
  private lastGateHigh = false;
  private lastStepTimestamp = 0;
  private drumNoiseBuf: AudioBuffer | null = null;
  private drumMetalBuf: AudioBuffer | null = null;

  /** Monophonic last-note-priority key stack for computer keyboard audition */
  private heldKeyboardNotes: number[] = [];

  private timeBufL = new Float32Array(2048);
  private timeBufR = new Float32Array(2048);
  private monoBuf = new Float32Array(2048);
  private scopeBuf = new Float32Array(256);
  private spectrumBuf = new Float32Array(LIVE_SPECTRUM_BANDS);
  private peakHoldL = 0;
  private peakHoldR = 0;
  private muted = false;

  public isRunning(): boolean {
    return this.ctx !== null && this.ctx.state === 'running' && !this.muted;
  }

  public isInitialized(): boolean {
    return this.ctx !== null;
  }

  /** Must be called inside a user gesture handler (click/pointerdown/keydown). */
  public async ensureStarted(): Promise<boolean> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return false;
      this.ctx = new AudioCtx({ sampleRate: 48000 });

      // Warm bass-dominant analog studio console mastering bus (post-comp Pultec bass weight = zero pumping!)
      const masterIn = this.ctx.createGain();
      masterIn.gain.value = 0.72;

      const masterHp = this.ctx.createBiquadFilter();
      masterHp.type = 'highpass';
      masterHp.frequency.value = 24;
      masterHp.Q.value = 0.707;

      const masterSatPre = this.ctx.createGain();
      masterSatPre.gain.value = 0.36;
      const masterSat = this.ctx.createWaveShaper();
      masterSat.curve = makeSaturationCurve(0.11);
      masterSat.oversample = '2x';
      const masterSatPost = this.ctx.createGain();
      masterSatPost.gain.value = 2.75;

      this.masterComp = this.ctx.createDynamicsCompressor();
      this.masterComp.threshold.value = -11.5;
      this.masterComp.knee.value = 12;
      this.masterComp.ratio.value = 2.2;
      this.masterComp.attack.value = 0.016;
      this.masterComp.release.value = 0.115;

      const masterLowShelf = this.ctx.createBiquadFilter();
      masterLowShelf.type = 'lowshelf';
      masterLowShelf.frequency.value = 105;
      masterLowShelf.gain.value = 3.8;

      const masterChestBell = this.ctx.createBiquadFilter();
      masterChestBell.type = 'peaking';
      masterChestBell.frequency.value = 72;
      masterChestBell.Q.value = 0.85;
      masterChestBell.gain.value = 1.8;

      const masterPres = this.ctx.createBiquadFilter();
      masterPres.type = 'peaking';
      masterPres.frequency.value = 2100;
      masterPres.Q.value = 0.75;
      masterPres.gain.value = 1.2;

      const masterAir = this.ctx.createBiquadFilter();
      masterAir.type = 'highshelf';
      masterAir.frequency.value = 6800;
      masterAir.gain.value = 0.6;

      const masterUltraLp = this.ctx.createBiquadFilter();
      masterUltraLp.type = 'lowpass';
      masterUltraLp.frequency.value = 16500;
      masterUltraLp.Q.value = 0.707;

      masterIn
        .connect(masterHp)
        .connect(masterSatPre)
        .connect(masterSat)
        .connect(masterSatPost)
        .connect(this.masterComp)
        .connect(masterLowShelf)
        .connect(masterChestBell)
        .connect(masterPres)
        .connect(masterAir)
        .connect(masterUltraLp)
        .connect(this.ctx.destination);

      this.masterInput = masterIn;
      this.initDrumBuffers(this.ctx);
      this.rebuildGraph(this.modules, this.cables);
      this.startSequencerLoop();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.muted = false;
    this.applyAllParams();
    return this.ctx.state === 'running';
  }

  public async togglePower(): Promise<boolean> {
    if (!this.ctx) {
      return this.ensureStarted();
    }
    if (this.ctx.state === 'running' && !this.muted) {
      this.muted = true;
      this.heldKeyboardNotes = [];
      await this.ctx.suspend();
      return false;
    } else {
      this.muted = false;
      await this.ctx.resume();
      return true;
    }
  }

  public syncPatch(modules: ModuleInstance[], cables: CableConnection[]): void {
    this.modules = modules;
    this.cables = cables;
    this.heldKeyboardNotes = [];
    if (!this.ctx) return;
    this.rebuildGraph(modules, cables);
  }

  public updateParam(moduleId: string, paramId: string, value: number): void {
    const mod = this.modules.find((m) => m.id === moduleId);
    if (mod) {
      mod.params[paramId] = value;
    }
    if (!this.ctx) return;
    const node = this.nodes.get(moduleId);
    if (node && mod) {
      this.applyModuleParams(mod, node);
    }
    if (mod?.type === 'seq' && paramId === 'running') {
      this.updateVcoVcaModes();
    }
  }

  public triggerManualEnv(moduleId: string): void {
    if (!this.ctx) return;
    const mod = this.modules.find((m) => m.id === moduleId);
    const node = this.nodes.get(moduleId);
    if (!mod || !node || node.type !== 'env') return;
    const now = this.ctx.currentTime;
    this.scheduleEnvGate(mod, node, now, now + 0.24, 1.0);
    this.pulseConnectedVcas(
      now,
      now + 0.24,
      mod.params.attack ?? 0.01,
      mod.params.decay ?? 0.22,
      mod.params.sustain ?? 0.28,
      mod.params.release ?? 0.18,
      1.0
    );
  }

  /**
   * Fires a live analog drum voice ('kick' | 'snare' | 'hat') when clicking BD / SD / HH pads on DRM-1.
   * Wakes WebAudio behind user gesture if not yet running.
   */
  public triggerDrumHit(moduleId: string, voice: 'kick' | 'snare' | 'hat'): void {
    if (!this.ctx) {
      void this.ensureStarted().then((ok) => {
        if (ok) this.fireLiveDrumVoice(moduleId, voice);
      });
      return;
    }
    if (this.ctx.state === 'suspended') {
      this.muted = false;
      void this.ctx.resume().then(() => this.fireLiveDrumVoice(moduleId, voice));
      return;
    }
    this.fireLiveDrumVoice(moduleId, voice);
  }

  private fireLiveDrumVoice(moduleId: string, voice: 'kick' | 'snare' | 'hat'): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const mod = this.modules.find((m) => m.id === moduleId) ?? this.modules.find((m) => m.type === 'drm');
    if (!mod) return;
    const node = this.nodes.get(mod.id);
    if (!node || node.type !== 'drm') return;
    const now = ctx.currentTime;
    if (voice === 'kick') {
      this.scheduleLiveKick(node, now, 1.0, mod.params.punch ?? 0.78);
    } else if (voice === 'snare') {
      this.scheduleLiveSnare(node, now, 1.0, mod.params.snare ?? 0.74);
    } else {
      this.scheduleLiveHat(node, now, 0.96, true, 0.12);
    }
  }

  private initDrumBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const rand = createPrng(0x90908080);

    const noiseLen = Math.floor(sr * 0.6);
    const noiseBuf = ctx.createBuffer(1, noiseLen, sr);
    const nData = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      nData[i] = rand() * 2 - 1;
    }

    const metalLen = Math.floor(sr * 0.5);
    const metalBuf = ctx.createBuffer(1, metalLen, sr);
    const mData = metalBuf.getChannelData(0);
    const freqs = [304, 417, 543, 681, 837, 1022];
    const phases = freqs.map(() => rand() * Math.PI * 2);
    const twoPiOverSr = (2 * Math.PI) / sr;
    for (let i = 0; i < metalLen; i++) {
      let sum = 0;
      for (let k = 0; k < freqs.length; k++) {
        const s = Math.sin(phases[k] + i * freqs[k] * twoPiOverSr);
        sum += s >= 0 ? 1 : -1;
      }
      const metal = sum / freqs.length;
      const air = (rand() * 2 - 1) * 0.45;
      mData[i] = metal * 0.72 + air * 0.38;
    }

    this.drumNoiseBuf = noiseBuf;
    this.drumMetalBuf = metalBuf;
  }

  /**
   * Auditions a MIDI note from the interactive computer keyboard (called on keydown).
   * Sets VCO pitch to midiToFreq(midi), triggers connected ENV-1 gates and VCO VCAs smoothly,
   * and holds cleanly at sustain until `releaseKeyboardNote(midi)` is called on keyup.
   */
  public triggerKeyboardNote(midi: number): void {
    // Ignore OS key-repeat while a note is already held
    if (this.heldKeyboardNotes.includes(midi)) return;
    this.heldKeyboardNotes.push(midi);

    if (!this.ctx) {
      // Valid inside keydown user gesture: wake AudioContext and sound the note if still held
      void this.ensureStarted().then((ok) => {
        if (ok && this.heldKeyboardNotes.includes(midi)) {
          const top = this.heldKeyboardNotes[this.heldKeyboardNotes.length - 1];
          this.applyKeyboardNoteOn(top, true);
        }
      });
      return;
    }

    if (this.ctx.state === 'suspended') {
      this.muted = false;
      void this.ctx.resume().then(() => {
        if (this.heldKeyboardNotes.includes(midi)) {
          const top = this.heldKeyboardNotes[this.heldKeyboardNotes.length - 1];
          this.applyKeyboardNoteOn(top, true);
        }
      });
      return;
    }

    this.applyKeyboardNoteOn(midi, true);
  }

  /**
   * Releases a MIDI note started by `triggerKeyboardNote(midi)` (called on keyup).
   * Supports mono legato fallback if another key is still held; releases ENV & VCA cleanly when empty.
   */
  public releaseKeyboardNote(midi: number): void {
    const idx = this.heldKeyboardNotes.indexOf(midi);
    if (idx === -1) return;
    this.heldKeyboardNotes.splice(idx, 1);

    if (!this.ctx || this.ctx.state !== 'running') return;

    if (this.heldKeyboardNotes.length > 0) {
      // Mono last-note-priority legato return to previous held key
      const prevMidi = this.heldKeyboardNotes[this.heldKeyboardNotes.length - 1];
      this.applyKeyboardNoteOn(prevMidi, false);
      return;
    }

    const now = this.ctx.currentTime;
    let releaseTime = 0.16;

    // Release all held ENV modules smoothly from their exact instantaneous level
    for (const mod of this.modules) {
      if (mod.type !== 'env') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'env') continue;
      const curVal = clamp(computeEnvLevelAt(mod, node, now), 0, 1);
      const r = Math.max(0.015, mod.params.release ?? 0.18);
      releaseTime = r;
      const param = node.cvSource.offset;
      param.cancelScheduledValues(now);
      param.setValueAtTime(curVal, now);
      param.linearRampToValueAtTime(0, now + r);
      node.gateHigh = false;
      node.releaseStartLevel = curVal;
      node.lastReleaseTime = now;
    }

    // Release all VCO VCAs smoothly to silence (or back to idle)
    for (const mod of this.modules) {
      if (mod.type !== 'vco') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'vco') continue;
      const g = node.vcaGain.gain;
      const curG = Math.max(0.0001, g.value);
      g.cancelScheduledValues(now);
      g.setValueAtTime(curG, now);
      g.exponentialRampToValueAtTime(0.0001, now + Math.max(0.025, releaseTime));
    }
  }

  private applyKeyboardNoteOn(midi: number, retriggerGate: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const pitchFreq = midiToFreq(midi);

    // 1. Update all VCO pitches smoothly to midiToFreq(midi) + VCO tune/fine offsets
    for (const mod of this.modules) {
      if (mod.type !== 'vco') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'vco') continue;
      node.baseFreq = pitchFreq;
      const semi = mod.params.coarse ?? 0;
      const cents = mod.params.fine ?? 0;
      const f = pitchFreq * Math.pow(2, (semi + cents / 100) / 12);
      const glideTau = retriggerGate ? 0.003 : 0.012;
      node.oscA.frequency.setTargetAtTime(f, now, glideTau);
      node.oscB.frequency.setTargetAtTime(f, now, glideTau);
      node.oscC.frequency.setTargetAtTime(f, now, glideTau);
      node.oscSub.frequency.setTargetAtTime(f * 0.5, now, glideTau);
      node.oscSubSine.frequency.setTargetAtTime(f * 0.5, now, glideTau);
      node.oscSubSq.frequency.setTargetAtTime(f * 0.5, now, glideTau);
      node.oscFundSine.frequency.setTargetAtTime(f, now, glideTau);
      node.oscFundTri.frequency.setTargetAtTime(f, now, glideTau);
      if (retriggerGate) {
        this.triggerBassPunch(node, f, now, 0.48);
      }
    }

    if (!retriggerGate) return;

    // 2. Trigger connected ENV modules (or any ENV module in rack) to Attack -> Decay -> Sustain HOLD
    let envParams = { a: 0.008, d: 0.21, s: 0.34, r: 0.16 };
    let triggeredAny = false;
    const envMods = this.modules.filter((m) => m.type === 'env');
    const connectedEnvs = envMods.filter((m) =>
      this.cables.some((c) => c.fromModuleId === m.id || c.toModuleId === m.id)
    );
    const targetEnvs = connectedEnvs.length > 0 ? connectedEnvs : envMods;

    for (const envMod of targetEnvs) {
      const envNode = this.nodes.get(envMod.id);
      if (!envNode || envNode.type !== 'env') continue;
      const a = Math.max(0.003, envMod.params.attack ?? 0.01);
      const d = Math.max(0.015, envMod.params.decay ?? 0.22);
      const s = clamp(envMod.params.sustain ?? 0.28, 0.01, 1);
      const r = Math.max(0.015, envMod.params.release ?? 0.18);
      if (!triggeredAny) {
        envParams = { a, d, s, r };
        triggeredAny = true;
      }

      const curVal = clamp(computeEnvLevelAt(envMod, envNode, now), 0, 1);
      const param = envNode.cvSource.offset;
      param.cancelScheduledValues(now);
      param.setValueAtTime(curVal, now);
      param.linearRampToValueAtTime(1.0, now + a);
      param.exponentialRampToValueAtTime(Math.max(0.01, s), now + a + d);

      envNode.gateHigh = true;
      envNode.lastTriggerTime = now;
      envNode.lastReleaseTime = Number.POSITIVE_INFINITY;
      envNode.lastAccent = 1.0;
      envNode.releaseStartLevel = Math.max(0.01, s);
    }

    // 3. Smoothly open all VCO VCAs and hold cleanly at sustain until keyup
    const vcaPeak = 0.88;
    const vcaSus = Math.max(0.002, vcaPeak * Math.max(0.36, envParams.s));
    for (const mod of this.modules) {
      if (mod.type !== 'vco') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'vco') continue;
      const g = node.vcaGain.gain;
      const curG = Math.max(0.0001, g.value);
      g.cancelScheduledValues(now);
      g.setValueAtTime(curG, now);
      g.linearRampToValueAtTime(vcaPeak, now + envParams.a);
      g.exponentialRampToValueAtTime(vcaSus, now + envParams.a + envParams.d);
    }
  }

  private rebuildGraph(modules: ModuleInstance[], cables: CableConnection[]): void {
    const ctx = this.ctx;
    if (!ctx) return;

    // Tear down old cables
    for (const entry of this.cableGains.values()) {
      try {
        entry.from.disconnect(entry.gain);
        entry.gain.disconnect();
      } catch {
        // ignore
      }
    }
    this.cableGains.clear();

    // Remove nodes for deleted modules
    const activeIds = new Set(modules.map((m) => m.id));
    for (const [id, node] of this.nodes.entries()) {
      if (!activeIds.has(id)) {
        this.disposeModuleNode(node);
        this.nodes.delete(id);
      }
    }

    // Create missing module nodes
    for (const mod of modules) {
      if (mod.type === 'seq') continue;
      if (!this.nodes.has(mod.id)) {
        const created = this.createModuleNode(mod);
        if (created) this.nodes.set(mod.id, created);
      }
    }

    // Apply all parameters
    this.applyAllParams();

    // Connect all cables
    for (const c of cables) {
      this.connectCable(c);
    }

    // Ensure free-running VCOs have audible gain if no ENV/SEQ gate is driving them
    this.updateVcoVcaModes();
  }

  private createModuleNode(mod: ModuleInstance): LiveModuleNodes | null {
    const ctx = this.ctx!;
    switch (mod.type) {
      case 'vco': {
        // 3-voice warm analog unison cluster + subtle organic drift + dual sub-octave weight
        const oscA = ctx.createOscillator();
        const oscB = ctx.createOscillator();
        const oscC = ctx.createOscillator();
        oscA.detune.value = -0.8;
        oscB.detune.value = -7.2;
        oscC.detune.value = +7.6;

        const driftOsc = ctx.createOscillator();
        driftOsc.type = 'sine';
        driftOsc.frequency.value = 0.21;
        const driftGainB = ctx.createGain();
        const driftGainC = ctx.createGain();
        driftGainB.gain.value = 1.6;
        driftGainC.gain.value = -1.5;
        driftOsc.connect(driftGainB).connect(oscB.detune);
        driftOsc.connect(driftGainC).connect(oscC.detune);

        const gA = ctx.createGain();
        const gB = ctx.createGain();
        const gC = ctx.createGain();
        gA.gain.value = 0.62;
        gB.gain.value = 0.44;
        gC.gain.value = 0.44;

        const panB = ctx.createStereoPanner();
        const panC = ctx.createStereoPanner();
        panB.pan.value = -0.14;
        panC.pan.value = +0.14;

        // Heavy multi-layer mono sub-octave (pure sine rumble + woody tri + lowpassed square punch)
        const oscSub = ctx.createOscillator();
        const oscSubSine = ctx.createOscillator();
        const oscSubSq = ctx.createOscillator();
        oscSub.type = 'triangle';
        oscSubSine.type = 'sine';
        oscSubSq.type = 'square';

        const subSqLp = ctx.createBiquadFilter();
        subSqLp.type = 'lowpass';
        subSqLp.frequency.value = 420;
        subSqLp.Q.value = 0.85;

        const subWeight = mod.params.sub ?? 0.52;
        const subGain = ctx.createGain();
        const subSineGain = ctx.createGain();
        const subSqGain = ctx.createGain();
        subGain.gain.value = subWeight * 0.30;
        subSineGain.gain.value = subWeight * 0.56;
        subSqGain.gain.value = subWeight * 0.36;

        // Dedicated saturated fundamental bass core (1x, 73–146 Hz) for massive chest weight!
        const oscFundSine = ctx.createOscillator();
        const oscFundTri = ctx.createOscillator();
        oscFundSine.type = 'sine';
        oscFundTri.type = 'triangle';
        const gFundSine = ctx.createGain();
        const gFundTri = ctx.createGain();
        gFundSine.gain.value = 0.32;
        gFundTri.gain.value = 0.18;
        const fundSat = ctx.createWaveShaper();
        fundSat.curve = makeSaturationCurve(0.24);
        fundSat.oversample = '2x';
        const gFundOut = ctx.createGain();
        gFundOut.gain.value = 0.42;
        oscFundSine.connect(gFundSine).connect(fundSat);
        oscFundTri.connect(gFundTri).connect(fundSat);
        fundSat.connect(gFundOut);

        // Dedicated pitch-envelope analog bass punch layer (25ms 1.88x -> 1.0x thump on note attacks)
        const oscPunch = ctx.createOscillator();
        oscPunch.type = 'sine';
        const punchGain = ctx.createGain();
        punchGain.gain.value = 0.0;
        oscPunch.connect(punchGain);

        const fmGain = ctx.createGain();
        fmGain.gain.value = (mod.params.fmAmt ?? 0.12) * 340;
        fmGain.connect(oscA.frequency);
        fmGain.connect(oscB.frequency);
        fmGain.connect(oscC.frequency);

        const fmSubGain = ctx.createGain();
        fmSubGain.gain.value = 0.5;
        fmGain.connect(fmSubGain);
        fmSubGain.connect(oscSub.frequency);
        fmSubGain.connect(oscSubSine.frequency);
        fmSubGain.connect(oscSubSq.frequency);

        const sum = ctx.createGain();
        sum.gain.value = 0.46;
        oscA.connect(gA).connect(sum);
        oscB.connect(gB).connect(panB).connect(sum);
        oscC.connect(gC).connect(panC).connect(sum);
        oscSub.connect(subGain).connect(sum);
        oscSubSine.connect(subSineGain).connect(sum);
        oscSubSq.connect(subSqLp).connect(subSqGain).connect(sum);
        gFundOut.connect(sum);

        const vcaGain = ctx.createGain();
        vcaGain.gain.value = 0.0;
        sum.connect(vcaGain);

        const outNode = ctx.createGain();
        outNode.gain.value = 1;
        vcaGain.connect(outNode);
        punchGain.connect(outNode);

        // Dedicated lush sub output jack
        const subOutNode = ctx.createGain();
        subOutNode.gain.value = 0.55;
        oscSub.connect(subOutNode);
        oscSubSine.connect(subOutNode);

        oscA.start();
        oscB.start();
        oscC.start();
        driftOsc.start();
        oscSub.start();
        oscSubSine.start();
        oscSubSq.start();
        oscFundSine.start();
        oscFundTri.start();
        oscPunch.start();

        return {
          type: 'vco',
          oscA,
          oscB,
          oscC,
          driftOsc,
          oscSub,
          oscSubSine,
          oscSubSq,
          oscFundSine,
          oscFundTri,
          oscPunch,
          punchGain,
          subGain,
          subSineGain,
          subSqGain,
          fmGain,
          fmSubGain,
          vcaGain,
          outNode,
          subOutNode,
          baseFreq: midiToFreq(38),
        };
      }

      case 'lfo': {
        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        oscGain.gain.value = 1;

        // Seeded S&H stepped noise buffer looping
        const shLen = ctx.sampleRate * 4;
        const shBuf = ctx.createBuffer(1, shLen, ctx.sampleRate);
        const shData = shBuf.getChannelData(0);
        const rand = createPrng(0x1f0cafe);
        const stepSamps = Math.floor(ctx.sampleRate * 0.25);
        let held = 0;
        for (let i = 0; i < shLen; i++) {
          if (i % stepSamps === 0) held = rand() * 2 - 1;
          shData[i] = held;
        }
        const shSource = ctx.createBufferSource();
        shSource.buffer = shBuf;
        shSource.loop = true;
        const shGain = ctx.createGain();
        shGain.gain.value = 0;

        const depthGain = ctx.createGain();
        depthGain.gain.value = mod.params.depth ?? 0.65;
        const outNode = ctx.createGain();
        const invGain = ctx.createGain();
        invGain.gain.value = -1;
        const invNode = ctx.createGain();

        osc.connect(oscGain).connect(depthGain);
        shSource.connect(shGain).connect(depthGain);
        depthGain.connect(outNode);
        depthGain.connect(invGain).connect(invNode);

        osc.start();
        shSource.start();

        return {
          type: 'lfo',
          osc,
          shSource,
          shGain,
          oscGain,
          depthGain,
          invGain,
          outNode,
          invNode,
          phase: 0,
          lastVal: 0,
        };
      }

      case 'env': {
        const cvSource = ctx.createConstantSource();
        cvSource.offset.value = 0;
        const outNode = ctx.createGain();
        outNode.gain.value = 1;
        cvSource.connect(outNode);
        cvSource.start();
        return {
          type: 'env',
          cvSource,
          outNode,
          level: 0,
          gateHigh: false,
          lastTriggerTime: -10,
          lastReleaseTime: -10,
          lastAccent: 1.0,
          releaseStartLevel: 0,
        };
      }

      case 'vcf': {
        // Creamy parallel bass-preserving analog drive + cascaded 24dB/oct resonant ladder
        const initDrive = mod.params.drive ?? 0.28;
        const inNode = ctx.createGain();

        const preDrive = ctx.createGain();
        preDrive.gain.value = 0.72 + initDrive * 0.48;

        const drive = ctx.createWaveShaper();
        drive.curve = makeSaturationCurve(initDrive);
        drive.oversample = '2x';

        const f1 = ctx.createBiquadFilter();
        const f2 = ctx.createBiquadFilter();
        f1.type = 'lowpass';
        f2.type = 'lowpass';

        const interPre = ctx.createGain();
        interPre.gain.value = 0.52;
        const interSat = ctx.createWaveShaper();
        interSat.curve = makeSaturationCurve(initDrive * 0.36);
        interSat.oversample = '2x';
        const interPost = ctx.createGain();
        interPost.gain.value = 1.85;

        const ladderGain = ctx.createGain();
        ladderGain.gain.value = 1.85;

        // Muscular parallel bass-preserving warm path (active in LP24 mode, grows substantially with RESO)
        const bassPre = ctx.createGain();
        bassPre.gain.value = 0.60;
        const bassSat = ctx.createWaveShaper();
        bassSat.curve = makeSaturationCurve(0.24);
        bassSat.oversample = '2x';

        const bassLp = ctx.createBiquadFilter();
        bassLp.type = 'lowpass';
        bassLp.frequency.value = 185;
        bassLp.Q.value = 0.84;

        const bassGain = ctx.createGain();
        bassGain.gain.value = 0.64;

        const rumbleHp = ctx.createBiquadFilter();
        rumbleHp.type = 'highpass';
        rumbleHp.frequency.value = 24;
        rumbleHp.Q.value = 0.707;

        const cvIn = ctx.createGain();
        cvIn.gain.value = (mod.params.cvAmt ?? 0.7) * 3650;
        cvIn.connect(f1.detune);
        cvIn.connect(f2.detune);

        const outNode = ctx.createGain();
        inNode
          .connect(preDrive)
          .connect(drive)
          .connect(f1)
          .connect(interPre)
          .connect(interSat)
          .connect(interPost)
          .connect(f2)
          .connect(ladderGain)
          .connect(rumbleHp);

        inNode.connect(bassPre).connect(bassSat).connect(bassLp).connect(bassGain).connect(rumbleHp);
        rumbleHp.connect(outNode);

        return {
          type: 'vcf',
          inNode,
          preDrive,
          drive,
          f1,
          interSat,
          f2,
          ladderGain,
          bassSat,
          bassLp,
          bassGain,
          rumbleHp,
          cvIn,
          outNode,
          lastDrive: initDrive,
        };
      }

      case 'drm': {
        // Club-grade patchable 909/808 analog drum engine (separate Kick saturation & headroom-staged Top-Kit!)
        const kickBus = ctx.createGain();
        kickBus.gain.value = 1.0;

        const topBus = ctx.createGain();
        topBus.gain.value = 1.0;
        const topPre = ctx.createGain();
        topPre.gain.value = 0.28;
        const topSat = ctx.createWaveShaper();
        topSat.curve = makeSaturationCurve(0.36);
        topSat.oversample = '2x';
        const topAntiAlias = ctx.createBiquadFilter();
        topAntiAlias.type = 'lowpass';
        topAntiAlias.frequency.value = 13500;
        topAntiAlias.Q.value = 0.707;
        const topPost = ctx.createGain();
        topPost.gain.value = 2.8;

        const hatsGain = ctx.createGain();
        hatsGain.gain.value = (mod.params.hats ?? 0.70) * 1.82;
        hatsGain.connect(topBus);

        const drivePre = ctx.createGain();
        drivePre.gain.value = 0.54;
        const drive = ctx.createWaveShaper();
        drive.curve = makeSaturationCurve(0.26);
        drive.oversample = '2x';
        const drivePost = ctx.createGain();
        drivePost.gain.value = 1.78;

        const outNode = ctx.createGain();
        outNode.gain.value = 1.0;

        kickBus.connect(drivePre).connect(drive).connect(drivePost).connect(outNode);
        topBus.connect(topPre).connect(topSat).connect(topAntiAlias).connect(topPost).connect(outNode);

        // Crisp stereo studio room chamber tap for snare/clap crack
        const snareRoomSend = ctx.createGain();
        snareRoomSend.gain.value = 1.9;
        const roomHp = ctx.createBiquadFilter();
        roomHp.type = 'highpass';
        roomHp.frequency.value = 320;
        const roomConv = ctx.createConvolver();
        roomConv.buffer = generateChamberImpulse(ctx, 1.25, 5600, 0x909c1a9);
        snareRoomSend.connect(roomHp).connect(roomConv).connect(outNode);

        return {
          type: 'drm',
          kickBus,
          topBus,
          hatsGain,
          snareRoomSend,
          drivePre,
          drive,
          drivePost,
          outNode,
          lastKickTime: -10,
          lastSnareTime: -10,
          lastHatTime: -10,
          lastKickVel: 0,
          lastSnareVel: 0,
          lastHatVel: 0,
          lastHatOpen: false,
          openHatEnv: null,
        };
      }

      case 'dly': {
        // Stereo-modulated BBD/tape ping-pong echo with passive feedback tape saturation
        const inNode = ctx.createGain();
        const dlyInL = ctx.createGain();
        const dlyInR = ctx.createGain();
        dlyInL.channelCount = 1;
        dlyInL.channelCountMode = 'explicit';
        dlyInR.channelCount = 1;
        dlyInR.channelCountMode = 'explicit';
        dlyInL.gain.value = 1.0;
        dlyInR.gain.value = 0.16;

        const delayL = ctx.createDelay(1.0);
        const delayR = ctx.createDelay(1.0);

        // Internal analog tape wow & flutter LFOs (opposite polarity across L/R for lush stereo)
        const wowOsc = ctx.createOscillator();
        wowOsc.type = 'sine';
        wowOsc.frequency.value = 0.37;
        const wowDepthL = ctx.createGain();
        const wowDepthR = ctx.createGain();
        wowDepthL.gain.value = 0.0014;
        wowDepthR.gain.value = -0.0014;
        wowOsc.connect(wowDepthL).connect(delayL.delayTime);
        wowOsc.connect(wowDepthR).connect(delayR.delayTime);

        const flutterOsc = ctx.createOscillator();
        flutterOsc.type = 'sine';
        flutterOsc.frequency.value = 4.3;
        const flutterDepthL = ctx.createGain();
        const flutterDepthR = ctx.createGain();
        flutterDepthL.gain.value = 0.00016;
        flutterDepthR.gain.value = -0.00014;
        flutterOsc.connect(flutterDepthL).connect(delayL.delayTime);
        flutterOsc.connect(flutterDepthR).connect(delayR.delayTime);

        const hpL = ctx.createBiquadFilter();
        const hpR = ctx.createBiquadFilter();
        hpL.type = 'highpass';
        hpR.type = 'highpass';
        hpL.frequency.value = 165;
        hpR.frequency.value = 165;

        const toneL = ctx.createBiquadFilter();
        const toneR = ctx.createBiquadFilter();
        toneL.type = 'lowpass';
        toneR.type = 'lowpass';
        toneL.Q.value = 0.92;
        toneR.Q.value = 0.92;

        const satL = ctx.createWaveShaper();
        const satR = ctx.createWaveShaper();
        satL.curve = makeTapeFeedbackCurve(0.36);
        satR.curve = makeTapeFeedbackCurve(0.36);
        satL.oversample = '2x';
        satR.oversample = '2x';

        const fbL = ctx.createGain();
        const fbR = ctx.createGain();
        const dryGain = ctx.createGain();
        const wetGain = ctx.createGain();
        const outNode = ctx.createGain();
        const merger = ctx.createChannelMerger(2);

        inNode.connect(dryGain).connect(outNode);
        inNode.connect(dlyInL).connect(delayL);
        inNode.connect(dlyInR).connect(delayR);
        delayL.connect(hpL).connect(toneL).connect(satL);
        delayR.connect(hpR).connect(toneR).connect(satR);
        satL.connect(fbL).connect(delayR);
        satR.connect(fbR).connect(delayL);
        satL.connect(merger, 0, 0);
        satR.connect(merger, 0, 1);
        merger.connect(wetGain).connect(outNode);

        const timeCvGain = ctx.createGain();
        timeCvGain.gain.value = 0.08;
        timeCvGain.connect(delayL.delayTime);
        timeCvGain.connect(delayR.delayTime);

        wowOsc.start();
        flutterOsc.start();

        return {
          type: 'dly',
          inNode,
          delayL,
          delayR,
          wowOsc,
          flutterOsc,
          hpL,
          hpR,
          toneL,
          toneR,
          satL,
          satR,
          fbL,
          fbR,
          dryGain,
          wetGain,
          timeCvGain,
          outNode,
        };
      }

      case 'rev': {
        const inNode = ctx.createGain();
        const preHp = ctx.createBiquadFilter();
        preHp.type = 'highpass';
        preHp.frequency.value = 170;
        preHp.Q.value = 0.707;

        const convolver = ctx.createConvolver();
        const size = mod.params.size ?? 2.2;
        const damp = mod.params.damp ?? 4400;
        convolver.buffer = generateChamberImpulse(ctx, size, damp, 0x51a7c4e1);

        const dryGain = ctx.createGain();
        const wetGain = ctx.createGain();
        const outNode = ctx.createGain();

        inNode.connect(dryGain).connect(outNode);
        inNode.connect(preHp).connect(convolver).connect(wetGain).connect(outNode);

        return {
          type: 'rev',
          inNode,
          preHp,
          convolver,
          dryGain,
          wetGain,
          outNode,
          lastSize: size,
          lastDamp: damp,
        };
      }

      case 'mix': {
        const chGains: [GainNode, GainNode, GainNode, GainNode] = [
          ctx.createGain(),
          ctx.createGain(),
          ctx.createGain(),
          ctx.createGain(),
        ];
        const outNode = ctx.createGain();
        for (const g of chGains) g.connect(outNode);
        return { type: 'mix', chGains, outNode };
      }

      case 'out': {
        const inL = ctx.createGain();
        const inR = ctx.createGain();
        const masterGain = ctx.createGain();
        const splitter = ctx.createChannelSplitter(2);
        const analyserL = ctx.createAnalyser();
        const analyserR = ctx.createAnalyser();
        analyserL.fftSize = 2048;
        analyserR.fftSize = 2048;
        analyserL.smoothingTimeConstant = 0.72;
        analyserR.smoothingTimeConstant = 0.72;

        inL.connect(masterGain);
        inR.connect(masterGain);
        masterGain.connect(this.masterInput ?? this.masterComp!);
        masterGain.connect(splitter);
        splitter.connect(analyserL, 0);
        splitter.connect(analyserR, 1);

        return { type: 'out', inL, inR, masterGain, analyserL, analyserR };
      }

      default:
        return null;
    }
  }

  private disposeModuleNode(node: LiveModuleNodes): void {
    try {
      if (node.type === 'vco') {
        node.oscA.stop();
        node.oscB.stop();
        node.oscC.stop();
        node.driftOsc.stop();
        node.oscSub.stop();
        node.oscSubSine.stop();
        node.oscSubSq.stop();
        node.oscFundSine.stop();
        node.oscFundTri.stop();
        node.oscPunch.stop();
        node.outNode.disconnect();
        node.subOutNode.disconnect();
      } else if (node.type === 'lfo') {
        node.osc.stop();
        node.shSource.stop();
        node.outNode.disconnect();
        node.invNode.disconnect();
      } else if (node.type === 'env') {
        node.cvSource.stop();
        node.outNode.disconnect();
      } else if (node.type === 'dly') {
        node.wowOsc.stop();
        node.flutterOsc.stop();
        node.outNode.disconnect();
      } else if (node.type === 'out') {
        node.masterGain.disconnect();
      } else {
        node.outNode.disconnect();
      }
    } catch {
      // ignore
    }
  }

  private applyAllParams(): void {
    for (const mod of this.modules) {
      const node = this.nodes.get(mod.id);
      if (node) this.applyModuleParams(mod, node);
    }
  }

  private applyModuleParams(mod: ModuleInstance, node: LiveModuleNodes): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const p = mod.params;

    switch (node.type) {
      case 'vco': {
        const wave = WAVE_TYPES[Math.round(p.wave ?? 0)] ?? 'sawtooth';
        node.oscA.type = wave;
        node.oscB.type = wave;
        node.oscC.type = wave;
        const semi = p.coarse ?? 0;
        const cents = p.fine ?? 0;
        const mult = Math.pow(2, (semi + cents / 100) / 12);
        const f = node.baseFreq * mult;
        node.oscA.frequency.setTargetAtTime(f, now, 0.008);
        node.oscB.frequency.setTargetAtTime(f, now, 0.008);
        node.oscC.frequency.setTargetAtTime(f, now, 0.008);
        node.oscSub.frequency.setTargetAtTime(f * 0.5, now, 0.008);
        node.oscSubSine.frequency.setTargetAtTime(f * 0.5, now, 0.008);
        node.oscSubSq.frequency.setTargetAtTime(f * 0.5, now, 0.008);
        node.oscFundSine.frequency.setTargetAtTime(f, now, 0.008);
        node.oscFundTri.frequency.setTargetAtTime(f, now, 0.008);
        const subW = clamp(p.sub ?? 0.52, 0, 1);
        node.subGain.gain.setTargetAtTime(subW * 0.30, now, 0.015);
        node.subSineGain.gain.setTargetAtTime(subW * 0.56, now, 0.015);
        node.subSqGain.gain.setTargetAtTime(subW * 0.36, now, 0.015);
        node.fmGain.gain.setTargetAtTime((p.fmAmt ?? 0.12) * 340, now, 0.015);
        break;
      }

      case 'lfo': {
        const wIdx = Math.round(p.wave ?? 0);
        const isSH = wIdx === 3;
        node.oscGain.gain.setTargetAtTime(isSH ? 0 : 1, now, 0.01);
        node.shGain.gain.setTargetAtTime(isSH ? 1 : 0, now, 0.01);
        if (!isSH) {
          const types: OscillatorType[] = ['sine', 'triangle', 'sawtooth'];
          node.osc.type = types[wIdx] ?? 'sine';
        }
        node.osc.frequency.setTargetAtTime(p.rate ?? 0.55, now, 0.02);
        node.shSource.playbackRate.setTargetAtTime(Math.max(0.2, (p.rate ?? 0.55) * 0.7), now, 0.02);
        node.depthGain.gain.setTargetAtTime(p.depth ?? 0.65, now, 0.02);
        break;
      }

      case 'vcf': {
        const modeIdx = Math.round(p.mode ?? 0);
        const mode = FILTER_MODES[modeIdx] ?? 'lowpass';
        const cut = p.cutoff ?? 520;
        const reso = clamp(p.reso ?? 0.36, 0, 0.95);
        const driveAmt = clamp(p.drive ?? 0.28, 0, 1);

        node.f1.type = mode;
        node.f2.type = mode === 'lowpass' ? 'lowpass' : 'allpass';
        node.f1.frequency.setTargetAtTime(cut, now, 0.012);
        node.f2.frequency.setTargetAtTime(cut, now, 0.012);

        if (mode === 'lowpass') {
          node.f1.Q.setTargetAtTime(0.72 + reso * reso * 10.2, now, 0.012);
          node.f2.Q.setTargetAtTime(0.72 + reso * reso * 3.8, now, 0.012);
          node.bassGain.gain.setTargetAtTime(0.40 + reso * 0.46, now, 0.015);
        } else if (mode === 'bandpass') {
          node.f1.Q.setTargetAtTime(0.9 + reso * 7.5, now, 0.012);
          node.f2.Q.setTargetAtTime(0.707, now, 0.012);
          node.bassGain.gain.setTargetAtTime(0, now, 0.015);
        } else {
          node.f1.Q.setTargetAtTime(0.72 + reso * reso * 8.5, now, 0.012);
          node.f2.Q.setTargetAtTime(0.707, now, 0.012);
          node.bassGain.gain.setTargetAtTime(0, now, 0.015);
        }

        node.preDrive.gain.setTargetAtTime(0.72 + driveAmt * 0.48, now, 0.015);
        node.cvIn.gain.setTargetAtTime((p.cvAmt ?? 0.7) * 3650, now, 0.015);
        if (Math.abs(driveAmt - node.lastDrive) > 0.015) {
          node.drive.curve = makeSaturationCurve(driveAmt);
          node.interSat.curve = makeSaturationCurve(driveAmt * 0.36);
          node.lastDrive = driveAmt;
        }
        break;
      }

      case 'drm': {
        node.hatsGain.gain.setTargetAtTime(clamp(p.hats ?? 0.70, 0, 1) * 1.82, now, 0.015);
        break;
      }

      case 'dly': {
        const sec = clamp((p.time ?? 375) / 1000, 0.04, 0.95);
        node.delayL.delayTime.setTargetAtTime(sec, now, 0.03);
        node.delayR.delayTime.setTargetAtTime(sec * 1.032, now, 0.03);
        const fb = clamp(p.feedback ?? 0.44, 0, 0.88);
        node.fbL.gain.setTargetAtTime(fb, now, 0.02);
        node.fbR.gain.setTargetAtTime(fb, now, 0.02);
        const tone = p.tone ?? 3100;
        node.toneL.frequency.setTargetAtTime(tone, now, 0.02);
        node.toneR.frequency.setTargetAtTime(tone * 0.9, now, 0.02);
        const mix = clamp(p.mix ?? 0.85, 0, 1);
        node.dryGain.gain.setTargetAtTime(1 - mix, now, 0.02);
        node.wetGain.gain.setTargetAtTime(mix * 1.48, now, 0.02);
        break;
      }

      case 'rev': {
        const size = p.size ?? 2.1;
        const damp = p.damp ?? 4200;
        if (Math.abs(size - node.lastSize) > 0.12 || Math.abs(damp - node.lastDamp) > 300) {
          node.convolver.buffer = generateChamberImpulse(ctx, size, damp, 0x51a7c4e1);
          node.lastSize = size;
          node.lastDamp = damp;
        }
        const mix = clamp(p.mix ?? 0.82, 0, 1);
        node.dryGain.gain.setTargetAtTime(1 - mix, now, 0.02);
        node.wetGain.gain.setTargetAtTime(mix * 1.72, now, 0.02);
        break;
      }

      case 'mix': {
        node.chGains[0].gain.setTargetAtTime((p.ch1 ?? 0.84) * 1.02, now, 0.015);
        node.chGains[1].gain.setTargetAtTime((p.ch2 ?? 0.56) * 0.96, now, 0.015);
        node.chGains[2].gain.setTargetAtTime((p.ch3 ?? 0.42) * 0.96, now, 0.015);
        node.chGains[3].gain.setTargetAtTime((p.ch4 ?? 0.88) * 1.15, now, 0.015);
        break;
      }

      case 'out': {
        node.masterGain.gain.setTargetAtTime((p.volume ?? 0.82) * 0.82, now, 0.015);
        break;
      }
    }
  }

  private getOutputAudioNode(moduleId: string, jackId: string): AudioNode | null {
    const node = this.nodes.get(moduleId);
    if (!node) return null;
    if (node.type === 'vco') {
      return jackId === 'subOut' ? node.subOutNode : node.outNode;
    }
    if (node.type === 'lfo') {
      return jackId === 'inv' ? node.invNode : node.outNode;
    }
    if (node.type === 'out') return null;
    return node.outNode;
  }

  private getInputAudioTarget(moduleId: string, jackId: string): AudioNode | null {
    const node = this.nodes.get(moduleId);
    if (!node) return null;
    switch (node.type) {
      case 'vco':
        return jackId === 'fm' ? node.fmGain : null;
      case 'vcf':
        return jackId === 'cv' ? node.cvIn : node.inNode;
      case 'dly':
        return jackId === 'timeCv' ? node.timeCvGain : node.inNode;
      case 'rev':
        return node.inNode;
      case 'mix': {
        const idx = jackId === 'ch1' ? 0 : jackId === 'ch2' ? 1 : jackId === 'ch3' ? 2 : 3;
        return node.chGains[idx];
      }
      case 'out':
        return jackId === 'inR' ? node.inR : node.inL;
      default:
        return null;
    }
  }

  private connectCable(c: CableConnection): void {
    const ctx = this.ctx;
    if (!ctx) return;
    // SEQ pitch/gate routing is handled directly in the lookahead clock scheduler
    if (c.fromModuleId.startsWith('seq') || this.modules.find((m) => m.id === c.fromModuleId)?.type === 'seq') {
      return;
    }
    const src = this.getOutputAudioNode(c.fromModuleId, c.fromJackId);
    const dst = this.getInputAudioTarget(c.toModuleId, c.toJackId);
    if (!src || !dst) return;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.008);
    src.connect(g);
    g.connect(dst);
    this.cableGains.set(c.id, { gain: g, from: src, to: dst });
  }

  private updateVcoVcaModes(): void {
    const ctx = this.ctx;
    if (!ctx || this.heldKeyboardNotes.length > 0) return;
    const seqRunning = this.modules.some((m) => m.type === 'seq' && (m.params.running ?? 0) > 0.5);
    const hasGate = this.cables.some((c) => {
      const from = this.modules.find((m) => m.id === c.fromModuleId);
      return from?.type === 'seq' && (c.fromJackId === 'gate' || c.fromJackId === 'clk');
    });
    for (const mod of this.modules) {
      if (mod.type !== 'vco') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'vco') continue;
      if (!seqRunning && !hasGate) {
        const isPatchedOut = this.cables.some((c) => c.fromModuleId === mod.id);
        node.vcaGain.gain.setTargetAtTime(isPatchedOut ? 0.42 : 0, ctx.currentTime, 0.04);
      } else if (!seqRunning) {
        node.vcaGain.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      }
    }
  }

  private startSequencerLoop(): void {
    if (this.seqTimer !== null) return;
    const lookaheadMs = 25;
    const scheduleAheadSec = 0.1;

    const tick = () => {
      const ctx = this.ctx;
      if (!ctx || ctx.state !== 'running') return;
      const seq = this.modules.find((m) => m.type === 'seq');
      if (!seq || (seq.params.running ?? 0) < 0.5) {
        this.activeSeqStep = -1;
        this.lastGateHigh = false;
        this.nextStepTime = ctx.currentTime + 0.02;
        return;
      }

      const bpm = clamp(seq.params.bpm ?? 120, 40, 220);
      const step16Dur = 60 / bpm / 4; // 16th-note clock resolution (0.125s @ 120 BPM)
      if (this.nextStepTime < ctx.currentTime - 0.15) {
        this.nextStepTime = ctx.currentTime + 0.02;
      }

      while (this.nextStepTime < ctx.currentTime + scheduleAheadSec) {
        if (this.currentStep16 % 2 === 0) {
          this.scheduleSequencerStep(seq, (this.currentStep16 >> 1) % 8, this.nextStepTime, step16Dur * 2);
        }
        this.scheduleDrumStep(seq, this.currentStep16, this.nextStepTime);
        this.currentStep16 = (this.currentStep16 + 1) % 32;
        this.nextStepTime += step16Dur;
      }
    };

    this.seqTimer = window.setInterval(tick, lookaheadMs);
  }

  private scheduleDrumStep(seq: ModuleInstance, step16: number, time: number): void {
    for (const c of this.cables) {
      if (
        c.fromModuleId === seq.id &&
        (c.fromJackId === 'clk' || c.fromJackId === 'gate') &&
        c.toJackId === 'clk'
      ) {
        const drmMod = this.modules.find((m) => m.id === c.toModuleId);
        const drmNode = this.nodes.get(c.toModuleId);
        if (!drmMod || !drmNode || drmNode.type !== 'drm') continue;

        const patIdx = clamp(Math.round(drmMod.params.pattern ?? 0), 0, LIVE_DRUM_PATTERNS.length - 1);
        const pat = LIVE_DRUM_PATTERNS[patIdx];
        const punchAmt = clamp(drmMod.params.punch ?? 0.78, 0, 1);
        const snareAmt = clamp(drmMod.params.snare ?? 0.74, 0, 1);

        const kickVel = pat.kick[step16];
        if (kickVel > 0) {
          this.scheduleLiveKick(drmNode, time, kickVel, punchAmt);
          // Subtle live club sidechain duck on VCO outNode when kick hits strongly & drums are patched out
          if (kickVel >= 0.7 && this.cables.some((x) => x.fromModuleId === drmMod.id)) {
            this.duckLiveVcosForKick(time);
          }
        }

        const snareVel = pat.snare[step16];
        if (snareVel > 0) {
          this.scheduleLiveSnare(drmNode, time, snareVel, snareAmt);
        }

        const hatRaw = pat.hat[step16];
        if (hatRaw !== 0) {
          const isOpen = hatRaw < 0;
          const pan = isOpen ? 0.24 : step16 % 2 === 0 ? -0.20 : 0.18;
          this.scheduleLiveHat(drmNode, time, Math.abs(hatRaw), isOpen, pan);
        }

        const rimVel = pat.rim[step16];
        if (rimVel > 0) {
          this.scheduleLiveRim(drmNode, time, rimVel);
        }
      }
    }
  }

  private duckLiveVcosForKick(time: number): void {
    for (const mod of this.modules) {
      if (mod.type !== 'vco') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'vco') continue;
      const g = node.outNode.gain;
      g.cancelScheduledValues(time);
      g.setValueAtTime(1.0, time);
      g.linearRampToValueAtTime(0.68, time + 0.004);
      g.setValueAtTime(0.68, time + 0.018);
      g.linearRampToValueAtTime(1.0, time + 0.088);
    }
  }

  private scheduleLiveKick(node: LiveDrmNodes, time: number, velocity: number, punchAmt: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.drumNoiseBuf) return;
    const lvl = velocity * (0.45 + punchAmt * 0.75);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(172, time);
    osc.frequency.exponentialRampToValueAtTime(52, time + 0.030);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.140);

    const bodyEnv = ctx.createGain();
    bodyEnv.gain.setValueAtTime(0.0001, time);
    bodyEnv.gain.linearRampToValueAtTime(1.15 * lvl, time + 0.0018);
    bodyEnv.gain.exponentialRampToValueAtTime(0.58 * lvl, time + 0.055);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.245);
    osc.connect(bodyEnv).connect(node.kickBus);
    osc.start(time);
    osc.stop(time + 0.255);

    const clickSrc = ctx.createBufferSource();
    clickSrc.buffer = this.drumNoiseBuf;
    const clickBp = ctx.createBiquadFilter();
    clickBp.type = 'bandpass';
    clickBp.frequency.setValueAtTime(2300, time);
    clickBp.Q.setValueAtTime(1.15, time);
    const clickEnv = ctx.createGain();
    clickEnv.gain.setValueAtTime(0.0001, time);
    clickEnv.gain.linearRampToValueAtTime(0.88 * lvl, time + 0.001);
    clickEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.0085);
    clickSrc.connect(clickBp).connect(clickEnv).connect(node.kickBus);
    clickSrc.start(time, 0, 0.014);

    node.lastKickTime = time;
    node.lastKickVel = velocity;
  }

  private scheduleLiveSnare(node: LiveDrmNodes, time: number, velocity: number, snareAmt: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.drumNoiseBuf) return;
    const lvl = velocity * (0.42 + snareAmt * 0.85);

    const sum = ctx.createGain();
    sum.gain.setValueAtTime(1.0, time);
    sum.connect(node.topBus);
    sum.connect(node.snareRoomSend);

    const body1 = ctx.createOscillator();
    body1.type = 'triangle';
    body1.frequency.setValueAtTime(192, time);
    body1.frequency.exponentialRampToValueAtTime(126, time + 0.044);
    const b1Gain = ctx.createGain();
    b1Gain.gain.setValueAtTime(0.0001, time);
    b1Gain.gain.linearRampToValueAtTime(0.76 * lvl, time + 0.0018);
    b1Gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.130);
    body1.connect(b1Gain).connect(sum);
    body1.start(time);
    body1.stop(time + 0.140);

    const body2 = ctx.createOscillator();
    body2.type = 'sine';
    body2.frequency.setValueAtTime(316, time);
    body2.frequency.exponentialRampToValueAtTime(222, time + 0.028);
    const b2Gain = ctx.createGain();
    b2Gain.gain.setValueAtTime(0.0001, time);
    b2Gain.gain.linearRampToValueAtTime(0.38 * lvl, time + 0.0016);
    b2Gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.075);
    body2.connect(b2Gain).connect(sum);
    body2.start(time);
    body2.stop(time + 0.085);

    const wireSrc = ctx.createBufferSource();
    wireSrc.buffer = this.drumNoiseBuf;
    const wireBp = ctx.createBiquadFilter();
    wireBp.type = 'bandpass';
    wireBp.frequency.setValueAtTime(1850, time);
    wireBp.Q.setValueAtTime(0.78, time);
    const wireHp = ctx.createBiquadFilter();
    wireHp.type = 'highpass';
    wireHp.frequency.setValueAtTime(3200, time);

    const wireEnvBp = ctx.createGain();
    wireEnvBp.gain.setValueAtTime(0.0001, time);
    wireEnvBp.gain.linearRampToValueAtTime(1.32 * lvl, time + 0.0018);
    wireEnvBp.gain.exponentialRampToValueAtTime(0.0001, time + 0.190);

    const wireEnvHp = ctx.createGain();
    wireEnvHp.gain.setValueAtTime(0.0001, time);
    wireEnvHp.gain.linearRampToValueAtTime(1.08 * lvl, time + 0.0018);
    wireEnvHp.gain.exponentialRampToValueAtTime(0.0001, time + 0.165);

    wireSrc.connect(wireBp).connect(wireEnvBp).connect(sum);
    wireSrc.connect(wireHp).connect(wireEnvHp).connect(sum);
    wireSrc.start(time, 0.05, 0.21);

    const clapSrc = ctx.createBufferSource();
    clapSrc.buffer = this.drumNoiseBuf;
    const clapBp = ctx.createBiquadFilter();
    clapBp.type = 'bandpass';
    clapBp.frequency.setValueAtTime(1450, time);
    clapBp.Q.setValueAtTime(1.15, time);
    const clapEnv = ctx.createGain();
    clapEnv.gain.setValueAtTime(0.0001, time);
    const bursts = [0, 0.010, 0.020];
    for (let b = 0; b < bursts.length; b++) {
      const bt = time + bursts[b];
      clapEnv.gain.setValueAtTime(0.0001, bt);
      clapEnv.gain.linearRampToValueAtTime(1.18 * lvl, bt + 0.0015);
      if (b < bursts.length - 1) {
        clapEnv.gain.exponentialRampToValueAtTime(0.08 * lvl, bt + 0.009);
      } else {
        clapEnv.gain.exponentialRampToValueAtTime(0.0001, bt + 0.175);
      }
    }
    clapSrc.connect(clapBp).connect(clapEnv).connect(sum);
    clapSrc.start(time, 0.14, 0.22);

    node.lastSnareTime = time;
    node.lastSnareVel = velocity;
  }

  private scheduleLiveHat(
    node: LiveDrmNodes,
    time: number,
    velocity: number,
    isOpen: boolean,
    panPos: number
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.drumMetalBuf) return;

    // Real-time hardware choke: closed hat smoothly chokes any ringing open hat
    if (!isOpen && node.openHatEnv) {
      try {
        node.openHatEnv.gain.cancelScheduledValues(time);
        node.openHatEnv.gain.setTargetAtTime(0.0001, time, 0.004);
      } catch {
        // ignore
      }
      node.openHatEnv = null;
    }

    const src = ctx.createBufferSource();
    src.buffer = this.drumMetalBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(isOpen ? 5600 : 6400, time);
    hp.Q.setValueAtTime(0.85, time);

    const bp = ctx.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.setValueAtTime(9200, time);
    bp.Q.setValueAtTime(1.0, time);
    bp.gain.setValueAtTime(4.5, time);

    const decaySec = isOpen ? 0.195 : 0.036;
    const peakAmp = (isOpen ? 1.55 : 1.18) * velocity;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(peakAmp, time + 0.0015);
    env.gain.exponentialRampToValueAtTime(0.0001, time + decaySec);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(panPos, time);

    src.connect(hp).connect(bp).connect(env).connect(pan).connect(node.hatsGain);
    src.start(time, (time * 0.17) % 0.15, Math.min(0.24, decaySec + 0.03));

    if (isOpen) {
      node.openHatEnv = env;
    }
    node.lastHatTime = time;
    node.lastHatVel = velocity;
    node.lastHatOpen = isOpen;
  }

  private scheduleLiveRim(node: LiveDrmNodes, time: number, velocity: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.drumNoiseBuf) return;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(790, time);
    osc.frequency.exponentialRampToValueAtTime(480, time + 0.016);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.24 * velocity, time + 0.001);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.024);
    osc.connect(env).connect(node.topBus);
    osc.start(time);
    osc.stop(time + 0.028);

    const nSrc = ctx.createBufferSource();
    nSrc.buffer = this.drumNoiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2400, time);
    bp.Q.setValueAtTime(3.2, time);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.18 * velocity, time);
    ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.014);
    nSrc.connect(bp).connect(ng).connect(node.topBus);
    nSrc.start(time, 0.22, 0.018);
  }

  private scheduleSequencerStep(
    seq: ModuleInstance,
    stepIdx: number,
    time: number,
    stepDur: number
  ): void {
    const notes = seq.seqNotes ?? [0, 0, 12, 7, 0, 3, 7, 5];
    const gates = seq.seqGates ?? [1, 1, 1, 1, 1, 1, 1, 1];
    const scaleIdx = Math.round(seq.params.scale ?? 0);
    const gateLen = clamp(seq.params.gateLen ?? 0.56, 0.12, 0.95);
    const gateOn = (gates[stepIdx] ?? 1) > 0;

    // Schedule visual highlight step tracking
    this.activeSeqStep = stepIdx;
    this.lastGateHigh = gateOn;
    this.lastStepTimestamp = time;

    // Let live computer keyboard audition hold priority without being overwritten by SEQ-8
    if (this.heldKeyboardNotes.length > 0) return;

    // 1. Pitch cables: SEQ pitch -> VCO 1V/OCT
    const pitchMidi = quantizeToScale(notes[stepIdx] ?? 0, scaleIdx);
    const pitchFreq = midiToFreq(pitchMidi);
    const isStrongAccent = stepIdx === 0 || stepIdx === 2;
    const snapMult = Math.pow(2, (isStrongAccent ? 20 : 9) / 1200);

    for (const c of this.cables) {
      if (c.fromModuleId === seq.id && c.fromJackId === 'pitch') {
        const targetMod = this.modules.find((m) => m.id === c.toModuleId);
        const targetNode = this.nodes.get(c.toModuleId);
        if (targetMod && targetNode && targetNode.type === 'vco') {
          targetNode.baseFreq = pitchFreq;
          const semi = targetMod.params.coarse ?? 0;
          const cents = targetMod.params.fine ?? 0;
          const f = pitchFreq * Math.pow(2, (semi + cents / 100) / 12);
          targetNode.oscA.frequency.setValueAtTime(f * snapMult, time);
          targetNode.oscA.frequency.exponentialRampToValueAtTime(f, time + 0.009);
          targetNode.oscB.frequency.setValueAtTime(f * snapMult, time);
          targetNode.oscB.frequency.exponentialRampToValueAtTime(f, time + 0.009);
          targetNode.oscC.frequency.setValueAtTime(f * snapMult, time);
          targetNode.oscC.frequency.exponentialRampToValueAtTime(f, time + 0.009);
          targetNode.oscSub.frequency.setValueAtTime(f * 0.5, time);
          targetNode.oscSubSine.frequency.setValueAtTime(f * 0.5, time);
          targetNode.oscSubSq.frequency.setValueAtTime(f * 0.5, time);
          targetNode.oscFundSine.frequency.setValueAtTime(f, time);
          targetNode.oscFundTri.frequency.setValueAtTime(f, time);
          if (gateOn) {
            const punchAmp = stepIdx === 0 ? 0.38 : stepIdx === 4 ? 0.32 : stepIdx === 2 ? 0.28 : 0.22;
            this.triggerBassPunch(targetNode, f, time, punchAmp);
          }
        }
      }
    }

    if (!gateOn) return;

    const accent = stepIdx === 0 ? 1.0 : stepIdx === 2 ? 0.94 : stepIdx === 4 ? 0.86 : 0.78;
    const tOff = time + stepDur * gateLen;

    // 2. Gate cables: SEQ gate/clk -> ENV gate
    let triggeredAnyEnv = false;
    let envParams = { a: 0.01, d: 0.22, s: 0.28, r: 0.18 };
    for (const c of this.cables) {
      if (c.fromModuleId === seq.id && (c.fromJackId === 'gate' || c.fromJackId === 'clk')) {
        const envMod = this.modules.find((m) => m.id === c.toModuleId);
        const envNode = this.nodes.get(c.toModuleId);
        if (envMod && envNode && envNode.type === 'env') {
          triggeredAnyEnv = true;
          envParams = {
            a: envMod.params.attack ?? 0.01,
            d: envMod.params.decay ?? 0.22,
            s: envMod.params.sustain ?? 0.28,
            r: envMod.params.release ?? 0.18,
          };
          this.scheduleEnvGate(envMod, envNode, time, tOff, accent);
        }
      }
    }

    // 3. Shape VCO VCAs musically with exact ADSR timing (handles short gates cleanly!)
    this.pulseConnectedVcas(
      time,
      tOff,
      triggeredAnyEnv ? envParams.a : 0.008,
      triggeredAnyEnv ? envParams.d * 0.82 : 0.16,
      triggeredAnyEnv ? envParams.s : 0.34,
      triggeredAnyEnv ? envParams.r * 0.78 : 0.12,
      accent
    );
  }

  private scheduleEnvGate(
    mod: ModuleInstance,
    node: LiveEnvNodes,
    tOn: number,
    tOff: number,
    accent: number
  ): void {
    const a = Math.max(0.003, mod.params.attack ?? 0.01);
    const d = Math.max(0.015, mod.params.decay ?? 0.22);
    const s = clamp(mod.params.sustain ?? 0.28, 0.01, 1);
    const r = Math.max(0.015, mod.params.release ?? 0.18);
    const peak = clamp(accent, 0.1, 1);
    const susLevel = Math.max(0.005, peak * s);
    const tPeak = tOn + a;
    const tDecayEnd = tPeak + d;

    const param = node.cvSource.offset;
    param.cancelScheduledValues(tOn);
    param.setValueAtTime(0.0001, tOn);

    let valAtOff = susLevel;
    if (tOff <= tPeak) {
      valAtOff = lerp(0.0001, peak, Math.max(0, (tOff - tOn) / a));
      param.linearRampToValueAtTime(Math.max(0.001, valAtOff), tOff);
    } else {
      param.linearRampToValueAtTime(peak, tPeak);
      if (tOff < tDecayEnd) {
        const decU = clamp((tOff - tPeak) / d, 0, 1);
        valAtOff = peak * Math.pow(susLevel / peak, decU);
        param.exponentialRampToValueAtTime(Math.max(0.001, valAtOff), tOff);
      } else {
        param.exponentialRampToValueAtTime(susLevel, tDecayEnd);
        param.setValueAtTime(susLevel, tOff);
        valAtOff = susLevel;
      }
    }
    param.linearRampToValueAtTime(0, tOff + r);

    node.gateHigh = false;
    node.lastTriggerTime = tOn;
    node.lastReleaseTime = tOff;
    node.lastAccent = peak;
    node.releaseStartLevel = valAtOff;
  }

  /** Schedules a tight analog 25ms pitch-drop sine thump (1.88x -> 1.0x) on note attacks. */
  private triggerBassPunch(node: LiveVcoNodes, freq: number, tOn: number, peakAmp: number): void {
    const baseHz = freq > 110 ? freq * 0.5 : freq;
    const fParam = node.oscPunch.frequency;
    const gParam = node.punchGain.gain;
    fParam.cancelScheduledValues(tOn);
    fParam.setValueAtTime(baseHz * 1.88, tOn);
    fParam.exponentialRampToValueAtTime(Math.max(28, baseHz), tOn + 0.025);
    gParam.cancelScheduledValues(tOn);
    gParam.setValueAtTime(0.0001, tOn);
    gParam.linearRampToValueAtTime(peakAmp, tOn + 0.003);
    gParam.exponentialRampToValueAtTime(0.0001, tOn + 0.068);
  }

  private pulseConnectedVcas(
    tOn: number,
    tOff: number,
    a: number,
    d: number,
    s: number,
    r: number,
    accent = 0.9
  ): void {
    const safeA = Math.max(0.003, a);
    const safeD = Math.max(0.015, d);
    const safeR = Math.max(0.015, r);
    const peak = 0.88 * accent;
    const susLevel = Math.max(0.001, peak * Math.max(0.22, clamp(s, 0.01, 1)));
    const tPeak = tOn + safeA;
    const tDecayEnd = tPeak + safeD;

    for (const mod of this.modules) {
      if (mod.type !== 'vco') continue;
      const node = this.nodes.get(mod.id);
      if (!node || node.type !== 'vco') continue;
      const g = node.vcaGain.gain;
      g.cancelScheduledValues(tOn);
      g.setValueAtTime(0.0001, tOn);

      if (tOff <= tPeak) {
        const valAtOff = lerp(0.0001, peak, Math.max(0, (tOff - tOn) / safeA));
        g.linearRampToValueAtTime(Math.max(0.0005, valAtOff), tOff);
      } else {
        g.linearRampToValueAtTime(peak, tPeak);
        if (tOff < tDecayEnd) {
          const decU = clamp((tOff - tPeak) / safeD, 0, 1);
          const valAtOff = peak * Math.pow(susLevel / peak, decU);
          g.exponentialRampToValueAtTime(Math.max(0.0005, valAtOff), tOff);
        } else {
          g.exponentialRampToValueAtTime(susLevel, tDecayEnd);
          g.setValueAtTime(susLevel, tOff);
        }
      }
      g.exponentialRampToValueAtTime(0.0001, tOff + safeR);
    }
  }

  public getTelemetry(nowSec: number): TelemetryFrame {
    const outEntry = [...this.nodes.values()].find((n): n is LiveOutNodes => n.type === 'out');
    let levelL = 0;
    let levelR = 0;

    if (outEntry && this.ctx && this.ctx.state === 'running') {
      outEntry.analyserL.getFloatTimeDomainData(this.timeBufL);
      outEntry.analyserR.getFloatTimeDomainData(this.timeBufR);

      // Stereo-summed mono buffer so ping-pong R-channel echoes appear vividly in scope & FFT
      let localPeak = 0;
      for (let i = 0; i < 2048; i++) {
        const m = 0.5 * (this.timeBufL[i] + this.timeBufR[i]);
        this.monoBuf[i] = m;
        if (i < 1024) {
          const a = Math.abs(m);
          if (a > localPeak) localPeak = a;
        }
      }

      // Hysteresis rising zero-crossing trigger for rock-solid scope trace
      const hystThresh = Math.max(0.008, localPeak * 0.14);
      let start = 0;
      let armed = false;
      let triggered = false;
      for (let i = 1; i < 1024; i++) {
        const prev = this.monoBuf[i - 1];
        const cur = this.monoBuf[i];
        if (prev <= -hystThresh) armed = true;
        if (armed && prev <= 0 && cur > 0) {
          start = i;
          triggered = true;
          break;
        }
      }
      if (!triggered) {
        for (let i = 1; i < 1024; i++) {
          if (this.monoBuf[i - 1] <= 0 && this.monoBuf[i] > 0) {
            start = i;
            break;
          }
        }
      }
      for (let i = 0; i < 256; i++) {
        this.scopeBuf[i] = clamp(this.monoBuf[start + i] * 1.65, -1, 1);
      }

      // Compute 48-band crisp logarithmic spectrum
      computeLogSpectrum(this.monoBuf, this.ctx.sampleRate, this.spectrumBuf);

      let sqL = 0;
      let sqR = 0;
      for (let i = 0; i < 512; i++) {
        sqL += this.timeBufL[i] * this.timeBufL[i];
        sqR += this.timeBufR[i] * this.timeBufR[i];
      }
      levelL = clamp(Math.sqrt(sqL / 512) * 3.1, 0, 1);
      levelR = clamp(Math.sqrt(sqR / 512) * 3.1, 0, 1);
      this.peakHoldL = Math.max(levelL, this.peakHoldL * 0.94);
      this.peakHoldR = Math.max(levelR, this.peakHoldR * 0.94);
    } else {
      this.scopeBuf.fill(0);
      this.spectrumBuf.fill(0);
      this.peakHoldL *= 0.9;
      this.peakHoldR *= 0.9;
    }

    const jackLevels: Record<string, number> = {};
    const envValues: Record<string, number> = {};
    const lfoValues: Record<string, number> = {};
    const audioGlow = clamp((levelL + levelR) * 0.72, 0, 1);
    const ctxTime = this.ctx ? this.ctx.currentTime : nowSec;
    const kbActive = this.heldKeyboardNotes.length > 0 && this.isRunning();

    let drumKick = 0;
    let drumSnare = 0;
    let drumHat = 0;

    for (const mod of this.modules) {
      if (mod.type === 'seq') {
        const running = (mod.params.running ?? 0) > 0.5 && this.isRunning();
        const dt = ctxTime - this.lastStepTimestamp;
        const stepDur = 60 / clamp(mod.params.bpm ?? 120, 40, 220) / 2;
        const gateNow = running && this.lastGateHigh && dt < stepDur * (mod.params.gateLen ?? 0.56);
        jackLevels[`${mod.id}:clk`] = gateNow ? 0.95 : running ? 0.14 : 0.04;
        jackLevels[`${mod.id}:gate`] = gateNow ? 1.0 : running ? 0.1 : 0.04;
        const note = mod.seqNotes?.[Math.max(0, this.activeSeqStep)] ?? 0;
        jackLevels[`${mod.id}:pitch`] = running ? clamp(0.35 + ((note + 6) / 24) * 0.6, 0, 1) : 0.08;
      } else if (mod.type === 'lfo') {
        const rate = mod.params.rate ?? 0.55;
        const depth = mod.params.depth ?? 0.65;
        const val = Math.sin(nowSec * rate * Math.PI * 2);
        lfoValues[mod.id] = val;
        const g = (val * 0.5 + 0.5) * depth;
        jackLevels[`${mod.id}:out`] = clamp(0.14 + g * 0.86, 0, 1);
        jackLevels[`${mod.id}:inv`] = clamp(0.14 + (1 - g) * 0.86, 0, 1);
      } else if (mod.type === 'env') {
        const node = this.nodes.get(mod.id);
        let ev = 0;
        if (node && node.type === 'env' && this.ctx) {
          ev = computeEnvLevelAt(mod, node, ctxTime);
        }
        envValues[mod.id] = clamp(ev, 0, 1);
        jackLevels[`${mod.id}:out`] = clamp(ev, 0, 1);
        if (kbActive) {
          jackLevels[`${mod.id}:gate`] = 1.0;
        }
      } else if (mod.type === 'drm') {
        const node = this.nodes.get(mod.id);
        let dk = 0;
        let ds = 0;
        let dh = 0;
        if (node && node.type === 'drm' && this.ctx && this.isRunning()) {
          const dtK = ctxTime - node.lastKickTime;
          const dtS = ctxTime - node.lastSnareTime;
          const dtH = ctxTime - node.lastHatTime;
          if (dtK >= 0 && dtK < 0.7) dk = clamp(node.lastKickVel * Math.exp(-dtK / 0.115), 0, 1);
          if (dtS >= 0 && dtS < 0.7) ds = clamp(node.lastSnareVel * Math.exp(-dtS / 0.095), 0, 1);
          if (dtH >= 0 && dtH < 0.6) {
            const tau = node.lastHatOpen ? 0.11 : 0.05;
            dh = clamp(node.lastHatVel * Math.exp(-dtH / tau), 0, 1);
          }
        }
        drumKick = Math.max(drumKick, dk);
        drumSnare = Math.max(drumSnare, ds);
        drumHat = Math.max(drumHat, dh);
        const drmOut = Math.max(dk, ds * 0.96, dh * 0.75);
        jackLevels[`${mod.id}:out`] = this.isRunning() ? clamp(drmOut, 0, 1) : 0;
      } else if (mod.type === 'vco') {
        jackLevels[`${mod.id}:out`] = this.isRunning() ? clamp(0.24 + audioGlow * 0.76, 0, 1) : 0;
        jackLevels[`${mod.id}:subOut`] = this.isRunning() ? clamp(0.2 + audioGlow * 0.65, 0, 1) : 0;
        if (kbActive) {
          const topMidi = this.heldKeyboardNotes[this.heldKeyboardNotes.length - 1];
          jackLevels[`${mod.id}:voct`] = clamp(0.35 + ((topMidi - 36) / 24) * 0.6, 0.25, 1);
        }
      } else {
        for (const jack of ['out']) {
          jackLevels[`${mod.id}:${jack}`] = this.isRunning() ? audioGlow : 0;
        }
      }
    }

    // Propagate source jack glow onto connected input jacks
    for (const c of this.cables) {
      const srcLvl = jackLevels[`${c.fromModuleId}:${c.fromJackId}`] ?? 0;
      const dstKey = `${c.toModuleId}:${c.toJackId}`;
      jackLevels[dstKey] = Math.max(jackLevels[dstKey] ?? 0, srcLvl);
    }

    return {
      scope: this.scopeBuf,
      spectrum: this.spectrumBuf,
      levelL,
      levelR,
      peakL: this.peakHoldL,
      peakR: this.peakHoldR,
      seqStep: this.isRunning() ? this.activeSeqStep : -1,
      jackLevels,
      envValues,
      lfoValues,
      drumHits: { kick: drumKick, snare: drumSnare, hat: drumHat },
    };
  }
}
