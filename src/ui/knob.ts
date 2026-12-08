import { normToParam, paramToNorm } from '../core/moduleCatalog';
import { clamp } from '../core/prng';
import { ParamSpec } from '../core/types';

export interface KnobHandle {
  el: HTMLElement;
  setValue: (val: number, showTooltip?: boolean) => void;
  setHighlighted: (active: boolean) => void;
}

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;
let nextKnobUid = 0;

/**
 * Photorealistic CNC-machined rotary knob compositing Nano Banana 3 transparent
 * knurled aluminum sprites (`knob-dark.webp` on light titanium panels,
 * `knob-silver.webp` on dark anodized panels) beneath a stationary overhead
 * studio lamp specular highlight, crisp rotating indicator notch, glowing LED
 * value arc (bipolar-aware), pointer capture vertical drag, Shift 5x fine-adjust,
 * wheel support, double-click reset, keyboard arrows, and high-contrast tooltip.
 */
export function createKnob(
  spec: ParamSpec,
  initialValue: number,
  accent: string,
  isLightPanel: boolean,
  sizePx: number,
  onChange: (value: number) => void,
  onInteractStart?: () => void
): KnobHandle {
  const uid = ++nextKnobUid;
  const wrap = document.createElement('div');
  wrap.className = 'ps-knob-wrap';
  wrap.dataset.paramId = spec.id;

  const dial = document.createElement('div');
  dial.className = 'ps-knob-dial';
  dial.style.width = `${sizePx}px`;
  dial.style.height = `${sizePx}px`;
  dial.setAttribute('role', 'slider');
  dial.setAttribute('aria-label', spec.label);
  dial.setAttribute('aria-valuemin', String(spec.min));
  dial.setAttribute('aria-valuemax', String(spec.max));
  dial.tabIndex = 0;

  const cx = 50;
  const cy = 50;
  const arcR = 43.0;
  const startRad = ((MIN_ANGLE - 90) * Math.PI) / 180;
  const endRad = ((MAX_ANGLE - 90) * Math.PI) / 180;
  const isBipolar = spec.min < 0 && spec.max > 0;
  const zeroNorm = isBipolar ? paramToNorm(spec, 0) : 0;
  const zeroDeg = MIN_ANGLE + zeroNorm * (MAX_ANGLE - MIN_ANGLE);
  const zeroRad = ((zeroDeg - 90) * Math.PI) / 180;

  const arcPath = (rad0: number, rad1: number): string => {
    const x0 = cx + arcR * Math.cos(rad0);
    const y0 = cy + arcR * Math.sin(rad0);
    const x1 = cx + arcR * Math.cos(rad1);
    const y1 = cy + arcR * Math.sin(rad1);
    const delta = rad1 - rad0;
    const large = Math.abs(delta) > Math.PI ? 1 : 0;
    const sweep = delta >= 0 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${arcR} ${arcR} 0 ${large} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };

  // Build crisp radial scale graduations
  let ticksSvg = '';
  for (let i = 0; i <= 20; i++) {
    const a = ((MIN_ANGLE + (i / 20) * (MAX_ANGLE - MIN_ANGLE) - 90) * Math.PI) / 180;
    const isMajor = i === 0 || i === 10 || i === 20;
    const isMid = i % 2 === 0 && !isMajor;
    if (!isMajor && !isMid && sizePx < 56) continue;
    const r0 = isMajor ? 45.8 : isMid ? 47.0 : 47.7;
    const r1 = 49.8;
    const x0 = cx + r0 * Math.cos(a);
    const y0 = cy + r0 * Math.sin(a);
    const x1 = cx + r1 * Math.cos(a);
    const y1 = cy + r1 * Math.sin(a);
    const cls = isMajor ? 'major' : isMid ? 'mid' : 'minor';
    ticksSvg += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="ps-knob-tick ${cls}" />`;
  }

  // Select highest-contrast Nano Banana 3 CNC aluminum sprite for this panel finish:
  // dark 32-flute knurled aluminum on bright titanium silver; spun silver cap w/ dark ribbed grip on dark panels
  const spriteFile = isLightPanel ? 'knob-dark.webp' : 'knob-silver.webp';
  const spriteHref = `./assets/nb3/${spriteFile}`;
  // Exact sprite outerRadiusRatio = 0.922 -> visual body radius 34.8 => draw size 75.5 centered at (50, 50)
  const imgSize = 75.5;
  const imgOffset = 50 - imgSize * 0.5;

  const trackBg = isLightPanel ? 'rgba(18,22,28,0.24)' : 'rgba(5,7,11,0.78)';
  const trackStroke = isLightPanel ? 'rgba(22,26,34,0.24)' : 'rgba(255,255,255,0.14)';

  const idShadow = `ks-${uid}`;
  const idSheen = `kh-${uid}`;
  const idRim = `kr-${uid}`;

  const zeroDotX = (cx + arcR * Math.cos(zeroRad)).toFixed(2);
  const zeroDotY = (cy + arcR * Math.sin(zeroRad)).toFixed(2);

  // Pointer indicator styling calibrated for dark vs spun-silver knob cap contrast
  const pointerSvg = isLightPanel
    ? `
      <line x1="50" y1="24.2" x2="50" y2="37.0" stroke="rgba(0,0,0,0.88)" stroke-width="5.2" stroke-linecap="round" />
      <line x1="50" y1="24.6" x2="50" y2="36.4" stroke="${accent}" stroke-width="3.4" stroke-linecap="round" />
      <line x1="50" y1="25.0" x2="50" y2="32.4" stroke="#ffffff" stroke-width="1.35" stroke-linecap="round" opacity="0.92" />
    `
    : `
      <line x1="50" y1="24.4" x2="50" y2="37.2" stroke="#0d1118" stroke-width="5.6" stroke-linecap="round" />
      <line x1="50" y1="24.9" x2="50" y2="36.6" stroke="${accent}" stroke-width="3.0" stroke-linecap="round" />
      <line x1="50" y1="25.2" x2="50" y2="30.2" stroke="#ffffff" stroke-width="1.15" stroke-linecap="round" opacity="0.82" />
    `;

  dial.innerHTML = `
    <svg viewBox="0 0 100 100" class="ps-knob-svg" aria-hidden="true">
      <defs>
        <radialGradient id="${idShadow}" cx="50%" cy="50%" r="50%">
          <stop offset="54%" stop-color="rgba(0,0,0,0.78)" />
          <stop offset="80%" stop-color="rgba(0,0,0,0.38)" />
          <stop offset="100%" stop-color="rgba(0,0,0,0)" />
        </radialGradient>
        <linearGradient id="${idSheen}" x1="22%" y1="4%" x2="78%" y2="96%">
          <stop offset="0%" stop-color="rgba(255,244,224,0.16)" />
          <stop offset="38%" stop-color="rgba(255,255,255,0.02)" />
          <stop offset="62%" stop-color="rgba(0,0,0,0.04)" />
          <stop offset="100%" stop-color="rgba(0,0,0,0.26)" />
        </linearGradient>
        <linearGradient id="${idRim}" x1="24%" y1="4%" x2="76%" y2="96%">
          <stop offset="0%" stop-color="rgba(255,248,234,0.36)" />
          <stop offset="40%" stop-color="rgba(255,255,255,0.04)" />
          <stop offset="75%" stop-color="rgba(0,0,0,0.38)" />
          <stop offset="100%" stop-color="rgba(255,255,255,0.08)" />
        </linearGradient>
      </defs>

      <!-- Precision radial scale graduations -->
      <g class="ps-knob-ticks">${ticksSvg}</g>

      <!-- Recessed luminous LED indicator arc track -->
      <path d="${arcPath(startRad, endRad)}" fill="none" stroke="${trackBg}" stroke-width="5.2" stroke-linecap="round" />
      <path d="${arcPath(startRad, endRad)}" fill="none" stroke="${trackStroke}" stroke-width="3.2" stroke-linecap="round" />

      <!-- Active indicator arc: outer bloom + saturated core + hot highlight -->
      <path class="ps-knob-val-bloom" d="" fill="none" stroke="${accent}" stroke-width="7.4" stroke-linecap="round" opacity="0.30" />
      <path class="ps-knob-val-arc" d="" fill="none" stroke="${accent}" stroke-width="3.5" stroke-linecap="round" />
      <path class="ps-knob-val-core" d="" fill="none" stroke="#ffffff" stroke-width="1.1" stroke-linecap="round" opacity="0.52" />
      ${isBipolar ? `<circle class="ps-knob-zero-dot" cx="${zeroDotX}" cy="${zeroDotY}" r="2.2" fill="${accent}" opacity="0.92" />` : ''}

      <!-- Soft directional overhead bench-lamp cast shadow grounding knob onto panel -->
      <ellipse cx="50.6" cy="54.8" rx="36.2" ry="35.0" fill="url(#${idShadow})" />

      <!-- Rotating photorealistic CNC knurled aluminum knob sprite + engraved indicator notch -->
      <g class="ps-knob-rotor" transform="rotate(0 50 50)">
        <image
          class="ps-knob-sprite"
          href="${spriteHref}"
          x="${imgOffset.toFixed(2)}"
          y="${imgOffset.toFixed(2)}"
          width="${imgSize.toFixed(2)}"
          height="${imgSize.toFixed(2)}"
          preserveAspectRatio="xMidYMid meet"
        />
        ${pointerSvg}
      </g>

      <!-- Stationary overhead studio bench-lamp specular reflection (remains fixed while knurling rotates) -->
      <circle cx="50" cy="50" r="34.2" fill="url(#${idSheen})" pointer-events="none" />
      <circle cx="50" cy="50" r="26.4" fill="none" stroke="url(#${idRim})" stroke-width="1.1" pointer-events="none" />
    </svg>
  `;

  const valBloom = dial.querySelector('.ps-knob-val-bloom') as SVGPathElement;
  const valArc = dial.querySelector('.ps-knob-val-arc') as SVGPathElement;
  const valCore = dial.querySelector('.ps-knob-val-core') as SVGPathElement;
  const rotor = dial.querySelector('.ps-knob-rotor') as SVGGElement;

  const tooltip = document.createElement('div');
  tooltip.className = 'ps-knob-tooltip';

  const label = document.createElement('div');
  label.className = 'ps-knob-label';
  label.textContent = spec.label;

  wrap.append(tooltip, dial, label);

  let currentVal = initialValue;

  const formatVal = (v: number): string =>
    spec.format ? spec.format(v) : v.toFixed(2);

  const setArcD = (d: string): void => {
    valBloom.setAttribute('d', d);
    valArc.setAttribute('d', d);
    valCore.setAttribute('d', d);
  };

  const renderVisual = (val: number, forceTip = false): void => {
    currentVal = clamp(val, spec.min, spec.max);
    const norm = paramToNorm(spec, currentVal);
    const deg = MIN_ANGLE + norm * (MAX_ANGLE - MIN_ANGLE);
    rotor.setAttribute('transform', `rotate(${deg.toFixed(1)} 50 50)`);

    const valRad = ((deg - 90) * Math.PI) / 180;
    if (isBipolar) {
      if (Math.abs(norm - zeroNorm) <= 0.004) {
        setArcD('');
      } else {
        setArcD(arcPath(zeroRad, valRad));
      }
    } else if (norm <= 0.004) {
      setArcD('');
    } else {
      setArcD(arcPath(startRad, valRad));
    }

    const txt = formatVal(currentVal);
    tooltip.textContent = txt;
    dial.setAttribute('aria-valuenow', String(currentVal));
    dial.setAttribute('aria-valuetext', txt);
    wrap.classList.toggle('tip-forced', forceTip);
  };

  renderVisual(initialValue);

  let dragging = false;
  let lastY = 0;
  let lastX = 0;
  let normAcc = paramToNorm(spec, initialValue);

  dial.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    onInteractStart?.();
    dragging = true;
    lastY = e.clientY;
    lastX = e.clientX;
    normAcc = paramToNorm(spec, currentVal);
    wrap.classList.add('is-dragging');
    dial.setPointerCapture(e.pointerId);
  });

  dial.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dy = lastY - e.clientY;
    const dx = e.clientX - lastX;
    lastY = e.clientY;
    lastX = e.clientX;
    const sensitivity = e.shiftKey ? 0.0011 : 0.0052;
    normAcc = clamp(normAcc + (dy + dx * 0.35) * sensitivity, 0, 1);
    const nextVal = normToParam(spec, normAcc);
    if (Math.abs(nextVal - currentVal) > 1e-6) {
      renderVisual(nextVal);
      onChange(nextVal);
    }
  });

  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    wrap.classList.remove('is-dragging');
    try {
      dial.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  dial.addEventListener('pointerup', endDrag);
  dial.addEventListener('pointercancel', endDrag);

  dial.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    onInteractStart?.();
    renderVisual(spec.defaultValue);
    onChange(spec.defaultValue);
  });

  dial.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      onInteractStart?.();
      const step = e.shiftKey ? 0.008 : 0.035;
      const dir = e.deltaY < 0 ? 1 : -1;
      const nextNorm = clamp(paramToNorm(spec, currentVal) + dir * step, 0, 1);
      const nextVal = normToParam(spec, nextNorm);
      renderVisual(nextVal);
      onChange(nextVal);
    },
    { passive: false }
  );

  dial.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.01 : 0.05;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onInteractStart?.();
      const v = normToParam(spec, clamp(paramToNorm(spec, currentVal) + step, 0, 1));
      renderVisual(v);
      onChange(v);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onInteractStart?.();
      const v = normToParam(spec, clamp(paramToNorm(spec, currentVal) - step, 0, 1));
      renderVisual(v);
      onChange(v);
    }
  });

  return {
    el: wrap,
    setValue: (val: number, showTooltip = false) => renderVisual(val, showTooltip),
    setHighlighted: (active: boolean) => {
      wrap.classList.toggle('is-dragging', active);
      wrap.classList.toggle('tip-forced', active);
    },
  };
}
