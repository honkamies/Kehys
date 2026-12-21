# Kehys RAW — Catalog-Free Photo Browser, Editor & Exporter

> **Mission:** Build a fast, native, catalog-free Lightroom & ON1 Photo RAW replacement (**Kehys** — Finnish for *Frame*) focused on **Browse, Edit (Develop + Effects + Masking + AI Denoise), and Export**, reading photos directly from the OS folder tree with non-destructive `.kehys.json` sidecar edits.

---

## Current Status & Handoff

- **Active Phase:** Phase 6 — Polish, Visual QA, & Production Packaging (`v0.2.12` Right-Click Fast Export & Export as Previous!)
- **Last Updated:** 2026-12-20
- **Build Status:** **GREEN** (`v0.2.12` — Windows NSIS/MSI + GitHub Releases Windows & macOS `.dmg`)
- **Completed in `v0.2.12`:**
  - **Right-Click Fast Export & "Export as Previous" (`PhotoContextMenu.tsx`, `exportPresets.ts`, `PhotoGrid.tsx`, `DevelopViewport.tsx`):** Right-click any photo (or multi-selection) in Browse, the Develop canvas, or the Develop filmstrip to run **Export as Previous** (`Ctrl+Alt+Shift+E`, persisted across sessions) or **Fast Export with Preset ▸** (all saved custom Export Presets + 5 built-in presets), with a non-blocking live progress toast + cancel button, plus quick Develop / Virtual Copy / Copy-Paste actions.
- **Completed in `v0.2.11`:**
  - **Interactive First-Run Guided Tour (`OnboardingTour.tsx`, `TopBar.tsx`, `darkroom.css`):** Automatically runs on first launch (persisted via `localStorage`), highlighting each major area of Kehys RAW with a glowing amber spotlight cutout, directional arrow, and step-by-step walkthrough (Folder Tree, Grid & Virtual Copies, Browse/Develop Switch, Local AI Models, Export & Export Presets, Help Menu). Replayable anytime from the new `?` Help menu in the TopBar (alongside Check for App Updates & Open Diagnostic Logs).
- **Completed in `v0.2.10`:**
  - **Built-in App Update Checker & 1-Click Installer (`updater.rs`, `UpdateModal.tsx`, `TopBar.tsx`):** Automatically checks GitHub Releases (`honkamies/Kehys/releases/latest`) on startup using numeric semver comparison, shows the current version badge (`v0.2.10`) and an amber **`Update vX.Y.Z`** pill in the TopBar when a newer release is published, and downloads + launches the exact OS/arch installer (`-setup.exe` / `.dmg`) with live MB/s progress.
- **Completed in `v0.2.9`:**
  - **Custom & Built-in Export Presets (`presets.rs`, `ExportModal.tsx`):** Lightroom-style two-column Export modal with disk-backed `.kehys-export-preset.json` presets (`%LOCALAPPDATA%/KehysRAW/export-presets/`), save/update/delete/import/export, optional fixed destination pinning, and 5 built-in starter profiles (Full-Res JPEG, Web 2048px, Social WebP, Print 16-bit TIFF, Lossless PNG).
- **Completed in `v0.2.8`:**
  - **Live AI Denoise & AI Mask Progress Animation (`denoise.rs`, `DevelopViewport.tsx`, `DevelopRightPanel.tsx`, `darkroom.css`):** Streams real-time tile-by-tile `ai-denoise-progress` events from Rust SCUNet (stage, tile `X / N`, GPU/CPU backend badge, and exact percentage), displaying an animated amber scanner beam across the photo canvas, a frosted-glass AI processing card with spinning dual-ring loader + live progress bar, and an inline spinner + progress bar right inside the AI Noise Reduction card (including when pinned in ★ Favorites).
- **Completed in `v0.2.7`:**
  - **Accurate Subfolder Chevrons (`fs_browser.rs`, `FolderTree.tsx`):** Folder tree `>` chevrons now appear ONLY when a folder actually contains at least one visible subfolder (computed in parallel via short-circuiting `dir_has_visible_subfolders`, ignoring hidden `.kehys-masks`/system folders while keeping drive roots lazy).
- **Completed in `v0.2.6`:**
  - **Live Edited Thumbnails in Develop Filmstrip & Browse Grid (`DevelopViewport.tsx`, `PhotoGrid.tsx`, `media.rs`, `pipeline.rs`):**
    - While dragging any slider, applying a preset, cropping, or editing a Virtual Copy in Develop, a zero-lag WebGL2 snapshot (`~0.3ms`, throttled + trailing-edge captured) updates the Develop filmstrip & Browse card thumbnails **live in real time** and caches the JPEG to disk (`%LOCALAPPDATA%/KehysRAW/cache/edited_thumbs/`).
    - On folder reopen, Browse batch preset apply, or paste-settings, Rust's `get_thumbnail_jpeg` detects visual sidecar edits (`recipe_has_visual_edits`) and renders/caches edited 420px thumbnails automatically (~10ms each, skipping raw-only rating/flag sidecars so unedited folders stay 100% instant).
- **Completed in `v0.2.5`:**
  - **Catalog-Free Zero-Duplication Virtual Copies (`sidecar.rs`, `fs_browser.rs`, `media.rs`, `denoise.rs`, `export.rs`):** Create unlimited independent versions of any RAW/JPEG photo stored as tiny `<photo>.vc_<N>.kehys.json` sidecar files (~2 KB each, 0 bytes of duplicated image data!). Each Virtual Copy has its own edits, crop, masks, rating, flag, color label, and custom copy name (e.g. `Copy 1`, `B&W Print`), shares the underlying file's preview & AI denoise cache, exports with automatic copy-name suffixing, and can be safely deleted without touching the master photo.
  - **Virtual Copy UI & Shortcuts (`PhotoGrid.tsx`, `BrowseInspector.tsx`, `DevelopViewport.tsx`, `App.tsx`):** Create via `Ctrl+'` or `Ctrl+Shift+D`, hover button on any Browse card, Browse Inspector, or Develop under-image toolbar; Lightroom-style upturned page corner + amber `VC` badge in Browse grid and Develop filmstrip; inline Rename & safe Delete Copy controls.
- **Completed in `v0.2.4`:**
  - **Collapsible Presets & Develop Panels with Tactile Edge Nudge Handles (`DevelopPresetsSidebar.tsx`, `DevelopRightPanel.tsx`, `darkroom.css`):** Both Left Presets and Right Develop/Masks panels can be hidden via header buttons, subtle inner-edge nudge tabs, or keyboard shortcuts (`Tab` hides/restores both panels together; `F7` toggles Presets; `F8` toggles Develop/Masks). When hidden, sleek zero-layout-width floating nudge pills sit gently at the left/right edges so the image expands to full width and pops back with one click.
- **Completed in `v0.2.3`:**
  - **Dedicated Collapsible Left Presets Sidebar (`DevelopPresetsSidebar.tsx`):** Moved Presets to a dedicated Lightroom-style left panel in Develop mode (always visible alongside Develop & Masks on the right, with a 1-click collapse rail).
  - **Persistent Preset Folders (`presets.rs` + `PresetsPanel.tsx`):** Create, rename, and delete custom preset folders (`folders.json` + `.kehys-preset.json`), drag-and-drop presets directly onto folders, or use the quick Move-to-Folder menu. Built-in Studio Presets are also organized into collapsible category folders.
  - **Zero-Lag WebGL2 Live Hover Preview (`DevelopViewport.tsx` + Navigator Mini Preview):** Hovering any preset instantly previews the look on BOTH the main Develop viewport (with a floating preview badge) and a live Navigator-style mini preview canvas at the top of the Left Presets panel — without modifying undo history or disk sidecars (with a 1-click Hover toggle).
- **Completed in `v0.2.2`:**
  - **Fixed Windows `DirectML.dll` `0xc0000005` Crash on AI Denoise (SCUNet):** Configured mandatory DirectML session options (`with_memory_pattern(false)`, `with_parallel_execution(false)`), applied fixed symbolic dimension overrides (`batch=1, height=512, width=512`) with constant 512×512 tile padding, added global ONNX inference serialization + preview dedup lock, and added automatic CPU fallback on GPU runtime errors.
  - **Fixed MobileSAM Click-to-Mask Input Schema:** Updated `run_mobilesam_points` to pass the rank-3 `[H, W, 3]` raw `0..255` tensor expected by `Acly/MobileSAM` with fixed encoder dimension overrides and CPU decoder, verified end-to-end along with SCUNet and BiRefNet Lite.
  - **Added AI Accelerator Toggle (`Auto (GPU)` vs `CPU (Safe)`)** in the AI Models modal, persisted to `%LOCALAPPDATA%/KehysRAW/settings.json`.
  - **Added Persistent Diagnostic & Native Crash Logging (`src-tauri/src/logger.rs`):** Writes timestamped logs, Rust panics (with backtrace), and native Windows SEH exceptions (`SetUnhandledExceptionFilter`) to `%LOCALAPPDATA%/KehysRAW/logs/kehys.log`, with an in-app **Diagnostic Logs** viewer and **Open Log Folder** button in the AI Models modal.
- **Completed in `v0.2.0` / `v0.2.1`:**
  - Full Lightroom keyboard navigation (`Esc` smart back/unzoom, 2D Browse grid arrows, Develop filmstrip arrows, `Enter`/`Space`/`Z`/`+`/`-`/`0`/`R`/`H`/`B`/`S`/`\`).
  - Disk-backed Preset Saving System (`%LOCALAPPDATA%/KehysRAW/presets/*.kehys-preset.json`) with selective parameter checkboxes, groups, update, delete, import/export, and Browse batch apply.
  - Non-destructive 8-handle Crop Box with aspect-ratio lock, `Enter`/double-click commit, and automatic zoom-to-fit.
  - Modern Mask Brush ergonomics (`Scroll`/`Ctrl+Scroll` Size, `Shift+Scroll` Feather, `Alt+Scroll` Flow, `Alt`-hold temporary eraser, dual-ring feather cursor, floating HUD).
  - True-original Before/After shader bypass (including AI Denoise) + pixel-aligned draggable Split Compare curtain (`S`).
  - Real Windows drive volume labels + account-free Hugging Face AI Model downloader with MB/s progress, inline errors, cancel, and ETag update checking.
- **Completed Since Initial Test Run (Browse Performance & Folder UX):**
  - Replaced synchronous protocol & 6-connection WebView bottleneck with **asynchronous `kehys://` protocol** + **all-CPU-core batched `rayon` thumbnail worker** (`src-tauri/src/thumb_worker.rs`) that processes ONLY the active folder in batches (`clamp(num_threads, 12..32)`) and cancels immediately on folder switch.
  - Added **Tier-1 Fast RAW Header JPEG Extractor** (`extract_fast_raw_header_preview` in `media.rs`) reading only the first 3.5 MB (never reading full 50 MB RAWs or demosaicing for Browse thumbnails) + extracting EXIF from the same buffer.
  - Eliminated subfolder diving in `list_subfolders` & `scan_folder_media` (strictly current folder only, lazy chevrons).
  - Added **Folder Favorites** (pin/unpin star, persisted in `localStorage`) + **non-recursive per-folder item count badges**.
  - Added **animated shimmer skeleton cards** + **live batched progress bar** (`completed / total • N threads`) in Browse grid.
  - Enabled `[profile.dev.package."*"] opt-level = 3` in `src-tauri/Cargo.toml` so `image`, `zune-jpeg`, `rawler`, and `rayon` run at full native `-O3` speed even in `.\run-dev.ps1`.
  - Fixed thumbnail batch `jobId` race condition (synchronous client `jobId` passed to `cmd_start_folder_thumbs`) and CSS `.photo-thumb-box` flex collapse (`grid-auto-rows: max-content`, `min-height: 110px`, `flex-shrink: 0`) so thumbnails render reliably at full 4:3 aspect ratio.
  - Added **Per-Slider Develop ★ Favorites** accordion at top of Develop (`DevelopRightPanel.tsx` + `SliderRow.tsx`): pin/unpin ANY individual control (e.g. Exposure, Contrast, Clarity, Vignette, AI Denoise, Sharpening, B&W, Straighten) and reorder ↑↓, persisted in `localStorage`.
- **Important Windows Build Note:** Windows Defender Controlled Folder Access (`CFA: 1`) protects `C:\Users\Murder\Documents\`. Local builds can set `src-tauri/.cargo/config.toml` (gitignored) to place Cargo target artifacts outside `Documents`.
- **How to Launch Right Now:** Run `.\run-dev.ps1` from the workspace root (or run the compiled binary directly after `vite build`).
- **How to Resume in a Future Session:**
  1. Read this `PLAN.md` and check Phase 6 unchecked `[ ]` items below.
  2. Verify baseline: `node .\node_modules\vite\bin\vite.js build` and `cd src-tauri; cargo test --locked`.
  3. Continue with interactive crop-box handles on canvas, spot healing / clone stamp brush, AI model live testing with real RAW photos, and release packaging (`npm run tauri build`).

---

## Architecture & Language Decision

**Chosen Stack: Multi-Language Native Desktop — Rust + Tauri v2 + TypeScript/React + WebGL2 + ONNX Runtime**

Why this beats plain Python (and pure-Rust UI):
1. **Rust Core (`src-tauri/`)**:
   - **Zero-catalog filesystem engine**: Native OS folder traversal (`fs_browser.rs`), parallel RAW embedded-JPEG thumbnail extraction (`rawler 0.8` + `kamadak-exif` + `rayon`), instant disk LRU cache (`%LOCALAPPDATA%/KehysRAW`), disposable at any time.
   - **32-bit float non-destructive imaging pipeline (`pipeline.rs`)**: Full RAW demosaicing (CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF) + JPEG/PNG/TIFF/WebP decode, exact float32 edit pipeline mirroring the GPU shader for full-resolution batch export (`export.rs`: JPEG, PNG, 8/16-bit TIFF, WebP).
   - **Native Local AI (`ort 2.0` ONNX Runtime with DirectML GPU / CPU fallback)**:
     - **AI Denoise (`denoise.rs`)**: `SCUNet` blind real-world photo denoising (`scunet_color_real_psnr.onnx` & `scunet_color_real_gan.onnx`) with 512×512 raised-cosine overlap-tile blending + instant offline edge-aware YCbCr bilateral denoise.
     - **AI Masking (`ai_mask.rs`)**: `BiRefNet_lite` (AI Subject/Background), `SegFormer-B2 ADE20K` (AI Sky/Water/Foliage/Architecture/Person), `MobileSAM` (AI Super Select click-to-mask with `+`/`-` points), plus morphological expand/contract & feather refinement.
   - **Non-destructive Sidecars (`sidecar.rs`)**: Edits, ratings, flags, color labels, and mask layers saved as `<filename>.kehys.json` next to each photo (AI mask PNGs stored in sibling `.kehys-masks/`). Move/rename folders freely in Windows Explorer!
2. **TypeScript + React + WebGL2 Frontend (`src/`)**:
   - Hosted inside **Tauri v2** (native Windows Edge WebView2 — tiny footprint).
   - **WebGL2 3-Pass Ping-Pong Shader Engine (`src/gl/DevelopEngine.ts`)**: 60fps real-time Develop sliders, Tone Curve 1D LUT texture, 8-band HSL, 3-way Color Grading, unlimited Local Mask Layers (Linear, Radial, Brush/Eraser, Luminosity Range, Color Range, AI PNG masks), Clarity/Dynamic Contrast/Orton Glow, Vignette, Film Grain, Edge-Masked Sharpening, Clipping Warnings (`J`), Ruby Mask Overlay (`O`), Before/After Toggle (`\`) & Split-Screen Curtain, plus live RGB/Luminance Histogram.

---

## Master Feature Plan & Progress Checklist

### Phase 0: Environment & Scaffolding
- [x] Inspect host environment (Windows, MSVC 2022 BuildTools, Windows SDK, WebView2 verified)
- [x] Finalize architecture and create `PLAN.md` progress tracker
- [x] Install Rust toolchain (`rustc 1.100.1`, `cargo 1.100.1`) and portable Node.js LTS (`v22.14.0`)
- [x] Initialize Tauri v2 + Vite + React + TypeScript project structure + icons + CFA-safe build config
- [x] Verify clean `cargo check --locked`, `tsc --noEmit`, and `vite build`

### Phase 1: Catalog-Free Browse Module (Direct Filesystem)
- [x] **Rust FS Engine (`fs_browser.rs`)**: Drives & Quick Access (`Pictures`, `Desktop`, `Documents`, `Downloads`), lazy OS folder tree, refresh & native folder picker
- [x] **Fast Media Scanner**: Parallel (`rayon`) scan of RAW (`.cr2`, `.cr3`, `.nef`, `.arw`, `.dng`, `.raf`, `.orf`, `.rw2`, `.pef`, `.srw`, etc.) & standard formats (`.jpg`, `.png`, `.tif`, `.webp`, `.bmp`)
- [x] **Thumbnail & Preview Service (`media.rs`)**:
  - [x] Fast embedded-JPEG extraction from RAW files via `rawler::rawsource::RawSource` with fallback to `RawDevelop` demosaic
  - [x] Disk-cached thumbnails & high-res 2048px Develop previews (`%LOCALAPPDATA%/KehysRAW`) with LRU memory cache
  - [x] Custom `kehys://` (`http://kehys.localhost/...` / `kehys://localhost/...`) protocol streaming binary JPEG/PNG directly to UI
- [x] **EXIF & Metadata Reader**: Camera model, lens, focal length, aperture, shutter speed, ISO, capture date, orientation, dimensions
- [x] **Sidecar Persistence (`sidecar.rs`)**: Atomic `.kehys.json` auto-save/load for edits, ratings (0–5), pick/reject flags, color labels, and mask layers
- [x] **Browse UI (`FolderTree.tsx`, `PhotoGrid.tsx`, `BrowseInspector.tsx`)**:
  - [x] Folder tree + Quick Access + Filter bar (Search, Min Stars, Flag, Color Label, RAW Only, Sort, Thumbnail Size)
  - [x] Multi-select (`Ctrl`/`Shift`), Copy/Paste Develop settings (`Ctrl+Shift+C`/`V`), keyboard culling (`1-5`, `6-9`, `P`/`X`/`U`, `G`/`D`)

### Phase 2: Develop Engine (60fps WebGL2 + Exact Rust Parity)
- [x] **Shared EditRecipe Schema** (`src/types/edit.ts` + `src-tauri/src/recipe.rs`) + Undo/Redo history stack (`Ctrl+Z`/`Ctrl+Y`)
- [x] **WebGL2 Real-Time Develop Pipeline (`src/gl/DevelopEngine.ts`)**:
  - [x] Basic Tone & Color: Temperature, Tint, Exposure (`±5 EV`), Contrast, Highlights, Shadows, Whites, Blacks, **Brilliance AI**
  - [x] Presence: Texture, Clarity, Dehaze, Vibrance, Saturation
  - [x] Interactive Tone Curve (`ToneCurveEditor.tsx` + monotone Fritsch-Carlson spline LUT `curveLut.ts`) for RGB/R/G/B
  - [x] 8-band HSL Selective Color Mixer
  - [x] 3-Way Color Grading Wheels (`ColorWheelControl.tsx`: Shadows / Midtones / Highlights + Luminance + Balance)
  - [x] Effects Stack: B&W Conversion, Dynamic Contrast, Orton Glow, Vignette, Film Grain
  - [x] Detail: Classical GPU/CPU Luminance & Color Denoise, Edge-Masked Unsharp Mask Sharpening
  - [x] Crop & Transform: Rotate 90°, Flip H/V, Straighten (`±45°`), Crop Zoom, Horizontal & Vertical Perspective Keystone
- [x] **Develop UI (`DevelopViewport.tsx`, `HistogramPanel.tsx`, `DevelopRightPanel.tsx`)**:
  - [x] Live RGB + Luminance Histogram with Shadow/Highlight Clipping warning toggles (`J`)
  - [x] Zoom (`Fit` / `150%` / `250%` / scroll wheel) & Pan
  - [x] Before/After Toggle (`\`) & draggable Split-Screen Curtain
  - [x] 11 Built-in Pro Presets + Save Custom Presets + Bottom Filmstrip

### Phase 3: Non-Destructive Local Adjustments & Masking
- [x] **Unlimited Mask Layer Stack**: Independent per-layer Tone/Color/Clarity/Dehaze/Sharpness sliders, Opacity, Invert, Enable/Disable toggle
- [x] **Geometric & Manual Masks (`maskRasterizer.ts` + `DevelopViewport.tsx`)**:
  - [x] Linear Gradient (click & drag on canvas)
  - [x] Radial Gradient (click center & drag ellipse)
  - [x] Adjustment Brush & Eraser (live circular brush cursor, Size/Feather/Flow controls, stored as vector strokes in sidecar)
- [x] **Parametric Masks (Full-Res GPU Shader)**:
  - [x] Luminosity Range Mask (Min / Max / Feather)
  - [x] Color Range Mask (Target Hue / Hue Range / Saturation Min / Feather)
- [x] **Ruby Mask Overlay (`O`)**

### Phase 4: Free Local AI Models (AI Denoise & AI Masking via ONNX Runtime)
- [x] **Model Manager UI & Streaming Downloader (`models.rs`, `AiModelsModal.tsx`)**:
  - [x] Local registry in `%LOCALAPPDATA%/KehysRAW/models` with Hugging Face streaming download + live progress bar + Delete
  - [x] DirectML (DX12 GPU) + CPU fallback configured via `ort = 2.0.0-rc.10`
- [x] **AI Noise Reduction (`denoise.rs`)**:
  - [x] `SCUNet` PSNR & GAN (`Heliosoph/scunet-onnx`) with 512×512 raised-cosine overlap-tile blending + live strength slider + offline edge-aware YCbCr fallback
- [x] **AI Masking (`ai_mask.rs`)**:
  - [x] One-click **AI Subject / Background** (`onnx-community/BiRefNet_lite-ONNX`)
  - [x] One-click **AI Sky / Water / Foliage / Architecture / Person** (`Xenova/segformer-b2-finetuned-ade-512-512`)
  - [x] Interactive **AI Super Select** click-to-mask (`Acly/MobileSAM`, left-click `+`, right-click `-`)
  - [x] Offline fast heuristic fallback when models aren't downloaded yet

### Phase 5: Full-Resolution Export Engine & Batch Queue
- [x] **Exact Rust Float32 Parallel Pipeline (`pipeline.rs`)**: Full-resolution sensor render matching WebGL2 math across RAW/AI Denoise/Geometry/Tone/Curves/HSL/Grading/Masks/Effects/Sharpen
- [x] **Batch Export Engine & Modal (`export.rs`, `ExportModal.tsx`)**:
  - [x] Formats: JPEG (quality 50–100), PNG (lossless), TIFF 8-bit, TIFF 16-bit archival, WebP
  - [x] Lanczos3 resizing (`original`, `long_edge`, `width`, `height`, `percent`) + Output Sharpening (Screen / Print)
  - [x] Custom naming tokens (`{orig}`, `{date}`, `{seq}`, `{camera}`), Subfolder, Conflict handling (`rename`/`overwrite`/`skip`)
  - [x] Built-in anti-aliased bitmap Text Watermark (position, opacity, size)
  - [x] Live progress bar & cancellation token (`cmd_cancel_export`)
- [x] **Unit Tests (`pipeline::tests`)**: Verified curve LUT monotonicity, sidecar roundtrip, full pipeline + mask render, and multi-format export (JPEG/PNG/16-bit TIFF/WebP)

### Phase 6: Next Session Polish, Visual QA & Packaging
- [x] Interactive visual on-canvas **Crop Box** drag handles (with aspect ratio locks: Free, Orig, 3:2, 4:5, 16:9, 1:1) & **Under-Image Crop + Horizon Leveling Shortcut Bar** (interactive draw-horizon-line ruler, live straighten slider with alignment grid, 90° rotate, flip, reset)
- [x] Draggable on-canvas Linear/Radial gradient pins (`v0.3.0`)
- [x] **Healing / Spot Removal Brush** (non-destructive `healSpots` circular patch cloning in WebGL2 + Rust export, `Q`, `v0.3.0`)
- [x] **Auto-Tone & Eyedropper White Balance** (histogram Auto Tone + click neutral grey point `W` on canvas, `v0.3.0`)
- [x] **Preset Amount Slider (0–200%)**, **Security Hardening Pass** (CSP, `kehys://` path scoping, updater URL/magic validation, `model_id` allowlist), & **Performance/Parity Pass** (ONNX session + MobileSAM embedding cache, WebGL2 uniform/LUT cache, O(W·H) running-sum blur, source-space mask warp, `vignetteRoundness`/`grainRoughness`, JPEG APP1 EXIF preservation, `tiff16` sharpen/watermark) (`v0.3.0`)
- [ ] **Live UI & AI End-to-End QA**: Test with real camera RAW files (CR2/CR3/NEF/ARW/DNG), download SCUNet/BiRefNet/SegFormer/MobileSAM via Model Manager, verify DirectML GPU speed & visual parity between WebGL2 preview and Rust full-res export
- [x] **Export Presets Save/Load** (`v0.2.9`)
- [x] **CI/Security (`v0.4.0`)**: Hardened `build.yml` for Windows disk/memory headroom (`CARGO_PROFILE_TEST_DEBUG=0`, `CARGO_INCREMENTAL=0`), added optional macOS signing secret hooks in `release.yml`, SHA-256 verification for GitHub Releases updater assets (`updater.rs`), and SHA-256 recording in Hugging Face `manifest.json` (`models.rs`)
- [x] **Pro Workflow Suite (`v0.4.0`)**: Named **Snapshots & History Stack** (stored in `.kehys.json`), **Lens Distortion & Lateral CA (R/C, B/Y)** optical corrections in WebGL2 + Rust, **Soft Proofing** matte-paper gamut toggle, **Side-by-Side Compare / Survey View**, **Batch Rename** (moves sidecars, virtual copies & masks), **Keyword/Tags & EXIF Search**, **XMP Sidecar Export/Import** (`crs:*`), and **PNG/Logo Image Watermark** export
- [x] **Color, Watermarks & Auto-Mask (`v0.4.1`)**: Edge-aware **Auto-Mask** brush (WebGL2 + Rust export parity), embedded ICC v2 **sRGB / Display P3 / Adobe RGB** `APP2` profiles on JPEG export, PNG `tEXt` camera/software metadata chunk on export, and PNG/JPEG logo watermark compositing on **16-bit TIFF** (`tiff16`)
- [ ] **Remaining Long-Term / External Items**:
  - Paid Authenticode (Windows) / Apple Developer code signing certificates (CI env hooks ready)
  - Linear-light scene-referred RAW pipeline
  - Full LensFun camera/lens profile database & auto-correction
  - True TTF/OTF font watermark rendering (bitmap text + PNG/JPEG logo supported now)
  - GPU full-res tiled export and live QA across real CR2/CR3/NEF/ARW/DNG files + ONNX GPU models
  - Refactoring monolithic `DevelopViewport.tsx` & `DevelopRightPanel.tsx` into smaller modules
- [x] **Windows Installer Packaging**: Built `Kehys RAW_0.1.0_x64-setup.exe` (10.28 MiB NSIS) & `Kehys RAW_0.1.0_x64_en-US.msi` (15.13 MiB) + automated GitHub Releases workflow (`.github/workflows/release.yml`) for Windows x64 + macOS Apple Silicon & Intel `.dmg`
