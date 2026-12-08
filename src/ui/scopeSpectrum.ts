import { clamp } from '../core/prng';
import { TelemetryFrame } from '../core/types';

export interface MonitorDisplayHandle {
  scopeCanvas: HTMLCanvasElement;
  specCanvas: HTMLCanvasElement;
  render: (frame: TelemetryFrame) => void;
}

const SCOPE_HISTORY_LEN = 5;
const SPEC_MIN_FREQ = 32;
const SPEC_MAX_FREQ = 14500;
const LOG_MIN_FREQ = Math.log(SPEC_MIN_FREQ);
const LOG_MAX_FREQ = Math.log(SPEC_MAX_FREQ);

function formatPeakFreq(hz: number): string {
  if (hz >= 1000) {
    return `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)}k`;
  }
  return `${Math.round(hz)}Hz`;
}

/**
 * Renders the OUT-1 Monitor's recessed CRT phosphor Oscilloscope (with
 * deterministic multi-frame phosphor persistence afterglow, scanlines,
 * curved glass corner reflection, and trigger-lock LED) and adaptive
 * logarithmic FFT Spectrum Analyzer (supporting 40, 48, or any band count,
 * with dB reference lines, glowing peak-hold dots, and live peak-frequency legend).
 */
export function createMonitorDisplay(
  scopeCanvas: HTMLCanvasElement,
  specCanvas: HTMLCanvasElement
): MonitorDisplayHandle {
  const sCtx = scopeCanvas.getContext('2d')!;
  const fCtx = specCanvas.getContext('2d')!;

  // Adaptive spectrum smoothing & peak-hold state (resizes automatically to spec.length)
  let peakCaps = new Float32Array(48);
  let smoothed = new Float32Array(48);
  let smoothedPeakFreqHz = 0;

  // Deterministic multi-frame oscilloscope phosphor persistence ring buffer
  const scopeHistory: Float32Array[] = [];
  const scopeHistoryAmp: number[] = [];
  let historyCursor = 0;
  let historyFilled = 0;

  const ensureScopeHistory = (len: number) => {
    if (scopeHistory.length === SCOPE_HISTORY_LEN && scopeHistory[0].length === len) return;
    scopeHistory.length = 0;
    scopeHistoryAmp.length = 0;
    for (let i = 0; i < SCOPE_HISTORY_LEN; i++) {
      scopeHistory.push(new Float32Array(len));
      scopeHistoryAmp.push(0);
    }
    historyCursor = 0;
    historyFilled = 0;
  };

  const drawGlassOverlay = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    // Subtle horizontal CRT scanlines
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
    for (let y = 1; y < h; y += 2) {
      ctx.fillRect(0, y, w, 1);
    }

    // Curved smoked CRT glass studio bench-lamp specular reflection
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w * 0.62, 0);
    ctx.quadraticCurveTo(w * 0.24, h * 0.30, 0, h * 0.66);
    ctx.closePath();
    const gloss = ctx.createLinearGradient(0, 0, w * 0.36, h * 0.56);
    gloss.addColorStop(0, 'rgba(255, 246, 232, 0.095)');
    gloss.addColorStop(0.5, 'rgba(218, 244, 255, 0.028)');
    gloss.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gloss;
    ctx.fill();

    // Subtle warm overhead lamp grazing highlight along upper curved glass lip
    const topGlare = ctx.createLinearGradient(0, 0, 0, 10);
    topGlare.addColorStop(0, 'rgba(255, 242, 220, 0.06)');
    topGlare.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = topGlare;
    ctx.fillRect(0, 0, w, 10);

    // Recessed machined bezel inner shadow around all four tube borders
    const edgeVigV = ctx.createLinearGradient(0, 0, 0, h);
    edgeVigV.addColorStop(0, 'rgba(0, 0, 0, 0.44)');
    edgeVigV.addColorStop(0.14, 'rgba(0, 0, 0, 0)');
    edgeVigV.addColorStop(0.86, 'rgba(0, 0, 0, 0)');
    edgeVigV.addColorStop(1, 'rgba(0, 0, 0, 0.46)');
    ctx.fillStyle = edgeVigV;
    ctx.fillRect(0, 0, w, h);

    const edgeVigH = ctx.createLinearGradient(0, 0, w, 0);
    edgeVigH.addColorStop(0, 'rgba(0, 0, 0, 0.32)');
    edgeVigH.addColorStop(0.05, 'rgba(0, 0, 0, 0)');
    edgeVigH.addColorStop(0.95, 'rgba(0, 0, 0, 0)');
    edgeVigH.addColorStop(1, 'rgba(0, 0, 0, 0.32)');
    ctx.fillStyle = edgeVigH;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  };

  const renderScope = (scope: Float32Array, level: number) => {
    const w = scopeCanvas.width;
    const h = scopeCanvas.height;
    const len = scope.length;
    if (len < 2) return;

    ensureScopeHistory(len);

    // Measure live peak amplitude for trigger-lock LED & persistence gating
    let maxAmp = 0;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(scope[i]);
      if (a > maxAmp) maxAmp = a;
    }

    // Deep P31 phosphor CRT glass backdrop
    sCtx.fillStyle = '#050c0e';
    sCtx.fillRect(0, 0, w, h);

    // Subtle radial phosphor tube ambient glow
    const vg = sCtx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, w * 0.64);
    vg.addColorStop(0, `rgba(34, 134, 108, ${(0.12 + clamp(level * 0.14, 0, 0.16)).toFixed(3)})`);
    vg.addColorStop(0.7, 'rgba(8, 28, 26, 0.14)');
    vg.addColorStop(1, 'rgba(1, 4, 6, 0.62)');
    sCtx.fillStyle = vg;
    sCtx.fillRect(0, 0, w, h);

    // Crisp calibrated CRT graticule (8 x 4 divisions)
    sCtx.strokeStyle = 'rgba(72, 190, 158, 0.12)';
    sCtx.lineWidth = 1;
    sCtx.beginPath();
    for (let i = 1; i < 8; i++) {
      const gx = Math.round((w * i) / 8) + 0.5;
      sCtx.moveTo(gx, 0);
      sCtx.lineTo(gx, h);
    }
    for (let j = 1; j < 4; j++) {
      const gy = Math.round((h * j) / 4) + 0.5;
      sCtx.moveTo(0, gy);
      sCtx.lineTo(w, gy);
    }
    sCtx.stroke();

    // Center cross-hair axes + precision sub-division reticle ticks
    const midY = h * 0.5;
    const midX = w * 0.5;
    const midYCrisp = Math.round(midY) + 0.5;
    const midXCrisp = Math.round(midX) + 0.5;

    sCtx.strokeStyle = 'rgba(84, 240, 200, 0.22)';
    sCtx.beginPath();
    sCtx.moveTo(0, midYCrisp);
    sCtx.lineTo(w, midYCrisp);
    sCtx.moveTo(midXCrisp, 0);
    sCtx.lineTo(midXCrisp, h);
    // Fine reticle hash marks along horizontal zero axis
    for (let i = 1; i < 32; i++) {
      if (i % 4 === 0) continue;
      const tx = Math.round((w * i) / 32) + 0.5;
      sCtx.moveTo(tx, midYCrisp - 2.5);
      sCtx.lineTo(tx, midYCrisp + 2.5);
    }
    // Fine reticle hash marks along vertical center axis
    for (let j = 1; j < 16; j++) {
      if (j % 4 === 0) continue;
      const ty = Math.round((h * j) / 16) + 0.5;
      sCtx.moveTo(midXCrisp - 2.5, ty);
      sCtx.lineTo(midXCrisp + 2.5, ty);
    }
    sCtx.stroke();

    const amp = h * 0.43;
    const traceFromBuffer = (buf: Float32Array) => {
      sCtx.beginPath();
      const bLen = buf.length;
      for (let i = 0; i < bLen; i++) {
        const x = (i / (bLen - 1)) * w;
        const y = midY - clamp(buf[i], -1, 1) * amp;
        if (i === 0) sCtx.moveTo(x, y);
        else sCtx.lineTo(x, y);
      }
    };

    // Multi-frame phosphor persistence ghost trails (oldest -> newest)
    if (historyFilled > 0) {
      sCtx.save();
      sCtx.lineJoin = 'round';
      sCtx.lineCap = 'round';
      const trailCount = Math.min(historyFilled, SCOPE_HISTORY_LEN);
      for (let age = trailCount; age >= 1; age--) {
        const idx = (historyCursor - age + SCOPE_HISTORY_LEN) % SCOPE_HISTORY_LEN;
        if (scopeHistoryAmp[idx] < 0.012) continue;
        // Exponential phosphor decay curve
        const decay = Math.pow(0.58, age);
        const alpha = decay * 0.42;
        sCtx.strokeStyle = `rgba(48, 228, 184, ${alpha.toFixed(3)})`;
        sCtx.lineWidth = 1.6 + age * 0.65;
        traceFromBuffer(scopeHistory[idx]);
        sCtx.stroke();
      }
      sCtx.restore();
    }

    // Subtle vertical energy fill ribbon under current live waveform
    sCtx.save();
    traceFromBuffer(scope);
    sCtx.lineTo(w, midY);
    sCtx.lineTo(0, midY);
    sCtx.closePath();
    const fillAlpha = 0.07 + clamp(level * 0.19, 0, 0.24);
    const fillGrad = sCtx.createLinearGradient(0, midY - amp, 0, midY + amp);
    fillGrad.addColorStop(0, `rgba(68, 245, 200, ${(fillAlpha * 1.15).toFixed(3)})`);
    fillGrad.addColorStop(0.5, `rgba(44, 190, 155, ${(fillAlpha * 0.35).toFixed(3)})`);
    fillGrad.addColorStop(1, `rgba(68, 245, 200, ${(fillAlpha * 1.15).toFixed(3)})`);
    sCtx.fillStyle = fillGrad;
    sCtx.fill();
    sCtx.restore();

    // Multi-pass luminous P31 phosphor electron beam trace
    sCtx.save();
    sCtx.lineJoin = 'round';
    sCtx.lineCap = 'round';

    // Outer wide phosphor bloom
    sCtx.strokeStyle = 'rgba(46, 242, 196, 0.32)';
    sCtx.lineWidth = 8.2;
    traceFromBuffer(scope);
    sCtx.stroke();

    // Inner saturated halo
    sCtx.strokeStyle = 'rgba(92, 255, 222, 0.62)';
    sCtx.lineWidth = 3.8;
    traceFromBuffer(scope);
    sCtx.stroke();

    // Razor-sharp hot white-cyan trace core
    sCtx.strokeStyle = maxAmp > 0.015 ? '#e4fff8' : '#74f2d4';
    sCtx.lineWidth = 1.9;
    traceFromBuffer(scope);
    sCtx.stroke();
    sCtx.restore();

    // Commit current frame into deterministic persistence ring buffer
    scopeHistory[historyCursor].set(scope);
    scopeHistoryAmp[historyCursor] = maxAmp;
    historyCursor = (historyCursor + 1) % SCOPE_HISTORY_LEN;
    if (historyFilled < SCOPE_HISTORY_LEN) historyFilled++;

    // Scanlines + curved CRT glass reflection
    drawGlassOverlay(sCtx, w, h);

    // Corner instrument legends & live Trigger-Lock LED
    const trigLocked = maxAmp > 0.018 && level > 0.012;
    sCtx.font = '700 10.5px ui-sans-serif, system-ui, sans-serif';
    sCtx.fillStyle = 'rgba(138, 238, 214, 0.78)';
    sCtx.fillText('SCOPE', 9, 14.5);

    // Trigger lock indicator dot + label top-right
    const ledX = w - 53;
    const ledY = 10.8;
    if (trigLocked) {
      sCtx.fillStyle = 'rgba(72, 255, 208, 0.34)';
      sCtx.beginPath();
      sCtx.arc(ledX, ledY, 5.2, 0, Math.PI * 2);
      sCtx.fill();
    }
    sCtx.fillStyle = trigLocked ? '#62ffd8' : 'rgba(96, 148, 138, 0.45)';
    sCtx.beginPath();
    sCtx.arc(ledX, ledY, 2.5, 0, Math.PI * 2);
    sCtx.fill();

    sCtx.fillStyle = trigLocked ? 'rgba(156, 250, 224, 0.86)' : 'rgba(128, 194, 178, 0.46)';
    sCtx.fillText('TRIG +', w - 45, 14.5);
  };

  const renderSpectrum = (spec: Float32Array) => {
    const w = specCanvas.width;
    const h = specCanvas.height;
    const n = spec.length;
    if (n === 0) return;

    // Adapt seamlessly to any spectrum length (40, 48, etc.)
    if (smoothed.length !== n) {
      smoothed = new Float32Array(n);
      peakCaps = new Float32Array(n);
    }

    // Deep obsidian analyzer glass backdrop
    fCtx.fillStyle = '#060b11';
    fCtx.fillRect(0, 0, w, h);

    const bgGlow = fCtx.createRadialGradient(w * 0.5, h * 0.75, 14, w * 0.5, h * 0.6, w * 0.65);
    bgGlow.addColorStop(0, 'rgba(34, 96, 128, 0.15)');
    bgGlow.addColorStop(1, 'rgba(2, 5, 10, 0.55)');
    fCtx.fillStyle = bgGlow;
    fCtx.fillRect(0, 0, w, h);

    const padX = 8;
    const padRight = 24;
    const padBottom = 17;
    const padTop = 20;
    const plotW = w - padX - padRight;
    const plotH = h - padBottom - padTop;

    // Horizontal dB reference gridlines (0, -18, -36, -54 dB)
    const dbLevels = [
      { label: '0', frac: 0.0 },
      { label: '-18', frac: 0.333 },
      { label: '-36', frac: 0.667 },
    ];
    fCtx.strokeStyle = 'rgba(130, 182, 220, 0.13)';
    fCtx.lineWidth = 1;
    fCtx.beginPath();
    for (const lv of dbLevels) {
      const y = Math.round(padTop + lv.frac * plotH) + 0.5;
      fCtx.moveTo(padX, y);
      fCtx.lineTo(padX + plotW, y);
    }
    // Baseline floor
    const floorY = Math.round(h - padBottom) + 0.5;
    fCtx.moveTo(padX, floorY);
    fCtx.lineTo(padX + plotW, floorY);
    fCtx.stroke();

    // Subtle right-edge dB micro-labels
    fCtx.font = '600 8.5px ui-sans-serif, system-ui, sans-serif';
    fCtx.fillStyle = 'rgba(164, 206, 232, 0.56)';
    for (const lv of dbLevels) {
      const y = padTop + lv.frac * plotH + 3;
      fCtx.fillText(lv.label, padX + plotW + 3, y);
    }

    // Subtle vertical frequency reference hairlines
    const ticks = [
      { label: '60', freq: 60 },
      { label: '250', freq: 250 },
      { label: '1k', freq: 1000 },
      { label: '4k', freq: 4000 },
      { label: '12k', freq: 12000 },
    ];
    fCtx.strokeStyle = 'rgba(130, 182, 220, 0.08)';
    fCtx.beginPath();
    for (const tk of ticks) {
      const pos = clamp((Math.log(tk.freq) - LOG_MIN_FREQ) / (LOG_MAX_FREQ - LOG_MIN_FREQ), 0, 1);
      const tx = Math.round(padX + pos * plotW) + 0.5;
      fCtx.moveTo(tx, padTop);
      fCtx.lineTo(tx, h - padBottom);
    }
    fCtx.stroke();

    // Bar geometry adapting smoothly to 40 or 48 bands
    const slotW = plotW / n;
    const gap = n >= 44 ? 1.6 : 2.1;
    const barW = Math.max(2.4, slotW - gap);

    let peakIdx = -1;
    let peakVal = 0;

    for (let i = 0; i < n; i++) {
      const raw = clamp(spec[i], 0, 1);
      // Fast attack, musical decay
      smoothed[i] = raw > smoothed[i] ? raw : smoothed[i] * 0.78 + raw * 0.22;
      peakCaps[i] = Math.max(smoothed[i], peakCaps[i] * 0.945);

      const v = smoothed[i];
      if (v > peakVal) {
        peakVal = v;
        peakIdx = i;
      }

      const x = padX + i * slotW + (slotW - barW) * 0.5;
      const barH = Math.max(1.5, v * plotH);
      const y = h - padBottom - barH;

      // Spectral palette: warm studio amber sub/bass -> luminous emerald mids -> crisp cyan-azure highs
      const ratio = n > 1 ? i / (n - 1) : 0;
      let r: number;
      let g: number;
      let b: number;
      if (ratio < 0.36) {
        const u = ratio / 0.36;
        r = Math.round(244 - u * 168);
        g = Math.round(166 + u * 60);
        b = Math.round(62 + u * 102);
      } else {
        const u = (ratio - 0.36) / 0.64;
        r = Math.round(76 - u * 16);
        g = Math.round(226 - u * 14);
        b = Math.round(164 + u * 91);
      }

      // Soft ambient energy halo behind energetic bars
      if (v > 0.32) {
        fCtx.fillStyle = `rgba(${r}, ${g}, ${b}, ${((v - 0.32) * 0.22).toFixed(3)})`;
        fCtx.fillRect(x - 1, Math.max(padTop, y - 2), barW + 2, barH + 2);
      }

      // Luminous gradient bar fill
      const grad = fCtx.createLinearGradient(0, y, 0, h - padBottom);
      grad.addColorStop(0, `rgb(${Math.min(255, r + 26)}, ${Math.min(255, g + 22)}, ${Math.min(255, b + 20)})`);
      grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, 0.88)`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.20)`);
      fCtx.fillStyle = grad;
      fCtx.fillRect(x, y, barW, barH);

      // Crisp bright top edge on active bars
      if (v > 0.08) {
        fCtx.fillStyle = `rgba(255, 255, 255, ${(0.22 + v * 0.45).toFixed(2)})`;
        fCtx.fillRect(x, y, barW, 1.2);
      }

      // Glowing floating peak-hold dot
      const pk = peakCaps[i];
      if (pk > 0.045) {
        const dotX = x + barW * 0.5;
        const dotY = Math.max(padTop + 1, h - padBottom - pk * plotH - 2.6);
        const dotR = Math.max(1.25, Math.min(2.0, barW * 0.36));

        // Soft colored aura around peak dot
        fCtx.fillStyle = `rgba(${r}, ${g}, ${b}, ${(0.26 + pk * 0.44).toFixed(2)})`;
        fCtx.beginPath();
        fCtx.arc(dotX, dotY, dotR + 1.9, 0, Math.PI * 2);
        fCtx.fill();

        // Crisp luminous peak dot core
        fCtx.fillStyle = `rgba(246, 253, 255, ${(0.52 + pk * 0.48).toFixed(2)})`;
        fCtx.beginPath();
        fCtx.arc(dotX, dotY, dotR, 0, Math.PI * 2);
        fCtx.fill();
      }
    }

    // Matching subtle CRT scanlines & glass corner glare
    drawGlassOverlay(fCtx, w, h);

    // Top-left title & Top-right live peak-frequency legend
    fCtx.font = '700 10px ui-sans-serif, system-ui, sans-serif';
    fCtx.fillStyle = 'rgba(176, 214, 236, 0.72)';
    fCtx.fillText('FFT SPECTRUM', 9, 13);

    let peakLabel = 'PK ---';
    if (peakIdx >= 0 && peakVal > 0.08) {
      const fHz = Math.exp(LOG_MIN_FREQ + (LOG_MAX_FREQ - LOG_MIN_FREQ) * ((peakIdx + 0.5) / n));
      smoothedPeakFreqHz = smoothedPeakFreqHz > 1 ? smoothedPeakFreqHz * 0.65 + fHz * 0.35 : fHz;
      peakLabel = `PK ${formatPeakFreq(smoothedPeakFreqHz)}`;
    } else {
      smoothedPeakFreqHz = 0;
    }

    fCtx.textAlign = 'right';
    fCtx.fillStyle = peakVal > 0.08 ? 'rgba(148, 242, 255, 0.90)' : 'rgba(140, 174, 198, 0.44)';
    fCtx.fillText(peakLabel, w - 8, 13);
    fCtx.textAlign = 'left';

    // Bottom frequency axis legend
    fCtx.font = '600 9.5px ui-sans-serif, system-ui, sans-serif';
    fCtx.fillStyle = 'rgba(174, 210, 232, 0.62)';
    fCtx.textAlign = 'center';
    for (const tk of ticks) {
      const pos = clamp((Math.log(tk.freq) - LOG_MIN_FREQ) / (LOG_MAX_FREQ - LOG_MIN_FREQ), 0.04, 0.96);
      fCtx.fillText(tk.label, padX + pos * plotW, h - 4.5);
    }
    fCtx.textAlign = 'left';
  };

  return {
    scopeCanvas,
    specCanvas,
    render: (frame: TelemetryFrame) => {
      renderScope(frame.scope, Math.max(frame.levelL, frame.levelR));
      renderSpectrum(frame.spectrum);
    },
  };
}
