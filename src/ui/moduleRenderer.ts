import { MODULE_CATALOG } from '../core/moduleCatalog';
import { clamp, lerp, midiToNoteName, quantizeToScale } from '../core/prng';
import { JackSpec, ModuleInstance, ParamSpec, TelemetryFrame } from '../core/types';
import { createKnob, KnobHandle } from './knob';
import { getModuleRect } from './rackLayout';
import { createMonitorDisplay, MonitorDisplayHandle } from './scopeSpectrum';

export interface ModuleViewCallbacks {
  onParamChange: (moduleId: string, paramId: string, value: number) => void;
  onSeqNoteChange: (moduleId: string, stepIdx: number, semitone: number) => void;
  onSeqGateToggle: (moduleId: string, stepIdx: number) => void;
  onEnvTrigger: (moduleId: string) => void;
  onDrumTrigger?: (moduleId: string, voice: 'kick' | 'snare' | 'hat') => void;
  onModuleDragStart: (moduleId: string, e: PointerEvent) => void;
  onModuleRemove: (moduleId: string) => void;
  onJackPointerDown: (moduleId: string, jack: JackSpec, e: PointerEvent) => void;
  onJackDoubleClick: (moduleId: string, jack: JackSpec) => void;
  onUserGesture: () => void;
}

export interface ModuleViewHandle {
  id: string;
  el: HTMLElement;
  knobs: Map<string, KnobHandle>;
  jackEls: Map<string, HTMLElement>;
  controlEls: Map<string, HTMLElement>;
  syncPosition: (mod: ModuleInstance, overrideX?: number, overrideY?: number, scale?: number) => void;
  syncParams: (mod: ModuleInstance, highlightedParam?: string | null) => void;
  updateTelemetry: (mod: ModuleInstance, frame: TelemetryFrame) => void;
}

let nextModuleUid = 0;
let nb3VarsInitialized = false;

/**
 * Resolves all Nano Banana 3 WebP asset paths cleanly relative to document.baseURI
 * so CSS background-image URLs return HTTP 200 in vite dev, local dist, and subpath
 * GitHub Pages deployments (/patch-synth/) without base64 inlining.
 */
function ensureNb3CssVars(): void {
  if (nb3VarsInitialized || typeof document === 'undefined') return;
  nb3VarsInitialized = true;
  const rootStyle = document.documentElement.style;
  const base = document.baseURI || window.location.href;
  const map: Record<string, string> = {
    '--nb3-desk': './assets/nb3/studio-desk.webp',
    '--nb3-walnut': './assets/nb3/walnut-cheek.webp',
    '--nb3-rail': './assets/nb3/rail-aluminum.webp',
    '--nb3-busboard': './assets/nb3/busboard-pcb.webp',
    '--nb3-panel-graphite': './assets/nb3/panel-graphite.webp',
    '--nb3-panel-titanium': './assets/nb3/panel-titanium.webp',
    '--nb3-panel-slate': './assets/nb3/panel-slate.webp',
    '--nb3-panel-bronze': './assets/nb3/panel-bronze.webp',
    '--nb3-panel-crimson': './assets/nb3/panel-crimson.webp',
    '--nb3-screw': './assets/nb3/screw-hex.webp',
    '--nb3-jack-chrome': './assets/nb3/jack-chrome.webp',
    '--nb3-jack-brass': './assets/nb3/jack-brass.webp',
    '--nb3-jewel-amber': './assets/nb3/jewel-amber.webp',
  };
  for (const [cssVar, rel] of Object.entries(map)) {
    const resolved = new URL(rel, base).href;
    rootStyle.setProperty(cssVar, `url("${resolved}")`);
  }
}

ensureNb3CssVars();

const VCF_MIN_FREQ = 40;
const VCF_MAX_FREQ = 16000;
const VCF_LOG_MIN = Math.log(VCF_MIN_FREQ);
const VCF_LOG_MAX = Math.log(VCF_MAX_FREQ);
const VCF_MODE_NAMES = ['LP24', 'BP12', 'HP12'];

function formatVcfHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`;
}

/**
 * Computes analog magnitude response in dB for LP24 (cascaded 4-pole ladder),
 * BP12 (resonant bandpass), and HP12 (2-pole resonant highpass).
 */
function evalFilterDb(freq: number, fc: number, reso: number, mode: number): number {
  const r = freq / Math.max(20, fc);
  const r2 = r * r;
  const q1 = 0.707 + reso * reso * 8.5;
  const invQ1 = 1 / q1;

  if (mode === 0) {
    // LP24: 2 cascaded 12dB/oct stages matching the audio engine's 24dB/oct filter
    const q2 = Math.max(0.707, q1 * 0.56);
    const invQ2 = 1 / q2;
    const d1 = (1 - r2) * (1 - r2) + r2 * invQ1 * invQ1;
    const d2 = (1 - r2) * (1 - r2) + r2 * invQ2 * invQ2;
    const magSq = 1 / Math.max(1e-7, d1 * d2);
    return 10 * Math.log10(magSq);
  }
  if (mode === 1) {
    // BP12: resonant 2-pole bandpass peaking at cutoff
    const d = (1 - r2) * (1 - r2) + r2 * invQ1 * invQ1;
    const boost = 1 + reso * reso * 5.2;
    const magSq = (r2 * invQ1 * invQ1 * boost) / Math.max(1e-7, d);
    return 10 * Math.log10(Math.max(1e-7, magSq));
  }
  // HP12: resonant 2-pole highpass
  const d = (1 - r2) * (1 - r2) + r2 * invQ1 * invQ1;
  const magSq = (r2 * r2) / Math.max(1e-7, d);
  return 10 * Math.log10(Math.max(1e-7, magSq));
}

function evalLfoShape(shape: number, phaseCycle: number): number {
  const frac = ((phaseCycle % 1) + 1) % 1;
  if (shape === 0) return Math.sin(frac * Math.PI * 2);
  if (shape === 1) return 1 - 4 * Math.abs(frac - 0.5);
  if (shape === 2) return 1 - 2 * frac;
  // Deterministic stepped Sample & Hold waveform
  const stepIdx = Math.floor(phaseCycle * 4);
  return Math.sin(stepIdx * 1.97 + 0.6);
}

/**
 * Renders one full hardware-styled modular synth panel with brushed anodized
 * finish, corner M3 screws, photorealistic machined knobs, live specialty
 * displays (SEQ-8 backlit faders, VCF-1 real-time frequency response curve,
 * ENV-1 phosphor ADSR contour, LFO-1 scrolling wave + faceted amber jewel lamp,
 * OUT-1 phosphor CRT Scope + adaptive FFT Spectrum + VU meters), and 3.5mm jacks.
 */
export function createModuleView(
  mod: ModuleInstance,
  captureMode: boolean,
  cb: ModuleViewCallbacks
): ModuleViewHandle {
  ensureNb3CssVars();
  const uid = ++nextModuleUid;
  const spec = MODULE_CATALOG[mod.type];
  const isLight = spec.finish === 'titanium';

  const el = document.createElement('section');
  el.className = `ps-module finish-${spec.finish}`;
  el.dataset.moduleId = mod.id;
  el.dataset.moduleType = mod.type;
  el.style.setProperty('--mod-accent', spec.accent);

  const knobs = new Map<string, KnobHandle>();
  const jackEls = new Map<string, HTMLElement>();
  const controlEls = new Map<string, HTMLElement>();

  // Corner M3 machined stainless hex screws with deterministic per-corner orientation
  const screwPositions = ['tl', 'tr', 'bl', 'br'] as const;
  screwPositions.forEach((pos, idx) => {
    const screw = document.createElement('span');
    screw.className = `ps-screw ps-screw-${pos}`;
    const rotDeg = ((uid * 53 + idx * 97 + mod.col * 29 + mod.row * 41) % 360);
    screw.style.setProperty('--screw-rot', `${rotDeg}deg`);
    screw.setAttribute('aria-hidden', 'true');
    el.appendChild(screw);
  });

  // Draggable header bar
  const header = document.createElement('header');
  header.className = 'ps-mod-header';
  header.innerHTML = `
    <div class="ps-mod-id">
      <span class="ps-mod-code">${spec.code}</span>
      <span class="ps-mod-name">${spec.name}</span>
    </div>
    <div class="ps-mod-sub">${spec.subtitle}</div>
  `;
  if (!captureMode) {
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'ps-mod-remove';
    removeBtn.title = `Remove ${spec.code}`;
    removeBtn.textContent = '×';
    removeBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cb.onModuleRemove(mod.id);
    });
    header.appendChild(removeBtn);

    header.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      cb.onUserGesture();
      cb.onModuleDragStart(mod.id, e);
    });
  }
  el.appendChild(header);

  // Module body
  const body = document.createElement('div');
  body.className = `ps-mod-body ps-body-${mod.type}`;
  el.appendChild(body);

  // Specialty references for live telemetry updates
  let seqStepCols: {
    col: HTMLElement;
    bar: HTMLElement;
    noteEl: HTMLElement;
    gateBtn: HTMLButtonElement;
    led: HTMLElement;
  }[] = [];
  let runBtn: HTMLButtonElement | null = null;

  // ENV-1 live references & deterministic curve geometry
  let envCurvePath: SVGPathElement | null = null;
  let envGlowPath: SVGPathElement | null = null;
  let envFillPath: SVGPathElement | null = null;
  let envGuidesGroup: SVGGElement | null = null;
  let envDotHalo: SVGCircleElement | null = null;
  let envDot: SVGCircleElement | null = null;
  let envPrevVal = 0;
  let envStage: 'idle' | 'attack' | 'decay' | 'release' = 'idle';
  let envGeom = { x0: 10, x1: 28, x2: 76, x3: 140, x4: 196, yTop: 10, ySus: 50, yBot: 68, s: 0.28 };

  // LFO-1 live references & deterministic phase tracking
  let lfoLamp: HTMLElement | null = null;
  let lfoWavePath: SVGPathElement | null = null;
  let lfoGlowPath: SVGPathElement | null = null;
  let lfoFillPath: SVGPathElement | null = null;
  let lfoDotHalo: SVGCircleElement | null = null;
  let lfoDot: SVGCircleElement | null = null;
  let lfoPrevVal = 0;
  let lfoSlopeSign = 1;

  // VCF-1 live frequency response references
  let vcfBasePath: SVGPathElement | null = null;
  let vcfFillPath: SVGPathElement | null = null;
  let vcfGlowPath: SVGPathElement | null = null;
  let vcfLinePath: SVGPathElement | null = null;
  let vcfCutLine: SVGLineElement | null = null;
  let vcfDotHalo: SVGCircleElement | null = null;
  let vcfDot: SVGCircleElement | null = null;
  let vcfModeTag: HTMLElement | null = null;
  let vcfFreqTag: HTMLElement | null = null;

  // DRM-1 live pad references
  let drmPads: {
    kick: HTMLButtonElement | null;
    snare: HTMLButtonElement | null;
    hat: HTMLButtonElement | null;
  } = { kick: null, snare: null, hat: null };

  // OUT-1 & MIX-4 references
  let monitorDisplay: MonitorDisplayHandle | null = null;
  let vuSegsL: HTMLElement[] = [];
  let vuSegsR: HTMLElement[] = [];
  let mixMeters: HTMLElement[] = [];
  const selectButtons = new Map<string, HTMLButtonElement[]>();

  const addKnob = (container: HTMLElement, p: ParamSpec, sizePx: number) => {
    const handle = createKnob(
      p,
      mod.params[p.id] ?? p.defaultValue,
      spec.accent,
      isLight,
      sizePx,
      (val) => cb.onParamChange(mod.id, p.id, val),
      cb.onUserGesture
    );
    knobs.set(p.id, handle);
    controlEls.set(p.id, handle.el);
    container.appendChild(handle.el);
  };

  const addSelector = (container: HTMLElement, p: ParamSpec) => {
    const wrap = document.createElement('div');
    wrap.className = 'ps-select-wrap';
    const lbl = document.createElement('div');
    lbl.className = 'ps-select-label';
    lbl.textContent = p.label;
    const seg = document.createElement('div');
    seg.className = 'ps-seg-group';
    const btns: HTMLButtonElement[] = [];
    (p.options ?? []).forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ps-seg-btn';
      btn.textContent = opt;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.onUserGesture();
        cb.onParamChange(mod.id, p.id, idx);
      });
      seg.appendChild(btn);
      btns.push(btn);
    });
    selectButtons.set(p.id, btns);
    controlEls.set(p.id, seg);
    wrap.append(lbl, seg);
    container.appendChild(wrap);
  };

  const getParam = (id: string) => spec.params.find((p) => p.id === id)!;

  // ---- Module-specific ergonomic hardware layouts (all calibrated for ROW_HEIGHT = 402px) ----
  if (mod.type === 'seq') {
    const topRow = document.createElement('div');
    topRow.className = 'ps-seq-top';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ps-run-btn';
    btn.innerHTML = `<span class="ps-run-led"></span><span class="ps-run-text">RUN</span>`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      cb.onUserGesture();
      const next = (mod.params.running ?? 0) > 0.5 ? 0 : 1;
      cb.onParamChange(mod.id, 'running', next);
    });
    runBtn = btn;
    controlEls.set('running', btn);
    topRow.appendChild(btn);

    addKnob(topRow, getParam('bpm'), 54);
    addKnob(topRow, getParam('gateLen'), 54);
    addSelector(topRow, getParam('scale'));
    body.appendChild(topRow);

    const grid = document.createElement('div');
    grid.className = 'ps-seq-grid';
    const notes = mod.seqNotes ?? [0, 0, 12, 7, 0, 3, 7, 5];
    const gates = mod.seqGates ?? [1, 1, 1, 1, 1, 1, 1, 1];

    seqStepCols = [];
    for (let i = 0; i < 8; i++) {
      const col = document.createElement('div');
      col.className = 'ps-seq-step';
      const led = document.createElement('span');
      led.className = 'ps-step-led';

      const track = document.createElement('div');
      track.className = 'ps-step-track';
      track.title = 'Drag vertically to set step pitch';
      const bar = document.createElement('div');
      bar.className = 'ps-step-bar';
      track.appendChild(bar);

      const noteEl = document.createElement('div');
      noteEl.className = 'ps-step-note';

      const gateBtn = document.createElement('button');
      gateBtn.type = 'button';
      gateBtn.className = 'ps-step-gate';
      gateBtn.textContent = String(i + 1);
      gateBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        cb.onUserGesture();
        cb.onSeqGateToggle(mod.id, i);
      });

      // Interactive vertical pitch drag on each sequencer fader
      let draggingNote = false;
      const updateFromPointer = (clientY: number) => {
        const rect = track.getBoundingClientRect();
        const norm = clamp(1 - (clientY - rect.top) / Math.max(1, rect.height), 0, 1);
        const semi = Math.round(norm * 24 - 6); // -6 .. +18 semitones
        cb.onSeqNoteChange(mod.id, i, semi);
      };
      track.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        cb.onUserGesture();
        draggingNote = true;
        track.setPointerCapture(e.pointerId);
        updateFromPointer(e.clientY);
      });
      track.addEventListener('pointermove', (e) => {
        if (!draggingNote) return;
        updateFromPointer(e.clientY);
      });
      const stopNoteDrag = (e: PointerEvent) => {
        if (!draggingNote) return;
        draggingNote = false;
        try {
          track.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      };
      track.addEventListener('pointerup', stopNoteDrag);
      track.addEventListener('pointercancel', stopNoteDrag);

      col.append(led, track, noteEl, gateBtn);
      grid.appendChild(col);
      seqStepCols.push({ col, bar, noteEl, gateBtn, led });

      const nVal = notes[i] ?? 0;
      bar.style.height = `${clamp(((nVal + 6) / 24) * 100, 10, 100)}%`;
      noteEl.textContent = midiToNoteName(quantizeToScale(nVal, Math.round(mod.params.scale ?? 0)));
      gateBtn.classList.toggle('is-on', (gates[i] ?? 1) > 0);
    }
    body.appendChild(grid);
  } else if (mod.type === 'vco') {
    const heroRow = document.createElement('div');
    heroRow.className = 'ps-knob-row ps-vco-top';
    addKnob(heroRow, getParam('coarse'), 68);
    addKnob(heroRow, getParam('fine'), 56);
    body.appendChild(heroRow);

    const midRow = document.createElement('div');
    midRow.className = 'ps-knob-row';
    addKnob(midRow, getParam('sub'), 56);
    addKnob(midRow, getParam('fmAmt'), 56);
    body.appendChild(midRow);

    addSelector(body, getParam('wave'));
  } else if (mod.type === 'lfo') {
    const lampWrap = document.createElement('div');
    lampWrap.className = 'ps-lfo-display';
    const lfoFillId = `lfo-fill-${uid}`;
    lampWrap.innerHTML = `
      <svg viewBox="0 0 180 50" class="ps-lfo-svg" aria-hidden="true">
        <defs>
          <linearGradient id="${lfoFillId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="rgba(240, 184, 62, 0.28)" />
            <stop offset="50%" stop-color="rgba(240, 184, 62, 0.05)" />
            <stop offset="100%" stop-color="rgba(240, 184, 62, 0.24)" />
          </linearGradient>
        </defs>
        <line x1="0" y1="12" x2="180" y2="12" stroke="rgba(255,255,255,0.06)" stroke-width="1" />
        <line x1="0" y1="38" x2="180" y2="38" stroke="rgba(255,255,255,0.06)" stroke-width="1" />
        <line x1="45" y1="2" x2="45" y2="48" stroke="rgba(255,255,255,0.06)" stroke-width="1" />
        <line x1="90" y1="2" x2="90" y2="48" stroke="rgba(235,186,70,0.20)" stroke-width="1" stroke-dasharray="2 2" />
        <line x1="135" y1="2" x2="135" y2="48" stroke="rgba(255,255,255,0.06)" stroke-width="1" />
        <line x1="0" y1="25" x2="180" y2="25" stroke="rgba(255,255,255,0.16)" stroke-width="1" />
        <path class="ps-lfo-fill" d="" fill="url(#${lfoFillId})" />
        <path class="ps-lfo-glow" d="" fill="none" stroke="rgba(244, 186, 62, 0.36)" stroke-width="5.6" stroke-linecap="round" stroke-linejoin="round" />
        <path class="ps-lfo-wave" d="" fill="none" stroke="#ffd268" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        <circle class="ps-lfo-dot-halo" cx="90" cy="25" r="8.0" fill="rgba(255, 204, 84, 0.36)" />
        <circle class="ps-lfo-dot" cx="90" cy="25" r="3.4" fill="#fff9dc" />
      </svg>
      <div class="ps-lfo-jewel-housing" aria-hidden="true">
        <div class="ps-lfo-lamp"></div>
      </div>
    `;
    lfoLamp = lampWrap.querySelector('.ps-lfo-lamp') as HTMLElement;
    lfoWavePath = lampWrap.querySelector('.ps-lfo-wave') as SVGPathElement;
    lfoGlowPath = lampWrap.querySelector('.ps-lfo-glow') as SVGPathElement;
    lfoFillPath = lampWrap.querySelector('.ps-lfo-fill') as SVGPathElement;
    lfoDotHalo = lampWrap.querySelector('.ps-lfo-dot-halo') as SVGCircleElement;
    lfoDot = lampWrap.querySelector('.ps-lfo-dot') as SVGCircleElement;
    body.appendChild(lampWrap);

    const knobRow = document.createElement('div');
    knobRow.className = 'ps-knob-row';
    addKnob(knobRow, getParam('rate'), 64);
    addKnob(knobRow, getParam('depth'), 64);
    body.appendChild(knobRow);

    addSelector(body, getParam('wave'));
  } else if (mod.type === 'env') {
    const display = document.createElement('div');
    display.className = 'ps-env-display';
    const envFillId = `env-fill-${uid}`;
    display.innerHTML = `
      <svg viewBox="0 0 280 78" class="ps-env-svg" aria-hidden="true">
        <defs>
          <linearGradient id="${envFillId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="rgba(68, 240, 202, 0.42)" />
            <stop offset="68%" stop-color="rgba(47, 184, 154, 0.16)" />
            <stop offset="100%" stop-color="rgba(47, 184, 154, 0.02)" />
          </linearGradient>
        </defs>
        <line x1="0" y1="24.5" x2="280" y2="24.5" stroke="rgba(255,255,255,0.065)" stroke-width="1" />
        <line x1="0" y1="39" x2="280" y2="39" stroke="rgba(255,255,255,0.08)" stroke-width="1" />
        <line x1="0" y1="53.5" x2="280" y2="53.5" stroke="rgba(255,255,255,0.065)" stroke-width="1" />
        <line x1="0" y1="68" x2="280" y2="68" stroke="rgba(120,230,206,0.22)" stroke-width="1" />
        <g class="ps-env-guides"></g>
        <path class="ps-env-fill" d="" fill="url(#${envFillId})" />
        <path class="ps-env-glow" d="" fill="none" stroke="rgba(57, 232, 194, 0.34)" stroke-width="6.4" stroke-linejoin="round" stroke-linecap="round" />
        <path class="ps-env-line" d="" fill="none" stroke="#64ffe0" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
        <circle class="ps-env-dot-halo" cx="10" cy="68" r="8.5" fill="rgba(90, 255, 220, 0.32)" opacity="0.2" />
        <circle class="ps-env-dot" cx="10" cy="68" r="3.4" fill="#d8fff6" opacity="0.4" />
      </svg>
    `;
    envCurvePath = display.querySelector('.ps-env-line') as SVGPathElement;
    envGlowPath = display.querySelector('.ps-env-glow') as SVGPathElement;
    envFillPath = display.querySelector('.ps-env-fill') as SVGPathElement;
    envGuidesGroup = display.querySelector('.ps-env-guides') as SVGGElement;
    envDotHalo = display.querySelector('.ps-env-dot-halo') as SVGCircleElement;
    envDot = display.querySelector('.ps-env-dot') as SVGCircleElement;

    const trigBtn = document.createElement('button');
    trigBtn.type = 'button';
    trigBtn.className = 'ps-trig-btn';
    trigBtn.textContent = 'TRIG';
    trigBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cb.onUserGesture();
      cb.onEnvTrigger(mod.id);
    });
    display.appendChild(trigBtn);
    body.appendChild(display);

    const row = document.createElement('div');
    row.className = 'ps-knob-row ps-env-knobs';
    addKnob(row, getParam('attack'), 48);
    addKnob(row, getParam('decay'), 48);
    addKnob(row, getParam('sustain'), 48);
    addKnob(row, getParam('release'), 48);
    body.appendChild(row);
  } else if (mod.type === 'drm') {
    const padBank = document.createElement('div');
    padBank.className = 'ps-drm-pads';

    const padSpecs: { voice: 'kick' | 'snare' | 'hat'; code: string; sub: string; cls: string }[] = [
      { voice: 'kick', code: 'BD', sub: 'KICK', cls: 'pad-bd' },
      { voice: 'snare', code: 'SD', sub: 'SNARE', cls: 'pad-sd' },
      { voice: 'hat', code: 'HH', sub: 'HATS', cls: 'pad-hh' },
    ];

    for (const ps of padSpecs) {
      const pad = document.createElement('button');
      pad.type = 'button';
      pad.className = `ps-drm-pad ${ps.cls}`;
      pad.dataset.drumVoice = ps.voice;
      pad.title = `Trigger ${ps.code} (${ps.sub})`;
      pad.innerHTML = `
        <span class="ps-drm-pad-led"></span>
        <span class="ps-drm-pad-code">${ps.code}</span>
        <span class="ps-drm-pad-sub">${ps.sub}</span>
      `;
      pad.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        cb.onUserGesture();
        cb.onDrumTrigger?.(mod.id, ps.voice);
      });
      pad.addEventListener('click', (e) => {
        e.stopPropagation();
        // Handle keyboard activation (Enter/Space) without double-firing on mouse clicks
        if (e.detail === 0) {
          cb.onUserGesture();
          cb.onDrumTrigger?.(mod.id, ps.voice);
        }
      });
      padBank.appendChild(pad);
      drmPads[ps.voice] = pad;
      controlEls.set(`pad-${ps.voice}`, pad);
    }
    body.appendChild(padBank);

    const knobRow = document.createElement('div');
    knobRow.className = 'ps-drm-knobs';
    addKnob(knobRow, getParam('punch'), 52);
    addKnob(knobRow, getParam('snare'), 52);
    addKnob(knobRow, getParam('hats'), 52);
    body.appendChild(knobRow);

    addSelector(body, getParam('pattern'));
  } else if (mod.type === 'vcf') {
    // Real-time live filter frequency response curve display (LP24 / BP12 / HP12)
    const vcfDisplay = document.createElement('div');
    vcfDisplay.className = 'ps-vcf-display';
    const vcfFillId = `vcf-fill-${uid}`;
    const xOfFreq = (f: number) =>
      (4 + ((Math.log(f) - VCF_LOG_MIN) / (VCF_LOG_MAX - VCF_LOG_MIN)) * 256).toFixed(1);

    vcfDisplay.innerHTML = `
      <svg viewBox="0 0 264 56" class="ps-vcf-svg" aria-hidden="true">
        <defs>
          <linearGradient id="${vcfFillId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="rgba(104, 198, 255, 0.44)" />
            <stop offset="62%" stop-color="rgba(59, 130, 214, 0.16)" />
            <stop offset="100%" stop-color="rgba(59, 130, 214, 0.02)" />
          </linearGradient>
        </defs>
        <!-- Log frequency reference hairlines: 100Hz, 1kHz, 10kHz -->
        <line x1="${xOfFreq(100)}" y1="4" x2="${xOfFreq(100)}" y2="52" stroke="rgba(140, 195, 245, 0.11)" stroke-width="1" />
        <line x1="${xOfFreq(1000)}" y1="4" x2="${xOfFreq(1000)}" y2="52" stroke="rgba(140, 195, 245, 0.14)" stroke-width="1" />
        <line x1="${xOfFreq(10000)}" y1="4" x2="${xOfFreq(10000)}" y2="52" stroke="rgba(140, 195, 245, 0.11)" stroke-width="1" />
        <!-- 0 dB & -15 dB reference lines -->
        <line x1="4" y1="21.3" x2="260" y2="21.3" stroke="rgba(140, 195, 245, 0.17)" stroke-width="1" />
        <line x1="4" y1="36.6" x2="260" y2="36.6" stroke="rgba(140, 195, 245, 0.09)" stroke-width="1" />
        <line x1="4" y1="52" x2="260" y2="52" stroke="rgba(140, 195, 245, 0.20)" stroke-width="1" />
        <!-- Base knob cutoff ghost curve -->
        <path class="ps-vcf-base" d="" fill="none" stroke="rgba(176, 216, 255, 0.24)" stroke-width="1.2" stroke-dasharray="3 3" />
        <!-- Live modulated cutoff frequency hairline -->
        <line class="ps-vcf-cut-line" x1="100" y1="6" x2="100" y2="52" stroke="rgba(116, 210, 255, 0.38)" stroke-width="1" stroke-dasharray="2 2" />
        <!-- Live response fill, glow, core curve & peak marker -->
        <path class="ps-vcf-fill" d="" fill="url(#${vcfFillId})" />
        <path class="ps-vcf-glow" d="" fill="none" stroke="rgba(76, 178, 255, 0.38)" stroke-width="5.6" stroke-linejoin="round" stroke-linecap="round" />
        <path class="ps-vcf-line" d="" fill="none" stroke="#82d8ff" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round" />
        <circle class="ps-vcf-dot-halo" cx="100" cy="21" r="7.5" fill="rgba(116, 214, 255, 0.34)" />
        <circle class="ps-vcf-dot" cx="100" cy="21" r="2.9" fill="#ecfbff" />
      </svg>
      <span class="ps-vcf-mode-tag">LP24</span>
      <span class="ps-vcf-freq-tag">520 Hz</span>
    `;
    vcfBasePath = vcfDisplay.querySelector('.ps-vcf-base') as SVGPathElement;
    vcfFillPath = vcfDisplay.querySelector('.ps-vcf-fill') as SVGPathElement;
    vcfGlowPath = vcfDisplay.querySelector('.ps-vcf-glow') as SVGPathElement;
    vcfLinePath = vcfDisplay.querySelector('.ps-vcf-line') as SVGPathElement;
    vcfCutLine = vcfDisplay.querySelector('.ps-vcf-cut-line') as SVGLineElement;
    vcfDotHalo = vcfDisplay.querySelector('.ps-vcf-dot-halo') as SVGCircleElement;
    vcfDot = vcfDisplay.querySelector('.ps-vcf-dot') as SVGCircleElement;
    vcfModeTag = vcfDisplay.querySelector('.ps-vcf-mode-tag') as HTMLElement;
    vcfFreqTag = vcfDisplay.querySelector('.ps-vcf-freq-tag') as HTMLElement;
    body.appendChild(vcfDisplay);

    const topRow = document.createElement('div');
    topRow.className = 'ps-knob-row';
    addKnob(topRow, getParam('cutoff'), 54);
    addKnob(topRow, getParam('reso'), 50);
    body.appendChild(topRow);

    const botRow = document.createElement('div');
    botRow.className = 'ps-knob-row';
    addKnob(botRow, getParam('cvAmt'), 46);
    addKnob(botRow, getParam('drive'), 46);
    body.appendChild(botRow);

    addSelector(body, getParam('mode'));
  } else if (mod.type === 'dly') {
    const topRow = document.createElement('div');
    topRow.className = 'ps-knob-row';
    addKnob(topRow, getParam('time'), 52);
    addKnob(topRow, getParam('feedback'), 52);
    body.appendChild(topRow);

    const botRow = document.createElement('div');
    botRow.className = 'ps-knob-row';
    addKnob(botRow, getParam('tone'), 50);
    addKnob(botRow, getParam('mix'), 50);
    body.appendChild(botRow);
  } else if (mod.type === 'rev') {
    const topRow = document.createElement('div');
    topRow.className = 'ps-knob-row';
    addKnob(topRow, getParam('size'), 64);
    body.appendChild(topRow);

    const botRow = document.createElement('div');
    botRow.className = 'ps-knob-row';
    addKnob(botRow, getParam('damp'), 52);
    addKnob(botRow, getParam('mix'), 52);
    body.appendChild(botRow);
  } else if (mod.type === 'mix') {
    const grid = document.createElement('div');
    grid.className = 'ps-mix-grid';
    mixMeters = [];
    for (const id of ['ch1', 'ch2', 'ch3', 'ch4']) {
      const strip = document.createElement('div');
      strip.className = 'ps-mix-strip';
      addKnob(strip, getParam(id), 48);
      const meter = document.createElement('div');
      meter.className = 'ps-mix-meter';
      const fill = document.createElement('div');
      fill.className = 'ps-mix-meter-fill';
      meter.appendChild(fill);
      strip.appendChild(meter);
      mixMeters.push(fill);
      grid.appendChild(strip);
    }
    body.appendChild(grid);
  } else if (mod.type === 'out') {
    const monitorStack = document.createElement('div');
    monitorStack.className = 'ps-monitor-stack';

    const scopeCanvas = document.createElement('canvas');
    scopeCanvas.className = 'ps-monitor-canvas';
    scopeCanvas.width = 368;
    scopeCanvas.height = 90;

    const specCanvas = document.createElement('canvas');
    specCanvas.className = 'ps-monitor-canvas';
    specCanvas.width = 368;
    specCanvas.height = 82;

    monitorStack.append(scopeCanvas, specCanvas);
    body.appendChild(monitorStack);
    monitorDisplay = createMonitorDisplay(scopeCanvas, specCanvas);

    const ctrlBar = document.createElement('div');
    ctrlBar.className = 'ps-out-controls';
    addKnob(ctrlBar, getParam('volume'), 52);

    const vuWrap = document.createElement('div');
    vuWrap.className = 'ps-vu-wrap';

    const vuScale = document.createElement('div');
    vuScale.className = 'ps-vu-scale';
    vuScale.innerHTML = `<span>-24</span><span>-12</span><span>-6</span><span>0 dB</span>`;
    vuWrap.appendChild(vuScale);

    const makeVuRow = (lbl: string): HTMLElement[] => {
      const row = document.createElement('div');
      row.className = 'ps-vu-row';
      const tag = document.createElement('span');
      tag.className = 'ps-vu-tag';
      tag.textContent = lbl;
      row.appendChild(tag);
      const segs: HTMLElement[] = [];
      for (let i = 0; i < 12; i++) {
        const s = document.createElement('span');
        s.className = `ps-vu-seg ${i >= 10 ? 'hot' : i >= 7 ? 'warm' : 'cool'}`;
        row.appendChild(s);
        segs.push(s);
      }
      vuWrap.appendChild(row);
      return segs;
    };
    vuSegsL = makeVuRow('L');
    vuSegsR = makeVuRow('R');
    ctrlBar.appendChild(vuWrap);
    body.appendChild(ctrlBar);
  }

  // ---- Bottom Patch Jack Bay ----
  const jackBay = document.createElement('footer');
  jackBay.className = 'ps-jack-bay';
  for (const jack of spec.jacks) {
    const item = document.createElement('div');
    item.className = `ps-jack-item dir-${jack.direction} dom-${jack.domain}`;

    const sock = document.createElement('button');
    sock.type = 'button';
    sock.className = 'ps-jack-socket';
    sock.dataset.moduleId = mod.id;
    sock.dataset.jackId = jack.id;
    sock.dataset.direction = jack.direction;
    sock.title = `${spec.code} ${jack.label} (${jack.direction === 'out' ? 'Output' : 'Input'}) — Drag to patch, double-click to clear`;
    sock.innerHTML = `
      <span class="ps-jack-halo"></span>
      <span class="ps-jack-nut"></span>
      <span class="ps-jack-ring"></span>
      <span class="ps-jack-bore"></span>
    `;

    sock.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      cb.onUserGesture();
      cb.onJackPointerDown(mod.id, jack, e);
    });
    sock.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      cb.onJackDoubleClick(mod.id, jack);
    });

    const lbl = document.createElement('span');
    lbl.className = 'ps-jack-label';
    lbl.textContent = jack.label;

    item.append(sock, lbl);
    jackBay.appendChild(item);
    jackEls.set(jack.id, sock);
  }
  el.appendChild(jackBay);

  // ---- Helper: Update ENV-1 ADSR SVG Curve & Stage Markers ----
  const drawEnvSvg = (m: ModuleInstance) => {
    if (!envCurvePath || !envFillPath || !envGlowPath) return;
    const a = clamp((m.params.attack ?? 0.01) / 1.5, 0.035, 0.28);
    const d = clamp((m.params.decay ?? 0.22) / 2.0, 0.08, 0.34);
    const s = clamp(m.params.sustain ?? 0.28, 0, 1);
    const r = clamp((m.params.release ?? 0.18) / 2.5, 0.08, 0.26);

    const x0 = 10;
    const x1 = x0 + a * 214;
    const x2 = x1 + d * 214;
    const x3 = Math.min(234, x2 + 48);
    const x4 = Math.min(272, x3 + r * 196);
    const yBot = 68;
    const yTop = 10;
    const ySus = yBot - s * (yBot - yTop);

    envGeom = { x0, x1, x2, x3, x4, yTop, ySus, yBot, s };

    const pathD = `M ${x0} ${yBot} L ${x1.toFixed(1)} ${yTop} Q ${((x1 + x2) * 0.5).toFixed(1)} ${ySus.toFixed(1)} ${x2.toFixed(1)} ${ySus.toFixed(1)} L ${x3.toFixed(1)} ${ySus.toFixed(1)} Q ${((x3 + x4) * 0.5).toFixed(1)} ${yBot} ${x4.toFixed(1)} ${yBot}`;
    envCurvePath.setAttribute('d', pathD);
    envGlowPath.setAttribute('d', pathD);
    envFillPath.setAttribute('d', `${pathD} L ${x0} ${yBot} Z`);

    if (envGuidesGroup) {
      const lblA = Math.max(14, (x0 + x1) * 0.5);
      const lblD = Math.max(lblA + 16, (x1 + x2) * 0.5);
      const lblS = Math.max(lblD + 22, (x2 + x3) * 0.5);
      const lblR = Math.min(268, Math.max(lblS + 22, (x3 + x4) * 0.5));
      envGuidesGroup.innerHTML = `
        <line x1="${x1.toFixed(1)}" y1="8" x2="${x1.toFixed(1)}" y2="68" stroke="rgba(96,238,208,0.18)" stroke-width="1" stroke-dasharray="2 2" />
        <line x1="${x2.toFixed(1)}" y1="8" x2="${x2.toFixed(1)}" y2="68" stroke="rgba(96,238,208,0.15)" stroke-width="1" stroke-dasharray="2 2" />
        <line x1="${x3.toFixed(1)}" y1="8" x2="${x3.toFixed(1)}" y2="68" stroke="rgba(96,238,208,0.15)" stroke-width="1" stroke-dasharray="2 2" />
        <text x="${lblA.toFixed(1)}" y="76" fill="rgba(154,234,218,0.64)" font-size="8" font-weight="700" text-anchor="middle">A</text>
        <text x="${lblD.toFixed(1)}" y="76" fill="rgba(154,234,218,0.64)" font-size="8" font-weight="700" text-anchor="middle">D</text>
        <text x="${lblS.toFixed(1)}" y="76" fill="rgba(154,234,218,0.64)" font-size="8" font-weight="700" text-anchor="middle">S</text>
        <text x="${lblR.toFixed(1)}" y="76" fill="rgba(154,234,218,0.64)" font-size="8" font-weight="700" text-anchor="middle">R</text>
      `;
    }
  };

  // ---- Helper: Update LFO-1 Live Phase-Animated Waveform SVG ----
  const drawLfoSvg = (m: ModuleInstance, phaseCycle = 0, liveVal?: number) => {
    if (!lfoWavePath || !lfoGlowPath || !lfoFillPath) return;
    const shape = Math.round(m.params.wave ?? 0);
    const depth = clamp(m.params.depth ?? 0.65, 0, 1);
    const amp = 5.5 + depth * 14.5;
    const midY = 25;
    const steps = 64;

    let d = '';
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = u * 180;
      // Align exact live phase at x = 90 (u = 0.5) so wave glides cleanly past the center tracer dot
      const ph = phaseCycle + (u - 0.5) * 2.0;
      const v = evalLfoShape(shape, ph);
      const y = midY - v * amp;
      d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    lfoWavePath.setAttribute('d', d);
    lfoGlowPath.setAttribute('d', d);
    lfoFillPath.setAttribute('d', `${d} L 180 ${midY} L 0 ${midY} Z`);

    if (lfoDot && lfoDotHalo) {
      const centerV = shape === 0 && liveVal !== undefined ? liveVal : evalLfoShape(shape, phaseCycle);
      const cy = midY - clamp(centerV, -1, 1) * amp;
      const intensity = clamp(0.45 + (centerV * 0.5 + 0.5) * depth * 0.55, 0.35, 1);
      lfoDot.setAttribute('cy', cy.toFixed(1));
      lfoDotHalo.setAttribute('cy', cy.toFixed(1));
      lfoDotHalo.setAttribute('r', (5.5 + intensity * 4.5).toFixed(1));
      lfoDotHalo.setAttribute('opacity', (0.2 + intensity * 0.48).toFixed(2));
    }
  };

  // ---- Helper: Update VCF-1 Live Filter Frequency Response Curve SVG ----
  const buildFilterCurvePath = (fc: number, reso: number, mode: number): { d: string; fillD: string; peakX: number; peakY: number } => {
    const steps = 64;
    const xLeft = 4;
    const xRight = 260;
    const yTop = 5.5;
    const yBot = 52;
    let d = '';

    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const freq = Math.exp(lerp(VCF_LOG_MIN, VCF_LOG_MAX, u));
      const db = evalFilterDb(freq, fc, reso, mode);
      // Soft knee above +10 dB so high resonance peaks look bold without flat-clipping
      const dbVis = db > 10 ? 10 + (db - 10) * 0.42 : db;
      const normY = clamp((dbVis + 30) / 46, 0, 1);
      const x = xLeft + u * (xRight - xLeft);
      const y = yBot - normY * (yBot - yTop);
      d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }

    const fcNorm = clamp((Math.log(fc) - VCF_LOG_MIN) / (VCF_LOG_MAX - VCF_LOG_MIN), 0, 1);
    const peakX = xLeft + fcNorm * (xRight - xLeft);
    const fcDb = evalFilterDb(fc, fc, reso, mode);
    const fcDbVis = fcDb > 10 ? 10 + (fcDb - 10) * 0.42 : fcDb;
    const peakNormY = clamp((fcDbVis + 30) / 46, 0, 1);
    const peakY = yBot - peakNormY * (yBot - yTop);

    return {
      d,
      fillD: `${d} L ${xRight} ${yBot} L ${xLeft} ${yBot} Z`,
      peakX,
      peakY,
    };
  };

  const drawVcfSvg = (m: ModuleInstance, frame: TelemetryFrame | null) => {
    if (!vcfLinePath || !vcfGlowPath || !vcfFillPath || !vcfBasePath || !vcfCutLine || !vcfDot || !vcfDotHalo) {
      return;
    }

    const fcBase = clamp(m.params.cutoff ?? 520, 55, 12000);
    const reso = clamp(m.params.reso ?? 0.36, 0, 0.95);
    const cvAmt = clamp(m.params.cvAmt ?? 0.68, 0, 1);
    const mode = clamp(Math.round(m.params.mode ?? 0), 0, 2);

    let fcLive = fcBase;
    let modActive = false;

    if (frame) {
      const cvJack = clamp(frame.jackLevels[`${m.id}:cv`] ?? frame.jackLevels['vcf-1:cv'] ?? 0, 0, 1);
      const envVal = clamp(frame.envValues['env-1'] ?? Object.values(frame.envValues)[0] ?? 0, 0, 1);
      const lfoVal = clamp(frame.lfoValues['lfo-1'] ?? Object.values(frame.lfoValues)[0] ?? 0, -1, 1);

      if (cvJack > 0.015) {
        modActive = true;
        const cvPresence = clamp(cvJack * 2.8, 0, 1);
        const envTerm = envVal * 1.85 * cvPresence;
        // Reveal LFO sweep whenever CV carries modulation beyond pure ENV or during active sweeps
        const lfoShare = clamp((cvJack - envVal * 0.66) * 2.5, 0, 1);
        const lfoTerm = lfoVal * 1.28 * Math.max(lfoShare, cvJack > 0.48 ? 0.68 : 0);
        const baseCvLift = cvJack * 0.52;
        const octMod = cvAmt * (envTerm + lfoTerm + baseCvLift);
        fcLive = clamp(fcBase * Math.pow(2, octMod), 45, 14500);
      }
    }

    // Draw ghost base-cutoff curve when modulation shifts cutoff away from knob setting
    if (modActive && Math.abs(Math.log(fcLive / fcBase)) > 0.06) {
      const baseCurve = buildFilterCurvePath(fcBase, reso, mode);
      vcfBasePath.setAttribute('d', baseCurve.d);
      vcfBasePath.setAttribute('opacity', '0.78');
    } else {
      vcfBasePath.setAttribute('d', '');
      vcfBasePath.setAttribute('opacity', '0');
    }

    // Draw live modulated response curve
    const liveCurve = buildFilterCurvePath(fcLive, reso, mode);
    vcfLinePath.setAttribute('d', liveCurve.d);
    vcfGlowPath.setAttribute('d', liveCurve.d);
    vcfFillPath.setAttribute('d', liveCurve.fillD);

    const px = liveCurve.peakX.toFixed(1);
    const py = liveCurve.peakY.toFixed(1);
    vcfCutLine.setAttribute('x1', px);
    vcfCutLine.setAttribute('x2', px);
    vcfCutLine.setAttribute('y1', py);

    vcfDot.setAttribute('cx', px);
    vcfDot.setAttribute('cy', py);
    vcfDotHalo.setAttribute('cx', px);
    vcfDotHalo.setAttribute('cy', py);
    vcfDotHalo.setAttribute('r', (6.0 + reso * 5.8).toFixed(1));
    vcfDotHalo.setAttribute('opacity', (0.26 + reso * 0.52).toFixed(2));

    if (vcfModeTag) vcfModeTag.textContent = VCF_MODE_NAMES[mode] ?? 'LP24';
    if (vcfFreqTag) vcfFreqTag.textContent = formatVcfHz(fcLive);
  };

  const syncPosition = (
    m: ModuleInstance,
    overrideX?: number,
    overrideY?: number,
    scale = 1
  ) => {
    const rect = getModuleRect(m);
    const x = overrideX ?? rect.x;
    const y = overrideY ?? rect.y;
    el.style.width = `${rect.w}px`;
    el.style.height = `${rect.h}px`;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
  };

  const syncParams = (m: ModuleInstance, highlightedParam: string | null = null) => {
    for (const [pid, handle] of knobs.entries()) {
      const isHi = highlightedParam === pid;
      handle.setValue(m.params[pid] ?? 0, isHi);
      handle.setHighlighted(isHi);
    }
    for (const [pid, btns] of selectButtons.entries()) {
      const activeIdx = Math.round(m.params[pid] ?? 0);
      btns.forEach((b, idx) => b.classList.toggle('is-active', idx === activeIdx));
    }
    if (runBtn) {
      const on = (m.params.running ?? 0) > 0.5;
      runBtn.classList.toggle('is-running', on);
      const txt = runBtn.querySelector('.ps-run-text');
      if (txt) txt.textContent = on ? 'RUNNING' : 'RUN';
    }
    if (m.type === 'seq' && seqStepCols.length === 8) {
      const scaleIdx = Math.round(m.params.scale ?? 0);
      const notes = m.seqNotes ?? [0, 0, 12, 7, 0, 3, 7, 5];
      const gates = m.seqGates ?? [1, 1, 1, 1, 1, 1, 1, 1];
      for (let i = 0; i < 8; i++) {
        const nVal = notes[i] ?? 0;
        const pct = clamp(((nVal + 6) / 24) * 100, 10, 100);
        seqStepCols[i].bar.style.height = `${pct.toFixed(1)}%`;
        seqStepCols[i].noteEl.textContent = midiToNoteName(quantizeToScale(nVal, scaleIdx));
        seqStepCols[i].gateBtn.classList.toggle('is-on', (gates[i] ?? 1) > 0);
        seqStepCols[i].col.classList.toggle('is-muted', (gates[i] ?? 1) <= 0);
      }
    }
    if (m.type === 'env') drawEnvSvg(m);
    if (m.type === 'lfo') drawLfoSvg(m, 0);
    if (m.type === 'vcf') drawVcfSvg(m, null);
  };

  const updateTelemetry = (m: ModuleInstance, frame: TelemetryFrame) => {
    // Update jack LED glow levels
    for (const [jid, sock] of jackEls.entries()) {
      const lvl = clamp(frame.jackLevels[`${m.id}:${jid}`] ?? 0, 0, 1);
      sock.style.setProperty('--sig', lvl.toFixed(3));
      sock.classList.toggle('is-lit', lvl > 0.05);
    }

    if (m.type === 'seq') {
      for (let i = 0; i < seqStepCols.length; i++) {
        seqStepCols[i].col.classList.toggle('is-current', frame.seqStep === i);
      }
    } else if (m.type === 'lfo' && lfoLamp) {
      const v = clamp(frame.lfoValues[m.id] ?? 0, -1, 1);
      const dv = v - lfoPrevVal;
      if (dv > 0.0005) lfoSlopeSign = 1;
      else if (dv < -0.0005) lfoSlopeSign = -1;
      lfoPrevVal = v;

      // Exact deterministic instantaneous phase cycle from live LFO value & slope
      const asinV = Math.asin(v);
      const phi = lfoSlopeSign >= 0
        ? (asinV + Math.PI * 2) % (Math.PI * 2)
        : Math.PI - asinV;
      const phaseCycle = phi / (Math.PI * 2);

      drawLfoSvg(m, phaseCycle, v);

      const glow = clamp((v * 0.5 + 0.5) * (m.params.depth ?? 0.65), 0.06, 1);
      lfoLamp.style.setProperty('--glow', glow.toFixed(3));
    } else if (m.type === 'env' && envDot && envDotHalo) {
      const ev = clamp(frame.envValues[m.id] ?? 0, 0, 1);
      const { x0, x1, x2, x3, x4, yTop, yBot, s } = envGeom;

      // Track deterministic ADSR stage so phosphor tracer dot rides exactly ON the curve
      if (ev <= 0.006) {
        envStage = 'idle';
      } else if (ev > envPrevVal + 0.004) {
        envStage = 'attack';
      } else if (ev >= s - 0.025) {
        envStage = 'decay';
      } else {
        envStage = 'release';
      }
      envPrevVal = ev;

      let cx = x0;
      let cy = yBot;

      if (envStage === 'attack') {
        cx = lerp(x0, x1, ev);
        cy = lerp(yBot, yTop, ev);
      } else if (envStage === 'decay') {
        const span = Math.max(0.02, 1 - s);
        const rem = clamp((ev - s) / span, 0, 1);
        const t = 1 - Math.sqrt(rem);
        const oneMinusT = 1 - t;
        const cpX = (x1 + x2) * 0.5;
        cx = oneMinusT * oneMinusT * x1 + 2 * oneMinusT * t * cpX + t * t * x2;
        cy = yBot - ev * (yBot - yTop);
      } else if (envStage === 'release') {
        const span = Math.max(0.02, s);
        const rem = clamp(ev / span, 0, 1);
        const t = 1 - Math.sqrt(rem);
        const oneMinusT = 1 - t;
        const cpX = (x3 + x4) * 0.5;
        cx = oneMinusT * oneMinusT * x3 + 2 * oneMinusT * t * cpX + t * t * x4;
        cy = yBot - ev * (yBot - yTop);
      }

      envDot.setAttribute('cx', cx.toFixed(1));
      envDot.setAttribute('cy', cy.toFixed(1));
      envDot.setAttribute('opacity', (0.35 + ev * 0.65).toFixed(2));
      envDotHalo.setAttribute('cx', cx.toFixed(1));
      envDotHalo.setAttribute('cy', cy.toFixed(1));
      envDotHalo.setAttribute('r', (5.5 + ev * 6.5).toFixed(1));
      envDotHalo.setAttribute('opacity', (0.12 + ev * 0.55).toFixed(2));
      if (envFillPath) {
        envFillPath.setAttribute('opacity', (0.62 + ev * 0.38).toFixed(2));
      }
    } else if (m.type === 'vcf') {
      drawVcfSvg(m, frame);
    } else if (m.type === 'drm') {
      const hits = frame.drumHits;
      const kick = clamp(hits?.kick ?? 0, 0, 1);
      const snare = clamp(hits?.snare ?? 0, 0, 1);
      const hat = clamp(hits?.hat ?? 0, 0, 1);
      if (drmPads.kick) {
        drmPads.kick.style.setProperty('--hit', kick.toFixed(3));
        drmPads.kick.classList.toggle('is-hit', kick > 0.06);
      }
      if (drmPads.snare) {
        drmPads.snare.style.setProperty('--hit', snare.toFixed(3));
        drmPads.snare.classList.toggle('is-hit', snare > 0.06);
      }
      if (drmPads.hat) {
        drmPads.hat.style.setProperty('--hit', hat.toFixed(3));
        drmPads.hat.classList.toggle('is-hit', hat > 0.06);
      }
    } else if (m.type === 'mix' && mixMeters.length === 4) {
      const keys = ['ch1', 'ch2', 'ch3', 'ch4'];
      keys.forEach((k, idx) => {
        const sig = clamp((frame.jackLevels[`${m.id}:${k}`] ?? 0) * (m.params[k] ?? 0.5), 0, 1);
        mixMeters[idx].style.width = `${Math.round(sig * 100)}%`;
      });
    } else if (m.type === 'out' && monitorDisplay) {
      monitorDisplay.render(frame);
      const litL = Math.round(frame.levelL * 12);
      const litR = Math.round(frame.levelR * 12);
      const pkL = Math.min(11, Math.floor(frame.peakL * 12));
      const pkR = Math.min(11, Math.floor(frame.peakR * 12));
      vuSegsL.forEach((seg, i) => {
        seg.classList.toggle('is-lit', i < litL || (frame.peakL > 0.05 && i === pkL));
      });
      vuSegsR.forEach((seg, i) => {
        seg.classList.toggle('is-lit', i < litR || (frame.peakR > 0.05 && i === pkR));
      });
    }
  };

  syncPosition(mod);
  syncParams(mod);

  return {
    id: mod.id,
    el,
    knobs,
    jackEls,
    controlEls,
    syncPosition,
    syncParams,
    updateTelemetry,
  };
}
