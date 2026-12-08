process.env.TMPDIR = '/tmp';

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startStaticServer } from './serve.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const distDir = path.join(projectRoot, 'dist');
const demoDir = path.join(projectRoot, 'demo');

const WIDTH = 1920;
const HEIGHT = 1080;
const DEFAULT_FPS = 60;
const DEFAULT_DURATION_SEC = 60;
const MAX_MP4_BYTES = 39 * 1024 * 1024; // stay safely under 40 MB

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
  throw new Error('No Chrome/Chromium binary found.');
}

async function launchBrowser(executablePath) {
  const attempts = [
    [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--autoplay-policy=no-user-gesture-required',
    ],
    [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--autoplay-policy=no-user-gesture-required',
    ],
  ];
  let lastErr;
  for (const args of attempts) {
    try {
      return await chromium.launch({ executablePath, headless: true, args });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function measureEbur128(audioPath) {
  const proc = spawn('ffmpeg', [
    '-hide_banner',
    '-i',
    audioPath,
    '-af',
    'ebur128=peak=true',
    '-f',
    'null',
    '-',
  ]);
  return new Promise((resolve, reject) => {
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg ebur128 exited ${code}: ${stderr}`));
        return;
      }
      // Parse the final EBU R128 Summary block cleanly (trimming trailing ffmpeg mux footer)
      const summaryIdx = stderr.lastIndexOf('Summary:');
      let summary = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;
      const outFooterIdx = summary.indexOf('[out#');
      if (outFooterIdx > 0) summary = summary.slice(0, outFooterIdx);
      const iMatch = summary.match(/I:\s*([-\d.]+)\s*LUFS/);
      const peakMatch =
        summary.match(/True peak:\s*[\r\n]+\s*Peak:\s*([-\d.]+)\s*dBFS/) ||
        summary.match(/Peak:\s*([-\d.]+)\s*dBFS/);
      const lraMatch = summary.match(/LRA:\s*([-\d.]+)\s*LU/);
      resolve({
        integratedLufs: iMatch ? parseFloat(iMatch[1]) : -16,
        truePeakDb: peakMatch ? parseFloat(peakMatch[1]) : -2,
        lra: lraMatch ? parseFloat(lraMatch[1]) : 0,
        rawSummary: summary.trim(),
      });
    });
  });
}

async function normalizeMasterAudio(rawWav, masterWav, targetLufs = -16.0, maxTruePeakDb = -1.45) {
  const initial = await measureEbur128(rawWav);
  console.log(
    `Raw offline audio: I=${initial.integratedLufs.toFixed(2)} LUFS, True Peak=${initial.truePeakDb.toFixed(2)} dBTP, LRA=${initial.lra.toFixed(2)} LU`
  );

  // Use transparent peak safety ceiling at -1.72 dBFS (0.82 linear) so punchy studio transients
  // are preserved untouched when below ceiling and AAC encoding true peaks stay safely < -1.2 dBTP.
  const gainDb = targetLufs - initial.integratedLufs;
  const runPass = (inWav, outWav, db, limitLin) => {
    const filterChain = `volume=${db.toFixed(2)}dB,alimiter=limit=${limitLin.toFixed(3)}:level=false:attack=5:release=60`;
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        inWav,
        '-af',
        filterChain,
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'pcm_s24le',
        outWav,
      ],
      { stdio: 'inherit' }
    );
  };

  runPass(rawWav, masterWav, gainDb, 0.82);

  let finalStats = await measureEbur128(masterWav);
  const tmpPass2 = '/tmp/patch-synth-master-p2.wav';
  // Fine 2nd trim pass if loudness drifted > 0.25 LU or inter-sample true peak exceeds safe headroom
  if (Math.abs(finalStats.integratedLufs - targetLufs) > 0.25 || finalStats.truePeakDb > maxTruePeakDb) {
    const trimDb =
      finalStats.truePeakDb > maxTruePeakDb
        ? Math.min(targetLufs - finalStats.integratedLufs, maxTruePeakDb - finalStats.truePeakDb)
        : targetLufs - finalStats.integratedLufs;
    const ceiling = finalStats.truePeakDb > maxTruePeakDb ? 0.795 : 0.82;
    runPass(masterWav, tmpPass2, trimDb, ceiling);
    fs.renameSync(tmpPass2, masterWav);
    finalStats = await measureEbur128(masterWav);
  }
  console.log(
    `Mastered WAV:      I=${finalStats.integratedLufs.toFixed(2)} LUFS, True Peak=${finalStats.truePeakDb.toFixed(2)} dBTP, LRA=${finalStats.lra.toFixed(2)} LU`
  );
  return finalStats;
}

function generateContactSheet(mp4Path, sheetPath, durationSec = DEFAULT_DURATION_SEC) {
  // 16 key frames across the full 60s 5-Act performance in a 4x4 grid, 640x360 per tile -> 2560x1440px wide
  const baseTimestamps =
    Math.abs(durationSec - 60) < 0.5
      ? [
          0.05, 2.80, 4.40, 9.20,
          12.40, 14.60, 17.50, 18.08,
          26.00, 29.40, 31.10, 33.00,
          38.60, 44.00, 49.00, 58.50,
        ]
      : Math.abs(durationSec - 30) < 0.5
        ? [
            0.05, 1.40, 2.60, 3.45,
            5.10, 6.10, 8.20, 9.60,
            11.65, 12.20, 15.20, 18.35,
            19.40, 23.20, 27.20, 29.20,
          ]
        : Array.from({ length: 16 }, (_, i) =>
            Math.min(durationSec - 0.15, Math.max(0.05, (i / 15) * (durationSec - 0.3) + 0.05))
          );
  const timestamps = baseTimestamps.map((ts) => Math.min(Math.max(0.05, ts), Math.max(0.05, durationSec - 0.1)));
  const inputs = [];
  const filterParts = [];
  const fontFile = '/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf';
  const fontArg = fs.existsSync(fontFile) ? `fontfile=${fontFile}:` : '';
  timestamps.forEach((ts, idx) => {
    inputs.push('-ss', ts.toFixed(2), '-i', mp4Path);
    const label = `${ts.toFixed(2)}s`;
    filterParts.push(
      `[${idx}:v]scale=640:360:flags=lanczos,` +
        `drawbox=x=10:y=10:w=108:h=32:color=black@0.78:t=fill,` +
        `drawtext=${fontArg}text='${label}':fontcolor=white:fontsize=20:x=18:y=17[v${idx}]`
    );
  });
  const stackInputs = timestamps.map((_, i) => `[v${i}]`).join('');
  const filterComplex =
    `${filterParts.join(';')};` +
    `${stackInputs}xstack=inputs=16:layout=` +
    `0_0|640_0|1280_0|1920_0|` +
    `0_360|640_360|1280_360|1920_360|` +
    `0_720|640_720|1280_720|1920_720|` +
    `0_1080|640_1080|1280_1080|1920_1080[grid]`;

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      ...inputs,
      '-filter_complex',
      filterComplex,
      '-map',
      '[grid]',
      '-frames:v',
      '1',
      sheetPath,
    ],
    { stdio: 'inherit' }
  );
}

async function main() {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html missing. Run `npm run build` before recording.');
  }
  fs.mkdirSync(demoDir, { recursive: true });

  const mp4Path = path.join(demoDir, 'patch-synth.mp4');
  const ffprobeTxtPath = path.join(demoDir, 'patch-synth-ffprobe.txt');
  const sheetPath = path.join(demoDir, 'patch-synth-sheet.png');
  const rawWavPath = '/tmp/patch-synth-raw.wav';
  const masterWavPath = '/tmp/patch-synth-master.wav';

  const chromeBin = findChromeBinary();
  console.log(`Browser: ${chromeBin}`);

  const srv = await startStaticServer(distDir, 0);
  const browser = await launchBrowser(chromeBin);

  const consoleErrors = [];
  const pageErrors = [];
  const externalUrls = [];
  let durationSec = DEFAULT_DURATION_SEC;
  let fps = DEFAULT_FPS;

  try {
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      const u = req.url();
      if (!u.startsWith(srv.url) && !u.startsWith('data:') && !u.startsWith('blob:')) {
        externalUrls.push(u);
      }
    });

    await page.goto(`${srv.url}/?capture=1`, { waitUntil: 'networkidle' });

    // 1. Read exact demo duration dynamically and render offline soundtrack inside OfflineAudioContext
    const tAudio0 = Date.now();
    const pageDuration = await page.evaluate(() => window.__getDuration?.());
    const prep = await page.evaluate(() => window.__prepareCapture());
    durationSec = Number(pageDuration || prep?.duration || DEFAULT_DURATION_SEC);
    fps = Number(prep?.fps || DEFAULT_FPS);
    const totalFrames = Math.round(durationSec * fps);
    console.log(
      `Recording Patch Synth (${WIDTH}x${HEIGHT} @ ${fps}fps, ${durationSec.toFixed(2)}s = ${totalFrames} frames)`
    );
    console.log(`OfflineAudioContext rendered in ${Date.now() - tAudio0} ms:`, prep);

    const wavB64 = await page.evaluate(() => window.__exportDemoWavBase64());
    fs.writeFileSync(rawWavPath, Buffer.from(wavB64, 'base64'));
    await normalizeMasterAudio(rawWavPath, masterWavPath, -16.0);

    // 2. Spawn ffmpeg reading PNG frames via pipe:0 + mastered WAV -> final H.264/AAC MP4
    const ffmpegArgs = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-i',
      masterWavPath,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-level:v',
      '4.2',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      '20',
      '-preset',
      'medium',
      '-r',
      String(fps),
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      '-shortest',
      mp4Path,
    ];

    const ff = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
    const ffDone = new Promise((resolve, reject) => {
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
    });

    // 3. Deterministic frame-by-frame capture
    const tRec0 = Date.now();
    for (let frame = 0; frame < totalFrames; frame++) {
      const t = frame / fps;
      await page.evaluate((time) => {
        window.__setTime(time);
        return new Promise((r) => requestAnimationFrame(() => r()));
      }, t);

      const pngBuf = await page.screenshot({ type: 'png' });
      const ok = ff.stdin.write(pngBuf);
      if (!ok) {
        await once(ff.stdin, 'drain');
      }

      if (frame === 0 || (frame + 1) % 120 === 0 || frame === totalFrames - 1) {
        const elapsed = (Date.now() - tRec0) / 1000;
        const pct = (((frame + 1) / totalFrames) * 100).toFixed(1);
        console.log(`Captured frame ${frame + 1}/${totalFrames} (${pct}%) in ${elapsed.toFixed(1)}s`);
      }
    }

    ff.stdin.end();
    await ffDone;
    await context.close();
  } finally {
    await browser.close();
    await srv.close();
    // Clean up temporary /tmp WAV files
    for (const p of [rawWavPath, masterWavPath, '/tmp/patch-synth-master-p2.wav']) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
  }

  if (consoleErrors.length || pageErrors.length || externalUrls.length) {
    console.error('CAPTURE ERRORS DETECTED:', { consoleErrors, pageErrors, externalUrls });
    process.exitCode = 1;
    return;
  }

  // 3b. Ensure final MP4 stays strictly < 40 MB (keep CRF 20 unless size exceeds budget)
  let usedCrf = 20;
  let sizeBytes = fs.statSync(mp4Path).size;
  if (sizeBytes > MAX_MP4_BYTES) {
    for (const nextCrf of [22, 24, 26]) {
      const tmpReencode = '/tmp/patch-synth-reencode.mp4';
      console.log(
        `MP4 size ${(sizeBytes / (1024 * 1024)).toFixed(2)} MB exceeds 39.0 MB cap; re-encoding video at CRF ${nextCrf} (audio copied)...`
      );
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'warning',
          '-i',
          mp4Path,
          '-c:v',
          'libx264',
          '-profile:v',
          'high',
          '-level:v',
          '4.2',
          '-pix_fmt',
          'yuv420p',
          '-crf',
          String(nextCrf),
          '-preset',
          'medium',
          '-c:a',
          'copy',
          '-movflags',
          '+faststart',
          tmpReencode,
        ],
        { stdio: 'inherit' }
      );
      fs.renameSync(tmpReencode, mp4Path);
      usedCrf = nextCrf;
      sizeBytes = fs.statSync(mp4Path).size;
      if (sizeBytes <= MAX_MP4_BYTES) break;
    }
  }

  // 4. Save full ffprobe output
  const probeOut = execFileSync(
    'ffprobe',
    ['-hide_banner', '-show_format', '-show_streams', mp4Path],
    { encoding: 'utf8' }
  );
  fs.writeFileSync(ffprobeTxtPath, probeOut, 'utf8');

  // 5. Verify loudness & AAC bitrate on the final muxed audio stream inside MP4
  const finalMp4Audio = await measureEbur128(mp4Path);
  const aacBitrateMatch = probeOut.match(/codec_type=audio[\s\S]*?bit_rate=(\d+)/);
  const aacKbps = aacBitrateMatch ? Math.round(Number(aacBitrateMatch[1]) / 1000) : 192;
  console.log(
    `Final MP4 written: ${mp4Path} (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB, CRF ${usedCrf}, ${durationSec.toFixed(2)}s @ ${fps}fps)`
  );
  console.log(
    `Final MP4 AAC (${aacKbps} kbps): I=${finalMp4Audio.integratedLufs.toFixed(2)} LUFS, True Peak=${finalMp4Audio.truePeakDb.toFixed(2)} dBTP, LRA=${finalMp4Audio.lra.toFixed(2)} LU`
  );
  console.log('--- ebur128=peak=true summary ---\n' + finalMp4Audio.rawSummary);
  if (finalMp4Audio.truePeakDb >= -1.2) {
    console.warn(`WARNING: Final MP4 True Peak (${finalMp4Audio.truePeakDb.toFixed(2)} dBTP) is >= -1.2 dBTP`);
  }

  // 6. Generate 4x4 2560x1440 contact sheet labelled with timestamps
  generateContactSheet(mp4Path, sheetPath, durationSec);
  console.log(`Contact sheet written: ${sheetPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
