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
 * Photorealistic machined aluminum rotary knob with knurled skirt, brushed
 * radial metallic cap shading, soft cast faceplate shadow, crisp scale
 * graduations, luminous glowing indicator arc (bipolar-aware), pointer capture
 * vertical drag, Shift 5x fine-adjust, wheel support, double-click reset,
 * keyboard arrows, and high-contrast floating value tooltip.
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
  const arcR = 42.2;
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

  // Build crisp radial scale graduations (11 primary + 10 subtle sub-ticks)
  let ticksSvg = '';
  for (let i = 0; i <= 20; i++) {
    const a = ((MIN_ANGLE + (i / 20) * (MAX_ANGLE - MIN_ANGLE) - 90) * Math.PI) / 180;
    const isMajor = i === 0 || i === 10 || i === 20;
    const isMid = i % 2 === 0 && !isMajor;
    if (!isMajor && !isMid && sizePx < 56) continue;
    const r0 = isMajor ? 45.2 : isMid ? 46.6 : 47.4;
    const r1 = 49.6;
    const x0 = cx + r0 * Math.cos(a);
    const y0 = cy + r0 * Math.sin(a);
    const x1 = cx + r1 * Math.cos(a);
    const y1 = cy + r1 * Math.sin(a);
    const cls = isMajor ? 'major' : isMid ? 'mid' : 'minor';
    ticksSvg += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="ps-knob-tick ${cls}" />`;
  }

  // Machined knurling flutes around the aluminum skirt (rotates with knob!)
  let knurlSvg = '';
  const knurlCount = 32;
  for (let i = 0; i < knurlCount; i++) {
    const a = (i / knurlCount) * Math.PI * 2;
    const x0 = cx + 28.4 * Math.cos(a);
    const y0 = cy + 28.4 * Math.sin(a);
    const x1 = cx + 33.0 * Math.cos(a);
    const y1 = cy + 33.0 * Math.sin(a);
    const stroke = i % 2 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.58)';
    knurlSvg += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" stroke="${stroke}" stroke-width="1.35" stroke-linecap="butt" />`;
  }

  const trackBg = isLightPanel ? 'rgba(18,22,28,0.22)' : 'rgba(6,8,12,0.72)';
  const trackStroke = isLightPanel ? 'rgba(24,28,36,0.20)' : 'rgba(255,255,255,0.13)';
  const skirtOuter = isLightPanel ? '#181d25' : '#4a5361';
  const capTop = isLightPanel ? '#39404b' : '#313742';
  const capMid = isLightPanel ? '#232831' : '#1d2129';
  const capBot = isLightPanel ? '#14171d' : '#101318';

  const idShadow = `ks-${uid}`;
  const idSkirt = `kk-${uid}`;
  const idCap = `kc-${uid}`;
  const idRim = `kr-${uid}`;
  const idSheen = `kh-${uid}`;

  const zeroDotX = (cx + arcR * Math.cos(zeroRad)).toFixed(2);
  const zeroDotY = (cy + arcR * Math.sin(zeroRad)).toFixed(2);

  dial.innerHTML = `
    <svg viewBox="0 0 100 100" class="ps-knob-svg" aria-hidden="true">
      <defs>
        <radialGradient id="${idShadow}" cx="50%" cy="50%" r="50%">
          <stop offset="56%" stop-color="rgba(0,0,0,0.72)" />
          <stop offset="82%" stop-color="rgba(0,0,0,0.34)" />
          <stop offset="100%" stop-color="rgba(0,0,0,0)" />
        </radialGradient>
        <linearGradient id="${idSkirt}" x1="18%" y1="10%" x2="82%" y2="92%">
          <stop offset="0%" stop-color="#5d6675" />
          <stop offset="36%" stop-color="#282d36" />
          <stop offset="72%" stop-color="#14171d" />
          <stop offset="100%" stop-color="#383f4b" />
        </linearGradient>
        <radialGradient id="${idCap}" cx="34%" cy="26%" r="74%">
          <stop offset="0%" stop-color="${capTop}" />
          <stop offset="54%" stop-color="${capMid}" />
          <stop offset="100%" stop-color="${capBot}" />
        </radialGradient>
        <linearGradient id="${idRim}" x1="20%" y1="8%" x2="82%" y2="92%">
          <stop offset="0%" stop-color="rgba(255,255,255,0.48)" />
          <stop offset="38%" stop-color="rgba(255,255,255,0.12)" />
          <stop offset="72%" stop-color="rgba(0,0,0,0.45)" />
          <stop offset="100%" stop-color="rgba(255,255,255,0.14)" />
        </linearGradient>
        <linearGradient id="${idSheen}" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stop-color="rgba(255,248,236,0.14)" />
          <stop offset="46%" stop-color="rgba(255,255,255,0.02)" />
          <stop offset="52%" stop-color="rgba(0,0,0,0.06)" />
          <stop offset="100%" stop-color="rgba(0,0,0,0.22)" />
        </linearGradient>
      </defs>

      <!-- Precision radial scale ticks -->
      <g class="ps-knob-ticks">${ticksSvg}</g>

      <!-- Recessed luminous arc channel -->
      <path d="${arcPath(startRad, endRad)}" fill="none" stroke="${trackBg}" stroke-width="5.6" stroke-linecap="round" />
      <path d="${arcPath(startRad, endRad)}" fill="none" stroke="${trackStroke}" stroke-width="3.6" stroke-linecap="round" />

      <!-- Active indicator arc: outer bloom + crisp core + hot center -->
      <path class="ps-knob-val-bloom" d="" fill="none" stroke="${accent}" stroke-width="7.6" stroke-linecap="round" opacity="0.28" />
      <path class="ps-knob-val-arc" d="" fill="none" stroke="${accent}" stroke-width="3.8" stroke-linecap="round" />
      <path class="ps-knob-val-core" d="" fill="none" stroke="#ffffff" stroke-width="1.15" stroke-linecap="round" opacity="0.48" />
      ${isBipolar ? `<circle class="ps-knob-zero-dot" cx="${zeroDotX}" cy="${zeroDotY}" r="2.2" fill="${accent}" opacity="0.9" />` : ''}

      <!-- Soft directional studio cast shadow onto panel -->
      <ellipse cx="50.8" cy="54.8" rx="35.2" ry="34.2" fill="url(#${idShadow})" />

      <!-- Machined aluminum skirt base -->
      <circle cx="50" cy="50" r="33.8" fill="url(#${idSkirt})" stroke="${skirtOuter}" stroke-width="1.4" />

      <!-- Rotating knurled collar + cap pointer assembly -->
      <g class="ps-knob-rotor" transform="rotate(0 50 50)">
        <g class="ps-knob-knurl">${knurlSvg}</g>
        <circle cx="50" cy="50" r="27.6" fill="url(#${idCap})" stroke="rgba(0,0,0,0.75)" stroke-width="1.2" />
        <!-- Fine concentric lathe-turned metallic rings -->
        <circle cx="50" cy="50" r="22.8" fill="none" stroke="rgba(255,255,255,0.055)" stroke-width="0.65" />
        <circle cx="50" cy="50" r="17.2" fill="none" stroke="rgba(255,255,255,0.04)" stroke-width="0.6" />
        <circle cx="50" cy="50" r="11.4" fill="none" stroke="rgba(0,0,0,0.26)" stroke-width="0.7" />
        <!-- Luminous engraved indicator groove -->
        <line x1="50" y1="22.6" x2="50" y2="36.8" stroke="rgba(0,0,0,0.72)" stroke-width="5.2" stroke-linecap="round" />
        <line x1="50" y1="23.0" x2="50" y2="36.2" stroke="${accent}" stroke-width="3.6" stroke-linecap="round" />
        <line x1="50" y1="23.4" x2="50" y2="32.2" stroke="#ffffff" stroke-width="1.35" stroke-linecap="round" opacity="0.88" />
        <circle cx="50" cy="24.2" r="2.4" fill="${accent}" opacity="0.34" />
      </g>

      <!-- Stationary overhead studio lamp specular bevel & top sheen -->
      <circle cx="50" cy="50" r="26.9" fill="url(#${idSheen})" pointer-events="none" />
      <circle cx="50" cy="50" r="27.2" fill="none" stroke="url(#${idRim})" stroke-width="1.25" pointer-events="none" />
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
