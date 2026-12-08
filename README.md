# Patch Synth — Series IV Modular Synthesizer

**Play live in your browser:** [https://artem-kaseka.github.io/patch-synth/](https://artem-kaseka.github.io/patch-synth/)

Patch Synth is a self-contained, 100% procedural WebAudio modular synthesizer rack dressed in custom **Gemini Nano Banana 3** photorealistic studio hardware materials and native-transparent component sprites, paired with 22-node Verlet braided patch cables with live signal-flow pulses, real-time CRT metering, and an integrated 120 BPM analog drum machine — zero external audio samples, zero CDN requests.

![Patch Synth Nano Banana 3 Photorealistic Hardware Rack](demo/patch-synth-nb3-hero.png)

## Highlights

- **Photorealistic Nano Banana 3 Studio Hardware Craft (16 Custom WebP Assets, < 300 KB total)**:
  - Overhead oiled walnut & matte charcoal mastering workbench with subtle interactive **2.5D pointer depth parallax** and warm tungsten bench-lamp sheen (respects `prefers-reduced-motion`).
  - Macro-photographed oiled American walnut side cheeks, CNC-extruded brushed aluminum Eurorack rails, recessed matte-black & gold Eurorack power busboard PCB with shrouded 16-pin IDC headers, and 5 seamless brushed anodized aluminum panel finishes (`graphite`, `titanium`, `slate`, `bronze`, `crimson`).
  - Transparent RGBA hardware component sprites: rotating 32-flute CNC knurled aluminum knobs (`knob-dark` & `knob-silver`), chamfered hexagonal chrome & brass 3.5 mm patch jacks, stainless M3 hex mounting screws, a vintage faceted amber glass LFO pilot jewel lamp, and knurled dark gunmetal 3.5 mm cable plug barrels.
- **10 Draggable Eurorack Hardware Modules (20U × 2 Rows)**:
  - **Row 0:** `SEQ-8 · STEPPER` (8-step clocked pitch/gate sequencer with draggable pitch bars), `VCO-1 · CARRIER` (3-voice unison saw/square/tri/sine + dual sub-octave + pitch-envelope bass punch + FM), `LFO-1 · TIDE` (live phase-scrolling modulator with normal & inverted outputs), `OUT-1 · MONITOR` (recessed P31 phosphor CRT oscilloscope, 48-band log FFT spectrum analyzer, stereo VU meters).
  - **Row 1:** `ENV-1 · CONTOUR` (interactive ADSR curve + manual `TRIG`), `VCF-1 · RESONATOR` (parallel bass-preserving 24 dB/oct LP / 12 dB BP & HP filter with a **real-time animated frequency-response curve**), `DRM-1 · PULSE` (100% synthesized 909/808 analog kick, snare/clap, and metallic hi-hats with 4 selectable grooves `4/4 · TECH · BRK · DUB` and clickable `BD / SD / HH` pads), `DLY-1 · ECHO` (stereo-modulated ping-pong tape delay), `REV-1 · CHAMBER` (generated stereo impulse chamber reverb), `MIX-4 · SUM` (4-channel console mixer with live strip meters).
- **Braided Verlet Patch Cables**: 22-node deterministic rope physics with jack-exit strain-relief stiffness, depth-aware feathered shadows, machined 3.5 mm TRS plugs, and directional domain-styled signal-flow energy pulses (`audio`, `cv`, `gate`).
- **Studio Ergonomics & Playability**:
  - **Computer Keyboard Audition**: `A W S E D F T G Y H U J K` plays `D2–D3` chromatically; `Space` toggles `SEQ-8 RUN`.
  - **Patch Editing**: Drag jack-to-jack to patch, hover a jack to highlight connected cables, right-click or double-click a jack to unplug, hold `Shift` for 5× fine knob adjustments, double-click knobs to reset.
  - **50-Step Undo / Redo**: `Ctrl/Cmd+Z` Undo, `Ctrl/Cmd+Shift+Z` (or `Ctrl+Y`) Redo, plus toolbar `Undo` button.
  - **5 Built-in Presets + Persistence**: *Pulse Meridian*, *Glass Cathedral*, *Acid Foundry*, *Solaris Drift*, and *Subterranean Dub*, plus browser storage save and JSON patch import/export.
  - **Responsive**: Full 1920×1080 walnut-trimmed studio rack on desktop and clean touch-friendly stacked rack on portrait mobile (`< 768px`).

## 60-Second Demo Video

The repository includes a deterministic 1080p60 5-Act demo recording ([`demo/patch-synth.mp4`](demo/patch-synth.mp4), 60.00 s, 3600 frames, H.264 High + 48 kHz stereo AAC mastered to `-16.0 LUFS / -2.6 dBTP`) alongside its `ffprobe` metadata ([`demo/patch-synth-ffprobe.txt`](demo/patch-synth-ffprobe.txt)) and 16-frame contact sheet ([`demo/patch-synth-sheet.png`](demo/patch-synth-sheet.png)):

![Patch Synth 60-Second 5-Act Demo Contact Sheet](demo/patch-synth-sheet.png)

## Local Development

```bash
npm install
npm run dev        # Start local Vite dev server
npm run build      # Type-check (tsc --noEmit) & build dist/
npm run serve      # Serve built dist/ locally
npm run qa         # Run headless Playwright interactive & capture QA
npm run record     # Render deterministic 60s 1080p60 MP4 + contact sheet
npm run qa:video   # Verify MP4 ffprobe, EBU R128 loudness, beat & spectral bands
```
