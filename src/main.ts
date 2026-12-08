import './style.css';
import { LiveSynthEngine } from './audio/liveEngine';
import {
  encodeStereoWav24,
  OfflineDemoResult,
  renderOfflineDemoAudio,
  sampleOfflineTelemetry,
} from './audio/offlineDemo';
import {
  CABLE_PALETTE,
  createDefaultModule,
  getJackDomain,
  MODULE_CATALOG,
  MODULE_ORDER,
} from './core/moduleCatalog';
import {
  BUILTIN_PRESETS,
  clonePatch,
  isValidPatchData,
  loadSavedPatches,
  savePatchToLocalStorage,
} from './core/presets';
import { clamp, easeInOutCubic, easeOutBack, easeOutCubic, lerp, midiToNoteName } from './core/prng';
import {
  CableConnection,
  JackSpec,
  ModuleInstance,
  ModuleType,
  PatchData,
  SignalDomain,
  TelemetryFrame,
} from './core/types';
import {
  buildDemoCablesAtTime,
  buildDemoModulesAtTime,
  DEMO_CABLES,
  DEMO_DURATION,
  DEMO_FPS,
  DEMO_KNOB_AUTOMATIONS,
  DEMO_MODULES,
  DEMO_PATTERN_CHANGES,
  DEMO_SEQ_NOTE_CHANGES,
  DEMO_SEQ_START,
  getDemoCameraAtTime,
  getDemoRipples,
  getDemoSeqNotesAtTime,
} from './demo/timeline';
import { CableRenderSpec, PatchCablePhysics } from './physics/cables';
import { createModuleView, ModuleViewHandle } from './ui/moduleRenderer';
import {
  BAY_LEFT,
  BAY_TOP_ROW0,
  BAY_TOP_ROW1,
  findAvailableSlot,
  getModuleRect,
  ROW_HEIGHT,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  tryPlaceDraggedModule,
  UNIT_PX,
} from './ui/rackLayout';

declare global {
  interface Window {
    __prepareCapture?: () => Promise<{ duration: number; fps: number; sampleRate: number }>;
    __setTime?: (t: number) => void;
    __exportDemoWavBase64?: () => string;
    __getDuration?: () => number;
    __getPatchState?: () => {
      moduleCount: number;
      cableCount: number;
      audioRunning: boolean;
      seqRunning: boolean;
      canUndo: boolean;
      presetName: string;
    };
  }
}

interface PatchSnapshot {
  name: string;
  modules: ModuleInstance[];
  cables: CableConnection[];
}

/** Home/upper row chromatic keyboard: A W S E D F T G Y H U J K -> D2 (38) .. D3 (50) */
const PIANO_KEY_TO_MIDI: Record<string, number> = {
  a: 38, // D2
  w: 39, // D#2
  s: 40, // E2
  e: 41, // F2
  d: 42, // F#2
  f: 43, // G2
  t: 44, // G#2
  g: 45, // A2
  y: 46, // A#2
  h: 47, // B2
  u: 48, // C3
  j: 49, // C#3
  k: 50, // D3
};

const isCaptureMode = new URLSearchParams(window.location.search).get('capture') === '1';

const NB3_ASSET_FILES = [
  'studio-desk.webp',
  'walnut-cheek.webp',
  'rail-aluminum.webp',
  'busboard-pcb.webp',
  'panel-graphite.webp',
  'panel-titanium.webp',
  'panel-slate.webp',
  'panel-bronze.webp',
  'panel-crimson.webp',
  'knob-dark.webp',
  'knob-silver.webp',
  'jack-chrome.webp',
  'jack-brass.webp',
  'screw-hex.webp',
  'jewel-amber.webp',
  'plug-cap.webp',
] as const;

let nb3PreloadPromise: Promise<void> | null = null;
const nb3ImageCache: HTMLImageElement[] = [];

function preloadNb3Assets(): Promise<void> {
  if (nb3PreloadPromise) return nb3PreloadPromise;
  if (typeof Image === 'undefined') {
    nb3PreloadPromise = Promise.resolve();
    return nb3PreloadPromise;
  }
  const baseHref = typeof document !== 'undefined' ? document.baseURI : window.location.href;
  nb3PreloadPromise = Promise.all(
    NB3_ASSET_FILES.map(
      (file) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.decoding = 'async';
          nb3ImageCache.push(img);
          const done = () => resolve();
          img.onload = () => {
            if (typeof img.decode === 'function') {
              img.decode().then(done, done);
            } else {
              done();
            }
          };
          img.onerror = done;
          img.src = new URL(`./assets/nb3/${file}`, baseHref).href;
        })
    )
  ).then(() => undefined);
  return nb3PreloadPromise;
}

class PatchSynthApp {
  private root: HTMLElement;
  private stageEl!: HTMLElement;
  private cameraEl!: HTMLElement;
  private modulesLayerEl!: HTMLElement;
  private cablesCtx!: CanvasRenderingContext2D;
  private cursorLayerEl!: HTMLElement;
  private cursorEl!: HTMLElement;
  private toastEl!: HTMLElement;
  private powerBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;
  private presetSelect!: HTMLSelectElement;
  private drawerEl!: HTMLElement;
  private captureBeatEl!: HTMLElement;

  private modules: ModuleInstance[] = [];
  private cables: CableConnection[] = [];
  private moduleViews = new Map<string, ModuleViewHandle>();
  private cablePhysics = new PatchCablePhysics();
  private engine = new LiveSynthEngine();
  private nextColorIdx = 0;
  private nextModuleUid = 100;
  private currentPatchName = 'Pulse Meridian';
  private toastTimer: number | null = null;

  // Interactive undo/redo history
  private undoStack: PatchSnapshot[] = [];
  private redoStack: PatchSnapshot[] = [];
  private readonly maxUndoDepth = 50;
  private lastParamUndoMeta: { moduleId: string; paramId: string; ts: number } | null = null;
  private dragModuleUndoSnapshot: PatchSnapshot | null = null;
  private dragCableUndoSnapshot: PatchSnapshot | null = null;

  // Interactive jack hover & keyboard audition state
  private hoveredJack: { moduleId: string; jackId: string } | null = null;
  private heldKeyboardNotes = new Map<string, number>();

  // Interactive dragging state
  private dragCable: {
    fromModuleId: string;
    fromJackId: string;
    fromDir: 'in' | 'out';
    domain: SignalDomain;
    color: string;
    x: number;
    y: number;
  } | null = null;

  private dragModule: {
    moduleId: string;
    offsetX: number;
    offsetY: number;
    curX: number;
    curY: number;
  } | null = null;

  // Capture mode deterministic state
  private offlineAudio: OfflineDemoResult | null = null;
  private lastCaptureTime = -1;
  private pluggedImpulsesFired = new Set<string>();
  private stageScale = 1;

  // Interactive 2.5D studio workbench depth parallax state
  private parallaxTargetX = 0;
  private parallaxTargetY = 0;
  private parallaxX = 0;
  private parallaxY = 0;
  private lastParallaxWrittenX = 0;
  private lastParallaxWrittenY = 0;
  private reducedMotionQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
  private coarsePointerQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)')
      : null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.buildShell();
    this.updateResponsiveScale();
    window.addEventListener('resize', () => this.updateResponsiveScale());

    if (isCaptureMode) {
      this.setupCaptureApi();
      // Start clean empty rack for immediate first-frame readiness
      this.applyCaptureTime(0);
    } else {
      void Promise.all([this.cablePhysics.preloadAssets(), preloadNb3Assets()]);
      this.loadPatch(BUILTIN_PRESETS[0], false, false);
      this.syncUndoUi();
      this.bindKeyboardControls();
      this.startInteractiveLoop();
    }
  }

  private buildShell(): void {
    this.root.innerHTML = '';
    const stage = document.createElement('div');
    stage.className = `ps-stage ${isCaptureMode ? 'is-capture' : ''}`;
    this.stageEl = stage;

    // Top studio toolbar
    const topbar = document.createElement('header');
    topbar.className = 'ps-topbar';

    const brand = document.createElement('div');
    brand.className = 'ps-brand';
    brand.innerHTML = `
      <h1 class="ps-brand-title">PATCH SYNTH</h1>
      <span class="ps-brand-series">SERIES IV MODULAR</span>
    `;

    const captureTag = document.createElement('div');
    captureTag.className = 'ps-capture-tag';
    captureTag.textContent = 'ANALOG RACK SYSTEM';
    this.captureBeatEl = captureTag;

    const controls = document.createElement('div');
    controls.className = 'ps-toolbar-controls';

    // Audio Power button
    const powerBtn = document.createElement('button');
    powerBtn.type = 'button';
    powerBtn.className = 'ps-tool-btn ps-power-btn';
    powerBtn.title = 'Toggle live WebAudio synth (Keys A–K play D2–D3 · Space toggles SEQ-8)';
    powerBtn.innerHTML = `<span class="ps-power-dot"></span><span class="ps-power-label">Start Audio</span>`;
    powerBtn.addEventListener('click', async () => {
      const on = await this.engine.togglePower();
      this.syncPowerUi(on);
      this.showToast(on ? 'Audio engine active' : 'Audio engine paused');
    });
    this.powerBtn = powerBtn;

    // Preset selector
    const presetSelect = document.createElement('select');
    presetSelect.className = 'ps-tool-select';
    presetSelect.setAttribute('aria-label', 'Select preset patch');
    this.presetSelect = presetSelect;
    this.refreshPresetOptions();
    presetSelect.addEventListener('change', () => {
      const idx = presetSelect.value;
      const all = this.getAllPatches();
      const chosen = all.find((p) => p.name === idx);
      if (chosen) {
        this.loadPatch(chosen, true, true);
        this.showToast(`Loaded "${chosen.name}"`);
      }
    });

    // Add Module button
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'ps-tool-btn';
    addBtn.textContent = '+ Module';
    addBtn.title = 'Add a module to an open rack bay';
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.drawerEl.classList.toggle('is-open');
    });

    // Undo button (compact, unobtrusive)
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'ps-tool-btn ps-undo-btn';
    undoBtn.textContent = 'Undo';
    undoBtn.title = 'Undo last edit (Ctrl+Z · Redo: Ctrl+Shift+Z)';
    undoBtn.disabled = true;
    undoBtn.addEventListener('click', () => this.undo());
    this.undoBtn = undoBtn;

    // Save to localStorage
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'ps-tool-btn';
    saveBtn.textContent = 'Save';
    saveBtn.title = 'Save patch to browser storage';
    saveBtn.addEventListener('click', () => {
      const name = window.prompt('Save patch name:', this.currentPatchName);
      if (!name || !name.trim()) return;
      const clean = name.trim();
      this.currentPatchName = clean;
      savePatchToLocalStorage(this.exportCurrentPatch(clean));
      this.refreshPresetOptions();
      this.presetSelect.value = clean;
      this.showToast(`Saved "${clean}"`);
    });

    // Export JSON file
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'ps-tool-btn';
    exportBtn.textContent = 'Export';
    exportBtn.title = 'Export current patch as JSON';
    exportBtn.addEventListener('click', () => {
      const patch = this.exportCurrentPatch(this.currentPatchName);
      const blob = new Blob([JSON.stringify(patch, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${patch.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.patch.json`;
      a.click();
      URL.revokeObjectURL(url);
      this.showToast(`Exported ${a.download}`);
    });

    // Import JSON file
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!isValidPatchData(parsed)) {
          this.showToast('Invalid Patch Synth JSON file');
          return;
        }
        this.loadPatch(parsed, true, true);
        this.showToast(`Imported "${parsed.name}"`);
      } catch {
        this.showToast('Could not read JSON file');
      } finally {
        fileInput.value = '';
      }
    });

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'ps-tool-btn';
    importBtn.textContent = 'Import';
    importBtn.title = 'Import patch from JSON file';
    importBtn.addEventListener('click', () => fileInput.click());

    // Clear cables button
    const clearCablesBtn = document.createElement('button');
    clearCablesBtn.type = 'button';
    clearCablesBtn.className = 'ps-tool-btn';
    clearCablesBtn.textContent = 'Clear';
    clearCablesBtn.title = 'Clear all patch cables';
    clearCablesBtn.addEventListener('click', () => {
      if (this.cables.length === 0) {
        this.showToast('No cables to clear');
        return;
      }
      this.pushUndoSnapshot();
      this.cables = [];
      this.cablePhysics.reset();
      this.engine.syncPatch(this.modules, this.cables);
      this.showToast('All patch cables cleared');
    });

    controls.append(
      powerBtn,
      presetSelect,
      addBtn,
      undoBtn,
      saveBtn,
      exportBtn,
      importBtn,
      clearCablesBtn,
      fileInput
    );
    topbar.append(brand, captureTag, controls);

    // Module drawer
    const drawer = document.createElement('aside');
    drawer.className = 'ps-drawer';
    drawer.innerHTML = `<h2 class="ps-drawer-title">Add Module to Rack</h2>`;
    const drawerGrid = document.createElement('div');
    drawerGrid.className = 'ps-drawer-grid';
    for (const type of MODULE_ORDER) {
      const spec = MODULE_CATALOG[type];
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ps-drawer-item';
      item.innerHTML = `
        <span class="ps-drawer-code" style="color:${spec.accent}">${spec.code} · ${spec.name}</span>
        <span class="ps-drawer-name">${spec.widthUnits}U bay</span>
      `;
      item.addEventListener('click', () => {
        this.addModuleInteractive(type);
        drawer.classList.remove('is-open');
      });
      drawerGrid.appendChild(item);
    }
    drawer.appendChild(drawerGrid);
    this.drawerEl = drawer;

    document.addEventListener('click', (e) => {
      if (!drawer.contains(e.target as Node) && e.target !== addBtn) {
        drawer.classList.remove('is-open');
      }
    });

    // Toast notification
    const toast = document.createElement('div');
    toast.className = 'ps-status-toast';
    this.toastEl = toast;

    // Camera Layer (contains case + modules + cables + demo cursor in exact 1920x1080 space)
    const camera = document.createElement('div');
    camera.className = 'ps-camera-layer';
    this.cameraEl = camera;

    // Studio Skiff Rack Case
    const rackCase = document.createElement('div');
    rackCase.className = 'ps-rack-case';
    rackCase.innerHTML = `
      <div class="ps-cheek ps-cheek-left"></div>
      <div class="ps-cheek ps-cheek-right"></div>
      <div class="ps-case-frame">
        <div class="ps-rail ps-rail-top"></div>
        <div class="ps-bay-backplane ps-bay-row0">
          <div class="ps-busboard">
            <span class="ps-bus-header"></span><span class="ps-bus-header"></span>
            <span class="ps-bus-header"></span><span class="ps-bus-header"></span>
            <span class="ps-bus-header"></span><span class="ps-bus-header"></span>
          </div>
          <span class="ps-bus-label">UPPER BAY · +12V / -12V</span>
        </div>
        <div class="ps-rail ps-rail-mid"></div>
        <div class="ps-bay-backplane ps-bay-row1">
          <div class="ps-busboard">
            <span class="ps-bus-header"></span><span class="ps-bus-header"></span>
            <span class="ps-bus-header"></span><span class="ps-bus-header"></span>
            <span class="ps-bus-header"></span><span class="ps-bus-header"></span>
          </div>
          <span class="ps-bus-label">LOWER BAY · +12V / -12V</span>
        </div>
        <div class="ps-rail ps-rail-bot"></div>
      </div>
    `;

    const modulesLayer = document.createElement('div');
    modulesLayer.className = 'ps-modules-layer';
    this.modulesLayerEl = modulesLayer;

    const canvas = document.createElement('canvas');
    canvas.className = 'ps-cables-canvas';
    canvas.width = STAGE_WIDTH;
    canvas.height = STAGE_HEIGHT;
    this.cablesCtx = canvas.getContext('2d')!;

    const cursorLayer = document.createElement('div');
    cursorLayer.className = 'ps-cursor-layer';
    cursorLayer.innerHTML = `
      <div class="ps-demo-cursor" id="ps-demo-cursor">
        <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
          <path d="M5 3 L5 29 L12.5 22 L17.8 32 L22 29.8 L16.8 20 L27 20 Z"
            fill="#f7f9fc" stroke="#101318" stroke-width="2.4" stroke-linejoin="round" />
        </svg>
      </div>
    `;
    this.cursorLayerEl = cursorLayer;
    this.cursorEl = cursorLayer.querySelector('#ps-demo-cursor') as HTMLElement;

    const deskBg = document.createElement('div');
    deskBg.className = 'ps-desk-bg';
    deskBg.setAttribute('aria-hidden', 'true');

    const lampSheen = document.createElement('div');
    lampSheen.className = 'ps-lamp-sheen';
    lampSheen.setAttribute('aria-hidden', 'true');

    camera.append(rackCase, modulesLayer, canvas, cursorLayer);
    stage.append(deskBg, topbar, drawer, toast, camera, lampSheen);
    this.root.appendChild(stage);

    // Global pointer handlers for interactive cable & module dragging + subtle 2.5D desk parallax
    if (!isCaptureMode) {
      window.addEventListener('pointermove', (e) => {
        this.updateParallaxTarget(e);
        this.handleGlobalPointerMove(e);
      });
      window.addEventListener('pointerup', (e) => this.handleGlobalPointerUp(e));
      window.addEventListener('pointercancel', () => this.cancelActiveDrags());
      document.addEventListener('pointerleave', () => {
        this.parallaxTargetX = 0;
        this.parallaxTargetY = 0;
      });
      window.addEventListener('blur', () => {
        this.parallaxTargetX = 0;
        this.parallaxTargetY = 0;
      });
    }
  }

  private isParallaxEnabled(): boolean {
    if (isCaptureMode) return false;
    if (window.innerWidth < 768) return false;
    if (this.reducedMotionQuery?.matches) return false;
    if (this.coarsePointerQuery?.matches) return false;
    return true;
  }

  private updateParallaxTarget(e: PointerEvent): void {
    if (!this.isParallaxEnabled() || e.pointerType === 'touch') {
      this.parallaxTargetX = 0;
      this.parallaxTargetY = 0;
      return;
    }
    this.parallaxTargetX = clamp((e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, -1, 1);
    this.parallaxTargetY = clamp((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1, -1, 1);
  }

  private stepInteractiveParallax(): void {
    const enabled = this.isParallaxEnabled();
    const tx = enabled ? this.parallaxTargetX : 0;
    const ty = enabled ? this.parallaxTargetY : 0;
    this.parallaxX += (tx - this.parallaxX) * 0.08;
    this.parallaxY += (ty - this.parallaxY) * 0.08;
    if (
      Math.abs(this.parallaxX - this.lastParallaxWrittenX) > 0.0004 ||
      Math.abs(this.parallaxY - this.lastParallaxWrittenY) > 0.0004
    ) {
      this.lastParallaxWrittenX = this.parallaxX;
      this.lastParallaxWrittenY = this.parallaxY;
      this.stageEl.style.setProperty('--px', this.parallaxX.toFixed(4));
      this.stageEl.style.setProperty('--py', this.parallaxY.toFixed(4));
    }
  }

  private bindKeyboardControls(): void {
    window.addEventListener('keydown', (e) => this.handleKeyDown(e));
    window.addEventListener('keyup', (e) => this.handleKeyUp(e));
    window.addEventListener('blur', () => this.releaseAllKeyboardNotes());
  }

  private isFormFieldFocused(target: EventTarget | null): boolean {
    const check = (el: Element | null): boolean => {
      if (!el) return false;
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      return (el as HTMLElement).isContentEditable === true;
    };
    return check(target instanceof Element ? target : null) || check(document.activeElement);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (isCaptureMode) return;
    if (this.isFormFieldFocused(e.target)) return;

    const modKey = e.ctrlKey || e.metaKey;
    if (modKey && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          this.redo();
        } else {
          this.undo();
        }
        return;
      }
      if (k === 'y' && !e.shiftKey) {
        e.preventDefault();
        this.redo();
        return;
      }
      return;
    }

    if (e.altKey) return;

    // Spacebar toggles SEQ-8 RUN
    if (e.code === 'Space' || e.key === ' ') {
      if (e.repeat) return;
      e.preventDefault();
      this.ensureAudioOnGesture();
      this.toggleSequencerRun();
      return;
    }

    // Playable computer keyboard (A W S E D F T G Y H U J K -> D2..D3 chromatic)
    const key = e.key.toLowerCase();
    const midi = PIANO_KEY_TO_MIDI[key];
    if (midi === undefined) return;
    if (e.repeat || this.heldKeyboardNotes.has(key)) return;

    e.preventDefault();
    this.heldKeyboardNotes.set(key, midi);
    this.showToast(`Key · ${midiToNoteName(midi)}`);

    this.engine.triggerKeyboardNote(midi);
    if (!this.engine.isRunning()) {
      void this.engine.ensureStarted().then((on) => this.syncPowerUi(on));
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (isCaptureMode) return;
    if ((e.code === 'Space' || e.key === ' ') && !this.isFormFieldFocused(e.target)) {
      e.preventDefault();
      return;
    }
    const key = e.key.toLowerCase();
    const midi = this.heldKeyboardNotes.get(key);
    if (midi === undefined) return;
    this.heldKeyboardNotes.delete(key);
    this.engine.releaseKeyboardNote(midi);
  }

  private releaseAllKeyboardNotes(): void {
    if (this.heldKeyboardNotes.size === 0) return;
    for (const midi of this.heldKeyboardNotes.values()) {
      this.engine.releaseKeyboardNote(midi);
    }
    this.heldKeyboardNotes.clear();
  }

  private toggleSequencerRun(): void {
    const seq = this.modules.find((m) => m.type === 'seq');
    if (!seq) {
      this.showToast('No SEQ-8 module in rack');
      return;
    }
    const next = (seq.params.running ?? 0) > 0.5 ? 0 : 1;
    this.handleParamChange(seq.id, 'running', next);
    this.showToast(next ? 'SEQ-8 Running' : 'SEQ-8 Stopped');
  }

  // ---- Undo / Redo History ----
  private captureSnapshot(): PatchSnapshot {
    return {
      name: this.currentPatchName,
      modules: JSON.parse(JSON.stringify(this.modules)) as ModuleInstance[],
      cables: JSON.parse(JSON.stringify(this.cables)) as CableConnection[],
    };
  }

  private pushUndoSnapshot(snapshot?: PatchSnapshot): void {
    if (isCaptureMode) return;
    const snap = snapshot ?? this.captureSnapshot();
    this.undoStack.push(snap);
    if (this.undoStack.length > this.maxUndoDepth) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.syncUndoUi();
  }

  private restoreSnapshot(snap: PatchSnapshot): void {
    this.currentPatchName = snap.name;
    this.modules = JSON.parse(JSON.stringify(snap.modules)) as ModuleInstance[];
    this.cables = JSON.parse(JSON.stringify(snap.cables)) as CableConnection[];
    this.hoveredJack = null;
    this.cablePhysics.reset();
    this.rebuildModuleDom();
    this.engine.syncPatch(this.modules, this.cables);
    this.refreshPresetOptions();
    this.presetSelect.value = this.currentPatchName;
    this.syncUndoUi();
  }

  private undo(): void {
    if (isCaptureMode) return;
    if (this.undoStack.length === 0) {
      this.showToast('Nothing to undo');
      return;
    }
    this.lastParamUndoMeta = null;
    this.redoStack.push(this.captureSnapshot());
    const prev = this.undoStack.pop()!;
    this.restoreSnapshot(prev);
    this.showToast('Undid last edit');
  }

  private redo(): void {
    if (isCaptureMode) return;
    if (this.redoStack.length === 0) {
      this.showToast('Nothing to redo');
      return;
    }
    this.lastParamUndoMeta = null;
    this.undoStack.push(this.captureSnapshot());
    const next = this.redoStack.pop()!;
    this.restoreSnapshot(next);
    this.showToast('Redid edit');
  }

  private syncUndoUi(): void {
    if (!this.undoBtn) return;
    const empty = this.undoStack.length === 0;
    this.undoBtn.disabled = empty;
    this.undoBtn.style.opacity = empty ? '0.45' : '1';
    this.undoBtn.style.cursor = empty ? 'default' : 'pointer';
    this.undoBtn.title = empty
      ? 'Nothing to undo'
      : `Undo last edit (${this.undoStack.length} step${this.undoStack.length === 1 ? '' : 's'} · Ctrl+Z)`;
  }

  private updateResponsiveScale(): void {
    this.stageScale = Math.min(window.innerWidth / STAGE_WIDTH, window.innerHeight / STAGE_HEIGHT);
    this.stageEl.style.transform = `scale(${this.stageScale.toFixed(5)})`;
  }

  private clientToStage(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.stageEl.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / Math.max(1, rect.width)) * STAGE_WIDTH,
      y: ((clientY - rect.top) / Math.max(1, rect.height)) * STAGE_HEIGHT,
    };
  }

  private getAllPatches(): PatchData[] {
    return [...BUILTIN_PRESETS, ...loadSavedPatches()];
  }

  private refreshPresetOptions(): void {
    const all = this.getAllPatches();
    this.presetSelect.innerHTML = '';
    const builtGroup = document.createElement('optgroup');
    builtGroup.label = 'Built-in Presets';
    for (const p of BUILTIN_PRESETS) {
      const opt = document.createElement('option');
      opt.value = p.name;
      opt.textContent = p.name;
      builtGroup.appendChild(opt);
    }
    this.presetSelect.appendChild(builtGroup);

    const saved = all.slice(BUILTIN_PRESETS.length);
    if (saved.length > 0) {
      const savedGroup = document.createElement('optgroup');
      savedGroup.label = 'Saved Patches';
      for (const p of saved) {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = p.name;
        savedGroup.appendChild(opt);
      }
      this.presetSelect.appendChild(savedGroup);
    }
    this.presetSelect.value = this.currentPatchName;
  }

  private exportCurrentPatch(name: string): PatchData {
    return {
      version: 1,
      name,
      modules: JSON.parse(JSON.stringify(this.modules)),
      cables: JSON.parse(JSON.stringify(this.cables)),
    };
  }

  private loadPatch(patch: PatchData, startAudioIfReady: boolean, recordUndo = false): void {
    if (recordUndo && this.modules.length > 0) {
      this.pushUndoSnapshot();
    }
    const copy = clonePatch(patch);
    this.currentPatchName = copy.name;
    this.modules = copy.modules;
    this.cables = copy.cables;
    this.hoveredJack = null;
    this.lastParamUndoMeta = null;
    this.cablePhysics.reset();
    this.rebuildModuleDom();
    this.engine.syncPatch(this.modules, this.cables);
    if (startAudioIfReady && this.engine.isInitialized()) {
      void this.engine.ensureStarted().then((on) => this.syncPowerUi(on));
    }
    this.refreshPresetOptions();
    this.presetSelect.value = this.currentPatchName;
  }

  private syncPowerUi(on: boolean): void {
    this.powerBtn.classList.toggle('is-on', on);
    const lbl = this.powerBtn.querySelector('.ps-power-label');
    if (lbl) lbl.textContent = on ? 'Audio On' : 'Start Audio';
  }

  private showToast(msg: string): void {
    if (isCaptureMode) return;
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('is-visible');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
    }, 2200);
  }

  private ensureAudioOnGesture = (): void => {
    if (isCaptureMode) return;
    if (!this.engine.isInitialized()) {
      void this.engine.ensureStarted().then((on) => this.syncPowerUi(on));
    }
  };

  private rebuildModuleDom(): void {
    const existingIds = new Set(this.modules.map((m) => m.id));
    for (const [id, view] of this.moduleViews.entries()) {
      if (!existingIds.has(id)) {
        view.el.remove();
        this.moduleViews.delete(id);
      }
    }

    for (const mod of this.modules) {
      let view = this.moduleViews.get(mod.id);
      if (!view) {
        view = createModuleView(mod, isCaptureMode, {
          onParamChange: (mid, pid, val) => this.handleParamChange(mid, pid, val),
          onSeqNoteChange: (mid, idx, semi) => this.handleSeqNoteChange(mid, idx, semi),
          onSeqGateToggle: (mid, idx) => this.handleSeqGateToggle(mid, idx),
          onEnvTrigger: (mid) => this.engine.triggerManualEnv(mid),
          onDrumTrigger: (mid: string, voice: 'kick' | 'snare' | 'hat') =>
            (
              this.engine as {
                triggerDrumHit?: (id: string, v: 'kick' | 'snare' | 'hat') => void;
              }
            ).triggerDrumHit?.(mid, voice),
          onModuleDragStart: (mid, e) => this.startModuleDrag(mid, e),
          onModuleRemove: (mid) => this.removeModuleInteractive(mid),
          onJackPointerDown: (mid, jack, e) => this.startCableDrag(mid, jack, e),
          onJackDoubleClick: (mid, jack) => this.clearJackCables(mid, jack),
          onUserGesture: this.ensureAudioOnGesture,
        });

        // Interactive jack ergonomics: right-click to unplug & hover to highlight connected cables
        if (!isCaptureMode) {
          const spec = MODULE_CATALOG[mod.type];
          for (const jack of spec.jacks) {
            const sock = view.jackEls.get(jack.id);
            if (!sock) continue;
            sock.title = `${spec.code} ${jack.label} (${
              jack.direction === 'out' ? 'Output' : 'Input'
            }) — Drag to patch, right-click or double-click to unplug`;
            sock.addEventListener('contextmenu', (e) => {
              e.preventDefault();
              e.stopPropagation();
              this.clearJackCables(mod.id, jack);
            });
            sock.addEventListener('pointerenter', () => {
              this.hoveredJack = { moduleId: mod.id, jackId: jack.id };
            });
            sock.addEventListener('pointerleave', () => {
              if (this.hoveredJack?.moduleId === mod.id && this.hoveredJack?.jackId === jack.id) {
                this.hoveredJack = null;
              }
            });
          }
        }

        this.moduleViews.set(mod.id, view);
        this.modulesLayerEl.appendChild(view.el);
      }
      view.syncPosition(mod);
      view.syncParams(mod);
    }
  }

  private maybeRecordParamUndo(moduleId: string, paramId: string): void {
    if (isCaptureMode) return;
    const now = Date.now();
    const meta = this.lastParamUndoMeta;
    if (!meta || meta.moduleId !== moduleId || meta.paramId !== paramId || now - meta.ts > 650) {
      this.pushUndoSnapshot();
    }
    this.lastParamUndoMeta = { moduleId, paramId, ts: now };
  }

  private handleParamChange(moduleId: string, paramId: string, value: number): void {
    const mod = this.modules.find((m) => m.id === moduleId);
    if (!mod) return;
    if (mod.params[paramId] === value) return;
    this.maybeRecordParamUndo(moduleId, paramId);
    mod.params[paramId] = value;
    this.engine.updateParam(moduleId, paramId, value);
    this.moduleViews.get(moduleId)?.syncParams(mod);
  }

  private handleSeqNoteChange(moduleId: string, stepIdx: number, semitone: number): void {
    const mod = this.modules.find((m) => m.id === moduleId);
    if (!mod || !mod.seqNotes) return;
    if (mod.seqNotes[stepIdx] === semitone) return;
    this.maybeRecordParamUndo(moduleId, `seqNote:${stepIdx}`);
    mod.seqNotes[stepIdx] = semitone;
    this.moduleViews.get(moduleId)?.syncParams(mod);
  }

  private handleSeqGateToggle(moduleId: string, stepIdx: number): void {
    const mod = this.modules.find((m) => m.id === moduleId);
    if (!mod || !mod.seqGates) return;
    this.pushUndoSnapshot();
    mod.seqGates[stepIdx] = mod.seqGates[stepIdx] ? 0 : 1;
    this.moduleViews.get(moduleId)?.syncParams(mod);
  }

  private addModuleInteractive(type: ModuleType): void {
    const spec = MODULE_CATALOG[type];
    const slot = findAvailableSlot(this.modules, spec.widthUnits);
    if (!slot) {
      this.showToast(`No open ${spec.widthUnits}U space left on rack`);
      return;
    }
    this.pushUndoSnapshot();
    const id = `${type}-${++this.nextModuleUid}`;
    const mod = createDefaultModule(type, id, slot.row, slot.col);
    this.modules.push(mod);
    this.rebuildModuleDom();
    this.engine.syncPatch(this.modules, this.cables);
    this.showToast(`Added ${spec.code} · ${spec.name}`);
  }

  private removeModuleInteractive(moduleId: string): void {
    const mod = this.modules.find((m) => m.id === moduleId);
    if (!mod) return;
    this.pushUndoSnapshot();
    if (this.hoveredJack?.moduleId === moduleId) {
      this.hoveredJack = null;
    }
    this.modules = this.modules.filter((m) => m.id !== moduleId);
    this.cables = this.cables.filter(
      (c) => c.fromModuleId !== moduleId && c.toModuleId !== moduleId
    );
    this.rebuildModuleDom();
    this.engine.syncPatch(this.modules, this.cables);
    this.showToast(`Removed ${MODULE_CATALOG[mod.type].code}`);
  }

  private startModuleDrag(moduleId: string, e: PointerEvent): void {
    const mod = this.modules.find((m) => m.id === moduleId);
    const view = this.moduleViews.get(moduleId);
    if (!mod || !view) return;
    this.dragModuleUndoSnapshot = this.captureSnapshot();
    const pt = this.clientToStage(e.clientX, e.clientY);
    const rect = getModuleRect(mod);
    this.dragModule = {
      moduleId,
      offsetX: pt.x - rect.x,
      offsetY: pt.y - rect.y,
      curX: rect.x,
      curY: rect.y,
    };
    view.el.classList.add('is-dragging-mod');
  }

  private startCableDrag(moduleId: string, jack: JackSpec, e: PointerEvent): void {
    const pt = this.clientToStage(e.clientX, e.clientY);
    this.dragCableUndoSnapshot = this.captureSnapshot();

    // If clicking an input jack that already has a cable, detach the latest cable to reroute it
    if (jack.direction === 'in') {
      const idx = [...this.cables].reverse().findIndex(
        (c) => c.toModuleId === moduleId && c.toJackId === jack.id
      );
      if (idx !== -1) {
        const realIdx = this.cables.length - 1 - idx;
        const removed = this.cables.splice(realIdx, 1)[0];
        this.engine.syncPatch(this.modules, this.cables);
        const srcMod = this.modules.find((m) => m.id === removed.fromModuleId);
        this.dragCable = {
          fromModuleId: removed.fromModuleId,
          fromJackId: removed.fromJackId,
          fromDir: 'out',
          domain: srcMod ? getJackDomain(srcMod.type, removed.fromJackId) : jack.domain,
          color: removed.color,
          x: pt.x,
          y: pt.y,
        };
        this.highlightCompatibleJacks('out');
        return;
      }
    }

    const color = CABLE_PALETTE[this.nextColorIdx++ % CABLE_PALETTE.length];
    this.dragCable = {
      fromModuleId: moduleId,
      fromJackId: jack.id,
      fromDir: jack.direction,
      domain: jack.domain,
      color,
      x: pt.x,
      y: pt.y,
    };
    this.highlightCompatibleJacks(jack.direction);
  }

  private highlightCompatibleJacks(sourceDir: 'in' | 'out' | null): void {
    for (const view of this.moduleViews.values()) {
      for (const sock of view.jackEls.values()) {
        const dir = sock.dataset.direction;
        const ok = sourceDir !== null && dir !== sourceDir;
        sock.classList.toggle('is-valid-target', ok);
      }
    }
  }

  private clearJackCables(moduleId: string, jack: JackSpec): void {
    const hasConnected = this.cables.some(
      (c) =>
        (c.fromModuleId === moduleId && c.fromJackId === jack.id) ||
        (c.toModuleId === moduleId && c.toJackId === jack.id)
    );
    if (!hasConnected) return;
    this.pushUndoSnapshot();
    const before = this.cables.length;
    this.cables = this.cables.filter(
      (c) =>
        !(c.fromModuleId === moduleId && c.fromJackId === jack.id) &&
        !(c.toModuleId === moduleId && c.toJackId === jack.id)
    );
    const removed = before - this.cables.length;
    if (removed > 0) {
      this.engine.syncPatch(this.modules, this.cables);
      this.showToast(removed === 1 ? 'Unplugged cable' : `Unplugged ${removed} cables`);
    }
  }

  private handleGlobalPointerMove(e: PointerEvent): void {
    if (this.dragCable) {
      const pt = this.clientToStage(e.clientX, e.clientY);
      this.dragCable.x = pt.x;
      this.dragCable.y = pt.y;
    }

    if (this.dragModule) {
      const pt = this.clientToStage(e.clientX, e.clientY);
      const curX = clamp(pt.x - this.dragModule.offsetX, BAY_LEFT - 20, BAY_LEFT + 1600 - 160);
      const curY = clamp(pt.y - this.dragModule.offsetY, BAY_TOP_ROW0 - 20, BAY_TOP_ROW1 + 40);
      this.dragModule.curX = curX;
      this.dragModule.curY = curY;

      const mod = this.modules.find((m) => m.id === this.dragModule!.moduleId);
      const view = this.moduleViews.get(this.dragModule.moduleId);
      if (mod && view) {
        view.syncPosition(mod, curX, curY, 1.02);

        // Live rearrange neighbors smoothly when dragged over another slot
        const targetRow: 0 | 1 =
          curY + ROW_HEIGHT * 0.5 < (BAY_TOP_ROW0 + BAY_TOP_ROW1 + ROW_HEIGHT) * 0.5 ? 0 : 1;
        const targetCol = Math.round((curX - BAY_LEFT) / UNIT_PX);
        if (targetRow !== mod.row || targetCol !== mod.col) {
          const nextLayout = tryPlaceDraggedModule(this.modules, mod.id, targetRow, targetCol);
          if (nextLayout) {
            this.modules = nextLayout;
            for (const other of this.modules) {
              if (other.id !== mod.id) {
                this.moduleViews.get(other.id)?.syncPosition(other);
              }
            }
          }
        }
      }
    }
  }

  private cablesMatchRouting(a: CableConnection[], b: CableConnection[]): boolean {
    if (a.length !== b.length) return false;
    const keyOf = (c: CableConnection) =>
      `${c.fromModuleId}:${c.fromJackId}->${c.toModuleId}:${c.toJackId}`;
    const setA = a.map(keyOf).sort();
    const setB = b.map(keyOf).sort();
    for (let i = 0; i < setA.length; i++) {
      if (setA[i] !== setB[i]) return false;
    }
    return true;
  }

  private handleGlobalPointerUp(e: PointerEvent): void {
    if (this.dragModule) {
      const mod = this.modules.find((m) => m.id === this.dragModule!.moduleId);
      const view = this.moduleViews.get(this.dragModule.moduleId);
      if (mod && view) {
        view.el.classList.remove('is-dragging-mod');
        view.syncPosition(mod);
      }
      if (this.dragModuleUndoSnapshot) {
        const beforeById = new Map(this.dragModuleUndoSnapshot.modules.map((m) => [m.id, m]));
        const moved = this.modules.some((m) => {
          const prev = beforeById.get(m.id);
          return !prev || prev.row !== m.row || prev.col !== m.col;
        });
        if (moved) {
          this.pushUndoSnapshot(this.dragModuleUndoSnapshot);
        }
        this.dragModuleUndoSnapshot = null;
      }
      this.dragModule = null;
    }

    if (this.dragCable) {
      const pt = this.clientToStage(e.clientX, e.clientY);
      const target = this.findNearestJack(pt.x, pt.y, this.dragCable.fromDir);
      if (target && target.moduleId !== this.dragCable.fromModuleId) {
        const isOutToIn = this.dragCable.fromDir === 'out';
        const fromModuleId = isOutToIn ? this.dragCable.fromModuleId : target.moduleId;
        const fromJackId = isOutToIn ? this.dragCable.fromJackId : target.jackId;
        const toModuleId = isOutToIn ? target.moduleId : this.dragCable.fromModuleId;
        const toJackId = isOutToIn ? target.jackId : this.dragCable.fromJackId;

        const duplicate = this.cables.some(
          (c) =>
            c.fromModuleId === fromModuleId &&
            c.fromJackId === fromJackId &&
            c.toModuleId === toModuleId &&
            c.toJackId === toJackId
        );
        if (!duplicate) {
          const cid = `cab-${Date.now()}-${this.nextColorIdx}`;
          this.cables.push({
            id: cid,
            fromModuleId,
            fromJackId,
            toModuleId,
            toJackId,
            color: this.dragCable.color,
          });
          this.engine.syncPatch(this.modules, this.cables);
          this.cablePhysics.impulse(cid, 3.2, 5.5);
        }
      }

      if (this.dragCableUndoSnapshot) {
        if (!this.cablesMatchRouting(this.cables, this.dragCableUndoSnapshot.cables)) {
          this.pushUndoSnapshot(this.dragCableUndoSnapshot);
          if (this.cables.length < this.dragCableUndoSnapshot.cables.length) {
            this.showToast('Unplugged cable');
          }
        }
        this.dragCableUndoSnapshot = null;
      }

      this.dragCable = null;
      this.highlightCompatibleJacks(null);
    }
  }

  private cancelActiveDrags(): void {
    if (this.dragModule) {
      const mod = this.modules.find((m) => m.id === this.dragModule!.moduleId);
      const view = this.moduleViews.get(this.dragModule.moduleId);
      if (mod && view) {
        view.el.classList.remove('is-dragging-mod');
        view.syncPosition(mod);
      }
      this.dragModule = null;
      this.dragModuleUndoSnapshot = null;
    }
    if (this.dragCable && this.dragCableUndoSnapshot) {
      if (!this.cablesMatchRouting(this.cables, this.dragCableUndoSnapshot.cables)) {
        this.cables = JSON.parse(JSON.stringify(this.dragCableUndoSnapshot.cables)) as CableConnection[];
        this.engine.syncPatch(this.modules, this.cables);
      }
      this.dragCableUndoSnapshot = null;
    }
    this.dragCable = null;
    this.highlightCompatibleJacks(null);
  }

  private findNearestJack(
    stageX: number,
    stageY: number,
    sourceDir: 'in' | 'out'
  ): { moduleId: string; jackId: string } | null {
    let best: { moduleId: string; jackId: string; dist: number } | null = null;
    for (const mod of this.modules) {
      const spec = MODULE_CATALOG[mod.type];
      for (const jack of spec.jacks) {
        if (jack.direction === sourceDir) continue;
        const pos = this.getJackStagePos(mod.id, jack.id);
        if (!pos) continue;
        const d = Math.hypot(pos.x - stageX, pos.y - stageY);
        if (d < 44 && (!best || d < best.dist)) {
          best = { moduleId: mod.id, jackId: jack.id, dist: d };
        }
      }
    }
    return best ? { moduleId: best.moduleId, jackId: best.jackId } : null;
  }

  /**
   * Computes exact (x, y) center of any jack socket or control in 1920x1080 virtual stage space,
   * unaffected by CSS transforms on camera or responsive viewport scaling.
   */
  private getElementStagePos(
    moduleId: string,
    el: HTMLElement | undefined,
    overrideModPos?: Map<string, { x: number; y: number }>
  ): { x: number; y: number } | null {
    const view = this.moduleViews.get(moduleId);
    const mod = this.modules.find((m) => m.id === moduleId);
    if (!view || !mod || !el) return null;

    let baseX: number;
    let baseY: number;
    if (overrideModPos?.has(moduleId)) {
      const p = overrideModPos.get(moduleId)!;
      baseX = p.x;
      baseY = p.y;
    } else if (this.dragModule && this.dragModule.moduleId === moduleId) {
      baseX = this.dragModule.curX;
      baseY = this.dragModule.curY;
    } else {
      const r = getModuleRect(mod);
      baseX = r.x;
      baseY = r.y;
    }

    let x = el.offsetWidth * 0.5;
    let y = el.offsetHeight * 0.5;
    let cur: HTMLElement | null = el;
    while (cur && cur !== view.el) {
      x += cur.offsetLeft;
      y += cur.offsetTop;
      cur = cur.offsetParent as HTMLElement | null;
    }
    return { x: baseX + x, y: baseY + y };
  }

  private getJackStagePos(
    moduleId: string,
    jackId: string,
    overrideModPos?: Map<string, { x: number; y: number }>
  ): { x: number; y: number } | null {
    const el = this.moduleViews.get(moduleId)?.jackEls.get(jackId);
    return this.getElementStagePos(moduleId, el, overrideModPos);
  }

  private buildCableRenderSpecs(
    frame: TelemetryFrame,
    pulsePhase: number,
    extraDrag?: CableRenderSpec | null,
    overrideModPos?: Map<string, { x: number; y: number }>
  ): CableRenderSpec[] {
    const out: CableRenderSpec[] = [];
    const hovered = !isCaptureMode ? this.hoveredJack : null;

    for (const c of this.cables) {
      const a = this.getJackStagePos(c.fromModuleId, c.fromJackId, overrideModPos);
      const b = this.getJackStagePos(c.toModuleId, c.toJackId, overrideModPos);
      if (!a || !b) continue;
      const sig = Math.max(
        frame.jackLevels[`${c.fromModuleId}:${c.fromJackId}`] ?? 0,
        frame.jackLevels[`${c.toModuleId}:${c.toJackId}`] ?? 0
      );
      const fromMod = this.modules.find((m) => m.id === c.fromModuleId);
      const domain: SignalDomain = fromMod ? getJackDomain(fromMod.type, c.fromJackId) : 'audio';
      const isHighlighted =
        hovered !== null &&
        ((c.fromModuleId === hovered.moduleId && c.fromJackId === hovered.jackId) ||
          (c.toModuleId === hovered.moduleId && c.toJackId === hovered.jackId));

      out.push({
        id: c.id,
        color: c.color,
        ax: a.x,
        ay: a.y,
        bx: b.x,
        by: b.y,
        signalLevel: sig,
        domain,
        pulsePhase,
        isHighlighted,
      });
    }
    if (extraDrag) {
      out.push(extraDrag);
    }
    return out;
  }

  // ---- Interactive Live Animation Loop ----
  private startInteractiveLoop(): void {
    window.__getPatchState = () => {
      const seq = this.modules.find((m) => m.type === 'seq');
      return {
        moduleCount: this.modules.length,
        cableCount: this.cables.length,
        audioRunning: this.engine.isRunning(),
        seqRunning: (seq?.params.running ?? 0) > 0.5,
        canUndo: this.undoStack.length > 0,
        presetName: this.currentPatchName,
      };
    };

    const startPerf = performance.now();
    const loop = (nowMs: number) => {
      const nowSec = (nowMs - startPerf) / 1000;
      this.stepInteractiveParallax();
      const telemetry = this.engine.getTelemetry(nowSec);

      for (const mod of this.modules) {
        this.moduleViews.get(mod.id)?.updateTelemetry(mod, telemetry);
      }

      let dragSpec: CableRenderSpec | null = null;
      if (this.dragCable) {
        const a = this.getJackStagePos(this.dragCable.fromModuleId, this.dragCable.fromJackId);
        if (a) {
          dragSpec = {
            id: '__dragging__',
            color: this.dragCable.color,
            ax: a.x,
            ay: a.y,
            bx: this.dragCable.x,
            by: this.dragCable.y,
            signalLevel: 0.55,
            isDragging: true,
            domain: this.dragCable.domain,
            pulsePhase: nowSec,
            isHighlighted: true,
          };
        }
      }

      const specs = this.buildCableRenderSpecs(telemetry, nowSec, dragSpec);
      this.cablePhysics.step(specs, 1 / 60);
      this.cablePhysics.render(this.cablesCtx, specs);

      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---- Deterministic Capture Mode (`?capture=1`) ----
  private setupCaptureApi(): void {
    window.__getDuration = () => DEMO_DURATION;

    window.__prepareCapture = async () => {
      const [offline] = await Promise.all([
        renderOfflineDemoAudio(),
        this.cablePhysics.preloadAssets(),
        preloadNb3Assets(),
      ]);
      this.offlineAudio = offline;
      this.cablePhysics.reset();
      this.pluggedImpulsesFired.clear();
      this.lastCaptureTime = -1;
      this.applyCaptureTime(0);
      return {
        duration: DEMO_DURATION,
        fps: DEMO_FPS,
        sampleRate: this.offlineAudio.sampleRate,
      };
    };

    window.__setTime = (t: number) => {
      this.applyCaptureTime(clamp(t, 0, DEMO_DURATION));
    };

    window.__exportDemoWavBase64 = () => {
      if (!this.offlineAudio) {
        throw new Error('Call window.__prepareCapture() before exporting WAV');
      }
      const bytes = encodeStereoWav24(this.offlineAudio.buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    };
  }

  private getModuleDropStartPos(ev: {
    id: string;
    type: ModuleType;
    row: 0 | 1;
    col: number;
  }): { x: number; y: number } {
    const targetRect = getModuleRect({
      id: ev.id,
      type: ev.type,
      row: ev.row,
      col: ev.col,
      params: {},
    });
    const startX = targetRect.x + (960 - (targetRect.x + targetRect.w * 0.5)) * 0.28;
    // Keep start height cleanly below the 64px topbar so dropping module + cursor stay 100% uncropped
    const startY = ev.row === 0 ? 58 : 435;
    return { x: startX, y: startY };
  }

  private applyCaptureTime(t: number): void {
    // 1. Determine active modules + any module mid-drop
    const { modules, dropping } = buildDemoModulesAtTime(t);
    this.modules = modules;
    this.rebuildModuleDom();

    const overridePos = new Map<string, { x: number; y: number }>();

    // Determine currently active knob automation (strictly prioritizing active twist over pre/post fade)
    let activeKnob: { moduleId: string; paramId: string; progress: number } | null = null;
    for (const auto of DEMO_KNOB_AUTOMATIONS) {
      if (t >= auto.startTime && t <= auto.endTime) {
        activeKnob = {
          moduleId: auto.moduleId,
          paramId: auto.paramId,
          progress: clamp((t - auto.startTime) / (auto.endTime - auto.startTime), 0, 1),
        };
        break;
      }
    }
    if (!activeKnob) {
      let bestDist = Infinity;
      for (const auto of DEMO_KNOB_AUTOMATIONS) {
        if (t >= auto.startTime - 0.05 && t <= auto.endTime + 0.12) {
          const dist = t < auto.startTime ? auto.startTime - t : t - auto.endTime;
          if (dist < bestDist) {
            bestDist = dist;
            activeKnob = {
              moduleId: auto.moduleId,
              paramId: auto.paramId,
              progress: clamp((t - auto.startTime) / (auto.endTime - auto.startTime), 0, 1),
            };
          }
        }
      }
    }

    for (const mod of this.modules) {
      const view = this.moduleViews.get(mod.id);
      if (!view) continue;
      const targetRect = getModuleRect(mod);
      if (dropping && dropping.id === mod.id) {
        const startPos = this.getModuleDropStartPos(mod);
        const curX = lerp(startPos.x, targetRect.x, dropping.progress);
        const curY = lerp(startPos.y, targetRect.y, dropping.progress);
        const scale = lerp(0.93, 1.0, dropping.progress);
        overridePos.set(mod.id, { x: curX, y: curY });
        view.syncPosition(mod, curX, curY, scale);
        view.el.classList.add('is-dragging-mod');
      } else {
        // Subtle spring settle bounce for 0.22 s right after drop
        const ev = DEMO_MODULES.find((m) => m.id === mod.id);
        let settleScale = 1;
        if (ev && t >= ev.dropTime && t < ev.dropTime + 0.22) {
          const u = (t - ev.dropTime) / 0.22;
          settleScale = 1 + (easeOutBack(u) - 1) * 0.04;
        }
        view.el.classList.remove('is-dragging-mod');
        view.syncPosition(mod, targetRect.x, targetRect.y, settleScale);
      }

      const hiParam = activeKnob && activeKnob.moduleId === mod.id ? activeKnob.paramId : null;
      view.syncParams(mod, hiParam);
    }

    // 2. Active cables + any cable currently being dragged by the cursor
    const { connected, dragging } = buildDemoCablesAtTime(t);
    this.cables = connected;

    // 3. Telemetry from OfflineAudioContext (or silence if previewing before prepare)
    const telemetry: TelemetryFrame = this.offlineAudio
      ? sampleOfflineTelemetry(this.offlineAudio, t)
      : {
          scope: new Float32Array(256),
          spectrum: new Float32Array(48),
          levelL: 0,
          levelR: 0,
          peakL: 0,
          peakR: 0,
          seqStep: -1,
          jackLevels: {},
          envValues: {},
          lfoValues: {},
          drumHits: { kick: 0, snare: 0, hat: 0 },
        };

    for (const mod of this.modules) {
      this.moduleViews.get(mod.id)?.updateTelemetry(mod, telemetry);
    }

    // 4. Compute silky, zero-jump continuous cursor position across every beat
    const cursorState = this.computeDemoCursor(t, overridePos);
    this.cursorEl.style.opacity = cursorState.opacity.toFixed(3);
    const pressScale = cursorState.pressed ? 0.88 : 1.0;
    this.cursorEl.style.transform = `translate3d(${cursorState.x.toFixed(1)}px, ${cursorState.y.toFixed(1)}px, 0) scale(${pressScale})`;

    // 5. Render click ripples (drops, plugs, RUN toggle, and knob grabs)
    this.renderDemoRipples(t, overridePos);

    // 6. Build cable specs (including mid-drag cable attached to cursor!) & advance Verlet deterministically
    let dragCableSpec: CableRenderSpec | null = null;
    if (dragging) {
      const a = this.getJackStagePos(
        dragging.event.fromModuleId,
        dragging.event.fromJackId,
        overridePos
      );
      if (a) {
        const srcMod = this.modules.find((m) => m.id === dragging.event.fromModuleId);
        dragCableSpec = {
          id: dragging.event.id,
          color: dragging.event.color,
          ax: a.x,
          ay: a.y,
          bx: cursorState.x,
          by: cursorState.y,
          signalLevel: 0.45,
          isDragging: true,
          domain: srcMod ? getJackDomain(srcMod.type, dragging.event.fromJackId) : 'audio',
          pulsePhase: t,
          isHighlighted: false,
        };
      }
    }

    const cableSpecs = this.buildCableRenderSpecs(telemetry, t, dragCableSpec, overridePos);

    // Fire deterministic physical snap impulse right when each cable plugs into its jack
    for (const ev of DEMO_CABLES) {
      if (t >= ev.plugTime && !this.pluggedImpulsesFired.has(ev.id)) {
        this.pluggedImpulsesFired.add(ev.id);
        const a = this.getJackStagePos(ev.fromModuleId, ev.fromJackId, overridePos);
        const b = this.getJackStagePos(ev.toModuleId, ev.toJackId, overridePos);
        const dir = a && b && b.x >= a.x ? 1 : -1;
        this.cablePhysics.impulse(ev.id, dir * 4.8, 7.2);
      }
    }

    // Deterministic fixed-step Verlet integration (handles both sequential 60fps capture and jumped preview stills!)
    if (this.lastCaptureTime < 0 || t < this.lastCaptureTime) {
      this.cablePhysics.reset();
      this.pluggedImpulsesFired.clear();
      const settleSteps = Math.min(45, Math.max(1, Math.round(t * 20)));
      for (let i = 0; i < settleSteps; i++) {
        this.cablePhysics.step(cableSpecs, 1 / 60);
      }
    } else {
      const dtElapsed = t - this.lastCaptureTime;
      const numSteps = Math.max(1, Math.min(12, Math.round(dtElapsed * DEMO_FPS)));
      for (let i = 0; i < numSteps; i++) {
        this.cablePhysics.step(cableSpecs, 1 / DEMO_FPS);
      }
    }
    this.lastCaptureTime = t;
    this.cablePhysics.render(this.cablesCtx, cableSpecs);

    // 7. Apply smooth studio camera framing (pulling back cleanly to 1.0x wide shot at 55.6s..60.0s)
    const cam = getDemoCameraAtTime(t);
    this.cameraEl.style.transform = `translate3d(${cam.tx.toFixed(2)}px, ${cam.ty.toFixed(2)}px, 0) scale(${cam.scale.toFixed(4)})`;

    // 8. Clean phase label in top bar across all 60.0s 5-Act beats (readable on phone, zero clutter)
    this.captureBeatEl.textContent =
      t < 1.00
        ? 'EMPTY RACK'
        : t < 6.22
          ? 'LOADING MODULES'
          : t < 12.00
            ? 'PATCHING VOICE'
            : t < 16.05
              ? 'BASS PULSE · 120 BPM'
              : t < 22.20
                ? 'ANALOG BEAT · 120 BPM'
                : t < 30.60
                  ? 'LFO FILTER SWEEP'
                  : t < 36.00
                    ? 'LIVE GROOVE & MELODY'
                    : t < 40.70
                      ? 'TAPE DELAY + CHAMBER REVERB'
                      : t < 46.00
                        ? 'DUB BREAKDOWN & BUILD'
                        : t < 53.20
                          ? 'HARMONIC FM CLIMAX'
                          : 'FULL MODULAR PATCH';
  }

  private getPatternBtnStagePos(
    moduleId: string,
    patternIdx: number,
    overridePos?: Map<string, { x: number; y: number }>
  ): { x: number; y: number } | null {
    const segGroup = this.moduleViews.get(moduleId)?.controlEls.get('pattern');
    const btns = segGroup?.querySelectorAll<HTMLElement>('.ps-seg-btn');
    const btn = btns?.[patternIdx];
    return this.getElementStagePos(moduleId, btn, overridePos);
  }

  private getSeqStepBarStagePos(
    moduleId: string,
    stepIdx: number,
    semitoneVal: number,
    overridePos?: Map<string, { x: number; y: number }>
  ): { x: number; y: number } | null {
    const view = this.moduleViews.get(moduleId);
    const tracks = view?.el.querySelectorAll<HTMLElement>('.ps-step-track');
    const track = tracks?.[stepIdx];
    if (!track) return null;
    const center = this.getElementStagePos(moduleId, track, overridePos);
    if (!center) return null;
    const h = Math.max(1, track.offsetHeight);
    const frac = clamp((semitoneVal + 6) / 24, 0.1, 1);
    const barTopY = center.y + h * 0.5 - frac * h;
    return { x: center.x, y: barTopY };
  }

  private evalCurvedTransit(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    u: number,
    bowStrength = 0.08
  ): { x: number; y: number } {
    const p = easeInOutCubic(clamp(u, 0, 1));
    const dx = bx - ax;
    const dy = by - ay;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return { x: bx, y: by };

    // Subtle human arc bowing gently upward/perpendicular so transits look fluid, not robotic
    const bow = Math.min(34, dist * bowStrength);
    const nx = -dy / dist;
    const ny = dx / dist;
    // Prefer upward bow so pointer glides cleanly above cables
    const sign = ny <= 0 ? 1 : -1;
    const cx = (ax + bx) * 0.5 + nx * bow * sign;
    const cy = (ay + by) * 0.5 + ny * bow * sign - Math.min(14, dist * 0.025);

    const inv = 1 - p;
    return {
      x: inv * inv * ax + 2 * inv * p * cx + p * p * bx,
      y: inv * inv * ay + 2 * inv * p * cy + p * p * by,
    };
  }

  private computeDemoCursor(
    t: number,
    overridePos: Map<string, { x: number; y: number }>
  ): { x: number; y: number; opacity: number; pressed: boolean } {
    // Completely hidden well before and throughout the 4.4s wide hold (55.20s..60.00s)
    if (t >= 55.20) {
      return { x: 1840, y: 975, opacity: 0, pressed: false };
    }

    const posOfJack = (mid: string, jid: string, fx = 960, fy = 540) =>
      this.getJackStagePos(mid, jid, overridePos) ?? { x: fx, y: fy };
    const posOfCtrl = (mid: string, cid: string, fx = 960, fy = 540) => {
      const el = this.moduleViews.get(mid)?.controlEls.get(cid);
      return this.getElementStagePos(mid, el, overridePos) ?? { x: fx, y: fy };
    };

    interface CursorAction {
      tStart: number;
      tEnd: number;
      startPos: { x: number; y: number };
      endPos: { x: number; y: number };
      evalActive: (time: number) => { x: number; y: number; pressed: boolean };
    }

    const actions: CursorAction[] = [];

    // 1. Module drop actions
    for (const ev of DEMO_MODULES) {
      const targetRect = getModuleRect({
        id: ev.id,
        type: ev.type,
        row: ev.row,
        col: ev.col,
        params: {},
      });
      const startBase = this.getModuleDropStartPos(ev);
      const halfW = targetRect.w * 0.5;
      const startPos = { x: startBase.x + halfW, y: startBase.y + 24 };
      const endPos = { x: targetRect.x + halfW, y: targetRect.y + 24 };

      actions.push({
        tStart: ev.startTime,
        tEnd: ev.dropTime,
        startPos,
        endPos,
        evalActive: (time) => {
          const p = easeOutCubic(clamp((time - ev.startTime) / (ev.dropTime - ev.startTime), 0, 1));
          return {
            x: lerp(startPos.x, endPos.x, p),
            y: lerp(startPos.y, endPos.y, p),
            pressed: true,
          };
        },
      });
    }

    // 2. Cable drag actions
    for (const ev of DEMO_CABLES) {
      const a = posOfJack(ev.fromModuleId, ev.fromJackId);
      const b = posOfJack(ev.toModuleId, ev.toJackId);
      const span = Math.hypot(b.x - a.x, b.y - a.y);
      const arcLift = Math.min(44, 18 + span * 0.045);

      actions.push({
        tStart: ev.pickupTime,
        tEnd: ev.plugTime,
        startPos: a,
        endPos: b,
        evalActive: (time) => {
          const p = easeInOutCubic(clamp((time - ev.pickupTime) / (ev.plugTime - ev.pickupTime), 0, 1));
          return {
            x: lerp(a.x, b.x, p),
            y: lerp(a.y, b.y, p) - Math.sin(p * Math.PI) * arcLift,
            pressed: true,
          };
        },
      });
    }

    // 3. SEQ-8 RUN button click action
    const runBtn = posOfCtrl('seq-1', 'running', 235, 195);
    actions.push({
      tStart: DEMO_SEQ_START - 0.03,
      tEnd: DEMO_SEQ_START + 0.12,
      startPos: runBtn,
      endPos: runBtn,
      evalActive: (time) => ({
        x: runBtn.x,
        y: runBtn.y,
        pressed: time >= DEMO_SEQ_START - 0.02 && time <= DEMO_SEQ_START + 0.085,
      }),
    });

    // 4. Knob automation sweep actions (drag UP when raising, DOWN when lowering!)
    for (const auto of DEMO_KNOB_AUTOMATIONS) {
      const kp = posOfCtrl(auto.moduleId, auto.paramId);
      const rising = auto.toValue >= auto.fromValue;
      const startPos = { x: kp.x + 6, y: kp.y + (rising ? 10 : -12) };
      const endPos = { x: kp.x + 6, y: kp.y + (rising ? -20 : 14) };

      actions.push({
        tStart: auto.startTime,
        tEnd: auto.endTime,
        startPos,
        endPos,
        evalActive: (time) => {
          const p = easeInOutCubic(
            clamp((time - auto.startTime) / Math.max(0.0001, auto.endTime - auto.startTime), 0, 1)
          );
          return {
            x: startPos.x,
            y: lerp(startPos.y, endPos.y, p),
            pressed: true,
          };
        },
      });
    }

    // 5. Live DRM-1 drum groove pattern button clicks (TECH @ 31s, DUB @ 41s, 4/4 @ 46s)
    for (const pat of DEMO_PATTERN_CHANGES) {
      const btnPos = this.getPatternBtnStagePos('drm-1', pat.pattern, overridePos) ?? posOfCtrl('drm-1', 'pattern', 920, 815);
      // Keep 46.00s click strictly after 45.95s cutoff slingshot without overlap
      const preLead = pat.time === 46.0 ? 0.01 : 0.03;
      actions.push({
        tStart: pat.time - preLead,
        tEnd: pat.time + 0.12,
        startPos: btnPos,
        endPos: btnPos,
        evalActive: (time) => ({
          x: btnPos.x,
          y: btnPos.y,
          pressed: time >= pat.time - preLead && time <= pat.time + 0.085,
        }),
      });
    }

    // 6. Live SEQ-8 melody step bar drags (step 4: A2->C3, step 7: A2->D3)
    for (const seqCh of DEMO_SEQ_NOTE_CHANGES) {
      const startPos =
        this.getSeqStepBarStagePos('seq-1', seqCh.stepIdx, seqCh.fromNote, overridePos) ?? { x: 360, y: 340 };
      const endPos =
        this.getSeqStepBarStagePos('seq-1', seqCh.stepIdx, seqCh.toNote, overridePos) ?? { x: 360, y: 310 };
      actions.push({
        tStart: seqCh.startTime,
        tEnd: seqCh.endTime,
        startPos,
        endPos,
        evalActive: (time) => {
          const p = easeInOutCubic(
            clamp((time - seqCh.startTime) / Math.max(0.0001, seqCh.endTime - seqCh.startTime), 0, 1)
          );
          return {
            x: lerp(startPos.x, endPos.x, p),
            y: lerp(startPos.y, endPos.y, p),
            pressed: true,
          };
        },
      });
    }

    actions.sort((a, b) => a.tStart - b.tStart);

    // Phase A: Smooth studio entrance during empty rack reveal (0.00s .. 1.00s)
    const first = actions[0];
    if (t < first.tStart) {
      const entryX = 1660;
      const entryY = 820;
      const op = easeOutCubic(clamp((t - 0.14) / 0.38, 0, 1));
      const travelU = clamp((t - 0.22) / Math.max(0.001, first.tStart - 0.22), 0, 1);
      const pt = this.evalCurvedTransit(entryX, entryY, first.startPos.x, first.startPos.y, travelU, 0.09);
      return { x: pt.x, y: pt.y, opacity: op, pressed: false };
    }

    // Phase B: Active actions + seamless human curved transits between every consecutive pair
    for (let i = 0; i < actions.length; i++) {
      const cur = actions[i];
      if (t >= cur.tStart && t <= cur.tEnd) {
        const st = cur.evalActive(t);
        return { x: st.x, y: st.y, opacity: 1, pressed: st.pressed };
      }
      const next = actions[i + 1];
      if (next && t > cur.tEnd && t < next.tStart) {
        const gap = next.tStart - cur.tEnd;
        // On generous gaps, add brief natural release + target-hover anticipation poise
        const releasePad = gap > 0.35 ? 0.07 : 0;
        const arrivePad = gap > 0.35 ? 0.07 : 0;
        const moveDur = Math.max(0.001, gap - releasePad - arrivePad);
        const u = clamp((t - (cur.tEnd + releasePad)) / moveDur, 0, 1);
        const pt = this.evalCurvedTransit(
          cur.endPos.x,
          cur.endPos.y,
          next.startPos.x,
          next.startPos.y,
          u,
          0.08
        );
        return { x: pt.x, y: pt.y, opacity: 1, pressed: false };
      }
    }

    // Phase C: Graceful release & curved fade-out after final resonance settle (52.80s .. 55.20s)
    const last = actions[actions.length - 1];
    const exitStart = 53.20;
    const exitEnd = 55.20;
    if (t <= exitStart) {
      return { x: last.endPos.x, y: last.endPos.y, opacity: 1, pressed: false };
    }
    const u = clamp((t - exitStart) / Math.max(0.001, exitEnd - exitStart), 0, 1);
    const pt = this.evalCurvedTransit(last.endPos.x, last.endPos.y, 1840, 975, u, 0.07);
    const opacity = 1 - easeInOutCubic(clamp((u - 0.15) / 0.85, 0, 1));
    return { x: pt.x, y: pt.y, opacity, pressed: false };
  }

  private renderDemoRipples(
    t: number,
    overridePos: Map<string, { x: number; y: number }>
  ): void {
    // Clear old ripple elements
    this.cursorLayerEl.querySelectorAll('.ps-ripple').forEach((n) => n.remove());

    const ripples = getDemoRipples(t);
    for (const rp of ripples) {
      const age = clamp((t - rp.time) / Math.max(0.01, rp.duration), 0, 1);
      const eased = easeOutCubic(age);
      let pos: { x: number; y: number } | null = null;
      if (rp.targetKey.startsWith('module:')) {
        const mid = rp.targetKey.slice(7);
        const mod = this.modules.find((m) => m.id === mid);
        if (mod) {
          const r = getModuleRect(mod);
          pos = { x: r.x + r.w * 0.5, y: r.y + 24 };
        }
      } else if (rp.targetKey.startsWith('jack:')) {
        const [, mid, jid] = rp.targetKey.split(':');
        pos = this.getJackStagePos(mid, jid, overridePos);
      } else if (rp.targetKey.startsWith('control:')) {
        const [, mid, cid] = rp.targetKey.split(':');
        const el = this.moduleViews.get(mid)?.controlEls.get(cid);
        pos = this.getElementStagePos(mid, el, overridePos);
      } else if (rp.targetKey.startsWith('pattern:')) {
        const [, mid, patStr] = rp.targetKey.split(':');
        pos = this.getPatternBtnStagePos(mid, Number(patStr), overridePos);
      } else if (rp.targetKey.startsWith('seqstep:')) {
        const [, mid, idxStr] = rp.targetKey.split(':');
        const stepIdx = Number(idxStr);
        const notes = getDemoSeqNotesAtTime(rp.time);
        pos = this.getSeqStepBarStagePos(mid, stepIdx, notes[stepIdx] ?? 0, overridePos);
      }
      if (!pos) continue;

      const ring = document.createElement('div');
      ring.className = 'ps-ripple';
      const isSubtle = rp.kind === 'knob' || rp.kind === 'seq';
      const sc = isSubtle ? lerp(0.24, 1.12, eased) : lerp(0.30, 1.46, eased);
      const op = isSubtle ? (1 - age) * 0.8 : 1 - age;
      ring.style.left = `${pos.x.toFixed(1)}px`;
      ring.style.top = `${pos.y.toFixed(1)}px`;
      ring.style.transform = `scale(${sc.toFixed(3)})`;
      ring.style.opacity = op.toFixed(3);
      if (isSubtle) {
        ring.style.borderWidth = '2.2px';
      }
      this.cursorLayerEl.appendChild(ring);
    }
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new PatchSynthApp(appRoot);
}
