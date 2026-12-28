# Kehys RAW

> **A blazing-fast, catalog-free Lightroom replacement built in Rust, WebGL2 & local ONNX AI.**
> *Kehys* (Finnish for *Frame*) reads photos directly from your folders, runs 60 FPS GPU-accelerated non-destructive editing, and powers local AI denoising & AI masking with zero subscriptions, zero cloud lock-in, and zero catalog files.

[![Build Windows & macOS](https://github.com/honkamies/Kehys/actions/workflows/build.yml/badge.svg)](https://github.com/honkamies/Kehys/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-e5a93c.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/Core-Rust%20%2B%20Rayon%20%2B%20Tauri%20v2-orange.svg)](https://www.rust-lang.org/)
[![AI](https://img.shields.io/badge/Local%20AI-ONNX%20DirectML%20%2F%20CoreML-4ade80.svg)](https://onnxruntime.ai/)

![Kehys RAW Develop Darkroom](docs/screenshots/develop.png)

## Download & Install

Download directly from the **[Kehys RAW Website](https://honkamies.github.io/Kehys/)** or **[GitHub Releases](https://github.com/honkamies/Kehys/releases)**:
- **Windows (x64):** `Kehys.RAW_*_x64-setup.exe` *(NSIS installer — no admin required)* or `.msi`
- **macOS (Apple Silicon M1–M4):** `Kehys.RAW_*_aarch64.dmg`
- **macOS (Intel):** `Kehys.RAW_*_x64.dmg`

> *Note:* Because open-source builds aren't signed with a paid Apple/Microsoft certificate yet, on first launch click **More info → Run anyway** (Windows SmartScreen) or **Right-click → Open** (macOS Gatekeeper).

---

## Why Kehys RAW?

Modern RAW editors shouldn't force you into a fragile gigabyte catalog database, sluggish single-threaded previews, or monthly cloud subscriptions just to denoise a high-ISO shot. **Kehys RAW** is engineered from the ground up for photographers who want **instant folder access, real multi-core Rust speed, and full creative control**:

- **No Catalog. Ever.** Browse your real OS folder hierarchy and drives directly. Every edit, rating, flag, color label, and mask layer lives in a lightweight human-readable `.kehys.json` sidecar right beside your photo. Move, rename, or back up folders in Explorer/Finder and your edits always follow.
- **Zero-Space Virtual Copies (Without a Catalog!):** Create unlimited independent versions of any RAW or JPEG photo (e.g. *Color Master*, *B&W Print*, *16:9 Social*) using `Ctrl+Shift+D` or `Ctrl+'`. Each Virtual Copy is just a ~2 KB `.vc_<N>.kehys.json` sidecar sharing the exact same original photo on disk—**0 bytes duplicated**, independent edits/crops/masks/ratings, live edited thumbnails, and automatic copy-name suffixing on export.
- **★ Per-Slider Develop Favorites (A First-of-Its-Kind Darkroom Workflow):** Tired of scrolling through 7 collapsible panels to tweak *Exposure*, *Clarity*, *AI Denoise*, *Sharpening*, and *Vignette* on every photo? Hover **any individual slider or toggle** across Develop and click **★** to pin it into your personal **★ Favorites** panel at the very top—complete with ↑/↓ custom ordering.
- **Dedicated Left Presets Sidebar, Folders, Hover Preview & Amount Slider (0–200%):** Organize custom presets into collapsible folders with drag-and-drop, hover any preset for zero-lag (< 1 ms) live WebGL2 preview, and dial the **Amount** slider smoothly from `0%` to `200%` right after applying.
- **All-Core Batched RAW Preview Engine & Live Edited Thumbnails:** Saturates all logical CPU cores (tested on 32-thread workstations via `rayon`), extracts embedded camera JPEG previews + EXIF from only the first 3.5 MB header (~1–3 ms per RAW), and updates Browse grid & Develop filmstrip thumbnails **live** as you edit.
- **100% Free, Local, Account-Free AI Denoise & AI Masking:** Powered natively by Rust `ort` (ONNX Runtime) with **DirectML** (Windows DX12 GPU), **CoreML** (macOS Apple Silicon / Neural Engine), and **CPU Safe Mode**—downloading open-source Hugging Face weights directly with built-in ETag update checks, diagnostic logs, and zero accounts required.
- **60 FPS WebGL2 Darkroom + 32-Bit Float Rust Export Parity:** Interactive GPU fragment shaders drive live editing, RGB histogram, and multi-layer masking at 60 FPS, while a parallel Rust `f32` pipeline renders full-sensor-resolution exports up to 16-bit archival TIFF.

---

## Screenshots

### Direct Filesystem Browse (Zero Catalog)
Real OS drive labels, Favorites pinning, non-recursive folder photo counts, all-core batched preview generation, RAW/sidecar badges, star/flag/color culling, and EXIF inspector:
![Kehys RAW Browse](docs/screenshots/browse.png)

### Free Local AI Models Manager (ONNX — No Account Required)
One-click downloads from public Hugging Face repositories with live MB/s progress, cancellation, and cryptographic ETag update checking:
![Kehys RAW AI Models](docs/screenshots/ai-models.png)

---

## Key Features

### 1. Browse & Culling (Direct Filesystem)
- **Zero-Catalog Folder Tree:** Quick Access, real OS drive volume labels (`Photos SSD (D:)`, `Backup NAS (E:)`, macOS volumes), **Favorites** pinning, and asynchronous non-recursive photo counts per folder.
- **Strict Active-Folder Loading:** Never dives into subfolders or stalls on massive nested trees; switching folders immediately cancels any in-flight preview batch.
- **Zero-Duplication Virtual Copies:** Create, rename, and safely delete unlimited Virtual Copies (`Ctrl+Shift+D` / `Ctrl+'`) right alongside the master photo with Lightroom-style folded-corner `VC` badges—storing only tiny `.vc_<N>.kehys.json` sidecars while keeping the original file untouched.
- **Live Edited Thumbnails:** Browse grid cards and the Develop filmstrip reflect your real-time edits, crops, B&W conversions, batch presets, and Virtual Copies automatically.
- **Fast Culling & Filtering:** Filter by filename/camera, minimum star rating (`1`–`5`), Pick/Reject flags (`P`/`X`/`U`), color labels (`6`–`9`), RAW-only toggle, sort order, and thumbnail size.
- **Batch Copy/Paste Settings:** Copy Develop settings (`Ctrl+Shift+C`) and paste across any multi-selected set of photos (`Ctrl+Shift+V`).

### 2. Develop Darkroom (60 FPS WebGL2)
- **Dedicated Left Presets Sidebar & Folders:** Always visible alongside Develop & Masks (collapsible via edge nudge handles or `F7` / `F8` / `Tab`), featuring custom preset folders with drag-and-drop, selective `.kehys-preset.json` saving/import/export, and **instant WebGL2 hover preview** on both the Navigator mini-preview and main canvas.
- **★ Per-Slider Favorites:** Pin & reorder any individual control from Basic, Presence, Detail/AI Denoise, Effects, or Crop into your custom top panel.
- **Under-Image Crop, Horizon, Compare & Virtual Copy Bar:** Interactive 8-handle Crop Box (`R`) with aspect presets (`Free`, `Orig`, `3:2`, `4:5`, `16:9`, `1:1`) and `Enter`/double-click auto-zoom-to-fit, **Draw-Horizon-Line Auto-Leveler** (`H`), live straighten slider with alignment grid, pixel-aligned Split Compare (`S`), quick Virtual Copy creation/rename, 90° rotate, flip H/V, and perspective keystone correction.
- **Tone, Color & Quick Retouch:** **Auto Tone**, **White Balance Eyedropper (`W`)**, **Spot Healing / Dust Removal (`Q`)** (non-destructive cloning in both WebGL2 & Rust export), **Brilliance AI** (adaptive shadow lift + highlight protection + vibrance), Temperature, Tint, Exposure (`±5 EV`), Contrast, Highlights, Shadows, Whites, Blacks.
- **Presence & Curves:** Texture, Clarity, Dehaze, Vibrance, Saturation, and an interactive **RGB / R / G / B Spline Tone Curve** (monotone Fritsch-Carlson cubic Hermite LUT).
- **Color Grading & Selective Color:** 8-band **HSL Mixer** (Red, Orange, Yellow, Green, Aqua, Blue, Purple, Magenta) + **3-Way Color Grading Wheels** (Shadows, Midtones, Highlights + Balance).
- **Effects & Finishing:** Black & White conversion, Dynamic Contrast, Orton Glow, Vignette (Amount / Midpoint / **Roundness** / Feather), Film Grain (Amount / Size / **Roughness**), and Edge-Masked Unsharp Mask Sharpening.
- **Pro Inspection Tools:** Live RGB + Luminance Histogram with Shadow/Highlight Clipping warnings (`J`), Before/After toggle (`\`), draggable Split-Screen curtain, Zoom (`Fit` / `150%` / `250%` / wheel) & Pan, 11 built-in studio presets + save custom presets, and a synchronized bottom filmstrip.

### 3. Non-Destructive Multi-Layer Masking & Local AI
- **Unlimited Mask Layers:** Independent local Exposure, Contrast, Highlights, Shadows, Temperature, Tint, Saturation, Clarity, Dehaze, and Sharpness per layer, with Opacity, Invert, and Ruby Mask Overlay (`O`).
- **Manual & Parametric Masks:** Linear & Radial Gradients with **draggable on-canvas pins**, Pressure-Smooth Brush & Eraser (stored as compact vector strokes in `.kehys.json`), full-res GPU **Luminosity Range**, and **Color Range** masks — all locked in **source image coordinates** so masks never drift under crop, rotate, or straighten.
- **Free Local AI Models (ONNX Runtime — DirectML / CoreML / CPU):**
  | Model | Role | License | Size |
  | :--- | :--- | :--- | :--- |
  | **SCUNet Real PSNR** | Blind high-ISO photo denoising (natural texture) via 512×512 cosine-feathered tiling | Apache-2.0 | ~72 MB |
  | **SCUNet Real GAN** | Perceptual crisp high-ISO denoising | Apache-2.0 | ~72 MB |
  | **BiRefNet Lite** | One-click **AI Subject & Background** matting (fine hair & edges) | MIT | ~224 MB |
  | **SegFormer-B2 (ADE20K)** | One-click **AI Sky, Water, Foliage, Architecture & Person** masks | Apache-2.0 | ~105 MB |
  | **MobileSAM** | Interactive **Super Select AI** click-to-mask (`+` add / `-` exclude points) | MIT / Apache-2.0 | ~45 MB |

  *Works immediately offline too:* includes an instant edge-aware YCbCr classical denoiser and fast heuristic mask fallback even before downloading any AI weights.

### 4. Full-Resolution Batch Export (Rust `f32` + `rayon`)
- **Formats:** JPEG (custom quality 50–100), Lossless PNG, 8-bit TIFF, **16-bit Archival TIFF**, and WebP.
- **Sizing & Delivery:** Full native resolution, Fit Long Edge, Fit Width/Height, or Percentage with **Lanczos3** resampling + Output Sharpening (Screen / Print).
- **Batch Workflow & Export Presets:** Save, update, delete, import, and export custom **Export Presets** (`.kehys-export-preset.json`) alongside 5 built-in presets (Full-Res JPEG, Web 2048px, Social WebP, Print 16-bit TIFF, Lossless PNG), naming templates (`{orig}`, `{date}`, `{seq}`, `{camera}`), subfolder creation, conflict handling (`rename` / `overwrite` / `skip`), optional text watermark, live progress bar, and instant cancel.

---

## Technical Architecture

| Layer | Technology | Responsibility |
| :--- | :--- | :--- |
| **Native Host & Engine** | **Rust** + **Tauri v2** | Direct OS filesystem, RAW decoding, multi-core `rayon` thumbnail/export workers, custom async `kehys://` streaming protocol, `.kehys.json` sidecar I/O |
| **RAW Decoding & EXIF** | `rawler 0.8` + `kamadak-exif` + fast 3.5 MB JPEG header scanner | Supports `.CR2`, `.CR3`, `.NEF`, `.NRW`, `.ARW`, `.DNG`, `.RAF`, `.ORF`, `.RW2`, `.PEF`, `.SRW`, `.3FR`, `.IIQ`, plus `.JPG`, `.PNG`, `.TIF`, `.WEBP`, `.BMP` |
| **Local AI Inference** | `ort 2.0` (ONNX Runtime) + `ndarray` | Hardware-accelerated **DirectML** (Windows DX12), **CoreML** (macOS Apple Silicon), and CPU fallback |
| **Live Viewport** | **WebGL2** (3-pass ping-pong GLSL ES 3.00 shaders) | 60 FPS Develop rendering, 1D Curve LUT texture, live multi-layer mask compositing, histogram readback |
| **UI & State** | **TypeScript + React 19 + Zustand + Vite** | Studio neutral-gray darkroom UI inside native OS WebView (WebView2 on Windows, WebKit on macOS) |

---

## Keyboard Shortcuts

| Key | Action | Key | Action |
| :--- | :--- | :--- | :--- |
| `Esc` | Close modal → Exit tool → Fit zoom → Back to **Browse** | `←` `→` `↑` `↓` | Navigate grid (2D) & filmstrip |
| `Enter` / `Space` | Open photo in **Develop** / Toggle `Fit ↔ 150%` zoom | `Home` / `End` | Jump to first / last photo |
| `G` / `D` | Switch to **Browse** / **Develop** | `Z` / `+` / `-` / `0` | Zoom toggle / In / Out / Fit |
| `R` / `H` | Interactive **Crop** / **Horizon Level Line** | `\` / `S` | Before-After / Split-Screen Curtain |
| `Q` / `W` | **Spot Heal** / **White Balance Eyedropper** | `O` / `J` | Ruby Mask Overlay / Highlight-Shadow Clipping |
| `B` / `Alt-hold` | Toggle Mask Brush / Temporary Eraser | `Scroll` / `Ctrl+Scroll` | Mask Brush / Heal **Size** (`[` / `]`) |
| `Shift+Scroll` / `Alt+Scroll` | Mask Brush **Feather** (`Shift+[` / `]`) / **Flow** | `1` – `5` / `6` – `9` | Star Ratings / Color Labels |
| `P` / `X` / `U` | Pick / Reject / Unflag | `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `Ctrl+Shift+C` / `V` | Copy / Paste Develop Settings | `Tab` / `F7` / `F8` | Hide/Show Both Panels / Presets / Develop |
| `Ctrl+Shift+D` / `Ctrl+'` | Create **Virtual Copy** (0 bytes duplicated) | `Ctrl+A` / `Ctrl+E` | Select All (Browse) / Open Batch Export |
| `Double-Click Slider` | Reset slider to default | | |

---

## Building & Running from Source

### Prerequisites
- **Rust** (stable toolchain via [rustup](https://rustup.rs/))
- **Node.js** 20+ (LTS)
- **Windows:** Visual Studio Build Tools (MSVC) & Edge WebView2 (pre-installed on Windows 10/11)
- **macOS:** Xcode Command Line Tools (`xcode-select --install`)

### Development Run
```bash
git clone https://github.com/honkamies/Kehys.git
cd Kehys
npm install
npm run tauri dev
```
*(On Windows PowerShell, you can also run `.\run-dev.ps1`.)*

### Production Installer Build (Windows `.msi`/`.exe` or macOS `.dmg`/`.app`)
```bash
npm run tauri build
```

### Run Rust Engine Tests
```bash
cd src-tauri
cargo test --locked
```

---

## Roadmap & Progress

Live development milestones and Phase 6 polish items (Spot Healing Brush, White Balance Eyedropper, draggable gradient pins, Export Presets, and macOS/Windows release installers) are tracked in [PLAN.md](PLAN.md).

## Privacy & Code Signing

- **100% Local & Zero Telemetry:** Photos, edits (`.kehys/`), and exports never leave your device. Outbound requests happen only for GitHub Releases update checks and user-initiated Hugging Face AI model downloads.
- **Code Signing Policy:** See [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).

## License & Credits

MIT — see [LICENSE](LICENSE).

- **Lightroom Preset Import (`.xmp` / `.lrtemplate`):** Import individual files or full preset pack folders straight into Kehys RAW's Left Presets sidebar.
- **Recommended Free Open-Source Film Presets:** **[Emulsion Presets](https://github.com/peva3/EmulsionPresets)** by `peva3` (**MIT License**, © 2026 `peva3`) — 450+ open-source `.xmp` film emulation & color grading presets (Kodak Portra/Gold/Ektar/Tri-X, Fujifilm Superia/Velvia/Provia/Acros, Ilford HP5/Delta, CineStill 800T, Cinema, Alternative Processes & more).
