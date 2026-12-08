process.env.TMPDIR = '/tmp';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startStaticServer } from './serve.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const distDir = path.join(projectRoot, 'dist');
const notesDir = path.join(projectRoot, 'notes');
const demoDir = path.join(projectRoot, 'demo');

const EXPECTED_NB3_ASSETS = [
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
];

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chromium/Chrome binary found on this machine.');
}

async function launchBrowser(executablePath) {
  const gpuArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=swiftshader-webgl',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
  ];
  try {
    return await chromium.launch({ executablePath, headless: true, args: gpuArgs });
  } catch (err) {
    console.warn('ANGLE launch failed, falling back to basic headless args:', err.message);
    return await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
    });
  }
}

async function checkLayoutIntegrity(page, label) {
  return page.evaluate((lbl) => {
    const issues = [];
    const mods = Array.from(document.querySelectorAll('.ps-module'));
    for (const el of mods) {
      const id = el.getAttribute('data-module-id') || '?';
      if (el.scrollHeight > el.clientHeight + 2) {
        issues.push(`[${lbl}] Module ${id} vertical overflow: scrollHeight=${el.scrollHeight} > clientHeight=${el.clientHeight}`);
      }
      if (el.scrollWidth > el.clientWidth + 2) {
        issues.push(`[${lbl}] Module ${id} horizontal overflow: scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth}`);
      }

      const modRect = el.getBoundingClientRect();
      const jacks = Array.from(el.querySelectorAll('.ps-jack'));
      if (jacks.length > 0) {
        const rects = jacks.map((j) => ({
          id: j.getAttribute('data-jack-id') || '?',
          r: j.getBoundingClientRect(),
        }));
        const tops = rects.map((x) => Math.round(x.r.top));
        if (Math.max(...tops) - Math.min(...tops) > 6) {
          issues.push(`[${lbl}] Module ${id} jacks wrapped to multiple rows (tops=${tops.join(',')})`);
        }
        for (const item of rects) {
          if (item.r.left < modRect.left - 1 || item.r.right > modRect.right + 1) {
            issues.push(`[${lbl}] Module ${id} jack ${item.id} overflows module horizontally`);
          }
          if (item.r.bottom > modRect.bottom + 2) {
            issues.push(`[${lbl}] Module ${id} jack ${item.id} overflows module bottom`);
          }
        }
        rects.sort((a, b) => a.r.left - b.r.left);
        for (let i = 1; i < rects.length; i++) {
          if (rects[i].r.left < rects[i - 1].r.right - 2) {
            issues.push(
              `[${lbl}] Module ${id} jacks ${rects[i - 1].id} & ${rects[i].id} overlap (${Math.round(rects[i - 1].r.right)} > ${Math.round(rects[i].r.left)})`
            );
          }
        }
      }
    }

    const topbar = document.querySelector('.ps-topbar');
    if (topbar) {
      const tbRect = topbar.getBoundingClientRect();
      const controls = document.querySelector('.ps-toolbar-controls');
      if (controls) {
        const btns = Array.from(controls.children).filter((c) => getComputedStyle(c).display !== 'none');
        const tops = btns.map((b) => Math.round(b.getBoundingClientRect().top));
        if (tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 8) {
          issues.push(`[${lbl}] Topbar controls wrapped across multiple lines (tops=${tops.join(',')})`);
        }
        const ctrlRect = controls.getBoundingClientRect();
        if (ctrlRect.right > tbRect.right + 2) {
          issues.push(`[${lbl}] Topbar controls overflow right edge (${Math.round(ctrlRect.right)} > ${Math.round(tbRect.right)})`);
        }
      }
    }
    return { moduleCount: mods.length, issues };
  }, label);
}

async function verifyNb3ImagesDecoded(page, expectedAssets) {
  return page.evaluate(async (assets) => {
    const results = [];
    for (const file of assets) {
      const url = new URL(`./assets/nb3/${file}`, document.baseURI).href;
      const item = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () =>
          resolve({ file, ok: img.naturalWidth > 0 && img.naturalHeight > 0, w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => resolve({ file, ok: false, w: 0, h: 0 });
        img.src = url;
      });
      results.push(item);
    }
    const domImgs = Array.from(document.querySelectorAll('img')).map((el) => ({
      src: el.getAttribute('src'),
      complete: el.complete,
      naturalWidth: el.naturalWidth,
    }));
    return { results, domImgs };
  }, expectedAssets);
}

async function main() {
  fs.mkdirSync(notesDir, { recursive: true });
  fs.mkdirSync(demoDir, { recursive: true });
  const chromeBin = findChromeBinary();
  console.log('Using browser:', chromeBin);

  const srv = await startStaticServer(distDir, 0);
  const browser = await launchBrowser(chromeBin);

  const consoleErrors = [];
  const pageErrors = [];
  const requestUrls = [];
  const failedRequests = [];
  const badResponses = [];
  const nb3ResponseStatuses = new Map();
  const assertions = [];

  const assert = (cond, msg) => {
    if (!cond) {
      assertions.push(msg);
      console.error('ASSERTION FAILED:', msg);
    }
  };

  const trackResponse = (res) => {
    const u = res.url();
    const status = res.status();
    if (status >= 400) {
      badResponses.push(`${status} ${u}`);
    }
    const m = u.match(/\/assets\/nb3\/([^/?#]+\.webp)/);
    if (m) {
      nb3ResponseStatuses.set(m[1], status);
    }
  };

  try {
    // ------------------------------------------------------------------
    // 1. INTERACTIVE MODE QA (16 NB3 WebPs, Parallax, 10 modules, Mobile)
    // ------------------------------------------------------------------
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[interactive] ${msg.text()}`);
    });
    page.on('pageerror', (err) => pageErrors.push(`[interactive] ${err.message}`));
    page.on('request', (req) => requestUrls.push(req.url()));
    page.on('requestfailed', (req) => failedRequests.push(`${req.url()} (${req.failure()?.errorText})`));
    page.on('response', trackResponse);

    await page.goto(srv.url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(350);

    // 1a. Verify all 16 NB3 WebP assets exist in dist, return HTTP 200, and decode with naturalWidth > 0
    const nb3Audit = await verifyNb3ImagesDecoded(page, EXPECTED_NB3_ASSETS);
    const decodedCount = nb3Audit.results.filter((r) => r.ok).length;
    console.log(`NB3 assets decoded: ${decodedCount}/${EXPECTED_NB3_ASSETS.length}, HTTP 200 tracked: ${nb3ResponseStatuses.size}`);
    for (const r of nb3Audit.results) {
      assert(r.ok, `NB3 asset ${r.file} failed to decode (w=${r.w}, h=${r.h})`);
      assert(
        nb3ResponseStatuses.get(r.file) === 200,
        `NB3 asset ${r.file} expected HTTP 200, got ${nb3ResponseStatuses.get(r.file)}`
      );
    }
    for (const d of nb3Audit.domImgs) {
      assert(d.complete && d.naturalWidth > 0, `DOM <img> failed to load: ${d.src}`);
    }

    // 1b. Verify interactive 2.5D studio workbench depth parallax responds to pointermove
    await page.mouse.move(1620, 260, { steps: 6 });
    await page.waitForTimeout(240);
    const parallaxVars = await page.evaluate(() => {
      const stage = document.querySelector('.ps-stage');
      const cs = stage ? getComputedStyle(stage) : null;
      return {
        hasDeskBg: Boolean(document.querySelector('.ps-desk-bg')),
        hasLampSheen: Boolean(document.querySelector('.ps-lamp-sheen')),
        px: parseFloat(cs?.getPropertyValue('--px') || '0'),
        py: parseFloat(cs?.getPropertyValue('--py') || '0'),
      };
    });
    console.log('Interactive 2.5D workbench parallax:', parallaxVars);
    assert(parallaxVars.hasDeskBg, 'Missing .ps-desk-bg studio workbench backdrop');
    assert(parallaxVars.hasLampSheen, 'Missing .ps-lamp-sheen overhead studio lamp sheen');
    assert(Math.abs(parallaxVars.px) > 0.05 && Math.abs(parallaxVars.py) > 0.05, `Expected non-zero parallax --px/--py on pointermove, got ${JSON.stringify(parallaxVars)}`);

    // Center pointer cleanly before screenshots
    await page.mouse.move(960, 540, { steps: 4 });
    await page.waitForTimeout(200);

    const initState = await page.evaluate(() => window.__getPatchState?.());
    console.log('Initial interactive state:', initState);
    assert(initState?.audioRunning === false, 'AudioContext must start suspended before user gesture');
    assert(initState?.moduleCount === 10, `Expected 10 modules on init, got ${initState?.moduleCount}`);
    assert(initState?.cableCount === 13, `Expected 13 cables on init, got ${initState?.cableCount}`);
    assert(initState?.canUndo === false, 'Expected canUndo === false on initial load');

    const layout1080 = await checkLayoutIntegrity(page, 'desktop-1920x1080');
    for (const iss of layout1080.issues) assert(false, iss);

    await page.click('.ps-power-btn');
    await page.waitForTimeout(300);
    const afterPower = await page.evaluate(() => window.__getPatchState?.());
    console.log('After Start Audio gesture:', afterPower);
    assert(afterPower?.audioRunning === true, 'Start Audio click must activate live WebAudio engine');

    for (const voice of ['kick', 'snare', 'hat']) {
      const pad = page.locator(`[data-module-id="drm-1"] .ps-drm-pad[data-drum-voice="${voice}"]`);
      const visible = await pad.isVisible();
      assert(visible, `DRM-1 ${voice} trigger pad not visible`);
      if (visible) {
        await pad.click();
        await page.waitForTimeout(60);
      }
    }
    console.log('Clicked DRM-1 BD / SD / HH trigger pads cleanly');

    await page.waitForTimeout(220);
    await page.screenshot({ path: path.join(notesDir, 'qa-interactive-desktop.png') });
    console.log('Saved notes/qa-interactive-desktop.png (1920x1080)');

    const seqBeforeSpace = afterPower?.seqRunning;
    await page.keyboard.press('Space');
    await page.waitForTimeout(120);
    const afterSpace1 = await page.evaluate(() => window.__getPatchState?.());
    console.log('After Space #1:', afterSpace1);
    assert(afterSpace1?.audioRunning === true, 'Spacebar should not deactivate Start Audio button');
    assert(afterSpace1?.seqRunning !== seqBeforeSpace, `Spacebar must toggle seqRunning (${seqBeforeSpace} -> ${afterSpace1?.seqRunning})`);
    await page.keyboard.press('Space');
    await page.waitForTimeout(120);
    const afterSpace2 = await page.evaluate(() => window.__getPatchState?.());
    assert(afterSpace2?.seqRunning === seqBeforeSpace, 'Second Spacebar press must restore seqRunning');

    await page.keyboard.down('a');
    await page.waitForTimeout(120);
    const toastA = await page.locator('.ps-status-toast').textContent();
    await page.keyboard.down('f');
    await page.waitForTimeout(120);
    const toastF = await page.locator('.ps-status-toast').textContent();
    await page.keyboard.up('a');
    await page.waitForTimeout(80);
    await page.keyboard.up('f');
    await page.waitForTimeout(100);
    console.log('Keyboard audition toasts:', { toastA, toastF });
    assert(Boolean(toastA && toastA.includes('D2')), `Expected D2 note toast on key 'a', got "${toastA}"`);
    assert(Boolean(toastF && toastF.includes('G2')), `Expected G2 note toast on key 'f', got "${toastF}"`);

    const cutoffDial = page.locator('[data-module-id="vcf-1"] [data-param-id="cutoff"] .ps-knob-dial');
    const beforeVal = Number(await cutoffDial.getAttribute('aria-valuenow'));
    const box = await cutoffDial.boundingBox();
    assert(Boolean(box), 'VCF-1 cutoff knob boundingBox missing');
    if (box) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx, cy - 45, { steps: 6 });
      const midVal = Number(await cutoffDial.getAttribute('aria-valuenow'));
      await page.keyboard.down('Shift');
      await page.mouse.move(cx, cy - 90, { steps: 6 });
      await page.keyboard.up('Shift');
      await page.mouse.up();
      const afterVal = Number(await cutoffDial.getAttribute('aria-valuenow'));
      console.log(`Knob drag VCF cutoff: ${beforeVal} -> ${midVal} (normal 45px) -> ${afterVal} (+Shift 45px)`);
      assert(midVal > beforeVal + 100, `Normal knob drag should increase cutoff significantly (${beforeVal} -> ${midVal})`);
      assert(afterVal > midVal, `Shift fine drag should still change cutoff (${midVal} -> ${afterVal})`);
      assert((afterVal - midVal) < (midVal - beforeVal) * 0.6, `Shift fine drag should move noticeably slower than normal drag`);
    }

    const stateAfterKnob = await page.evaluate(() => window.__getPatchState?.());
    assert(stateAfterKnob?.canUndo === true, 'canUndo should be true after knob drag');

    await page.click('.ps-undo-btn');
    await page.waitForTimeout(100);
    const valAfterUndo = Number(
      await page.locator('[data-module-id="vcf-1"] [data-param-id="cutoff"] .ps-knob-dial').getAttribute('aria-valuenow')
    );
    console.log(`After Undo button click, VCF cutoff: ${valAfterUndo} (original: ${beforeVal})`);
    assert(Math.abs(valAfterUndo - beforeVal) < 1, `Undo should restore cutoff (${beforeVal} vs ${valAfterUndo})`);

    await page.keyboard.press('Control+Shift+Z');
    await page.waitForTimeout(100);
    const valAfterRedo = Number(
      await page.locator('[data-module-id="vcf-1"] [data-param-id="cutoff"] .ps-knob-dial').getAttribute('aria-valuenow')
    );
    assert(valAfterRedo > beforeVal + 100, `Ctrl+Shift+Z redo should reapply knob edit (${valAfterRedo})`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    const valAfterCtrlZ = Number(
      await page.locator('[data-module-id="vcf-1"] [data-param-id="cutoff"] .ps-knob-dial').getAttribute('aria-valuenow')
    );
    assert(Math.abs(valAfterCtrlZ - beforeVal) < 1, `Ctrl+Z should undo knob edit (${valAfterCtrlZ})`);

    const dlyInJack = page.locator('[data-module-id="dly-1"] [data-jack-id="in"]');
    await dlyInJack.hover();
    await page.waitForTimeout(80);
    const cablesBeforeUnplug = (await page.evaluate(() => window.__getPatchState?.())).cableCount;
    await dlyInJack.click({ button: 'right' });
    await page.waitForTimeout(100);
    const cablesAfterUnplug = (await page.evaluate(() => window.__getPatchState?.())).cableCount;
    console.log(`Right-click jack unplug: ${cablesBeforeUnplug} -> ${cablesAfterUnplug} cables`);
    assert(cablesAfterUnplug === cablesBeforeUnplug - 1, `Right-click unplug should remove 1 cable (${cablesBeforeUnplug} -> ${cablesAfterUnplug})`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    const cablesAfterUndoUnplug = (await page.evaluate(() => window.__getPatchState?.())).cableCount;
    assert(cablesAfterUndoUnplug === cablesBeforeUnplug, `Ctrl+Z should restore unplugged cable (${cablesAfterUndoUnplug})`);

    const lfoHeader = page.locator('[data-module-id="lfo-1"] .ps-mod-header');
    const hBox = await lfoHeader.boundingBox();
    assert(Boolean(hBox), 'LFO-1 header boundingBox missing');
    if (hBox) {
      await page.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(hBox.x + hBox.width / 2 + 110, hBox.y + hBox.height / 2, { steps: 8 });
      await page.mouse.up();
    }
    await page.waitForTimeout(150);

    const expectedPresets = [
      'Pulse Meridian',
      'Glass Cathedral',
      'Acid Foundry',
      'Solaris Drift',
      'Subterranean Dub',
    ];
    const actualOptions = await page.locator('.ps-tool-select option').allTextContents();
    console.log('Available preset options:', actualOptions);
    for (const presetName of expectedPresets) {
      assert(actualOptions.includes(presetName), `Missing preset option "${presetName}"`);
      await page.selectOption('.ps-tool-select', presetName);
      await page.waitForTimeout(140);
      const st = await page.evaluate(() => window.__getPatchState?.());
      console.log(`Preset "${presetName}":`, st);
      assert(st?.presetName === presetName, `Expected presetName "${presetName}", got "${st?.presetName}"`);
      assert(st?.moduleCount === 10, `Preset "${presetName}" should have 10 modules, got ${st?.moduleCount}`);
      assert(st?.cableCount >= 13, `Preset "${presetName}" should have >=13 cables, got ${st?.cableCount}`);
      const pLayout = await checkLayoutIntegrity(page, `preset-${presetName}`);
      for (const iss of pLayout.issues) assert(false, iss);
    }

    await page.selectOption('.ps-tool-select', 'Pulse Meridian');
    await page.setViewportSize({ width: 1440, height: 840 });
    await page.waitForTimeout(200);
    const layout1440 = await checkLayoutIntegrity(page, 'desktop-1440x840');
    for (const iss of layout1440.issues) assert(false, iss);
    await page.screenshot({ path: path.join(notesDir, 'qa-interactive-1440.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    const mobileMetrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      scrollHeight: document.documentElement.scrollHeight,
    }));
    console.log('Mobile 390x844 metrics:', mobileMetrics);
    assert(
      mobileMetrics.scrollWidth <= mobileMetrics.innerWidth + 1,
      `Mobile horizontal overflow detected: scrollWidth=${mobileMetrics.scrollWidth} > innerWidth=${mobileMetrics.innerWidth}`
    );
    await page.screenshot({ path: path.join(notesDir, 'qa-interactive-mobile.png') });
    await context.close();

    // ------------------------------------------------------------------
    // 2. CAPTURE MODE QA + 1920x1080 60s PREVIEW STILLS + NB3 HERO STILL
    // ------------------------------------------------------------------
    const capCtx = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const capPage = await capCtx.newPage();

    capPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`[capture] ${msg.text()}`);
    });
    capPage.on('pageerror', (err) => pageErrors.push(`[capture] ${err.message}`));
    capPage.on('request', (req) => requestUrls.push(req.url()));
    capPage.on('requestfailed', (req) => failedRequests.push(`${req.url()} (${req.failure()?.errorText})`));
    capPage.on('response', trackResponse);

    await capPage.goto(`${srv.url}/?capture=1`, { waitUntil: 'networkidle' });
    const t0 = Date.now();
    const prep = await capPage.evaluate(() => window.__prepareCapture());
    const apiDur = await capPage.evaluate(() => window.__getDuration?.());
    console.log(`OfflineAudioContext rendered in ${Date.now() - t0} ms:`, prep, `getDuration=${apiDur}`);
    assert(prep.duration === 60, `Expected capture duration 60, got ${prep.duration}`);
    assert(apiDur === 60, `Expected window.__getDuration() === 60, got ${apiDur}`);
    assert(prep.fps === 60, `Expected capture fps 60, got ${prep.fps}`);
    assert(prep.sampleRate === 48000, `Expected sampleRate 48000, got ${prep.sampleRate}`);

    // Verify capture mode strictly locks parallax at 0
    await capPage.mouse.move(1620, 260, { steps: 3 });
    const capParallax = await capPage.evaluate(() => {
      const stage = document.querySelector('.ps-stage');
      const cs = stage ? getComputedStyle(stage) : null;
      return {
        px: parseFloat(cs?.getPropertyValue('--px') || '0'),
        py: parseFloat(cs?.getPropertyValue('--py') || '0'),
      };
    });
    assert(capParallax.px === 0 && capParallax.py === 0, `Capture mode must freeze parallax at 0, got ${JSON.stringify(capParallax)}`);

    const wavB64 = await capPage.evaluate(() => window.__exportDemoWavBase64());
    const wavBuf = Buffer.from(wavB64, 'base64');
    console.log(`Exported offline WAV size: ${(wavBuf.length / (1024 * 1024)).toFixed(2)} MB`);
    assert(wavBuf.subarray(0, 4).toString('ascii') === 'RIFF', 'Exported WAV missing RIFF header');
    assert(wavBuf.length > 16_000_000, `Exported 60s WAV unexpectedly small: ${wavBuf.length} bytes`);

    const keyBeats = [
      { t: 0.10, name: 'preview-01-empty.png' },
      { t: 3.60, name: 'preview-02-drop.png' },
      { t: 9.20, name: 'preview-03-patch.png' },
      { t: 12.40, name: 'preview-04-bass.png' },
      { t: 18.04, name: 'preview-05-beat-drop.png' },
      { t: 26.50, name: 'preview-06-lfo.png' },
      { t: 33.00, name: 'preview-07-tech-melody.png' },
      { t: 44.00, name: 'preview-08-dub-breakdown.png' },
      { t: 49.00, name: 'preview-09-peak-fm.png' },
      { t: 58.00, name: 'preview-10-wide-hold.png' },
    ];

    const beatMeta = {};
    let curFrame = 0;
    for (const beat of keyBeats) {
      const targetFrame = Math.round(beat.t * 60);
      await capPage.evaluate(({ fromF, toF, finalT }) => {
        for (let f = fromF; f <= toF; f++) {
          window.__setTime(f / 60);
        }
        window.__setTime(finalT);
      }, { fromF: curFrame, toF: targetFrame, finalT: beat.t });
      await capPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));

      if (beat.t >= 12.0) {
        const info = await capPage.evaluate(() => {
          const paths = Array.from(document.querySelectorAll('[data-module-id="vcf-1"] svg path'));
          const phaseTag = document.querySelector('.ps-capture-tag')?.textContent?.trim() ?? '';
          const bdPad = document.querySelector('[data-module-id="drm-1"] .ps-drm-pad[data-drum-voice="kick"]');
          const activePat =
            document.querySelector('[data-module-id="drm-1"] .ps-seg-btn.is-active')?.textContent?.trim() ?? '';
          const seqNotes = Array.from(document.querySelectorAll('[data-module-id="seq-1"] .ps-step-note')).map(
            (n) => n.textContent?.trim() ?? ''
          );
          const padVal = (el) => (el ? parseFloat(el.style.getPropertyValue('--hit') || '0') : 0);
          return {
            pathCount: paths.length,
            dList: paths.map((p) => p.getAttribute('d') || ''),
            phaseTag,
            modCount: document.querySelectorAll('.ps-module').length,
            bdHit: padVal(bdPad),
            activePat,
            seqStep4: seqNotes[3] ?? '',
            seqStep7: seqNotes[6] ?? '',
          };
        });
        beatMeta[beat.t.toFixed(2)] = info;
      }

      if (beat.t >= 55.6) {
        const capLayout = await checkLayoutIntegrity(capPage, `capture-${beat.t.toFixed(2)}s`);
        for (const iss of capLayout.issues) assert(false, iss);
      }

      const outPath = path.join(notesDir, beat.name);
      await capPage.screenshot({ path: outPath });
      if (beat.t === 58.00) {
        fs.copyFileSync(outPath, path.join(demoDir, 'patch-synth-nb3-hero.png'));
        console.log('Saved demo/patch-synth-nb3-hero.png (1920x1080)');
      }
      curFrame = targetFrame + 1;
      console.log(`Saved ${beat.name} @ t=${beat.t.toFixed(2)}s (1920x1080)`);
    }

    console.log('60s Capture 5-Act telemetry checks:', {
      '12.40': { phase: beatMeta['12.40']?.phaseTag, pat: beatMeta['12.40']?.activePat, s4: beatMeta['12.40']?.seqStep4, s7: beatMeta['12.40']?.seqStep7 },
      '18.04': { phase: beatMeta['18.04']?.phaseTag, pat: beatMeta['18.04']?.activePat, bdHit: beatMeta['18.04']?.bdHit },
      '33.00': { phase: beatMeta['33.00']?.phaseTag, pat: beatMeta['33.00']?.activePat, s4: beatMeta['33.00']?.seqStep4, s7: beatMeta['33.00']?.seqStep7 },
      '44.00': { phase: beatMeta['44.00']?.phaseTag, pat: beatMeta['44.00']?.activePat, s4: beatMeta['44.00']?.seqStep4, s7: beatMeta['44.00']?.seqStep7 },
      '49.00': { phase: beatMeta['49.00']?.phaseTag, pat: beatMeta['49.00']?.activePat, s4: beatMeta['49.00']?.seqStep4, s7: beatMeta['49.00']?.seqStep7 },
      '58.00': { phase: beatMeta['58.00']?.phaseTag, pat: beatMeta['58.00']?.activePat, mods: beatMeta['58.00']?.modCount },
    });

    const c1240 = beatMeta['12.40']?.dList?.join('|') ?? '';
    const c2650 = beatMeta['26.50']?.dList?.join('|') ?? '';
    const c4400 = beatMeta['44.00']?.dList?.join('|') ?? '';
    const c4900 = beatMeta['49.00']?.dList?.join('|') ?? '';
    assert((beatMeta['12.40']?.pathCount ?? 0) >= 1, 'VCF-1 live filter curve SVG path missing');
    assert(c1240 !== c2650 && c2650 !== c4400 && c4400 !== c4900, 'VCF-1 live filter curve SVG did not animate across 5 acts');
    assert(beatMeta['18.04']?.activePat === '4/4', `Expected DRM-1 pattern 4/4 at 18.04s, got "${beatMeta['18.04']?.activePat}"`);
    assert((beatMeta['18.04']?.bdHit ?? 0) > 0.3, `Expected DRM-1 BD pad flare at 18.04s beat drop, got ${beatMeta['18.04']?.bdHit}`);
    assert(beatMeta['33.00']?.activePat === 'TECH', `Expected DRM-1 pattern TECH at 33.00s, got "${beatMeta['33.00']?.activePat}"`);
    assert(beatMeta['44.00']?.activePat === 'DUB', `Expected DRM-1 pattern DUB at 44.00s, got "${beatMeta['44.00']?.activePat}"`);
    assert(beatMeta['49.00']?.activePat === '4/4', `Expected DRM-1 pattern back to 4/4 at 49.00s, got "${beatMeta['49.00']?.activePat}"`);
    assert(beatMeta['12.40']?.seqStep4 === 'A2' && beatMeta['12.40']?.seqStep7 === 'A2', `Expected initial SEQ-8 steps 4 & 7 = A2, got ${beatMeta['12.40']?.seqStep4}/${beatMeta['12.40']?.seqStep7}`);
    assert(beatMeta['49.00']?.seqStep4 === 'C3' && beatMeta['49.00']?.seqStep7 === 'D3', `Expected lifted SEQ-8 steps 4=C3 & 7=D3 by 49.00s, got ${beatMeta['49.00']?.seqStep4}/${beatMeta['49.00']?.seqStep7}`);
    assert(beatMeta['58.00']?.phaseTag === 'FULL MODULAR PATCH', `Expected FULL MODULAR PATCH at 58.00s, got "${beatMeta['58.00']?.phaseTag}"`);
    assert(beatMeta['58.00']?.modCount === 10, `Expected 10 modules at 58.00s, got ${beatMeta['58.00']?.modCount}`);

    await capCtx.close();
  } finally {
    await browser.close();
    await srv.close();
  }

  const nonLocal = requestUrls.filter((u) => !u.startsWith(srv.url) && !u.startsWith('data:') && !u.startsWith('blob:'));
  console.log(`Total network requests: ${requestUrls.length} (external: ${nonLocal.length}, failed: ${failedRequests.length}, HTTP>=400: ${badResponses.length})`);
  console.log(`Console errors: ${consoleErrors.length}, Page errors: ${pageErrors.length}, Assertions failed: ${assertions.length}`);

  if (nonLocal.length > 0) console.error('EXTERNAL REQUESTS:', nonLocal);
  if (failedRequests.length > 0) console.error('FAILED REQUESTS:', failedRequests);
  if (badResponses.length > 0) console.error('HTTP ERROR RESPONSES:', badResponses);
  if (consoleErrors.length > 0) console.error('CONSOLE ERRORS:', consoleErrors);
  if (pageErrors.length > 0) console.error('PAGE ERRORS:', pageErrors);
  if (assertions.length > 0) console.error('FAILED ASSERTIONS:', assertions);

  if (nonLocal.length || failedRequests.length || badResponses.length || consoleErrors.length || pageErrors.length || assertions.length) {
    process.exitCode = 1;
  } else {
    console.log('ALL NANO BANANA 3 + 60s 5-ACT QA CHECKS PASSED CLEANLY!');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
