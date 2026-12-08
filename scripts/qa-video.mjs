process.env.TMPDIR = '/tmp';

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const demoDir = path.join(projectRoot, 'demo');
const notesDir = path.join(projectRoot, 'notes');
const mp4Path = path.join(demoDir, 'patch-synth.mp4');
const sheetPath = path.join(demoDir, 'patch-synth-sheet.png');

const EXPECTED_DURATION = 60.0;
const EXPECTED_FPS = 60;
const EXPECTED_FRAMES = EXPECTED_DURATION * EXPECTED_FPS; // 3600
const EXPECTED_SEQ_START = 12.0;
const EXPECTED_BEAT_DROP = 18.0;

function inspectMp4Atoms(filePath) {
  const fd = fs.openSync(filePath, 'r');
  const fileSize = fs.fstatSync(fd).size;
  const header = Buffer.alloc(16);
  const atoms = [];
  let offset = 0;
  try {
    while (offset + 8 <= fileSize) {
      fs.readSync(fd, header, 0, 16, offset);
      let size = header.readUInt32BE(0);
      const type = header.subarray(4, 8).toString('ascii');
      if (size === 1) {
        size = Number(header.readBigUInt64BE(8));
      } else if (size === 0) {
        size = fileSize - offset;
      }
      atoms.push({ type, offset, size });
      if (size < 8) break;
      offset += size;
    }
  } finally {
    fs.closeSync(fd);
  }
  const moov = atoms.find((a) => a.type === 'moov');
  const mdat = atoms.find((a) => a.type === 'mdat');
  return {
    atoms,
    moovOffset: moov?.offset ?? -1,
    mdatOffset: mdat?.offset ?? -1,
    faststartOk: Boolean(moov && mdat && moov.offset < mdat.offset),
  };
}

function runEbur128(filePath) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', [
      '-hide_banner',
      '-i',
      filePath,
      '-af',
      'ebur128=peak=true',
      '-f',
      'null',
      '-',
    ]);
    let stderr = '';
    proc.stderr.on('data', (c) => (stderr += c.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ebur128 failed (${code})`));
      const idx = stderr.lastIndexOf('Summary:');
      let summary = idx >= 0 ? stderr.slice(idx) : stderr;
      const outFooterIdx = summary.indexOf('[out#');
      if (outFooterIdx > 0) summary = summary.slice(0, outFooterIdx);
      const iMatch = summary.match(/I:\s*([-\d.]+)\s*LUFS/);
      const peakMatch =
        summary.match(/True peak:\s*[\r\n]+\s*Peak:\s*([-\d.]+)\s*dBFS/) ||
        summary.match(/Peak:\s*([-\d.]+)\s*dBFS/);
      const lraMatch = summary.match(/LRA:\s*([-\d.]+)\s*LU/);
      resolve({
        summary: summary.trim(),
        i: parseFloat(iMatch?.[1] ?? 'NaN'),
        peak: parseFloat(peakMatch?.[1] ?? 'NaN'),
        lra: parseFloat(lraMatch?.[1] ?? 'NaN'),
      });
    });
  });
}

function makeBiquad(type, fc, sr, q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'highpass') {
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else {
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  }
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
    z1: 0,
    z2: 0,
  };
}

function stepBiquad(f, x) {
  const y = f.b0 * x + f.z1;
  f.z1 = f.b1 * x - f.a1 * y + f.z2;
  f.z2 = f.b2 * x - f.a2 * y;
  return y;
}

function measureBandEnergyDb(floats, sr, t0, t1, fLow, fHigh) {
  const totalFrames = Math.floor(floats.length / 2);
  const warmStart = Math.max(0, Math.floor((t0 - 0.1) * sr));
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(totalFrames, Math.floor(t1 * sr));
  const hpL = makeBiquad('highpass', fLow, sr);
  const lpL = makeBiquad('lowpass', fHigh, sr);
  const hpR = makeBiquad('highpass', fLow, sr);
  const lpR = makeBiquad('lowpass', fHigh, sr);

  let sumSq = 0;
  for (let i = warmStart; i < i1; i++) {
    const yl = stepBiquad(lpL, stepBiquad(hpL, floats[i * 2]));
    const yr = stepBiquad(lpR, stepBiquad(hpR, floats[i * 2 + 1]));
    if (i >= i0) {
      sumSq += 0.5 * (yl * yl + yr * yr);
    }
  }
  const n = Math.max(1, i1 - i0);
  return Number((20 * Math.log10(Math.sqrt(sumSq / n) + 1e-8)).toFixed(2));
}

function analyzeBeatTransients(floats, sr) {
  const totalFrames = Math.floor(floats.length / 2);
  const hpL = makeBiquad('highpass', 2400, sr);
  const hpR = makeBiquad('highpass', 2400, sr);
  const hpEnv = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    const l = stepBiquad(hpL, floats[i * 2]);
    const r = stepBiquad(hpR, floats[i * 2 + 1]);
    hpEnv[i] = Math.max(Math.abs(l), Math.abs(r));
  }

  const rmsRange = (arr, t0, t1) => {
    const i0 = Math.max(0, Math.floor(t0 * sr));
    const i1 = Math.min(arr.length, Math.floor(t1 * sr));
    let s = 0;
    for (let i = i0; i < i1; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / Math.max(1, i1 - i0));
  };

  // Detect exact beat-drop onset around t = 18.00s
  const preBeatHpRms = rmsRange(hpEnv, 17.40, 17.95);
  const threshold = Math.max(0.015, preBeatHpRms * 3.0);
  let beatDropOnsetSec = -1;
  for (let i = Math.floor(17.95 * sr); i < Math.floor(18.15 * sr); i++) {
    if (hpEnv[i] > threshold) {
      beatDropOnsetSec = Number((i / sr).toFixed(4));
      break;
    }
  }

  const fullWindowRmsDb = (t0, t1) => {
    const i0 = Math.max(0, Math.floor(t0 * sr));
    const i1 = Math.min(totalFrames, Math.floor(t1 * sr));
    let s = 0;
    for (let i = i0; i < i1; i++) {
      const l = floats[i * 2];
      const r = floats[i * 2 + 1];
      s += 0.5 * (l * l + r * r);
    }
    return 20 * Math.log10(Math.sqrt(s / Math.max(1, i1 - i0)) + 1e-8);
  };

  const hpWindowRmsDb = (t0, t1) => 20 * Math.log10(rmsRange(hpEnv, t0, t1) + 1e-8);

  // Measure 120 BPM 4/4 club cadence across Act 2b (18.0..30.5s) + Act 5 Peak (46.0..58.0s)
  const beatTimes = [];
  for (let t = 18.0; t < 30.5; t += 0.5) beatTimes.push(t);
  for (let t = 46.0; t < 58.0; t += 0.5) beatTimes.push(t);

  let beatPeakSum = 0;
  let troughSum = 0;
  let kickOnlyHiSum = 0;
  let snareHiSum = 0;
  let kickCount = 0;
  let snareCount = 0;

  for (const tBeat of beatTimes) {
    const peakDb = fullWindowRmsDb(tBeat, tBeat + 0.055);
    const valleyDb = fullWindowRmsDb(tBeat + 0.16, tBeat + 0.22);
    beatPeakSum += peakDb;
    troughSum += valleyDb;

    const beatIndex = Math.round((tBeat - EXPECTED_BEAT_DROP) * 2);
    const hitHiDb = hpWindowRmsDb(tBeat, tBeat + 0.085);
    if (beatIndex % 2 === 1) {
      snareHiSum += hitHiDb;
      snareCount++;
    } else {
      kickOnlyHiSum += hitHiDb;
      kickCount++;
    }
  }

  const numBeats = beatTimes.length;
  const avgBeatPeakDb = Number((beatPeakSum / numBeats).toFixed(2));
  const avgInterBeatTroughDb = Number((troughSum / numBeats).toFixed(2));
  const avgBeatPunchDb = Number((avgBeatPeakDb - avgInterBeatTroughDb).toFixed(2));
  const avgKickOnlyHiDb = Number((kickOnlyHiSum / kickCount).toFixed(2));
  const avgSnareBeatHiDb = Number((snareHiSum / snareCount).toFixed(2));
  const snareCrackMarginDb = Number((avgSnareBeatHiDb - avgKickOnlyHiDb).toFixed(2));
  const preDropHpDb = Number((20 * Math.log10(preBeatHpRms + 1e-8)).toFixed(2));
  const postDropHpDb = Number((20 * Math.log10(rmsRange(hpEnv, 18.0, 20.0) + 1e-8)).toFixed(2));

  // DUB breakdown (41.2..44.8s) -> 46.0s Peak Return contrast
  const dubBreakdownRmsDb = Number(fullWindowRmsDb(41.2, 44.8).toFixed(2));
  const peakReturnRmsDb = Number(fullWindowRmsDb(46.0, 52.0).toFixed(2));
  const peakKickImpactDb = Number(fullWindowRmsDb(46.0, 46.07).toFixed(2));
  const dubToPeakContrastDb = Number((peakReturnRmsDb - dubBreakdownRmsDb).toFixed(2));

  return {
    beatDropOnsetSec,
    preDropHighTransientDb: preDropHpDb,
    postDropHighTransientDb: postDropHpDb,
    beatDropHighJumpDb: Number((postDropHpDb - preDropHpDb).toFixed(2)),
    avgBeatPeakDb,
    avgInterBeatTroughDb,
    avgBeatPunchDb,
    avgKickOnlyHiDb,
    avgSnareBeatHiDb,
    snareCrackMarginDb,
    dubBreakdownRmsDb,
    peakReturnRmsDb,
    peakKickImpactDb,
    dubToPeakContrastDb,
  };
}

function analyzeAudioAlignment(filePath) {
  const pcmBuf = execFileSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'error', '-i', filePath, '-f', 'f32le', '-ar', '48000', '-ac', '2', 'pipe:1'],
    { maxBuffer: 128 * 1024 * 1024 }
  );
  const floats = new Float32Array(pcmBuf.buffer, pcmBuf.byteOffset, pcmBuf.byteLength / 4);
  const sr = 48000;
  const totalFrames = Math.floor(floats.length / 2);

  let clippedSamples = 0;
  for (let i = 0; i < floats.length; i++) {
    if (Math.abs(floats[i]) >= 0.999) clippedSamples++;
  }

  const windowRms = (t0, t1) => {
    const i0 = Math.max(0, Math.floor(t0 * sr));
    const i1 = Math.min(totalFrames, Math.floor(t1 * sr));
    let sumSq = 0;
    let diffSq = 0;
    let peak = 0;
    for (let i = i0; i < i1; i++) {
      const l = floats[i * 2];
      const r = floats[i * 2 + 1];
      sumSq += 0.5 * (l * l + r * r);
      diffSq += (l - r) * (l - r);
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
    }
    const n = Math.max(1, i1 - i0);
    return {
      rmsDb: Number((20 * Math.log10(Math.sqrt(sumSq / n) + 1e-8)).toFixed(2)),
      stereoDiffDb: Number((20 * Math.log10(Math.sqrt(diffSq / n) + 1e-8)).toFixed(2)),
      peakDb: Number((20 * Math.log10(peak + 1e-8)).toFixed(2)),
    };
  };

  const measureActBands = (t0, t1) => {
    const subBassDb = measureBandEnergyDb(floats, sr, t0, t1, 32, 160);
    const midDb = measureBandEnergyDb(floats, sr, t0, t1, 160, 1200);
    const highDb = measureBandEnergyDb(floats, sr, t0, t1, 1200, 12000);
    return {
      subBass_32_160Hz_dB: subBassDb,
      mid_160_1200Hz_dB: midDb,
      high_1200_12000Hz_dB: highDb,
      bassOverMid_dB: Number((subBassDb - midDb).toFixed(2)),
      bassOverHigh_dB: Number((subBassDb - highDb).toFixed(2)),
    };
  };

  // Find exact first sample around DEMO_SEQ_START = 12.00s where bass audio rises above -30 dBFS
  let bassOnsetSec = -1;
  for (let i = Math.floor((EXPECTED_SEQ_START - 0.1) * sr); i < Math.floor((EXPECTED_SEQ_START + 0.2) * sr); i++) {
    const mag = Math.max(Math.abs(floats[i * 2]), Math.abs(floats[i * 2 + 1]));
    if (mag > 0.032) {
      bassOnsetSec = Number((i / sr).toFixed(4));
      break;
    }
  }

  const beatTransients = analyzeBeatTransients(floats, sr);

  return {
    durationSec: Number((totalFrames / sr).toFixed(4)),
    clippedSamples,
    bassOnsetSec,
    beatTransients,
    windows: {
      'empty_0_0.8s': windowRms(0.0, 0.8),
      'act1_foley_1.0_11.8s': windowRms(1.0, 11.8),
      'act2a_bass_12.0_17.9s': windowRms(12.0, 17.9),
      'act2b_beat_drop_18.0_23.8s': windowRms(18.0, 23.8),
      'act3_lfo_tech_24.4_35.6s': windowRms(24.4, 35.6),
      'act4a_delay_rev_37.0_40.9s': windowRms(37.0, 40.9),
      'act4b_dub_breakdown_41.2_44.8s': windowRms(41.2, 44.8),
      'act5_peak_fm_46.0_58.8s': windowRms(46.0, 58.8),
      'fade_mid_59.0_59.8s': windowRms(59.0, 59.8),
      'fade_end_59.9_60.0s': windowRms(59.9, 60.0),
    },
    spectralBands: {
      'act2a_bass_12.0_17.9s': measureActBands(12.0, 17.9),
      'act2b_beat_drop_18.0_23.8s': measureActBands(18.0, 23.8),
      'act3b_tech_melody_31.0_36.0s': measureActBands(31.0, 36.0),
      'act4b_dub_breakdown_41.2_44.8s': measureActBands(41.2, 44.8),
      'act5_peak_fm_46.0_58.8s': measureActBands(46.0, 58.8),
      'full_groove_18.0_58.8s': measureActBands(18.0, 58.8),
    },
  };
}

async function main() {
  if (!fs.existsSync(mp4Path)) {
    throw new Error(`Missing ${mp4Path}`);
  }
  fs.mkdirSync(notesDir, { recursive: true });

  const probeJson = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', mp4Path],
      { encoding: 'utf8' }
    )
  );

  const v = probeJson.streams.find((s) => s.codec_type === 'video');
  const a = probeJson.streams.find((s) => s.codec_type === 'audio');
  const sizeBytes = fs.statSync(mp4Path).size;
  const sizeMB = Number((sizeBytes / (1024 * 1024)).toFixed(2));
  const atoms = inspectMp4Atoms(mp4Path);
  const loud = await runEbur128(mp4Path);
  const align = analyzeAudioAlignment(mp4Path);

  let sheetProbe = null;
  if (fs.existsSync(sheetPath)) {
    const sp = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_streams', '-of', 'json', sheetPath],
        { encoding: 'utf8' }
      )
    );
    const sv = sp.streams?.[0];
    sheetProbe = sv ? { width: sv.width, height: sv.height } : null;
  }

  const report = {
    sizeMB,
    formatDuration: Number(probeJson.format.duration),
    faststart: {
      ok: atoms.faststartOk,
      moovOffset: atoms.moovOffset,
      mdatOffset: atoms.mdatOffset,
    },
    video: {
      codec: v.codec_name,
      profile: v.profile,
      pixFmt: v.pix_fmt,
      width: v.width,
      height: v.height,
      fps: v.r_frame_rate,
      nbFrames: Number(v.nb_frames),
      duration: Number(v.duration),
      bitRateKbps: Math.round(Number(v.bit_rate) / 1000),
    },
    audio: {
      codec: a.codec_name,
      sampleRate: Number(a.sample_rate),
      channels: a.channels,
      bitRateKbps: Math.round(Number(a.bit_rate) / 1000),
      duration: Number(a.duration),
    },
    loudness: {
      integratedLufs: loud.i,
      truePeakDb: loud.peak,
      lra: loud.lra,
    },
    alignment: align,
    contactSheet: sheetProbe,
  };

  console.log('=== FFPROBE, EBU R128 & 60s 5-ACT BEAT QA SUMMARY ===');
  console.log(JSON.stringify(report, null, 2));
  console.log('\n--- Raw ebur128=peak=true summary ---\n' + loud.summary);

  const failures = [];
  const check = (cond, msg) => {
    if (!cond) failures.push(msg);
  };

  check(v.width === 1920 && v.height === 1080, `Expected 1920x1080, got ${v.width}x${v.height}`);
  check(v.r_frame_rate === '60/1', `Expected 60/1 fps, got ${v.r_frame_rate}`);
  check(Number(v.nb_frames) === EXPECTED_FRAMES, `Expected ${EXPECTED_FRAMES} frames, got ${v.nb_frames}`);
  check(Math.abs(Number(v.duration) - EXPECTED_DURATION) <= 0.05, `Expected ${EXPECTED_DURATION.toFixed(2)}s video duration, got ${v.duration}`);
  check(v.codec_name === 'h264' && v.profile === 'High', `Expected H.264 High, got ${v.codec_name}/${v.profile}`);
  check(v.pix_fmt === 'yuv420p', `Expected yuv420p, got ${v.pix_fmt}`);
  check(atoms.faststartOk, `Faststart failed: moov=${atoms.moovOffset}, mdat=${atoms.mdatOffset}`);
  check(sizeMB < 40, `MP4 size ${sizeMB} MB >= 40 MB`);
  check(a.codec_name === 'aac' && Number(a.sample_rate) === 48000 && a.channels === 2, `Audio stream mismatch: ${a.codec_name} ${a.sample_rate}Hz ${a.channels}ch`);
  check(Math.abs(Number(a.duration) - Number(v.duration)) <= 0.1, `Audio duration (${a.duration}s) diverges from video (${v.duration}s)`);
  check(Math.abs(loud.i - -16.0) <= 0.5, `Integrated loudness ${loud.i} LUFS out of target range (-16.0 ± 0.5 LUFS)`);
  check(loud.peak < -1.0, `True peak ${loud.peak} dBTP >= -1.0 dBTP`);
  check(loud.peak > -8.0, `True peak ${loud.peak} dBTP looks over-squashed`);
  check(align.clippedSamples === 0, `Detected ${align.clippedSamples} clipped PCM samples`);
  check(
    align.bassOnsetSec >= EXPECTED_SEQ_START - 0.02 && align.bassOnsetSec <= EXPECTED_SEQ_START + 0.025,
    `Bass onset ${align.bassOnsetSec}s not within ~1 frame of ${EXPECTED_SEQ_START.toFixed(2)}s`
  );

  // 120 BPM Beat Drop, Rhythmic Transient & DUB Breakdown Contrast Checks
  const bt = align.beatTransients;
  check(
    bt.beatDropOnsetSec >= EXPECTED_BEAT_DROP - 0.02 && bt.beatDropOnsetSec <= EXPECTED_BEAT_DROP + 0.025,
    `Beat drop onset ${bt.beatDropOnsetSec}s not within ~1 frame of ${EXPECTED_BEAT_DROP.toFixed(2)}s`
  );
  check(bt.beatDropHighJumpDb >= 4.0, `Expected strong drum transient entry at 18.00s (+>=4 dB jump), got +${bt.beatDropHighJumpDb} dB`);
  check(bt.avgBeatPunchDb >= 1.5, `120 BPM kick/snare downbeat punch too flat (${bt.avgBeatPunchDb} dB peak-to-trough)`);
  check(bt.snareCrackMarginDb >= 2.0, `Beats 2 & 4 snare/clap crack too weak vs beats 1 & 3 (${bt.snareCrackMarginDb} dB)`);
  check(bt.dubToPeakContrastDb >= 1.2, `Expected clear DUB breakdown -> 46s drop contrast (>= +1.2 dB), got +${bt.dubToPeakContrastDb} dB`);

  check(align.windows['fade_end_59.9_60.0s'].rmsDb < -40, `1.0s end fade-out not quiet enough (${align.windows['fade_end_59.9_60.0s'].rmsDb} dB)`);
  check(align.windows['act4b_dub_breakdown_41.2_44.8s'].stereoDiffDb > -28, `Stereo image too narrow during DUB breakdown (${align.windows['act4b_dub_breakdown_41.2_44.8s'].stereoDiffDb} dB)`);
  check(align.windows['act5_peak_fm_46.0_58.8s'].stereoDiffDb > -28, `Stereo image too narrow during FM climax (${align.windows['act5_peak_fm_46.0_58.8s'].stereoDiffDb} dB)`);

  for (const [actName, bands] of Object.entries(align.spectralBands)) {
    check(
      bands.bassOverHigh_dB >= 4.0,
      `[${actName}] Weak bass-over-highs margin: ${bands.bassOverHigh_dB} dB (expected >= +4.0 dB)`
    );
    check(
      bands.bassOverMid_dB >= 2.0,
      `[${actName}] Sub+Bass not clearly above mid band: ${bands.bassOverMid_dB} dB (expected >= +2.0 dB)`
    );
  }
  const hiJumpWithBeat = Number(
    (
      align.spectralBands['act2b_beat_drop_18.0_23.8s'].high_1200_12000Hz_dB -
      align.spectralBands['act2a_bass_12.0_17.9s'].high_1200_12000Hz_dB
    ).toFixed(2)
  );
  check(hiJumpWithBeat >= 3.0, `Expected crisp hi-hat/snare high-band lift on beat drop (>= +3 dB), got +${hiJumpWithBeat} dB`);

  check(sheetProbe && sheetProbe.width === 2560 && sheetProbe.height === 1440, `Contact sheet missing or wrong size: ${JSON.stringify(sheetProbe)}`);

  // Extract 10 crisp full-res frames spanning all 5 acts from the final 60s MP4
  const qaTimestamps = [
    { t: 0.10, name: 'final-qa-01-empty.png' },
    { t: 3.60, name: 'final-qa-02-drop.png' },
    { t: 9.20, name: 'final-qa-03-patch.png' },
    { t: 12.40, name: 'final-qa-04-bass.png' },
    { t: 18.04, name: 'final-qa-05-beat-drop.png' },
    { t: 26.50, name: 'final-qa-06-lfo.png' },
    { t: 33.00, name: 'final-qa-07-tech-melody.png' },
    { t: 44.00, name: 'final-qa-08-dub-breakdown.png' },
    { t: 49.00, name: 'final-qa-09-peak-fm.png' },
    { t: 58.00, name: 'final-qa-10-wide-hold.png' },
  ];

  for (const item of qaTimestamps) {
    const out = path.join(notesDir, item.name);
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        item.t.toFixed(2),
        '-i',
        mp4Path,
        '-frames:v',
        '1',
        out,
      ],
      { stdio: 'inherit' }
    );
  }
  console.log(`Extracted ${qaTimestamps.length} QA frames to notes/final-qa-*.png`);

  if (failures.length > 0) {
    console.error('\nVIDEO QA FAILURES:');
    for (const f of failures) console.error('  -', f);
    process.exitCode = 1;
  } else {
    console.log('\nALL 60s 5-ACT VIDEO, AUDIO, BASS, BEAT & DUB CONTRAST QA SPECS PASSED!');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
