import { clamp, lerp, smoothstep } from '../core/prng';

export interface Vec2 {
  x: number;
  y: number;
}

interface RopeNode {
  x: number;
  y: number;
  ox: number;
  oy: number;
}

interface SplineSegment {
  p0x: number;
  p0y: number;
  cx: number;
  cy: number;
  p2x: number;
  p2y: number;
  startLen: number;
  segLen: number;
}

interface RopeBody {
  id: string;
  idSeed: number;
  color: string;
  nodes: RopeNode[];
  shadowX: Float64Array;
  shadowY: Float64Array;
  shadowOuterX: Float64Array;
  shadowOuterY: Float64Array;
  segments: SplineSegment[];
  totalArcLen: number;
  avgDepthNorm: number;
  maxDepthNorm: number;
  restSegLen: number;
  lastAx: number;
  lastAy: number;
  lastBx: number;
  lastBy: number;
  wasDragging: boolean;
  signalLevel: number;
  prevSignalLevel: number;
  shimmerCooldown: number;
}

export interface CableRenderSpec {
  id: string;
  color: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  signalLevel: number;
  /** True when endpoint B is currently held by cursor (no plug boot rendered at B yet, or floating plug) */
  isDragging?: boolean;
  /** Optional signal domain for domain-styled flowing signal pulses */
  domain?: 'audio' | 'cv' | 'gate';
  /** Deterministic time in seconds for flowing signal pulses along cable */
  pulsePhase?: number;
  /** Optional hover/selection highlight glow in interactive mode */
  isHighlighted?: boolean;
}

const NUM_NODES = 22;
const GRAVITY = 2200; // px/s^2 in 1920x1080 virtual stage space
const DAMPING = 0.979;
const CONSTRAINT_ITERS = 14;
const MAX_CABLE_Y = 1038;
const SAFE_EQUILIBRIUM_Y = 1024;

// Nano Banana 3 machined knurled gunmetal 3.5mm plug barrel sprite (128x128 RGBA, outerRadiusRatio 0.906)
const PLUG_CAP_URL = './assets/nb3/plug-cap.webp';
const PLUG_OUTER_RADIUS = 11.8;
const PLUG_SPRITE_RADIUS_RATIO = 0.906;
const PLUG_SPRITE_DRAW_DIAM = (PLUG_OUTER_RADIUS * 2) / PLUG_SPRITE_RADIUS_RATIO;

const rgbCache = new Map<string, [number, number, number]>();

/**
 * Deterministic Verlet catenary rope physics simulation and 2D Canvas renderer
 * for studio modular synthesizer patch cables.
 */
export class PatchCablePhysics {
  private ropes = new Map<string, RopeBody>();
  private elapsedPhase = 0;
  private plugCapImg: HTMLImageElement | null = null;
  private plugCapReady = false;
  private plugCapLoadPromise: Promise<void> | null = null;

  constructor() {
    if (typeof Image !== 'undefined') {
      void this.preloadAssets();
    }
  }

  /**
   * Preloads the photorealistic Nano Banana 3 machined 3.5mm plug cap sprite.
   * Safe to call multiple times; never rejects (falls back cleanly to procedural vector barrel).
   */
  public preloadAssets(): Promise<void> {
    if (this.plugCapLoadPromise) return this.plugCapLoadPromise;
    if (typeof Image === 'undefined') {
      this.plugCapLoadPromise = Promise.resolve();
      return this.plugCapLoadPromise;
    }

    this.plugCapLoadPromise = new Promise<void>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      this.plugCapImg = img;

      const finishReady = () => {
        this.plugCapReady = img.naturalWidth > 0 && img.naturalHeight > 0;
        resolve();
      };

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(finishReady, finishReady);
        } else {
          finishReady();
        }
      };
      img.onerror = () => {
        this.plugCapReady = false;
        resolve();
      };
      img.src = PLUG_CAP_URL;

      if (img.complete && img.naturalWidth > 0) {
        finishReady();
      }
    });
    return this.plugCapLoadPromise;
  }

  public reset(): void {
    this.ropes.clear();
    this.elapsedPhase = 0;
  }

  public removeMissing(activeIds: Set<string>): void {
    for (const id of this.ropes.keys()) {
      if (!activeIds.has(id)) {
        this.ropes.delete(id);
      }
    }
  }

  /**
   * Injects a realistic physical impulse when a plug snaps into a jack or a cable is plucked,
   * making the rope physics visibly swing and settle naturally without axial buckling into jacks.
   */
  public impulse(id: string, vx: number, vy: number): void {
    const rope = this.ropes.get(id);
    if (!rope) return;
    const cvx = clamp(vx, -16, 16);
    const cvy = clamp(vy, -16, 16);
    const n = rope.nodes;
    const last = n.length - 1;
    const chord = computeChordBasis(n[0].x, n[0].y, n[last].x, n[last].y);
    const steepness = Math.abs(chord.uy);

    // On steep vertical cords, axial downward impulse into a pinned bottom jack or a hard reverse kick
    // across the straight chord can buckle segments into a pigtail or S-wave.
    // Also scale impulse proportionally on very short spans so short cords swing cleanly without ringing.
    const spanScale = clamp(chord.dist / 320, 0.45, 1.0);
    const steepBlend = smoothstep(0.45, 0.92, steepness);
    const chordPerp = (cvx * chord.nx + cvy * chord.ny) * spanScale;
    // Cap reverse-chord push on steep cords so a vertical cord never snaps backwards through its chord
    const safePerp =
      steepBlend > 0.05
        ? lerp(chordPerp, clamp(chordPerp * 0.45 + 1.25 * spanScale, -1.5, 3.2), steepBlend)
        : chordPerp;
    const chordAxial = (cvx * chord.ux + cvy * chord.uy) * spanScale * lerp(0.48, 0.04, steepBlend);

    const safeVx = chord.nx * safePerp + chord.ux * chordAxial;
    const safeVy = chord.ny * safePerp + chord.uy * chordAxial;

    for (let i = 1; i < last; i++) {
      const u = i / last;
      // Attenuate strongly near the strain-relief collars so impulses swing the belly cleanly
      const weight = Math.pow(Math.sin(u * Math.PI), 1.35);
      n[i].ox -= safeVx * weight;
      n[i].oy -= safeVy * weight;
    }
  }

  private createRope(spec: CableRenderSpec): RopeBody {
    const dist = Math.hypot(spec.bx - spec.ax, spec.by - spec.ay);
    const totalLen = computeCableLength(spec.ax, spec.ay, spec.bx, spec.by, Boolean(spec.isDragging));
    const restSegLen = totalLen / (NUM_NODES - 1);
    const nodes: RopeNode[] = [];

    // Compute exact perpendicular downward-biased chord normal (nx, ny) with ny >= 0.
    // Bowing along the perpendicular normal matches the true first-mode catenary for ALL angles
    // (horizontal, diagonal, steep down, steep up) with ZERO axial segment compression!
    const chord = computeChordBasis(spec.ax, spec.ay, spec.bx, spec.by);
    const excess = Math.max(0, totalLen - dist);
    // For sinusoidal C-curve p(u) = chord(u) + amp * sin(pi*u) * N, arc excess ~= 2.467 * amp^2 / dist
    const eqBow = dist > 4 ? Math.min(148, Math.sqrt((excess * Math.max(dist, 40)) / 2.467)) : 0;
    const initBow = eqBow * 0.86;

    for (let i = 0; i < NUM_NODES; i++) {
      const u = i / (NUM_NODES - 1);
      const bell = Math.sin(u * Math.PI);
      const cx = spec.ax + (spec.bx - spec.ax) * u + chord.nx * bell * initBow;
      const cy = spec.ay + (spec.by - spec.ay) * u + chord.ny * bell * initBow;
      const x = clamp(cx, 12, 1908);
      const y = clamp(cy, 14, MAX_CABLE_Y - 4);
      nodes.push({ x, y, ox: x, oy: y });
    }

    // Run 6 lightweight positional distance-relaxation passes on the smooth initial C-curve
    // so every segment starts at exact restSegLen (zero spawn Euler buckling / zero S-waves!)
    const last = nodes.length - 1;
    for (let iter = 0; iter < 6; iter++) {
      for (let i = 0; i < last; i++) {
        const p1 = nodes[i];
        const p2 = nodes[i + 1];
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const d = Math.hypot(dx, dy) || 0.0001;
        const diff = (d - restSegLen) / d;
        if (i === 0) {
          p2.x -= dx * diff;
          p2.y -= dy * diff;
        } else if (i + 1 === last) {
          p1.x += dx * diff;
          p1.y += dy * diff;
        } else {
          const half = diff * 0.5;
          p1.x += dx * half;
          p1.y += dy * half;
          p2.x -= dx * half;
          p2.y -= dy * half;
        }
      }
      nodes[0].x = spec.ax;
      nodes[0].y = spec.ay;
      nodes[last].x = spec.bx;
      nodes[last].y = spec.by;
      for (let i = 1; i < last; i++) {
        nodes[i].x = clamp(nodes[i].x, 12, 1908);
        nodes[i].y = clamp(nodes[i].y, 14, MAX_CABLE_Y - 2);
      }
    }

    // Give newly spawned cords a clean transverse settle velocity along the natural bow normal
    // (gentle enough to look tactile on preset switch without ever bunching or buckling!)
    const steepness = Math.abs(chord.uy);
    const swingMag = lerp(2.1, 1.15, smoothstep(0.45, 0.92, steepness));
    for (let i = 0; i < NUM_NODES; i++) {
      const u = i / last;
      const w = Math.pow(Math.sin(u * Math.PI), 1.2);
      nodes[i].ox = nodes[i].x - chord.nx * swingMag * w;
      nodes[i].oy = nodes[i].y - chord.ny * swingMag * w;
    }

    const segments: SplineSegment[] = [];
    for (let i = 0; i < NUM_NODES - 2; i++) {
      segments.push({
        p0x: 0,
        p0y: 0,
        cx: 0,
        cy: 0,
        p2x: 0,
        p2y: 0,
        startLen: 0,
        segLen: 0,
      });
    }

    return {
      id: spec.id,
      idSeed: hashCableId(spec.id),
      color: spec.color,
      nodes,
      shadowX: new Float64Array(NUM_NODES),
      shadowY: new Float64Array(NUM_NODES),
      shadowOuterX: new Float64Array(NUM_NODES),
      shadowOuterY: new Float64Array(NUM_NODES),
      segments,
      totalArcLen: totalLen,
      avgDepthNorm: 0.35,
      maxDepthNorm: 0.5,
      restSegLen,
      lastAx: spec.ax,
      lastAy: spec.ay,
      lastBx: spec.bx,
      lastBy: spec.by,
      wasDragging: Boolean(spec.isDragging),
      signalLevel: spec.signalLevel,
      prevSignalLevel: spec.signalLevel,
      shimmerCooldown: 0,
    };
  }

  /**
   * Advance all ropes by one fixed deterministic frame step (default dt = 1/60 s, 2 substeps).
   */
  public step(specs: CableRenderSpec[], dt = 1 / 60): void {
    const safeDt = clamp(dt, 1 / 240, 1 / 20);
    this.elapsedPhase += safeDt;

    const active = new Set<string>();
    for (const s of specs) active.add(s.id);
    this.removeMissing(active);

    const substeps = 2;
    const subDt = safeDt / substeps;
    const gravStep = GRAVITY * subDt * subDt;

    for (const spec of specs) {
      let rope = this.ropes.get(spec.id);
      if (!rope) {
        rope = this.createRope(spec);
        this.ropes.set(spec.id, rope);
      }

      const isDragging = Boolean(spec.isDragging);
      rope.color = spec.color;
      rope.prevSignalLevel = rope.signalLevel;
      rope.signalLevel = clamp(spec.signalLevel, 0, 1);

      if (rope.shimmerCooldown > 0) {
        rope.shimmerCooldown = Math.max(0, rope.shimmerCooldown - safeDt);
      }

      // Smoothly update rest length when endpoints move (dragging cable or rearranging modules)
      const targetLen = computeCableLength(spec.ax, spec.ay, spec.bx, spec.by, isDragging);
      const targetSeg = targetLen / (NUM_NODES - 1);
      const chord = computeChordBasis(spec.ax, spec.ay, spec.bx, spec.by);
      const steepness = Math.abs(chord.uy);
      const minSegForChord = (chord.dist * 1.015) / (NUM_NODES - 1);

      if (isDragging) {
        rope.restSegLen = Math.max(
          minSegForChord,
          rope.restSegLen + (targetSeg - rope.restSegLen) * 0.85
        );
      } else {
        rope.restSegLen += (targetSeg - rope.restSegLen) * 0.25;
      }

      const n = rope.nodes;
      const last = n.length - 1;

      const dax = spec.ax - rope.lastAx;
      const day = spec.ay - rope.lastAy;
      const dbx = spec.bx - rope.lastBx;
      const dby = spec.by - rope.lastBy;
      const endJump = Math.hypot(dbx, dby) + Math.hypot(dax, day);

      // If an endpoint teleported (e.g. jumped preview still from mid-drag to plugged, or abrupt module snap),
      // cleanly re-seat nodes along the smooth C-curve and relax segment lengths so no leftover kink remains!
      if (endJump > 78) {
        const excess = Math.max(0, targetLen - chord.dist);
        const bow =
          chord.dist > 4 ? Math.min(148, Math.sqrt((excess * Math.max(chord.dist, 40)) / 2.467)) * 0.86 : 0;
        rope.restSegLen = targetSeg;
        for (let i = 0; i <= last; i++) {
          const u = i / last;
          const bell = Math.sin(u * Math.PI);
          const x = clamp(spec.ax + (spec.bx - spec.ax) * u + chord.nx * bell * bow, 12, 1908);
          const y = clamp(spec.ay + (spec.by - spec.ay) * u + chord.ny * bell * bow, 14, MAX_CABLE_Y - 2);
          n[i].x = x;
          n[i].y = y;
        }
        for (let iter = 0; iter < 6; iter++) {
          for (let i = 0; i < last; i++) {
            const p1 = n[i];
            const p2 = n[i + 1];
            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            const d = Math.hypot(dx, dy) || 0.0001;
            const diff = (d - targetSeg) / d;
            if (i === 0) {
              p2.x -= dx * diff;
              p2.y -= dy * diff;
            } else if (i + 1 === last) {
              p1.x += dx * diff;
              p1.y += dy * diff;
            } else {
              const half = diff * 0.5;
              p1.x += dx * half;
              p1.y += dy * half;
              p2.x -= dx * half;
              p2.y -= dy * half;
            }
          }
          n[0].x = spec.ax;
          n[0].y = spec.ay;
          n[last].x = spec.bx;
          n[last].y = spec.by;
        }
        for (let i = 0; i <= last; i++) {
          n[i].ox = n[i].x;
          n[i].oy = n[i].y;
        }
      }

      // While actively dragging a cord across the rack, advect interior nodes smoothly with the moving
      // chord (retaining natural trailing whip inertia) so fast drags NEVER bunch segments or form hairpins!
      if (isDragging) {
        if (endJump > 0.1 && endJump <= 78) {
          for (let i = 1; i < last; i++) {
            const u = i / last;
            const shiftX = dax * (1 - u) + dbx * u;
            const shiftY = day * (1 - u) + dby * u;
            // Advect position smoothly with moving chord; slightly less on ox/oy for physical trailing whip
            n[i].x += shiftX * 0.84;
            n[i].y += shiftY * 0.84;
            n[i].ox += shiftX * 0.74;
            n[i].oy += shiftY * 0.74;
          }
        }
        const excess = Math.max(0, targetLen - chord.dist);
        const guideBow =
          chord.dist > 4 ? Math.min(95, Math.sqrt((excess * Math.max(chord.dist, 24)) / 2.467)) * 0.72 : 0;
        const blend = chord.dist < 48 ? 0.55 : 0.10;
        for (let i = 1; i < last; i++) {
          const u = i / last;
          const bell = Math.sin(u * Math.PI);
          const gx = spec.ax + (spec.bx - spec.ax) * u + chord.nx * bell * guideBow;
          const gy = clamp(
            spec.ay + (spec.by - spec.ay) * u + chord.ny * bell * guideBow,
            14,
            MAX_CABLE_Y - 2
          );
          const dx = (gx - n[i].x) * blend;
          const dy = (gy - n[i].y) * blend;
          n[i].x += dx;
          n[i].y += dy;
          n[i].ox += dx * 0.88;
          n[i].oy += dy * 0.88;
        }
      }

      // Clean drag-to-plug snap settle: absorb axial momentum into the seated jack socket
      // while preserving transverse swing and adding a graceful C-curve bow along chord normal!
      if (rope.wasDragging && !isDragging) {
        const spanScale = clamp(chord.dist / 320, 0.5, 1.0);
        const kick = lerp(1.35, 0.9, smoothstep(0.45, 0.92, steepness)) * spanScale;
        for (let i = 1; i < last; i++) {
          const w = Math.pow(Math.sin((i / last) * Math.PI), 1.3);
          const vx = clamp(n[i].x - n[i].ox, -10, 10);
          const vy = clamp(n[i].y - n[i].oy, -10, 10);
          const vAxial = vx * chord.ux + vy * chord.uy;
          // Strip 88% of axial slam into the pinned jack; keep transverse momentum + smooth bow kick
          const nextVx = vx - chord.ux * vAxial * 0.88 + chord.nx * kick * w;
          const nextVy = vy - chord.uy * vAxial * 0.88 + chord.ny * kick * w;
          n[i].ox = n[i].x - nextVx;
          n[i].oy = n[i].y - nextVy;
        }
      }
      rope.wasDragging = isDragging;

      // Subtle deterministic micro-shimmer on strong rising signal transients (transverse to chord)
      const sigRise = rope.signalLevel - rope.prevSignalLevel;
      if (!isDragging && sigRise > 0.24 && rope.signalLevel > 0.42 && rope.shimmerCooldown <= 0) {
        rope.shimmerCooldown = 0.14;
        const amp = clamp((sigRise - 0.22) * 0.52, 0.05, 0.28);
        const phaseSign = Math.sin(this.elapsedPhase * 9.5 + rope.idSeed * Math.PI * 2) >= 0 ? 1 : -1;
        for (let i = 2; i < last - 1; i++) {
          const u = i / last;
          const envelope = Math.sin(u * Math.PI);
          const harmonic = Math.sin(u * Math.PI * 2 + rope.idSeed * 3.14159);
          const trans = phaseSign * amp * envelope * (0.45 + 0.55 * harmonic);
          n[i].ox -= chord.nx * trans;
          n[i].oy -= chord.ny * trans;
        }
      }

      // Endpoint velocity coupling when dragging a plugged module across the rack
      // (Active cable drags already apply Lagrangian chord advection with lag inertia above)
      if (!isDragging && endJump > 0.35 && endJump <= 78) {
        const coupleGain = 0.12;
        for (let i = 1; i < last; i++) {
          const u = i / last;
          const kx = (dax * (1 - u) + dbx * u) * coupleGain;
          const ky = (day * (1 - u) + dby * u) * coupleGain;
          const kAxial = kx * chord.ux + ky * chord.uy;
          const dampAxial = steepness > 0.5 ? 0.55 * smoothstep(0.5, 0.92, steepness) : 0;
          n[i].ox -= kx - chord.ux * kAxial * dampAxial;
          n[i].oy -= ky - chord.uy * kAxial * dampAxial;
        }
      }
      rope.lastAx = spec.ax;
      rope.lastAy = spec.ay;
      rope.lastBx = spec.bx;
      rope.lastBy = spec.by;

      const segLen = rope.restSegLen;
      const maxNodeSpeed = isDragging ? 15 : 26;

      for (let sub = 0; sub < substeps; sub++) {
        // 1. Verlet position integration for free interior nodes
        for (let i = 1; i < last; i++) {
          const node = n[i];
          const vx = clamp((node.x - node.ox) * DAMPING, -maxNodeSpeed, maxNodeSpeed);
          const vy = clamp((node.y - node.oy) * DAMPING, -maxNodeSpeed, maxNodeSpeed);
          node.ox = node.x;
          node.oy = node.y;
          node.x += vx;
          node.y += vy + gravStep;
        }

        // 2. Pin endpoints
        n[0].x = spec.ax;
        n[0].y = spec.ay;
        n[0].ox = spec.ax;
        n[0].oy = spec.ay;
        n[last].x = spec.bx;
        n[last].y = spec.by;
        n[last].ox = spec.bx;
        n[last].oy = spec.by;

        // 3. Jack-exit strain-relief tangent stiffness + braided cord flexural smoothness
        //    + adaptive minimum-bend-radius anti-kink guard (prevents pigtails & S-wave buckling!)
        for (let i = 1; i < last; i++) {
          const distFromA = i;
          const distFromB = last - i;
          let bendK = 0.036; // tactile braided nylon body across interior

          // Strain-relief stiffness near plugged jack A
          if (distFromA === 1) bendK = 0.34;
          else if (distFromA === 2) bendK = 0.18;
          else if (distFromA === 3) bendK = 0.085;

          // Strain-relief stiffness near jack B (softer while held in mid-air during drag)
          if (!isDragging) {
            if (distFromB === 1) bendK = Math.max(bendK, 0.34);
            else if (distFromB === 2) bendK = Math.max(bendK, 0.18);
            else if (distFromB === 3) bendK = Math.max(bendK, 0.085);
          } else if (distFromB === 1) {
            bendK = Math.max(bendK, 0.14);
          }

          // Adaptive minimum-bend-radius stiffness: if adjacent segments bend sharply (> ~23 deg),
          // smoothly ramp up flexural resistance so a braided cord can NEVER kink or pigtail!
          const p0x = n[i].x - n[i - 1].x;
          const p0y = n[i].y - n[i - 1].y;
          const p1x = n[i + 1].x - n[i].x;
          const p1y = n[i + 1].y - n[i].y;
          const len0 = Math.hypot(p0x, p0y) || 0.0001;
          const len1 = Math.hypot(p1x, p1y) || 0.0001;
          const cosTurn = (p0x * p1x + p0y * p1y) / (len0 * len1);
          if (cosTurn < 0.92) {
            const kinkSeverity = clamp((0.92 - cosTurn) / 0.72, 0, 1);
            bendK = Math.max(bendK, lerp(0.24, 0.62, kinkSeverity));
          }

          const midX = 0.5 * (n[i - 1].x + n[i + 1].x);
          const midY = 0.5 * (n[i - 1].y + n[i + 1].y);
          const corrX = (midX - n[i].x) * bendK;
          const corrY = (midY - n[i].y) * bendK;
          n[i].x += corrX;
          n[i].y += corrY;
          // Viscous bend damping keeps curvature crisp with zero ringing or jitter
          const visc = cosTurn < 0.85 ? 0.78 : 0.56;
          n[i].ox += corrX * visc;
          n[i].oy += corrY * visc;
        }

        // Gentle exit-collar natural droop bias (horizontal/diagonal cords only, never compressing steep vertical jacks)
        const collarDroopScale = 1 - smoothstep(0.5, 0.9, steepness);
        if (collarDroopScale > 0.02) {
          const bootDroop = clamp(segLen * 0.038, 0.3, 1.8) * collarDroopScale;
          n[1].y += bootDroop * 0.2;
          if (!isDragging) {
            n[last - 1].y += bootDroop * 0.2;
          }
        }

        // 4. Distance constraint relaxation
        for (let iter = 0; iter < CONSTRAINT_ITERS; iter++) {
          for (let i = 0; i < last; i++) {
            const p1 = n[i];
            const p2 = n[i + 1];
            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            const d = Math.hypot(dx, dy) || 0.0001;
            const diff = (d - segLen) / d;
            if (i === 0) {
              p2.x -= dx * diff;
              p2.y -= dy * diff;
            } else if (i + 1 === last) {
              p1.x += dx * diff;
              p1.y += dy * diff;
            } else {
              const half = diff * 0.5;
              p1.x += dx * half;
              p1.y += dy * half;
              p2.x -= dx * half;
              p2.y -= dy * half;
            }
          }

          // Re-pin endpoints & enforce studio frame bounds cleanly (zero bottom-frame clipping)
          n[0].x = spec.ax;
          n[0].y = spec.ay;
          n[last].x = spec.bx;
          n[last].y = spec.by;

          for (let i = 1; i < last; i++) {
            if (n[i].y > MAX_CABLE_Y) {
              n[i].y = MAX_CABLE_Y;
            } else if (n[i].y < 14) {
              n[i].y = 14;
            }
            if (n[i].x < 12) {
              n[i].x = 12;
            } else if (n[i].x > 1908) {
              n[i].x = 1908;
            }
          }
        }

        // Damp downward floor contact cleanly so an impulse never chatters against MAX_CABLE_Y
        for (let i = 1; i < last; i++) {
          if (n[i].y >= MAX_CABLE_Y - 0.25 && n[i].oy < n[i].y) {
            n[i].oy = lerp(n[i].oy, n[i].y, 0.55);
          }
        }
      }
    }
  }

  /**
   * Renders all patch cables onto the 1920x1080 overlay canvas with variable-depth cast shadows,
   * tactile 3D braided cable sheaths, directional domain-styled signal-flow energy pulses,
   * interactive highlight glows, and machined 3.5mm TRS plugs.
   */
  public render(ctx: CanvasRenderingContext2D, specs: CableRenderSpec[]): void {
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // Precompute spline geometry and variable-depth shadow offsets once per cable
    for (const spec of specs) {
      const rope = this.ropes.get(spec.id);
      if (!rope) continue;
      this.updateRopeGeometry(rope, spec);
    }

    // Pass 1: Variable-depth feathered shadows behind all cable bodies
    for (const spec of specs) {
      const rope = this.ropes.get(spec.id);
      if (!rope) continue;
      this.drawRopeShadow(ctx, rope);
    }

    // Pass 2: Cable bodies, braided weave, flowing signal pulses, and machined plugs
    // Layer order: regular cables -> highlighted hover cables -> actively dragged cable on top
    for (const spec of specs) {
      if (spec.isHighlighted || spec.isDragging) continue;
      const rope = this.ropes.get(spec.id);
      if (!rope) continue;
      this.drawRopeBody(ctx, rope, spec);
    }
    for (const spec of specs) {
      if (!spec.isHighlighted || spec.isDragging) continue;
      const rope = this.ropes.get(spec.id);
      if (!rope) continue;
      this.drawRopeBody(ctx, rope, spec);
    }
    for (const spec of specs) {
      if (!spec.isDragging) continue;
      const rope = this.ropes.get(spec.id);
      if (!rope) continue;
      this.drawRopeBody(ctx, rope, spec);
    }
  }

  private updateRopeGeometry(rope: RopeBody, spec: CableRenderSpec): void {
    const n = rope.nodes;
    const last = n.length - 1;
    const ax = n[0].x;
    const ay = n[0].y;
    const bx = n[last].x;
    const by = n[last].y;
    const isDragging = Boolean(spec.isDragging);

    // 1. Compute per-node variable shadow offsets proportional to droop below straight jack-to-jack chord
    let depthSum = 0;
    let maxDepth = 0;

    for (let i = 0; i <= last; i++) {
      const u = i / last;
      const chordX = ax + (bx - ax) * u;
      const chordY = ay + (by - ay) * u;
      const droopY = Math.max(0, n[i].y - chordY);
      const excursion = Math.hypot(n[i].x - chordX, n[i].y - chordY);
      const sagDist = Math.max(droopY, excursion * 0.72);

      // Physical plug standoff arch + droop depth + lifted hand height while dragging
      const standoff = Math.sin(u * Math.PI) * 12.5;
      const dragLift = isDragging ? (0.30 + 0.70 * u * u) * 22 : 0;
      const heightPx = 3.0 + standoff + Math.min(sagDist * 0.19, 25) + dragLift;
      const depthNorm = clamp((heightPx - 3.0) / 36, 0, 1.28);

      depthSum += depthNorm;
      if (depthNorm > maxDepth) maxDepth = depthNorm;

      // Soft warm overhead bench lamp slightly upper-left casts grounded downward-right shadows
      const sx = heightPx * 0.36;
      const sy = heightPx * 0.98;
      rope.shadowX[i] = n[i].x + sx;
      rope.shadowY[i] = Math.min(1068, n[i].y + sy);
      rope.shadowOuterX[i] = n[i].x + sx * 1.16;
      rope.shadowOuterY[i] = Math.min(1072, n[i].y + sy * 1.13);
    }

    rope.avgDepthNorm = depthSum / n.length;
    rope.maxDepthNorm = maxDepth;

    // 2. Precompute exact midpoint quadratic Bezier segments + cumulative arc length
    //    Matches traceSmoothCurve identically so flowing signal pulses glide dead-center on the cord!
    let cumLen = 0;
    const segs = rope.segments;
    for (let i = 1; i < last; i++) {
      const seg = segs[i - 1];
      const p0x = i === 1 ? n[0].x : 0.5 * (n[i - 1].x + n[i].x);
      const p0y = i === 1 ? n[0].y : 0.5 * (n[i - 1].y + n[i].y);
      const cx = n[i].x;
      const cy = n[i].y;
      const p2x = i === last - 1 ? n[last].x : 0.5 * (n[i].x + n[i + 1].x);
      const p2y = i === last - 1 ? n[last].y : 0.5 * (n[i].y + n[i + 1].y);

      const chord = Math.hypot(p2x - p0x, p2y - p0y);
      const poly = Math.hypot(cx - p0x, cy - p0y) + Math.hypot(p2x - cx, p2y - cy);
      // Accurate quadratic Bezier arc-length approximation (<0.2% error on smooth segments)
      const approxLen = chord * 0.34 + poly * 0.66;

      seg.p0x = p0x;
      seg.p0y = p0y;
      seg.cx = cx;
      seg.cy = cy;
      seg.p2x = p2x;
      seg.p2y = p2y;
      seg.startLen = cumLen;
      seg.segLen = approxLen;
      cumLen += approxLen;
    }
    rope.totalArcLen = cumLen;
  }

  private traceSmoothCurve(
    ctx: CanvasRenderingContext2D,
    nodes: RopeNode[],
    offsetX = 0,
    offsetY = 0
  ): void {
    const lastIdx = nodes.length - 1;
    ctx.beginPath();
    ctx.moveTo(nodes[0].x + offsetX, nodes[0].y + offsetY);
    for (let i = 1; i < lastIdx - 1; i++) {
      const xc = (nodes[i].x + nodes[i + 1].x) * 0.5 + offsetX;
      const yc = (nodes[i].y + nodes[i + 1].y) * 0.5 + offsetY;
      ctx.quadraticCurveTo(nodes[i].x + offsetX, nodes[i].y + offsetY, xc, yc);
    }
    ctx.quadraticCurveTo(
      nodes[lastIdx - 1].x + offsetX,
      nodes[lastIdx - 1].y + offsetY,
      nodes[lastIdx].x + offsetX,
      nodes[lastIdx].y + offsetY
    );
  }

  private traceCoordCurve(ctx: CanvasRenderingContext2D, xs: Float64Array, ys: Float64Array): void {
    const lastIdx = xs.length - 1;
    ctx.beginPath();
    ctx.moveTo(xs[0], ys[0]);
    for (let i = 1; i < lastIdx - 1; i++) {
      const xc = (xs[i] + xs[i + 1]) * 0.5;
      const yc = (ys[i] + ys[i + 1]) * 0.5;
      ctx.quadraticCurveTo(xs[i], ys[i], xc, yc);
    }
    ctx.quadraticCurveTo(xs[lastIdx - 1], ys[lastIdx - 1], xs[lastIdx], ys[lastIdx]);
  }

  private sampleSplineAt(
    rope: RopeBody,
    arcDist: number
  ): { x: number; y: number; tx: number; ty: number } {
    const segs = rope.segments;
    if (segs.length === 0 || rope.totalArcLen <= 0.001) {
      return { x: rope.nodes[0].x, y: rope.nodes[0].y, tx: 1, ty: 0 };
    }
    const clampedDist = clamp(arcDist, 0, rope.totalArcLen);
    // Binary search over cumulative arc lengths
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid].startLen <= clampedDist) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const seg = segs[lo];
    const t = seg.segLen > 0.0001 ? clamp((clampedDist - seg.startLen) / seg.segLen, 0, 1) : 0;
    const omt = 1 - t;
    const x = omt * omt * seg.p0x + 2 * omt * t * seg.cx + t * t * seg.p2x;
    const y = omt * omt * seg.p0y + 2 * omt * t * seg.cy + t * t * seg.p2y;

    const dxdt = 2 * omt * (seg.cx - seg.p0x) + 2 * t * (seg.p2x - seg.cx);
    const dydt = 2 * omt * (seg.cy - seg.p0y) + 2 * t * (seg.p2y - seg.cy);
    const mag = Math.hypot(dxdt, dydt) || 1;
    return { x, y, tx: dxdt / mag, ty: dydt / mag };
  }

  private drawRopeShadow(ctx: CanvasRenderingContext2D, rope: RopeBody): void {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const depth = clamp(rope.maxDepthNorm, 0, 1.25);
    // Fast 2-pass feathered warm studio drop shadow (NO ctx.filter blur!):
    // Slightly deeper/warmer penumbra & umbra so sagging braided cords float unmistakably
    // over the photorealistic Nano Banana 3 anodized aluminum faceplates.
    ctx.strokeStyle = `rgba(12, 8, 5, ${(0.165 + depth * 0.045).toFixed(3)})`;
    ctx.lineWidth = 16.5 + depth * 9.5;
    this.traceCoordCurve(ctx, rope.shadowOuterX, rope.shadowOuterY);
    ctx.stroke();

    ctx.strokeStyle = `rgba(8, 6, 4, ${(0.37 - depth * 0.045).toFixed(3)})`;
    ctx.lineWidth = 10.0 + depth * 3.4;
    this.traceCoordCurve(ctx, rope.shadowX, rope.shadowY);
    ctx.stroke();

    ctx.restore();
  }

  private drawRopeBody(ctx: CanvasRenderingContext2D, rope: RopeBody, spec: CableRenderSpec): void {
    const n = rope.nodes;
    const last = n.length - 1;
    const sig = clamp(spec.signalLevel, 0, 1);
    const domain = spec.domain ?? 'audio';
    const isHighlighted = Boolean(spec.isHighlighted);
    const [r, g, b] = parseHexRgb(rope.color);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 0. Interactive hover/selection luminous outline
    if (isHighlighted) {
      ctx.strokeStyle = 'rgba(255, 224, 150, 0.28)';
      ctx.lineWidth = 18.0;
      this.traceSmoothCurve(ctx, n, 0, 0);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 248, 228, 0.78)';
      ctx.lineWidth = 13.0;
      this.traceSmoothCurve(ctx, n, 0, 0);
      ctx.stroke();
    }

    // 1. Dark outer contrast sheath (razor-sharp edge separation on both titanium and obsidian panels)
    ctx.strokeStyle = 'rgba(8, 10, 14, 0.88)';
    ctx.lineWidth = 10.6;
    this.traceSmoothCurve(ctx, n, 0, 0);
    ctx.stroke();

    // 2. Rich colored base jacket
    ctx.strokeStyle = rope.color;
    ctx.lineWidth = 7.8;
    this.traceSmoothCurve(ctx, n, 0, 0);
    ctx.stroke();

    // 3. Cylindrical bottom-right volume shading (45-deg upper-left key light works cleanly on vertical & horizontal cords)
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.34)';
    ctx.lineWidth = 3.4;
    this.traceSmoothCurve(ctx, n, 1.05, 1.35);
    ctx.stroke();

    // 4. Tactile braided nylon weave sheath (counter-phased diagonal-offset dashed strokes)
    //    Locked deterministically to endpoint A so texture never swims as the cord swings!
    const weaveSeed = rope.idSeed * 7.2;
    ctx.lineCap = 'butt';

    // 4a. Subtle centered cloth grain across full sheath width (eliminates vertical ladder banding)
    ctx.setLineDash([2.2, 4.6]);
    ctx.lineDashOffset = weaveSeed + 1.6;
    ctx.strokeStyle = `rgba(6, 8, 12, ${(lum > 0.65 ? 0.18 : 0.15).toFixed(3)})`;
    ctx.lineWidth = 5.4;
    this.traceSmoothCurve(ctx, n, 0, 0);
    ctx.stroke();

    // 4b. Dark recessed lower-right braid strands (symmetric 45-deg offset works at all cord angles!)
    const darkWeaveAlpha = lum > 0.65 ? 0.25 : 0.23;
    ctx.setLineDash([2.8, 4.4]);
    ctx.lineDashOffset = weaveSeed;
    ctx.strokeStyle = `rgba(6, 8, 12, ${darkWeaveAlpha.toFixed(3)})`;
    ctx.lineWidth = 3.0;
    this.traceSmoothCurve(ctx, n, 0.9, 0.95);
    ctx.stroke();

    // 4c. Bright caught-light upper-left braid strands (counter-phased half a cycle!)
    const lightR = Math.min(255, Math.round(lerp(r, 255, 0.56)));
    const lightG = Math.min(255, Math.round(lerp(g, 255, 0.56)));
    const lightB = Math.min(255, Math.round(lerp(b, 255, 0.56)));
    const lightWeaveAlpha = lum > 0.65 ? 0.28 : 0.36;
    ctx.setLineDash([2.7, 4.5]);
    ctx.lineDashOffset = weaveSeed + 3.6;
    ctx.strokeStyle = rgbaStr(lightR, lightG, lightB, lightWeaveAlpha);
    ctx.lineWidth = 2.7;
    this.traceSmoothCurve(ctx, n, -0.85, -0.9);
    ctx.stroke();

    // Reset dash state for specular ridge and signal pulses
    ctx.setLineDash([]);
    ctx.lineCap = 'round';

    // 5. Crisp overhead specular highlight ridge + subtle live luminosity response
    const sheenAlpha = clamp(0.32 + sig * 0.26 + (isHighlighted ? 0.16 : 0), 0, 0.78);
    ctx.strokeStyle = `rgba(255, 255, 255, ${sheenAlpha.toFixed(3)})`;
    ctx.lineWidth = 1.8;
    this.traceSmoothCurve(ctx, n, -1.0, -1.2);
    ctx.stroke();

    // 6. Luminous directional SIGNAL-FLOW ENERGY PULSES gliding from endpoint A (output) -> B (input)
    if (sig > 0.08 && rope.totalArcLen > 24) {
      const phaseSec = spec.pulsePhase !== undefined ? spec.pulsePhase : this.elapsedPhase;
      this.drawSignalPulses(ctx, rope, spec, phaseSec, domain, sig, r, g, b, lum);
    }

    // 7. Compute smooth cord exit tangents at endpoints for strain-relief boot collars
    const exitA = computeExitTangent(n[0], n[1], n[2]);
    const exitB = computeExitTangent(n[last], n[last - 1], n[last - 2]);

    // 8. Ultra-detailed machined 3.5mm TRS plugs at both endpoints
    this.drawStrainReliefNeck(ctx, n[0].x, n[0].y, exitA.x, exitA.y, rope.color, r, g, b);
    this.drawPlug(ctx, n[0].x, n[0].y, rope.color, sig, domain, isHighlighted);

    if (spec.isDragging) {
      this.drawFloatingPlug(ctx, n[last].x, n[last].y, exitB.x, exitB.y, rope.color, r, g, b, isHighlighted);
    } else {
      this.drawStrainReliefNeck(ctx, n[last].x, n[last].y, exitB.x, exitB.y, rope.color, r, g, b);
      this.drawPlug(ctx, n[last].x, n[last].y, rope.color, sig, domain, isHighlighted);
    }

    ctx.restore();
  }

  private drawSignalPulses(
    ctx: CanvasRenderingContext2D,
    rope: RopeBody,
    spec: CableRenderSpec,
    phaseSec: number,
    domain: 'audio' | 'cv' | 'gate',
    sig: number,
    cr: number,
    cg: number,
    cb: number,
    lum: number
  ): void {
    const totalLen = rope.totalArcLen;
    const isDragging = Boolean(spec.isDragging);

    // Smooth activation ramp above signalLevel = 0.08 so pulses never pop harshly
    const baseIntensity =
      smoothstep(0.08, 0.22, sig) *
      clamp(0.48 + sig * 0.60, 0, 1) *
      (isDragging ? 0.55 : 1.0);
    if (baseIntensity <= 0.01) return;

    // Domain-specific motion and studio optical palette
    let speed: number;
    let spacing: number;
    let tailLen: number;
    let headLen: number;
    let auraW: number;
    let coreW: number;
    let auraRgb: [number, number, number];
    let bodyRgb: [number, number, number];
    let headRgb: [number, number, number];
    let modScale = 1.0;

    if (domain === 'gate') {
      // Warm coral/amber trigger flashes — snappy, high-contrast rhythmic bolts
      speed = 300;
      spacing = clamp(totalLen * 0.56, 128, 225);
      tailLen = clamp(totalLen * 0.16, 28, 56);
      headLen = 8.0;
      auraW = 11.4;
      coreW = 4.5;
      auraRgb = [255, 108, 64];
      bodyRgb = [255, 196, 92];
      headRgb = [255, 250, 228];
      modScale = 0.74 + 0.34 * Math.pow(sig, 0.65);
    } else if (domain === 'cv') {
      // Breathing golden glow — silky liquid voltage stream
      speed = 152;
      spacing = clamp(totalLen * 0.56, 142, 240);
      tailLen = clamp(totalLen * 0.24, 46, 90);
      headLen = 12.0;
      auraW = 12.6;
      coreW = 4.2;
      auraRgb = [245, 182, 54];
      bodyRgb = [255, 226, 128];
      headRgb = [255, 252, 235];
      modScale = 0.80 + 0.20 * Math.sin(phaseSec * 3.8 + rope.idSeed * Math.PI * 2);
    } else {
      // Audio: silky luminous sheen pulses harmonized with each cable's jacket hue
      // (with subtle mint-phosphor bloom on pale ivory cords so pulses remain super crisp!)
      speed = 220;
      spacing = clamp(totalLen * 0.52, 132, 215);
      tailLen = clamp(totalLen * 0.20, 40, 74);
      headLen = 9.5;
      auraW = 10.8;
      coreW = 3.8;
      auraRgb =
        lum > 0.65
          ? [76, 236, 204]
          : [
              Math.round(lerp(cr, 196, 0.55)),
              Math.round(lerp(cg, 255, 0.58)),
              Math.round(lerp(cb, 244, 0.55)),
            ];
      bodyRgb = lum > 0.65 ? [214, 255, 246] : [236, 254, 250];
      headRgb = [255, 255, 255];
      modScale = 0.85 + 0.15 * Math.sin(phaseSec * 5.2 + rope.idSeed * Math.PI * 2);
    }

    const intensity = clamp(baseIntensity * modScale, 0, 1);
    const travel = (((phaseSec * speed + rope.idSeed * spacing) % spacing) + spacing) % spacing;
    const edgeMargin = Math.min(34, totalLen * 0.22);
    const STEPS = 8;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let headArc = travel; headArc - tailLen < totalLen; headArc += spacing) {
      const s0 = Math.max(0, headArc - tailLen);
      const s1 = Math.min(totalLen, headArc + headLen);
      const span = s1 - s0;
      if (span < 4) continue;

      const midArc = 0.5 * (s0 + s1);
      const edgeFade =
        smoothstep(0, edgeMargin, midArc) * smoothstep(totalLen, totalLen - edgeMargin, midArc);
      if (edgeFade <= 0.015) continue;

      const alpha = intensity * edgeFade;

      // Sample exact points along the catenary quadratic spline from tail (A side) to head (B side)
      const pStart = this.sampleSplineAt(rope, s0);
      const pEnd = this.sampleSplineAt(rope, s1);

      // Avoid degenerate zero-length gradient
      if (Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 1.5) continue;

      ctx.beginPath();
      ctx.moveTo(pStart.x, pStart.y);
      for (let k = 1; k < STEPS; k++) {
        const pt = this.sampleSplineAt(rope, s0 + (span * k) / STEPS);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.lineTo(pEnd.x, pEnd.y);

      const peakStop = clamp((headArc - s0) / span, 0.35, 0.90);

      // Pass A: Soft translucent outer glow hugging the curved braided sheath
      const auraGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
      auraGrad.addColorStop(0, rgbaStr(auraRgb[0], auraRgb[1], auraRgb[2], 0));
      auraGrad.addColorStop(peakStop * 0.62, rgbaStr(auraRgb[0], auraRgb[1], auraRgb[2], alpha * 0.26));
      auraGrad.addColorStop(peakStop, rgbaStr(auraRgb[0], auraRgb[1], auraRgb[2], alpha * 0.48));
      auraGrad.addColorStop(1, rgbaStr(auraRgb[0], auraRgb[1], auraRgb[2], 0));
      ctx.strokeStyle = auraGrad;
      ctx.lineWidth = auraW;
      ctx.stroke();

      // Pass B: Silky inner luminous streak
      const coreGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
      coreGrad.addColorStop(0, rgbaStr(bodyRgb[0], bodyRgb[1], bodyRgb[2], 0));
      coreGrad.addColorStop(peakStop * 0.58, rgbaStr(bodyRgb[0], bodyRgb[1], bodyRgb[2], alpha * 0.44));
      coreGrad.addColorStop(peakStop, rgbaStr(bodyRgb[0], bodyRgb[1], bodyRgb[2], alpha * 0.90));
      coreGrad.addColorStop(1, rgbaStr(bodyRgb[0], bodyRgb[1], bodyRgb[2], 0));
      ctx.strokeStyle = coreGrad;
      ctx.lineWidth = coreW;
      ctx.stroke();

      // Pass C: Soft glowing energy bead halo + crisp directional head core pointing toward input jack B
      if (headArc > 14 && headArc < totalLen - 14) {
        const pHead = this.sampleSplineAt(rope, headArc);
        const beadFade =
          smoothstep(14, 14 + edgeMargin * 0.8, headArc) *
          smoothstep(totalLen - 14, totalLen - 14 - edgeMargin * 0.8, headArc);
        if (beadFade > 0.03) {
          const beadAlpha = alpha * beadFade;
          const haloR = domain === 'cv' ? 10.5 : 9.2;
          const beadHalo = ctx.createRadialGradient(
            pHead.x,
            pHead.y,
            1.2,
            pHead.x,
            pHead.y,
            haloR
          );
          beadHalo.addColorStop(0, rgbaStr(bodyRgb[0], bodyRgb[1], bodyRgb[2], beadAlpha * 0.55));
          beadHalo.addColorStop(0.55, rgbaStr(auraRgb[0], auraRgb[1], auraRgb[2], beadAlpha * 0.28));
          beadHalo.addColorStop(1, rgbaStr(auraRgb[0], auraRgb[1], auraRgb[2], 0));
          ctx.fillStyle = beadHalo;
          ctx.beginPath();
          ctx.arc(pHead.x, pHead.y, haloR, 0, Math.PI * 2);
          ctx.fill();

          const angle = Math.atan2(pHead.ty, pHead.tx);
          ctx.save();
          ctx.translate(pHead.x, pHead.y);
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.ellipse(
            0,
            0,
            domain === 'cv' ? 5.6 : 4.8,
            domain === 'gate' ? 2.6 : 2.2,
            0,
            0,
            Math.PI * 2
          );
          ctx.fillStyle = rgbaStr(headRgb[0], headRgb[1], headRgb[2], beadAlpha * 0.90);
          ctx.fill();
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  private drawStrainReliefNeck(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    ex: number,
    ey: number,
    color: string,
    r: number,
    g: number,
    b: number
  ): void {
    const angle = Math.atan2(ey, ex);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    // Tapered molded rubber strain-relief sleeve where the cord exits the 3.5mm plug barrel
    ctx.beginPath();
    ctx.moveTo(7.0, -5.5);
    ctx.lineTo(18.5, -4.1);
    ctx.quadraticCurveTo(20.0, 0, 18.5, 4.1);
    ctx.lineTo(7.0, 5.5);
    ctx.closePath();

    const neckGrad = ctx.createLinearGradient(0, -5.5, 0, 5.5);
    neckGrad.addColorStop(
      0,
      rgbaStr(
        Math.min(255, Math.round(r * 1.12 + 16)),
        Math.min(255, Math.round(g * 1.12 + 16)),
        Math.min(255, Math.round(b * 1.12 + 16)),
        1
      )
    );
    neckGrad.addColorStop(0.45, color);
    neckGrad.addColorStop(
      1,
      rgbaStr(Math.round(r * 0.56), Math.round(g * 0.56), Math.round(b * 0.56), 1)
    );

    ctx.fillStyle = neckGrad;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = 'rgba(8, 10, 14, 0.86)';
    ctx.stroke();

    // Two molded flex-relief groove rings across the rubber neck
    ctx.strokeStyle = 'rgba(6, 8, 12, 0.36)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(12.2, -4.3);
    ctx.lineTo(12.2, 4.3);
    ctx.moveTo(15.6, -3.9);
    ctx.lineTo(15.6, 3.9);
    ctx.stroke();

    ctx.restore();
  }

  private drawPlug(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    color: string,
    signalLevel: number,
    domain: 'audio' | 'cv' | 'gate',
    isHighlighted: boolean
  ): void {
    // 1. Hover/selection luminous collar halo
    if (isHighlighted) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, 16.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 224, 150, 0.30)';
      ctx.lineWidth = 4.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, y, 13.6, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 248, 228, 0.82)';
      ctx.lineWidth = 2.0;
      ctx.stroke();
      ctx.restore();
    }

    // 2. Subtle live signal glow around plug collar
    if (signalLevel > 0.06) {
      ctx.save();
      const grad = ctx.createRadialGradient(x, y, 7, x, y, 22);
      const glowColor =
        domain === 'gate'
          ? `rgba(255, 130, 74, ${clamp(signalLevel * 0.52, 0, 0.56).toFixed(3)})`
          : domain === 'cv'
            ? `rgba(248, 194, 68, ${clamp(signalLevel * 0.48, 0, 0.52).toFixed(3)})`
            : hexToRgba(color, clamp(signalLevel * 0.52, 0, 0.56));
      grad.addColorStop(0, glowColor);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. Grounded warm contact drop shadow bolting the raised barrel onto the chrome/brass hex jack
    ctx.beginPath();
    ctx.arc(x + 1.0, y + 2.6, 13.4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 7, 5, 0.24)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x + 0.9, y + 2.2, 12.1, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8, 6, 4, 0.56)';
    ctx.fill();

    // 4. Photorealistic Nano Banana 3 machined knurled gunmetal 3.5mm plug barrel
    //    (with automatic graceful fallback to the procedural vector barrel while loading)
    if (this.plugCapReady && this.plugCapImg) {
      const halfDraw = PLUG_SPRITE_DRAW_DIAM * 0.5;
      ctx.drawImage(
        this.plugCapImg,
        x - halfDraw,
        y - halfDraw,
        PLUG_SPRITE_DRAW_DIAM,
        PLUG_SPRITE_DRAW_DIAM
      );

      // Subtle warm overhead bench-lamp rim sheen across the top-center knurled edge
      ctx.beginPath();
      ctx.arc(x, y, PLUG_OUTER_RADIUS - 0.5, -2.35, -0.80);
      ctx.lineWidth = 1.05;
      ctx.strokeStyle = 'rgba(255, 245, 226, 0.30)';
      ctx.stroke();

      // Precision colored anodized aluminum strain-relief collar ring seated inside the spun-chrome chamfer
      // (preserves both the outer macro-knurled barrel, the gleaming chrome bevel at r~7.1..8.5,
      // and the concentric lathe-turned dark gunmetal center cap at r~0..4.0!)
      ctx.beginPath();
      ctx.arc(x, y, 6.75, 0, Math.PI * 2);
      ctx.lineWidth = 0.85;
      ctx.strokeStyle = 'rgba(6, 8, 12, 0.78)';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, y, 5.45, 0, Math.PI * 2);
      ctx.lineWidth = 2.35;
      ctx.strokeStyle = color;
      ctx.stroke();

      // Overhead warm specular arc + bottom shadow lip on the anodized color collar ring
      ctx.beginPath();
      ctx.arc(x, y, 5.45, -2.45, -0.68);
      ctx.lineWidth = 1.15;
      ctx.strokeStyle = 'rgba(255, 248, 232, 0.42)';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(x, y, 5.45, 0.52, 2.62);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = 'rgba(8, 6, 4, 0.38)';
      ctx.stroke();

      // Crisp recessed inner seam framing the lathe-turned center cap
      ctx.beginPath();
      ctx.arc(x, y, 4.15, 0, Math.PI * 2);
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = 'rgba(5, 7, 10, 0.76)';
      ctx.stroke();

      // Subtle overhead studio highlight glint on the dark lathe-turned center cap
      ctx.beginPath();
      ctx.arc(x - 1.1, y - 1.4, 1.05, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 248, 236, 0.46)';
      ctx.fill();
      return;
    }

    // Fallback procedural vector barrel (identical machined appearance before sprite loads or in headless Node)
    const barrelGrad = ctx.createLinearGradient(x - 10, y - 10, x + 10, y + 10);
    barrelGrad.addColorStop(0, '#4c5564');
    barrelGrad.addColorStop(0.42, '#222730');
    barrelGrad.addColorStop(1, '#0e1116');
    ctx.beginPath();
    ctx.arc(x, y, 11.5, 0, Math.PI * 2);
    ctx.fillStyle = barrelGrad;
    ctx.fill();

    // Machined knurling teeth around outer perimeter (single fast dashed arc pass!)
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.setLineDash([1.6, 2.58]);
    ctx.beginPath();
    ctx.arc(x, y, 10.6, 0, Math.PI * 2);
    ctx.lineWidth = 1.9;
    ctx.strokeStyle = 'rgba(4, 6, 9, 0.68)';
    ctx.stroke();

    // Upper-left brushed steel catch-lights on the knurled teeth
    ctx.setLineDash([1.5, 2.68]);
    ctx.beginPath();
    ctx.arc(x, y, 10.6, -2.65, -0.45);
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = 'rgba(222, 232, 246, 0.52)';
    ctx.stroke();
    ctx.restore();

    // Outer metallic rim hairline
    ctx.beginPath();
    ctx.arc(x, y, 11.45, 0, Math.PI * 2);
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = 'rgba(136, 148, 166, 0.58)';
    ctx.stroke();

    // 5. Subtle machined chamfer ring separating barrel and rubber collar
    ctx.beginPath();
    ctx.arc(x, y, 8.9, 0, Math.PI * 2);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = 'rgba(7, 9, 13, 0.80)';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, 9.3, -2.55, -0.55);
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = 'rgba(238, 244, 255, 0.64)';
    ctx.stroke();

    // 6. Colored rubber strain-relief collar with domed elastomeric shading
    ctx.beginPath();
    ctx.arc(x, y, 7.8, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    const collarShade = ctx.createRadialGradient(x - 2.3, y - 2.4, 0.8, x, y, 8.2);
    collarShade.addColorStop(0, 'rgba(255, 255, 255, 0.24)');
    collarShade.addColorStop(0.55, 'rgba(255, 255, 255, 0)');
    collarShade.addColorStop(1, 'rgba(0, 0, 0, 0.36)');
    ctx.beginPath();
    ctx.arc(x, y, 7.8, 0, Math.PI * 2);
    ctx.fillStyle = collarShade;
    ctx.fill();

    // 7. Recessed machined center cap + bright metallic specular dot
    ctx.beginPath();
    ctx.arc(x, y, 4.6, 0, Math.PI * 2);
    ctx.fillStyle = '#090b0f';
    ctx.fill();

    const capGrad = ctx.createRadialGradient(x - 1.3, y - 1.3, 0.4, x, y, 4.1);
    capGrad.addColorStop(0, '#454e5d');
    capGrad.addColorStop(0.55, '#191d24');
    capGrad.addColorStop(1, '#0c0f14');
    ctx.beginPath();
    ctx.arc(x, y, 4.0, 0, Math.PI * 2);
    ctx.fillStyle = capGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x - 1.35, y - 1.35, 1.25, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fill();
  }

  private drawFloatingPlug(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    cordExitX: number,
    cordExitY: number,
    color: string,
    r: number,
    g: number,
    b: number,
    isHighlighted: boolean
  ): void {
    // Tilt the floating plug naturally up-right while subtly responding to trailing cord direction
    const baseAngle = -0.74;
    const cordOpposite = Math.atan2(-cordExitY, -cordExitX);
    const delta = Math.atan2(
      Math.sin(cordOpposite - baseAngle),
      Math.cos(cordOpposite - baseAngle)
    );
    const tipAngle = baseAngle + clamp(delta * 0.28, -0.34, 0.34);

    // 1. Elevated warm studio drop shadow of the lifted floating plug + brass TRS shaft
    ctx.save();
    ctx.translate(x + 8.5, y + 19.5);
    ctx.rotate(tipAngle);
    ctx.beginPath();
    ctx.arc(0, 0, 13.4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 7, 5, 0.26)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(27.5, 0);
    ctx.lineWidth = 7.0;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(10, 7, 5, 0.28)';
    ctx.stroke();
    ctx.restore();

    // 2. Gleaming machined brass 3.5mm TRS shaft (Shoulder + Sleeve + Ring + Conical Tip + black insulating bands)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tipAngle);

    // Chrome chamfered shoulder collar where brass shaft exits the gunmetal barrel
    ctx.fillStyle = '#9aa6b8';
    ctx.fillRect(9.2, -3.5, 2.4, 7.0);
    ctx.strokeStyle = 'rgba(12, 15, 20, 0.72)';
    ctx.lineWidth = 0.7;
    ctx.strokeRect(9.2, -3.5, 2.4, 7.0);

    const brassGrad = ctx.createLinearGradient(0, -2.7, 0, 2.7);
    brassGrad.addColorStop(0, '#805e1d');
    brassGrad.addColorStop(0.28, '#fff2bc'); // crisp gleaming brass ridge!
    brassGrad.addColorStop(0.58, '#d8b254');
    brassGrad.addColorStop(1, '#664813');

    // Main TRS cylindrical shaft + tapered bullet tip
    ctx.beginPath();
    ctx.moveTo(11.4, -2.6);
    ctx.lineTo(23.6, -2.45);
    ctx.lineTo(26.4, -1.4);
    ctx.quadraticCurveTo(28.2, 0, 26.4, 1.4);
    ctx.lineTo(23.6, 2.45);
    ctx.lineTo(11.4, 2.6);
    ctx.closePath();
    ctx.fillStyle = brassGrad;
    ctx.fill();
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = 'rgba(24, 17, 6, 0.74)';
    ctx.stroke();

    // Two black Delrin TRS insulating rings (separating Sleeve, Ring, and Tip)
    ctx.fillStyle = '#11141a';
    ctx.fillRect(17.4, -2.55, 1.45, 5.1);
    ctx.fillRect(21.6, -2.5, 1.4, 5.0);

    // Crisp specular gleam line along upper edge of brass shaft
    ctx.beginPath();
    ctx.moveTo(12.2, -1.15);
    ctx.lineTo(25.2, -1.05);
    ctx.strokeStyle = 'rgba(255, 253, 240, 0.88)';
    ctx.lineWidth = 0.95;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.restore();

    // 3. Molded strain-relief neck meeting the trailing cord + machined plug barrel
    this.drawStrainReliefNeck(ctx, x, y, cordExitX, cordExitY, color, r, g, b);
    this.drawPlug(ctx, x, y, color, 0.42, 'audio', isHighlighted);
  }
}

function computeChordBasis(
  ax: number,
  ay: number,
  bx: number,
  by: number
): { dist: number; ux: number; uy: number; nx: number; ny: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.001) {
    return { dist: 0, ux: 1, uy: 0, nx: 0, ny: 1 };
  }
  const ux = dx / dist;
  const uy = dy / dist;
  // Choose perpendicular normal pointing downward (ny >= 0) — the exact natural catenary bow side!
  // For a dead-vertical cord (dx == 0), bow gently right (+1, 0).
  if (Math.abs(dx) < 0.5) {
    return { dist, ux, uy, nx: 1, ny: 0 };
  }
  if (dx >= 0) {
    return { dist, ux, uy, nx: -uy, ny: ux };
  }
  return { dist, ux, uy, nx: uy, ny: -ux };
}

function computeCableLength(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  isDragging: boolean
): number {
  const dist = Math.hypot(bx - ax, by - ay);
  const steepness = dist > 1 ? Math.abs(by - ay) / dist : 0;
  // Natural studio patch cord droop: full graceful catenary on horizontal/diagonal spans,
  // sleeker tension on steep vertical spans so cords form crisp C-curves without bunching at lower jacks
  const verticalTighten = lerp(1.0, 0.38, smoothstep(0.52, 0.96, steepness));

  if (isDragging) {
    // While dragging out from a jack (especially from dist=0), scale slack smoothly from 0
    // so short cords never bunch into a hanging U-loop that the floating plug drags back through!
    const dragSlack = clamp(dist * 0.11, 1.5, 52) * verticalTighten;
    return Math.max(dist + dragSlack, Math.max(dist + 1.5, 4));
  }

  let slack = clamp(dist * 0.145 + 18, 22, 72) * verticalTighten;

  // Smart bottom-frame slack cap so long bottom-row cables curve cleanly above SAFE_EQUILIBRIUM_Y
  // without flat-spotting against MAX_CABLE_Y = 1038
  const lowEndY = Math.max(ay, by);
  if (lowEndY > 760) {
    const availSag = Math.max(26, SAFE_EQUILIBRIUM_Y - lowEndY);
    const dy = Math.abs(by - ay);
    // Approximate excess arc length needed for parabolic sag `availSag`
    const effSag = availSag + dy * 0.25;
    const maxSlackForFloor = (2.667 * effSag * effSag) / Math.max(dist, 120);
    slack = Math.min(slack, Math.max(16, maxSlackForFloor));
  }

  return Math.max(dist + slack, 22);
}

function computeExitTangent(p0: RopeNode, p1: RopeNode, p2: RopeNode): Vec2 {
  // Blend first two nodes for stable, smooth collar direction even during rapid motion
  const dx = (p1.x - p0.x) * 0.68 + (p2.x - p0.x) * 0.16;
  const dy = (p1.y - p0.y) * 0.68 + (p2.y - p0.y) * 0.16;
  const mag = Math.hypot(dx, dy);
  if (mag < 0.001) return { x: 0, y: 1 };
  return { x: dx / mag, y: dy / mag };
}

function hashCableId(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h % 10007) / 10007;
}

function parseHexRgb(hex: string): [number, number, number] {
  const cached = rgbCache.get(hex);
  if (cached) return cached;

  const clean = hex.trim().replace('#', '');
  let r = 200;
  let g = 200;
  let b = 200;
  if (clean.length === 3) {
    const pr = parseInt(clean[0] + clean[0], 16);
    const pg = parseInt(clean[1] + clean[1], 16);
    const pb = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(pr)) r = pr;
    if (!Number.isNaN(pg)) g = pg;
    if (!Number.isNaN(pb)) b = pb;
  } else if (clean.length >= 6) {
    const pr = parseInt(clean.slice(0, 2), 16);
    const pg = parseInt(clean.slice(2, 4), 16);
    const pb = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(pr)) r = pr;
    if (!Number.isNaN(pg)) g = pg;
    if (!Number.isNaN(pb)) b = pb;
  }

  const rgb: [number, number, number] = [r, g, b];
  rgbCache.set(hex, rgb);
  return rgb;
}

function rgbaStr(r: number, g: number, b: number, alpha: number): string {
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex);
  return rgbaStr(r, g, b, alpha);
}
