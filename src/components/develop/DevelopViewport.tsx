import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Compass,
  CopyPlus,
  Crop,
  Eraser,
  Eye,
  FlipHorizontal,
  FlipVertical,
  Hand,
  Maximize2,
  Pencil,
  Pipette,
  RotateCcw,
  RotateCw,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import { buildMediaUrl, generateAiMask, getAutoMatchCurve, saveEditedThumb } from '../../api/tauri';
import { DevelopEngine } from '../../gl/DevelopEngine';
import { useAppStore } from '../../store/appStore';
import { createDefaultRecipe } from '../../types/edit';

type CropDragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';
type AspectPreset = 'free' | 'orig' | '3:2' | '4:5' | '16:9' | '1:1';

const ASPECT_PRESETS: { id: AspectPreset; label: string; ratio: number | null }[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: 'orig', label: 'Orig', ratio: -1 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '1:1', label: '1:1', ratio: 1 },
];

export const DevelopViewport: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<DevelopEngine | null>(null);
  const lastHistTime = useRef(0);
  const lastThumbCaptureRef = useRef(0);
  const liveThumbCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const persistThumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trailingThumbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    activePath,
    mediaItems,
    recipe,
    activeTool,
    setActiveTool,
    activeMaskId,
    brushRadius,
    brushFeather,
    brushFlow,
    brushAutoMask,
    showMaskOverlay,
    setShowMaskOverlay,
    showClipping,
    softProof,
    setSoftProof,
    focusPeaking,
    setFocusPeaking,
    selectedPaths,
    beforeAfterMode,
    setBeforeAfterMode,
    splitPos,
    setSplitPos,
    zoom,
    setZoom,
    setHistogram,
    updateRecipe,
    patchRecipe,
    commitHistoryPoint,
    selectPhoto,
    stepPhoto,
    createVirtualCopyForActive,
    renameVirtualCopyItem,
    deleteVirtualCopyItem,
    openPhotoContextMenu,
    maskRefreshNonce,
    bumpMaskRefresh,
    hoverPresetPreview,
    aiActivity,
    presetsSidebarOpen,
    developSidebarOpen,
    liveThumbs,
    thumbVersions,
    setLiveThumb,
    addHealSpot,
    removeHealSpot,
    setStatusMessage,
  } = useAppStore();

  const [loadingImg, setLoadingImg] = useState(false);
  const [imgVersion, setImgVersion] = useState(0);
  const [renamingVc, setRenamingVc] = useState(false);
  const [vcRenameDraft, setVcRenameDraft] = useState('');
  const activeItem = mediaItems.find((m) => m.path === activePath) ?? null;
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [draggingPan, setDraggingPan] = useState(false);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const panStart = useRef({ mx: 0, my: 0, px: 0, py: 0 });

  // Brush / Gradient / Heal / Pin drag state
  const drawingMaskRef = useRef(false);
  const activeBrushCompIdRef = useRef<string | null>(null);
  const gradStartRef = useRef<{ x: number; y: number } | null>(null);
  const pinDragRef = useRef<{
    layerId: string;
    compId: string;
    kind: 'linear_p0' | 'linear_p1' | 'linear_mid' | 'radial_center' | 'radial_rx' | 'radial_ry' | 'lighting_src';
    startX: number;
    startY: number;
    orig: Record<string, number>;
  } | null>(null);
  const [healRadius, setHealRadius] = useState(0.025);
  const [healCustomSrc, setHealCustomSrc] = useState<{ x: number; y: number } | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const [altHeld, setAltHeld] = useState(false);
  const [brushHud, setBrushHud] = useState<string | null>(null);
  const brushHudTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashBrushHud = (text: string) => {
    setBrushHud(text);
    if (brushHudTimer.current) clearTimeout(brushHudTimer.current);
    brushHudTimer.current = setTimeout(() => setBrushHud(null), 1100);
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Alt') setAltHeld(false);
    };
    const blur = () => setAltHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  // Crop & Horizon interactive state
  const [aspectPreset, setAspectPreset] = useState<AspectPreset>('free');
  const [aligningHorizon, setAligningHorizon] = useState(false);
  const [horizonLine, setHorizonLine] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [canvasBox, setCanvasBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [stageSize, setStageSize] = useState({ width: 900, height: 600 });
  const cropDragRef = useRef<{
    mode: CropDragMode;
    startX: number;
    startY: number;
    orig: { x: number; y: number; w: number; h: number };
  } | null>(null);

  const snapshot = () => commitHistoryPoint(structuredClone(recipe));

  // Measure stage & canvas rectangle so Crop/Horizon overlays and fit-to-stage sizing stay pixel-accurate
  const syncCanvasBox = () => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage) return;
    const sr = stage.getBoundingClientRect();
    setStageSize((prev) =>
      Math.abs(prev.width - sr.width) > 1 || Math.abs(prev.height - sr.height) > 1
        ? { width: sr.width, height: sr.height }
        : prev
    );
    if (!canvas) return;
    const cr = canvas.getBoundingClientRect();
    setCanvasBox({
      left: cr.left - sr.left,
      top: cr.top - sr.top,
      width: cr.width,
      height: cr.height,
    });
  };

  useEffect(() => {
    syncCanvasBox();
    const obs = new ResizeObserver(syncCanvasBox);
    if (stageRef.current) obs.observe(stageRef.current);
    if (canvasRef.current) obs.observe(canvasRef.current);
    return () => obs.disconnect();
  }, [imgVersion, zoom, pan, activeTool, recipe.crop.rotate90, presetsSidebarOpen, developSidebarOpen]);

  // Initialize WebGL2 engine once
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new DevelopEngine(canvas);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Keep active filmstrip thumbnail centered/visible when stepping with arrow keys
  useEffect(() => {
    if (!activePath) return;
    const el = document.querySelector(`[data-film-path="${CSS.escape(activePath)}"]`);
    el?.scrollIntoView({ inline: 'nearest', behavior: 'smooth' });
  }, [activePath]);

  // Load high-res Develop preview image whenever activePath changes
  useEffect(() => {
    if (!activePath || !engineRef.current) return;
    let cancelled = false;
    setLoadingImg(true);
    setPan({ x: 0, y: 0 });

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled || !engineRef.current) return;
      engineRef.current.setBaseImage(img);
      setLoadingImg(false);
      setImgVersion((v) => v + 1);
      // Load cached Auto-Matched RAW tone curve (computed right alongside preview JPEG)
      getAutoMatchCurve(activePath)
        .then((pts) => {
          if (cancelled || !engineRef.current) return;
          engineRef.current.setAutoMatchCurve(pts);
          setImgVersion((v) => v + 1);
        })
        .catch(() => {
          // Non-fatal: falls back to flat neutral RAW curve
        });
    };
    img.onerror = () => {
      if (!cancelled) {
        setLoadingImg(false);
        setStatusMessage(`Could not load preview for ${activePath}`);
      }
    };
    img.src = buildMediaUrl('preview', { path: activePath, size: 2048 });
    return () => {
      cancelled = true;
    };
  }, [activePath, setStatusMessage]);

  // Load shared AI-denoised texture when global AI denoise OR any enabled mask uses local denoise
  const anyMaskDenoise = recipe.masks.some(
    (m) => m.enabled && m.components.length > 0 && m.opacity > 0.1 && (m.adjustments.denoise ?? 0) > 0.5
  );
  const needAiDenoise = recipe.aiDenoiseEnabled || anyMaskDenoise;
  useEffect(() => {
    if (!activePath || !engineRef.current) return;
    if (!needAiDenoise) {
      engineRef.current.setAiDenoiseImage(null);
      setImgVersion((v) => v + 1);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled || !engineRef.current) return;
      engineRef.current.setAiDenoiseImage(img);
      setImgVersion((v) => v + 1);
    };
    img.src = buildMediaUrl('denoise', {
      path: activePath,
      model: recipe.aiDenoiseModel,
      size: 2048,
    });
    return () => {
      cancelled = true;
    };
  }, [activePath, needAiDenoise, recipe.aiDenoiseModel]);

  // Listen for Auto Tone trigger from DevelopRightPanel
  useEffect(() => {
    const onAutoTone = () => {
      const eng = engineRef.current;
      if (!eng) return;
      const auto = eng.computeAutoTone();
      if (!auto) return;
      commitHistoryPoint(structuredClone(useAppStore.getState().recipe));
      patchRecipe(auto);
      setStatusMessage(
        `Auto Tone applied (Exp ${(auto.exposure ?? 0) >= 0 ? '+' : ''}${auto.exposure}, Hi ${auto.highlights}, Sh +${auto.shadows}).`
      );
    };
    window.addEventListener('kehys-auto-tone', onAutoTone);
    return () => window.removeEventListener('kehys-auto-tone', onAutoTone);
  }, [commitHistoryPoint, patchRecipe, setStatusMessage]);

  // Load any AI mask PNGs referenced in recipe.masks (keyed strictly by mask IDs so slider drags never re-fetch!)
  const aiMaskIdsKey = recipe.masks
    .flatMap((l) => l.components.filter((c) => c.shape.kind === 'ai_mask').map((c) => (c.shape.kind === 'ai_mask' ? c.shape.maskId : '')))
    .filter(Boolean)
    .sort()
    .join('|');

  useEffect(() => {
    if (!activePath || !engineRef.current || !aiMaskIdsKey) return;
    let cancelled = false;
    const ids = aiMaskIdsKey.split('|').filter(Boolean);
    for (const mid of ids) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (cancelled || !engineRef.current) return;
        engineRef.current.setAiMaskImage(mid, img);
        setImgVersion((v) => v + 1);
      };
      img.src = buildMediaUrl('mask', {
        path: activePath,
        id: mid,
        t: maskRefreshNonce,
      });
    }
    return () => {
      cancelled = true;
    };
  }, [activePath, aiMaskIdsKey, maskRefreshNonce]);

  // Render WebGL2 frame whenever recipe, hover preset preview, or viewport state updates
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const effectiveRecipe = hoverPresetPreview ? hoverPresetPreview.recipe : recipe;
    const now = performance.now();
    const shouldHist = now - lastHistTime.current > 65;
    if (shouldHist) lastHistTime.current = now;

    const hist = engine.render(effectiveRecipe, {
      activeMaskId,
      showMaskOverlay,
      showClipping,
      softProof,
      focusPeaking,
      beforeAfterMode,
      splitPos,
      bypassCrop: activeTool === 'crop',
      computeHistogram: shouldHist,
    });
    if (hist) setHistogram(hist);

    // Mirror the live WebGL2 output into the Left Presets Navigator mini-preview canvas (~0.15ms)
    const srcCanvas = canvasRef.current;
    const miniCanvas = document.getElementById('kehys-preset-mini-canvas') as HTMLCanvasElement | null;
    if (srcCanvas && miniCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
      const mctx = miniCanvas.getContext('2d');
      if (mctx) {
        const mw = miniCanvas.width;
        const mh = miniCanvas.height;
        mctx.fillStyle = '#101010';
        mctx.fillRect(0, 0, mw, mh);
        const sAspect = srcCanvas.width / srcCanvas.height;
        const dAspect = mw / mh;
        let dw = mw;
        let dh = mh;
        let dx = 0;
        let dy = 0;
        if (sAspect > dAspect) {
          dh = Math.round(mw / sAspect);
          dy = Math.round((mh - dh) / 2);
        } else {
          dw = Math.round(mh * sAspect);
          dx = Math.round((mw - dw) / 2);
        }
        mctx.drawImage(srcCanvas, dx, dy, dw, dh);
      }
    }

    // Live Edited Thumbnail Capture: updates Develop filmstrip + Browse grid in real time (~0.3ms)
    if (
      activePath &&
      srcCanvas &&
      srcCanvas.width > 0 &&
      srcCanvas.height > 0 &&
      !hoverPresetPreview &&
      !loadingImg &&
      beforeAfterMode === 'off' &&
      !showMaskOverlay &&
      !showClipping &&
      !focusPeaking &&
      activeTool !== 'crop'
    ) {
      const capturePath = activePath;
      const captureLiveThumb = (persistDisk: boolean) => {
        const c = canvasRef.current;
        if (!c || c.width <= 0 || c.height <= 0) return;
        const maxSide = 360;
        const scale = Math.min(1, maxSide / Math.max(c.width, c.height));
        const tw = Math.max(1, Math.round(c.width * scale));
        const th = Math.max(1, Math.round(c.height * scale));
        if (!liveThumbCanvasRef.current) {
          liveThumbCanvasRef.current = document.createElement('canvas');
        }
        const tc = liveThumbCanvasRef.current;
        if (tc.width !== tw || tc.height !== th) {
          tc.width = tw;
          tc.height = th;
        }
        const tctx = tc.getContext('2d');
        if (!tctx) return;
        tctx.drawImage(c, 0, 0, tw, th);
        if (persistDisk) {
          const dataUrl = tc.toDataURL('image/jpeg', 0.85);
          setLiveThumb(capturePath, dataUrl);
          saveEditedThumb(capturePath, dataUrl, 420).catch(() => {});
        } else {
          // Async toBlob avoids stalling the main thread while dragging sliders!
          tc.toBlob(
            (blob) => {
              if (!blob) return;
              const objUrl = URL.createObjectURL(blob);
              setLiveThumb(capturePath, objUrl);
            },
            'image/jpeg',
            0.82
          );
        }
      };

      const elapsed = now - lastThumbCaptureRef.current;
      if (elapsed >= 110) {
        lastThumbCaptureRef.current = now;
        captureLiveThumb(false);
      }

      const canCaptureClean = () => {
        const st = useAppStore.getState();
        return (
          st.activePath === capturePath &&
          !st.hoverPresetPreview &&
          st.beforeAfterMode === 'off' &&
          !st.showMaskOverlay &&
          !st.showClipping &&
          !st.focusPeaking &&
          st.activeTool !== 'crop'
        );
      };

      if (trailingThumbTimerRef.current) clearTimeout(trailingThumbTimerRef.current);
      trailingThumbTimerRef.current = setTimeout(() => {
        const eng = engineRef.current;
        if (eng && canCaptureClean()) {
          eng.render(useAppStore.getState().recipe, {
            activeMaskId: null,
            showMaskOverlay: false,
            showClipping: false,
            beforeAfterMode: 'off',
            splitPos: 0.5,
            bypassCrop: false,
            computeHistogram: false,
          });
          captureLiveThumb(false);
        }
      }, 150);

      if (persistThumbTimerRef.current) clearTimeout(persistThumbTimerRef.current);
      persistThumbTimerRef.current = setTimeout(() => {
        const eng = engineRef.current;
        if (eng && canCaptureClean()) {
          eng.render(useAppStore.getState().recipe, {
            activeMaskId: null,
            showMaskOverlay: false,
            showClipping: false,
            beforeAfterMode: 'off',
            splitPos: 0.5,
            bypassCrop: false,
            computeHistogram: false,
          });
          captureLiveThumb(true);
        }
      }, 520);
    }

    requestAnimationFrame(syncCanvasBox);
  }, [
    activePath,
    recipe,
    hoverPresetPreview,
    loadingImg,
    presetsSidebarOpen,
    developSidebarOpen,
    imgVersion,
    activeMaskId,
    showMaskOverlay,
    showClipping,
    softProof,
    focusPeaking,
    beforeAfterMode,
    splitPos,
    activeTool,
    setHistogram,
    setLiveThumb,
  ]);

  const getNormCanvasCoords = (e: React.PointerEvent): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const applyAspectPreset = (preset: AspectPreset) => {
    setAspectPreset(preset);
    if (activeTool !== 'crop') {
      setZoom(0);
      setPan({ x: 0, y: 0 });
      setActiveTool('crop');
    }
    const spec = ASPECT_PRESETS.find((p) => p.id === preset);
    if (!spec || spec.ratio === null) return;

    const engine = engineRef.current;
    const rot = ((recipe.crop.rotate90 % 360) + 360) % 360;
    const imgW = engine ? (rot === 90 || rot === 270 ? engine.imageHeight : engine.imageWidth) : 3;
    const imgH = engine ? (rot === 90 || rot === 270 ? engine.imageWidth : engine.imageHeight) : 2;
    const imgAspect = imgW / Math.max(1, imgH);

    if (spec.ratio === -1) {
      // Original aspect ratio reset to full frame
      snapshot();
      patchRecipe({ crop: { ...recipe.crop, x: 0, y: 0, w: 1, h: 1 } });
      return;
    }

    const target = spec.ratio;
    let w = 1;
    let h = 1;
    if (target > imgAspect) {
      w = 1;
      h = imgAspect / target;
    } else {
      h = 1;
      w = target / imgAspect;
    }
    snapshot();
    patchRecipe({
      crop: {
        ...recipe.crop,
        x: (1 - w) / 2,
        y: (1 - h) / 2,
        w,
        h,
      },
    });
  };

  const startCropDrag = (mode: CropDragMode, e: React.PointerEvent) => {
    e.stopPropagation();
    const pt = getNormCanvasCoords(e);
    if (!pt) return;
    snapshot();
    cropDragRef.current = {
      mode,
      startX: pt.x,
      startY: pt.y,
      orig: { x: recipe.crop.x, y: recipe.crop.y, w: recipe.crop.w, h: recipe.crop.h },
    };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const updateCropDrag = (e: React.PointerEvent) => {
    const drag = cropDragRef.current;
    if (!drag) return;
    const pt = getNormCanvasCoords(e);
    if (!pt) return;
    const dx = pt.x - drag.startX;
    const dy = pt.y - drag.startY;
    const o = drag.orig;
    let { x, y, w, h } = o;
    const minSz = 0.08;

    if (drag.mode === 'move') {
      x = Math.min(1 - o.w, Math.max(0, o.x + dx));
      y = Math.min(1 - o.h, Math.max(0, o.y + dy));
    } else if (drag.mode === 'n') {
      const ny = Math.min(o.y + o.h - minSz, Math.max(0, o.y + dy));
      h = o.y + o.h - ny;
      y = ny;
    } else if (drag.mode === 's') {
      h = Math.min(1 - o.y, Math.max(minSz, o.h + dy));
    } else if (drag.mode === 'w') {
      const nx = Math.min(o.x + o.w - minSz, Math.max(0, o.x + dx));
      w = o.x + o.w - nx;
      x = nx;
    } else if (drag.mode === 'e') {
      w = Math.min(1 - o.x, Math.max(minSz, o.w + dx));
    } else if (drag.mode === 'nw') {
      const nx = Math.min(o.x + o.w - minSz, Math.max(0, o.x + dx));
      const ny = Math.min(o.y + o.h - minSz, Math.max(0, o.y + dy));
      w = o.x + o.w - nx;
      h = o.y + o.h - ny;
      x = nx;
      y = ny;
    } else if (drag.mode === 'ne') {
      const ny = Math.min(o.y + o.h - minSz, Math.max(0, o.y + dy));
      w = Math.min(1 - o.x, Math.max(minSz, o.w + dx));
      h = o.y + o.h - ny;
      y = ny;
    } else if (drag.mode === 'sw') {
      const nx = Math.min(o.x + o.w - minSz, Math.max(0, o.x + dx));
      w = o.x + o.w - nx;
      h = Math.min(1 - o.y, Math.max(minSz, o.h + dy));
      x = nx;
    } else if (drag.mode === 'se') {
      w = Math.min(1 - o.x, Math.max(minSz, o.w + dx));
      h = Math.min(1 - o.y, Math.max(minSz, o.h + dy));
    }

    // Maintain locked aspect ratio when an aspect preset (3:2, 4:5, 16:9, 1:1, Orig) is active
    if (drag.mode !== 'move' && aspectPreset !== 'free') {
      const spec = ASPECT_PRESETS.find((p) => p.id === aspectPreset);
      const engine = engineRef.current;
      const rot = ((recipe.crop.rotate90 % 360) + 360) % 360;
      const imgW = engine ? (rot === 90 || rot === 270 ? engine.imageHeight : engine.imageWidth) : 3;
      const imgH = engine ? (rot === 90 || rot === 270 ? engine.imageWidth : engine.imageHeight) : 2;
      const imgAspect = imgW / Math.max(1, imgH);
      const targetAspect = spec?.ratio === -1 ? imgAspect : spec?.ratio ?? null;
      if (targetAspect) {
        // normalized aspect = (w * imgAspect) / h = targetAspect => h = w * imgAspect / targetAspect
        if (drag.mode === 'n' || drag.mode === 's') {
          const nw = Math.min(1 - x, Math.max(minSz, (h * targetAspect) / imgAspect));
          w = nw;
          h = (w * imgAspect) / targetAspect;
        } else {
          const nh = (w * imgAspect) / targetAspect;
          if (y + nh <= 1) {
            h = nh;
          } else {
            h = 1 - y;
            w = (h * targetAspect) / imgAspect;
          }
        }
      }
    }

    patchRecipe({ crop: { ...recipe.crop, x, y, w, h } });
  };

  const handleStagePointerDown = async (e: React.PointerEvent) => {
    const stageRect = stageRef.current?.getBoundingClientRect();

    // Horizon Ruler Tool: drag line along a tilted horizon to auto-level
    if (activeTool === 'horizon' && stageRect) {
      const x = e.clientX - stageRect.left;
      const y = e.clientY - stageRect.top;
      setHorizonLine({ x0: x, y0: y, x1: x, y1: y });
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      return;
    }

    const pt = getNormCanvasCoords(e);
    if (!pt) return;

    // White Balance Eyedropper (W): click neutral grey/white surface to compute Temp & Tint
    if (activeTool === 'wb_picker' && engineRef.current) {
      e.preventDefault();
      const suv = engineRef.current.mapViewportToSourceUv(pt.x, pt.y, recipe, false);
      const rgb = engineRef.current.sampleSourceRgb(suv.x, suv.y, 2);
      if (rgb) {
        const [r, g, b] = rgb;
        const avg = Math.max(0.05, (r + g + b) / 3);
        const temp = Math.round(Math.max(-100, Math.min(100, ((b - r) / avg) * 165)));
        const tint = Math.round(Math.max(-100, Math.min(100, ((g - 0.5 * (r + b)) / avg) * 180)));
        snapshot();
        patchRecipe({ temperature: temp, tint });
        setStatusMessage(`White Balance sampled (Temp ${temp > 0 ? '+' : ''}${temp}, Tint ${tint > 0 ? '+' : ''}${tint}).`);
      }
      setActiveTool('hand');
      return;
    }

    // Spot Healing / Dust Removal (Q): Alt-click picks custom source, click heals spot
    if (activeTool === 'heal' && engineRef.current) {
      e.preventDefault();
      const suv = engineRef.current.mapViewportToSourceUv(pt.x, pt.y, recipe, false);
      if (e.altKey) {
        setHealCustomSrc({ x: suv.x, y: suv.y });
        setStatusMessage('Heal source point set — click a blemish or dust spot to heal.');
        return;
      }
      // Smart default clean sample offset just to the side of the blemish (stays inside frame)
      const dx = suv.x > 0.5 ? -healRadius * 2.4 : healRadius * 2.4;
      const dy = suv.y > 0.8 ? -healRadius * 1.6 : healRadius * 0.6;
      const srcX = healCustomSrc ? healCustomSrc.x : Math.min(0.99, Math.max(0.01, suv.x + dx));
      const srcY = healCustomSrc ? healCustomSrc.y : Math.min(0.99, Math.max(0.01, suv.y + dy));
      addHealSpot({
        id: `heal_${Date.now().toString(36)}`,
        dstX: suv.x,
        dstY: suv.y,
        srcX,
        srcY,
        radius: healRadius,
        feather: 0.45,
      });
      setHealCustomSrc(null);
      setStatusMessage('Heal spot added (Alt-click to choose custom source, or press Esc when done).');
      return;
    }

    // SAM Click-to-Mask (Super Select AI)
    if (activeTool === 'mask_sam' && activeMaskId && activePath) {
      e.preventDefault();
      const positive = e.button !== 2;
      const layer = recipe.masks.find((m) => m.id === activeMaskId);
      if (!layer) return;
      const aiComp = layer.components.find((c) => c.shape.kind === 'ai_mask' && c.shape.aiKind === 'object');
      const existingPts = aiComp && aiComp.shape.kind === 'ai_mask' ? aiComp.shape.points ?? [] : [];
      const nextPts = [...existingPts, { x: pt.x, y: pt.y, positive }];
      const maskId = aiComp && aiComp.shape.kind === 'ai_mask' ? aiComp.shape.maskId : `sam_${Date.now().toString(36)}`;

      setStatusMessage('Running Super Select AI mask…');
      try {
        const res = await generateAiMask({
          photoPath: activePath,
          maskId,
          aiKind: 'object',
          points: nextPts,
          expand: 0,
          feather: 2,
        });
        updateRecipe((r) => {
          const target = r.masks.find((m) => m.id === activeMaskId);
          if (!target) return r;
          const idx = target.components.findIndex((c) => c.shape.kind === 'ai_mask' && c.shape.aiKind === 'object');
          const shape = {
            kind: 'ai_mask' as const,
            aiKind: 'object' as const,
            maskId: res.maskId,
            feather: 2,
            expand: 0,
            points: nextPts,
          };
          if (idx >= 0) {
            target.components[idx].shape = shape;
          } else {
            target.components.push({ id: `c_${Date.now()}`, op: 'add', shape });
          }
          return r;
        }, true);
        bumpMaskRefresh();
        setStatusMessage(`Super Select ready (${res.engine}) — Left-click add, Right-click subtract.`);
      } catch (err) {
        setStatusMessage(`Super Select error: ${String(err)}`);
      }
      return;
    }

    // Brush / Eraser painting on active Mask Layer (holding Alt temporarily flips Brush <-> Eraser!)
    if ((activeTool === 'mask_brush' || activeTool === 'mask_erase') && activeMaskId) {
      drawingMaskRef.current = true;
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      const isErase = activeTool === 'mask_erase' ? !e.altKey : e.altKey;
      updateRecipe((r) => {
        const layer = r.masks.find((m) => m.id === activeMaskId);
        if (!layer) return r;
        const hasBaseMask = layer.components.some((c) => c.shape.kind !== 'brush');
        if (hasBaseMask && isErase) {
          // Subtract brush carves away ONLY the brushed area from Lighting/AI/Gradient/Range masks!
          let subComp = layer.components.find((c) => c.shape.kind === 'brush' && c.op === 'subtract');
          if (!subComp) {
            subComp = {
              id: `c_sub_${Date.now()}`,
              op: 'subtract',
              shape: { kind: 'brush', strokes: [] },
            };
            layer.components.push(subComp);
          }
          activeBrushCompIdRef.current = subComp.id;
          if (subComp.shape.kind === 'brush') {
            subComp.shape.strokes.push({
              points: [pt],
              radius: brushRadius,
              feather: brushFeather,
              flow: brushFlow,
              erase: false, // positive stroke inside a subtract component = erase region
              autoMask: brushAutoMask,
            });
          }
        } else {
          let brushComp = layer.components.find((c) => c.shape.kind === 'brush' && c.op !== 'subtract');
          if (!brushComp) {
            brushComp = {
              id: `c_${Date.now()}`,
              op: 'add',
              shape: { kind: 'brush', strokes: [] },
            };
            layer.components.push(brushComp);
          }
          activeBrushCompIdRef.current = brushComp.id;
          if (brushComp.shape.kind === 'brush') {
            brushComp.shape.strokes.push({
              points: [pt],
              radius: brushRadius,
              feather: brushFeather,
              flow: brushFlow,
              erase: hasBaseMask ? false : isErase,
              autoMask: brushAutoMask,
            });
          }
        }
        return r;
      }, true);
      return;
    }

    // Linear or Radial Gradient drag
    if ((activeTool === 'mask_linear' || activeTool === 'mask_radial') && activeMaskId) {
      drawingMaskRef.current = true;
      gradStartRef.current = pt;
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      updateRecipe((r) => {
        const layer = r.masks.find((m) => m.id === activeMaskId);
        if (!layer) return r;
        if (activeTool === 'mask_linear') {
          const existing = layer.components.find((c) => c.shape.kind === 'linear');
          if (existing && existing.shape.kind === 'linear') {
            existing.shape = { kind: 'linear', x0: pt.x, y0: pt.y, x1: pt.x + 0.01, y1: pt.y + 0.01 };
          } else {
            layer.components.push({
              id: `c_${Date.now()}`,
              op: 'add',
              shape: { kind: 'linear', x0: pt.x, y0: pt.y, x1: pt.x + 0.01, y1: pt.y + 0.01 },
            });
          }
        } else {
          const existing = layer.components.find((c) => c.shape.kind === 'radial');
          if (existing && existing.shape.kind === 'radial') {
            existing.shape = {
              kind: 'radial',
              cx: pt.x,
              cy: pt.y,
              rx: 0.02,
              ry: 0.02,
              rotation: 0,
              feather: 0.55,
              invert: false,
            };
          } else {
            layer.components.push({
              id: `c_${Date.now()}`,
              op: 'add',
              shape: {
                kind: 'radial',
                cx: pt.x,
                cy: pt.y,
                rx: 0.02,
                ry: 0.02,
                rotation: 0,
                feather: 0.55,
                invert: false,
              },
            });
          }
        }
        return r;
      }, true);
      return;
    }

    // Pan when zoomed in
    if (zoom > 0) {
      setDraggingPan(true);
      panStart.current = { mx: e.clientX, my: e.clientY, px: pan.x, py: pan.y };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    const stageRect = stageRef.current?.getBoundingClientRect();
    if (stageRect) {
      setCursorPos({ x: e.clientX - stageRect.left, y: e.clientY - stageRect.top });
    }

    if (horizonLine && stageRect) {
      setHorizonLine({
        ...horizonLine,
        x1: e.clientX - stageRect.left,
        y1: e.clientY - stageRect.top,
      });
      return;
    }

    if (cropDragRef.current) {
      updateCropDrag(e);
      return;
    }

    if (pinDragRef.current && engineRef.current) {
      const pd = pinDragRef.current;
      const pt = getNormCanvasCoords(e);
      if (!pt) return;
      const suv = engineRef.current.mapViewportToSourceUv(pt.x, pt.y, recipe, false);
      const d = pd.orig;
      updateRecipe((r) => {
        const layer = r.masks.find((m) => m.id === pd.layerId);
        const comp = layer?.components.find((c) => c.id === pd.compId);
        if (!comp) return r;
        if (comp.shape.kind === 'linear') {
          if (pd.kind === 'linear_p0') {
            comp.shape.x0 = suv.x;
            comp.shape.y0 = suv.y;
          } else if (pd.kind === 'linear_p1') {
            comp.shape.x1 = suv.x;
            comp.shape.y1 = suv.y;
          } else if (pd.kind === 'linear_mid') {
            const dx = suv.x - d.mx;
            const dy = suv.y - d.my;
            comp.shape.x0 = Math.min(1, Math.max(0, d.x0 + dx));
            comp.shape.y0 = Math.min(1, Math.max(0, d.y0 + dy));
            comp.shape.x1 = Math.min(1, Math.max(0, d.x1 + dx));
            comp.shape.y1 = Math.min(1, Math.max(0, d.y1 + dy));
          }
        } else if (comp.shape.kind === 'radial') {
          if (pd.kind === 'radial_center') {
            comp.shape.cx = Math.min(1, Math.max(0, suv.x));
            comp.shape.cy = Math.min(1, Math.max(0, suv.y));
          } else if (pd.kind === 'radial_rx') {
            comp.shape.rx = Math.min(0.9, Math.max(0.02, Math.abs(suv.x - comp.shape.cx)));
          } else if (pd.kind === 'radial_ry') {
            comp.shape.ry = Math.min(0.9, Math.max(0.02, Math.abs(suv.y - comp.shape.cy)));
          }
        } else if (comp.shape.kind === 'lighting' && pd.kind === 'lighting_src') {
          comp.shape.lx = Math.min(1.4, Math.max(-0.4, suv.x));
          comp.shape.ly = Math.min(1.4, Math.max(-0.4, suv.y));
        }
        return r;
      });
      return;
    }

    if (draggingSplit) {
      const pt = getNormCanvasCoords(e);
      if (pt) setSplitPos(pt.x);
      return;
    }

    if (draggingPan) {
      setPan({
        x: panStart.current.px + (e.clientX - panStart.current.mx),
        y: panStart.current.py + (e.clientY - panStart.current.my),
      });
      return;
    }

    if (!drawingMaskRef.current || !activeMaskId) return;
    const pt = getNormCanvasCoords(e);
    if (!pt) return;

    if (activeTool === 'mask_brush' || activeTool === 'mask_erase') {
      updateRecipe((r) => {
        const layer = r.masks.find((m) => m.id === activeMaskId);
        const targetId = activeBrushCompIdRef.current;
        const brushComp =
          (targetId ? layer?.components.find((c) => c.id === targetId) : null) ??
          layer?.components.find((c) => c.shape.kind === 'brush');
        if (brushComp && brushComp.shape.kind === 'brush' && brushComp.shape.strokes.length > 0) {
          const st = brushComp.shape.strokes[brushComp.shape.strokes.length - 1];
          const last = st.points[st.points.length - 1];
          if (!last || Math.hypot(last.x - pt.x, last.y - pt.y) > 0.004) {
            st.points.push(pt);
          }
        }
        return r;
      });
    } else if (activeTool === 'mask_linear' && gradStartRef.current) {
      const s = gradStartRef.current;
      updateRecipe((r) => {
        const layer = r.masks.find((m) => m.id === activeMaskId);
        const comp = layer?.components.find((c) => c.shape.kind === 'linear');
        if (comp && comp.shape.kind === 'linear') {
          comp.shape.x0 = s.x;
          comp.shape.y0 = s.y;
          comp.shape.x1 = pt.x;
          comp.shape.y1 = pt.y;
        }
        return r;
      });
    } else if (activeTool === 'mask_radial' && gradStartRef.current) {
      const s = gradStartRef.current;
      updateRecipe((r) => {
        const layer = r.masks.find((m) => m.id === activeMaskId);
        const comp = layer?.components.find((c) => c.shape.kind === 'radial');
        if (comp && comp.shape.kind === 'radial') {
          comp.shape.rx = Math.max(0.02, Math.abs(pt.x - s.x));
          comp.shape.ry = Math.max(0.02, Math.abs(pt.y - s.y));
        }
        return r;
      });
    }
  };

  const handleStagePointerUp = () => {
    if (horizonLine) {
      const dx = horizonLine.x1 - horizonLine.x0;
      const dy = horizonLine.y1 - horizonLine.y0;
      if (Math.hypot(dx, dy) > 12) {
        let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
        // Support dragging either left-to-right or right-to-left, or vertical lines
        if (deg > 90) deg -= 180;
        if (deg < -90) deg += 180;
        if (Math.abs(deg) > 45) {
          deg = deg > 0 ? deg - 90 : deg + 90;
        }
        const nextAngle = Math.max(-45, Math.min(45, +(recipe.crop.straighten - deg).toFixed(2)));
        snapshot();
        patchRecipe({ crop: { ...recipe.crop, straighten: nextAngle } });
        setStatusMessage(`Horizon leveled to ${nextAngle.toFixed(1)}°`);
      }
      setHorizonLine(null);
      setActiveTool('hand');
    }

    cropDragRef.current = null;
    pinDragRef.current = null;
    setDraggingPan(false);
    setDraggingSplit(false);
    drawingMaskRef.current = false;
    gradStartRef.current = null;
  };

  const cropModified =
    recipe.crop.straighten !== 0 ||
    recipe.crop.rotate90 !== 0 ||
    recipe.crop.flipH ||
    recipe.crop.flipV ||
    recipe.crop.w < 0.999 ||
    recipe.crop.h < 0.999 ||
    recipe.crop.x > 0.001 ||
    recipe.crop.y > 0.001;

  const horizonPreviewDeg = horizonLine
    ? (() => {
        let d = (Math.atan2(horizonLine.y1 - horizonLine.y0, horizonLine.x1 - horizonLine.x0) * 180) / Math.PI;
        if (d > 90) d -= 180;
        if (d < -90) d += 180;
        if (Math.abs(d) > 45) d = d > 0 ? d - 90 : d + 90;
        return -d;
      })()
    : 0;

  // Compute exact fit-to-stage dimensions so cropped regions always zoom up cleanly to fill 94% of the viewport
  const engine = engineRef.current;
  const rotDeg = ((recipe.crop.rotate90 % 360) + 360) % 360;
  const baseW = engine ? (rotDeg === 90 || rotDeg === 270 ? engine.imageHeight : engine.imageWidth) : 3;
  const baseH = engine ? (rotDeg === 90 || rotDeg === 270 ? engine.imageWidth : engine.imageHeight) : 2;
  const effW = activeTool === 'crop' ? baseW : baseW * Math.max(0.05, recipe.crop.w);
  const effH = activeTool === 'crop' ? baseH : baseH * Math.max(0.05, recipe.crop.h);
  const effAspect = effW / Math.max(1, effH);
  const maxStageW = Math.max(120, stageSize.width * 0.94);
  const maxStageH = Math.max(120, stageSize.height * 0.94);
  let fitW = maxStageW;
  let fitH = fitW / effAspect;
  if (fitH > maxStageH) {
    fitH = maxStageH;
    fitW = fitH * effAspect;
  }

  const canvasScaleStyle: React.CSSProperties =
    zoom === 0 || activeTool === 'crop'
      ? {
          width: `${Math.round(fitW)}px`,
          height: `${Math.round(fitH)}px`,
          display: 'block',
          boxShadow: '0 12px 48px rgba(0,0,0,0.65)',
        }
      : {
          width: `${Math.round(fitW)}px`,
          height: `${Math.round(fitH)}px`,
          display: 'block',
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          boxShadow: '0 12px 48px rgba(0,0,0,0.65)',
        };

  const getZoom100Scale = () => {
    const eng = engineRef.current;
    if (!eng || fitW <= 0) return 2.0;
    return Math.max(1.5, Math.min(5.0, +(effW / fitW).toFixed(2)));
  };

  const toggleZoom100AtClientPoint = (clientX?: number, clientY?: number) => {
    if (activeTool === 'crop') return;
    if (zoom > 0) {
      setZoom(0);
      setPan({ x: 0, y: 0 });
      return;
    }
    const targetScale = getZoom100Scale();
    if (clientX !== undefined && clientY !== undefined && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dx = clientX - (rect.left + rect.width / 2);
        const dy = clientY - (rect.top + rect.height / 2);
        setPan({ x: Math.round(-dx * (targetScale - 1)), y: Math.round(-dy * (targetScale - 1)) });
      }
    }
    setZoom(targetScale);
  };

  const zoom100Scale = getZoom100Scale();

  return (
    <section className="develop-center">
      {/* Top Develop Toolbar */}
      <div className="develop-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <button
            className={`btn btn-icon ${activeTool === 'hand' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setActiveTool('hand')}
            title="View / Pan Tool"
          >
            <Hand size={14} />
          </button>
          <button
            className={`btn btn-icon ${activeTool === 'crop' ? 'btn-active' : 'btn-ghost'}`}
            onClick={(e) => {
              e.currentTarget.blur();
              if (activeTool !== 'crop') {
                setZoom(0);
                setPan({ x: 0, y: 0 });
              }
              setActiveTool(activeTool === 'crop' ? 'hand' : 'crop');
            }}
            title="Interactive Crop Tool (R)"
          >
            <Crop size={14} />
          </button>
          <button
            className={`btn btn-icon ${activeTool === 'horizon' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setActiveTool(activeTool === 'horizon' ? 'hand' : 'horizon')}
            title="Draw Horizon Level Line (H)"
          >
            <Compass size={14} />
          </button>
          <button
            className={`btn btn-icon ${activeTool === 'wb_picker' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setActiveTool(activeTool === 'wb_picker' ? 'hand' : 'wb_picker')}
            title="White Balance Eyedropper (W)"
          >
            <Pipette size={14} />
          </button>
          <button
            className={`btn btn-icon ${activeTool === 'heal' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setActiveTool(activeTool === 'heal' ? 'hand' : 'heal')}
            title="Spot Healing / Dust Removal (Q)"
          >
            <Eraser size={14} />
          </button>

          <div style={{ width: 1, height: 18, background: 'var(--border)', margin: '0 3px' }} />

          <button
            className={`btn ${beforeAfterMode === 'toggle' ? 'btn-active' : ''}`}
            onMouseDown={(e) => {
              // Hold to peek at original if currently off; click also toggles
              if (e.button === 0 && beforeAfterMode === 'off') {
                e.currentTarget.dataset.peeking = '1';
                setBeforeAfterMode('toggle');
              }
            }}
            onClick={(e) => {
              e.currentTarget.blur();
              if (e.currentTarget.dataset.peeking === '1') {
                e.currentTarget.dataset.peeking = '';
                return;
              }
              setBeforeAfterMode(beforeAfterMode === 'toggle' ? 'off' : 'toggle');
            }}
            title="Compare Original vs Edited (\)"
          >
            <Columns2 size={13} />
            {beforeAfterMode === 'toggle' ? 'Original (ON)' : 'Original (\\)'}
          </button>
          <button
            className={`btn ${beforeAfterMode === 'split' ? 'btn-primary' : ''}`}
            onClick={(e) => {
              e.currentTarget.blur();
              setBeforeAfterMode(beforeAfterMode === 'split' ? 'off' : 'split');
            }}
            title="Interactive Split-Screen Compare Curtain — drag line across image (S)"
          >
            <SplitSquareHorizontal size={13} />
            Split Compare (S)
          </button>
          <button
            className={`btn ${showMaskOverlay ? 'btn-active' : ''}`}
            onClick={() => setShowMaskOverlay(!showMaskOverlay)}
            title="Toggle Ruby Mask Overlay (O)"
          >
            <Eye size={13} />
            Mask Overlay
          </button>
          <button
            className={`btn ${softProof ? 'btn-primary' : ''}`}
            onClick={() => setSoftProof(!softProof)}
            title="Toggle Soft Proofing (matte paper white/black point & gamut simulation)"
          >
            Soft Proof
          </button>
          <button
            className={`btn ${focusPeaking ? 'btn-primary' : ''}`}
            onClick={() => setFocusPeaking(!focusPeaking)}
            title="Toggle Optical Focus Peaking overlay (F) — highlights sharpest in-focus edges in green"
          >
            Focus Peak (F)
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button className="btn btn-icon btn-ghost" onClick={() => stepPhoto(-1)} title="Previous Photo (Left Arrow)">
            <ChevronLeft size={14} />
          </button>
          <button className="btn btn-icon btn-ghost" onClick={() => stepPhoto(1)} title="Next Photo (Right Arrow)">
            <ChevronRight size={14} />
          </button>

          <div style={{ width: 1, height: 18, background: 'var(--border)', margin: '0 2px' }} />

          <button
            className={`btn ${zoom === 0 ? 'btn-active' : ''}`}
            onClick={() => {
              setZoom(0);
              setPan({ x: 0, y: 0 });
            }}
          >
            <Maximize2 size={12} /> Fit
          </button>
          <button
            className={`btn ${Math.abs(zoom - zoom100Scale) < 0.05 ? 'btn-active' : ''}`}
            onClick={() => toggleZoom100AtClientPoint()}
            title="Toggle 100% actual pixels to check focus (or Double-Click the photo)"
          >
            <ZoomIn size={12} /> 100%
          </button>
          <button className={`btn ${zoom === 2.5 ? 'btn-active' : ''}`} onClick={() => setZoom(2.5)}>
            250%
          </button>
        </div>
      </div>

      {/* Main WebGL2 Viewport Stage */}
      <div
        ref={stageRef}
        className="viewport-stage"
        style={{
          cursor:
            activeTool === 'mask_brush' || activeTool === 'mask_erase' || activeTool === 'heal'
              ? 'none'
              : activeTool === 'mask_sam' || activeTool === 'horizon' || activeTool === 'wb_picker'
                ? 'crosshair'
                : zoom > 0 && activeTool !== 'crop'
                  ? 'grab'
                  : 'default',
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (activeTool === 'mask_sam' || !activePath) return;
          openPhotoContextMenu(e.clientX, e.clientY, activePath, [activePath]);
        }}
        onDoubleClick={(e) => {
          if (activeTool !== 'hand') return;
          toggleZoom100AtClientPoint(e.clientX, e.clientY);
        }}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerLeave={() => setCursorPos(null)}
        onWheel={(e) => {
          if (activeTool === 'crop') return;

          if (activeTool === 'heal') {
            e.preventDefault();
            const dir = e.deltaY < 0 ? 1 : -1;
            const next = Math.min(0.14, Math.max(0.006, +(healRadius + dir * 0.004).toFixed(3)));
            setHealRadius(next);
            flashBrushHud(`Heal ${Math.round(next * 100)}%`);
            return;
          }

          // Modern Mask Brush scroll controls:
          // - Wheel or Ctrl+Wheel: Brush Size
          // - Shift+Wheel: Brush Feather (Smoothness)
          // - Alt+Wheel: Brush Flow
          if (activeTool === 'mask_brush' || activeTool === 'mask_erase') {
            e.preventDefault();
            const dir = e.deltaY < 0 ? 1 : -1;
            const s = useAppStore.getState();
            if (e.shiftKey) {
              const nextF = Math.min(1, Math.max(0, +(s.brushFeather + dir * 0.06).toFixed(2)));
              s.setBrushParams({ feather: nextF });
              flashBrushHud(`Feather ${Math.round(nextF * 100)}%`);
            } else if (e.altKey) {
              const nextFl = Math.min(1, Math.max(0.05, +(s.brushFlow + dir * 0.05).toFixed(2)));
              s.setBrushParams({ flow: nextFl });
              flashBrushHud(`Flow ${Math.round(nextFl * 100)}%`);
            } else {
              const step = Math.max(0.005, s.brushRadius * 0.14);
              const nextR = Math.min(0.28, Math.max(0.008, +(s.brushRadius + dir * step).toFixed(3)));
              s.setBrushParams({ radius: nextR });
              flashBrushHud(`Size ${Math.round(nextR * 100)}%`);
            }
            return;
          }

          if (e.ctrlKey || zoom > 0) {
            e.preventDefault();
            const next = e.deltaY < 0 ? (zoom === 0 ? 1.5 : Math.min(4, zoom + 0.35)) : Math.max(0, zoom - 0.35);
            setZoom(next < 1.05 ? 0 : next);
            if (next < 1.05) setPan({ x: 0, y: 0 });
          }
        }}
      >
        <canvas ref={canvasRef} style={canvasScaleStyle} />

        {loadingImg && (
          <div
            style={{
              position: 'absolute',
              padding: '6px 14px',
              borderRadius: 6,
              background: 'rgba(18,18,18,0.86)',
              border: '1px solid var(--border)',
              color: 'var(--accent)',
              fontSize: 12,
            }}
          >
            Developing RAW / Preview…
          </div>
        )}

        {/* Live Preset Hover Preview Pill Badge */}
        {hoverPresetPreview && !loadingImg && !aiActivity && (
          <div className="preset-hover-badge">
            <span className="preset-hover-dot" />
            <span>Previewing Preset: <strong>{hoverPresetPreview.name}</strong></span>
            <span style={{ opacity: 0.65, fontSize: 10 }}>(Click to apply)</span>
          </div>
        )}

        {/* Animated AI Processing Overlay (SCUNet Denoise & AI Masking) */}
        {aiActivity && (
          <>
            {canvasBox.width > 0 && (
              <div
                className="ai-scan-frame"
                style={{
                  left: canvasBox.left,
                  top: canvasBox.top,
                  width: canvasBox.width,
                  height: canvasBox.height,
                }}
              >
                <div className="ai-scan-beam" />
              </div>
            )}
            <div className="ai-processing-card">
              <div className="ai-spinner-ring">
                <Sparkles size={15} style={{ color: 'var(--accent)' }} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 230 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-1)' }}>
                    {aiActivity.title}
                  </span>
                  {aiActivity.backend && (
                    <span className="badge badge-vc" style={{ fontSize: 9.5 }}>
                      {aiActivity.backend}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-2)' }}>
                  <span>{aiActivity.detail}</span>
                  {typeof aiActivity.percent === 'number' && (
                    <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)', fontWeight: 700 }}>
                      {aiActivity.percent}%
                    </span>
                  )}
                </div>
                <div className="ai-progress-track">
                  <div
                    className={`ai-progress-fill ${typeof aiActivity.percent === 'number' ? '' : 'indeterminate'}`}
                    style={
                      typeof aiActivity.percent === 'number'
                        ? { width: `${Math.max(4, aiActivity.percent)}%` }
                        : undefined
                    }
                  />
                </div>
              </div>
            </div>
          </>
        )}

        {/* Live Alignment Grid while dragging Horizon Slider */}
        {aligningHorizon && canvasBox.width > 0 && (
          <div
            style={{
              position: 'absolute',
              left: canvasBox.left,
              top: canvasBox.top,
              width: canvasBox.width,
              height: canvasBox.height,
              pointerEvents: 'none',
              border: '1px solid rgba(229,169,60,0.45)',
            }}
          >
            {[0.2, 0.333, 0.5, 0.666, 0.8].map((p) => (
              <React.Fragment key={p}>
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: `${p * 100}%`,
                    height: 1,
                    background: p === 0.5 ? 'rgba(229,169,60,0.75)' : 'rgba(255,255,255,0.28)',
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: `${p * 100}%`,
                    width: 1,
                    background: p === 0.5 ? 'rgba(229,169,60,0.55)' : 'rgba(255,255,255,0.22)',
                  }}
                />
              </React.Fragment>
            ))}
          </div>
        )}

        {/* Interactive On-Canvas Crop Box Overlay */}
        {activeTool === 'crop' && canvasBox.width > 0 && (
          <div
            style={{
              position: 'absolute',
              left: canvasBox.left,
              top: canvasBox.top,
              width: canvasBox.width,
              height: canvasBox.height,
              pointerEvents: 'none',
            }}
          >
            {/* Active Crop Rectangle */}
            <div
              onPointerDown={(e) => startCropDrag('move', e)}
              onPointerMove={updateCropDrag}
              onPointerUp={() => {
                cropDragRef.current = null;
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setActiveTool('hand');
                setStatusMessage('Crop applied (non-destructive — press R anytime to re-adjust).');
              }}
              style={{
                position: 'absolute',
                left: `${recipe.crop.x * 100}%`,
                top: `${recipe.crop.y * 100}%`,
                width: `${recipe.crop.w * 100}%`,
                height: `${recipe.crop.h * 100}%`,
                border: '1.5px solid #ffffff',
                boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.62)',
                cursor: 'move',
                pointerEvents: 'auto',
              }}
            >
              {/* Rule of Thirds lines */}
              <div style={{ position: 'absolute', left: '33.33%', top: 0, bottom: 0, width: 1, background: 'rgba(255,255,255,0.35)', pointerEvents: 'none' }} />
              <div style={{ position: 'absolute', left: '66.66%', top: 0, bottom: 0, width: 1, background: 'rgba(255,255,255,0.35)', pointerEvents: 'none' }} />
              <div style={{ position: 'absolute', top: '33.33%', left: 0, right: 0, height: 1, background: 'rgba(255,255,255,0.35)', pointerEvents: 'none' }} />
              <div style={{ position: 'absolute', top: '66.66%', left: 0, right: 0, height: 1, background: 'rgba(255,255,255,0.35)', pointerEvents: 'none' }} />

              {/* 4 Corner Drag Handles */}
              <div className="crop-handle" style={{ left: '0%', top: '0%', cursor: 'nwse-resize' }} onPointerDown={(e) => startCropDrag('nw', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
              <div className="crop-handle" style={{ left: '100%', top: '0%', cursor: 'nesw-resize' }} onPointerDown={(e) => startCropDrag('ne', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
              <div className="crop-handle" style={{ left: '0%', top: '100%', cursor: 'nesw-resize' }} onPointerDown={(e) => startCropDrag('sw', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
              <div className="crop-handle" style={{ left: '100%', top: '100%', cursor: 'nwse-resize' }} onPointerDown={(e) => startCropDrag('se', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />

              {/* 4 Edge Midpoint Handles */}
              <div className="crop-handle" style={{ left: '50%', top: '0%', width: 22, height: 7, cursor: 'ns-resize' }} onPointerDown={(e) => startCropDrag('n', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
              <div className="crop-handle" style={{ left: '50%', top: '100%', width: 22, height: 7, cursor: 'ns-resize' }} onPointerDown={(e) => startCropDrag('s', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
              <div className="crop-handle" style={{ left: '0%', top: '50%', width: 7, height: 22, cursor: 'ew-resize' }} onPointerDown={(e) => startCropDrag('w', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
              <div className="crop-handle" style={{ left: '100%', top: '50%', width: 7, height: 22, cursor: 'ew-resize' }} onPointerDown={(e) => startCropDrag('e', e)} onPointerMove={updateCropDrag} onPointerUp={() => { cropDragRef.current = null; }} />
            </div>
          </div>
        )}

        {/* Interactive Horizon Leveling Line SVG */}
        {horizonLine && (
          <svg
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              zIndex: 15,
            }}
          >
            <line
              x1={horizonLine.x0}
              y1={horizonLine.y0}
              x2={horizonLine.x1}
              y2={horizonLine.y1}
              stroke="#e5a93c"
              strokeWidth={2}
              strokeDasharray="6 3"
            />
            <circle cx={horizonLine.x0} cy={horizonLine.y0} r={4} fill="#e5a93c" />
            <circle cx={horizonLine.x1} cy={horizonLine.y1} r={4} fill="#e5a93c" />
            <text
              x={(horizonLine.x0 + horizonLine.x1) / 2 + 8}
              y={(horizonLine.y0 + horizonLine.y1) / 2 - 8}
              fill="#ffd27d"
              fontSize={12}
              fontWeight={700}
              style={{ textShadow: '0 1px 3px #000' }}
            >
              {horizonPreviewDeg >= 0 ? '+' : ''}
              {horizonPreviewDeg.toFixed(1)}°
            </text>
          </svg>
        )}

        {/* Active Tool Banner */}
        {activeTool !== 'hand' && (
          <div
            style={{
              position: 'absolute',
              top: 10,
              left: '50%',
              transform: 'translateX(-50%)',
              background: 'rgba(20,20,20,0.9)',
              border: '1px solid var(--accent)',
              borderRadius: 5,
              padding: '4px 12px',
              fontSize: 11,
              color: 'var(--accent)',
              pointerEvents: 'none',
              zIndex: 20,
            }}
          >
            {activeTool === 'mask_brush' &&
              'Mask Brush — Scroll / Ctrl+Scroll: Size • Shift+Scroll: Feather • Alt+Scroll: Flow • Hold Alt: Erase'}
            {activeTool === 'mask_erase' &&
              'Mask Eraser — Scroll / Ctrl+Scroll: Size • Shift+Scroll: Feather • Alt+Scroll: Flow • Hold Alt: Paint'}
            {activeTool === 'mask_linear' && 'Linear Gradient — Click & drag across photo'}
            {activeTool === 'mask_radial' && 'Radial Gradient — Click center & drag outward'}
            {activeTool === 'mask_sam' && 'Super Select AI — Left-click object (+), Right-click exclude (-)'}
            {activeTool === 'crop' && 'Crop Active — Drag corners or box, then click Done (or press R / Esc)'}
            {activeTool === 'horizon' && 'Horizon Level — Click & drag a line along a tilted horizon or vertical edge'}
            {activeTool === 'wb_picker' && 'White Balance Eyedropper — Click any neutral grey or white area to balance color'}
            {activeTool === 'heal' && 'Spot Heal — Click blemish to heal • Alt-Click to pick source • Scroll: Size • Esc: Done'}
          </div>
        )}

        {/* On-Canvas Heal Spot Pins & Delete Controls (shown when Heal tool is active) */}
        {activeTool === 'heal' && canvasBox.width > 0 && (recipe.healSpots?.length ?? 0) > 0 && (
          <div
            style={{
              position: 'absolute',
              left: canvasBox.left,
              top: canvasBox.top,
              width: canvasBox.width,
              height: canvasBox.height,
              pointerEvents: 'none',
              zIndex: 22,
            }}
          >
            {recipe.healSpots.map((sp) => {
              const crop = recipe.crop;
              const vx = (sp.dstX - crop.x) / Math.max(0.05, crop.w);
              const vy = (sp.dstY - crop.y) / Math.max(0.05, crop.h);
              if (vx < 0 || vx > 1 || vy < 0 || vy > 1) return null;
              const d = sp.radius * Math.min(canvasBox.width, canvasBox.height) * 2;
              return (
                <div
                  key={sp.id}
                  style={{
                    position: 'absolute',
                    left: `${vx * 100}%`,
                    top: `${vy * 100}%`,
                    width: Math.max(14, d),
                    height: Math.max(14, d),
                    transform: 'translate(-50%, -50%)',
                    borderRadius: '50%',
                    border: '1.5px dashed rgba(229,169,60,0.85)',
                    pointerEvents: 'auto',
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    title="Delete heal spot"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeHealSpot(sp.id);
                    }}
                    style={{
                      position: 'absolute',
                      top: -7,
                      right: -7,
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: 'rgba(18,18,18,0.9)',
                      border: '1px solid #ef4444',
                      color: '#ef4444',
                      fontSize: 9,
                      lineHeight: '10px',
                      padding: 0,
                      cursor: 'pointer',
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Draggable On-Canvas Gradient Pins for Active Linear & Radial Masks */}
        {activeMaskId &&
          activeTool !== 'crop' &&
          activeTool !== 'horizon' &&
          activeTool !== 'heal' &&
          activeTool !== 'wb_picker' &&
          canvasBox.width > 0 &&
          (() => {
            const activeLayer = recipe.masks.find((m) => m.id === activeMaskId);
            if (!activeLayer || !activeLayer.enabled) return null;
            const crop = recipe.crop;
            const toVp = (sx: number, sy: number) => ({
              x: (sx - crop.x) / Math.max(0.05, crop.w),
              y: (sy - crop.y) / Math.max(0.05, crop.h),
            });
            const startPin = (
              e: React.PointerEvent,
              compId: string,
              kind: 'linear_p0' | 'linear_p1' | 'linear_mid' | 'radial_center' | 'radial_rx' | 'radial_ry' | 'lighting_src',
              orig: Record<string, number>
            ) => {
              e.stopPropagation();
              snapshot();
              pinDragRef.current = { layerId: activeLayer.id, compId, kind, startX: e.clientX, startY: e.clientY, orig };
              (e.currentTarget as Element).setPointerCapture(e.pointerId);
            };
            return (
              <div
                style={{
                  position: 'absolute',
                  left: canvasBox.left,
                  top: canvasBox.top,
                  width: canvasBox.width,
                  height: canvasBox.height,
                  pointerEvents: 'none',
                  zIndex: 23,
                }}
              >
                {activeLayer.components.map((comp) => {
                  if (comp.shape.kind === 'linear') {
                    const p0 = toVp(comp.shape.x0, comp.shape.y0);
                    const p1 = toVp(comp.shape.x1, comp.shape.y1);
                    const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
                    const midSrc = { mx: (comp.shape.x0 + comp.shape.x1) / 2, my: (comp.shape.y0 + comp.shape.y1) / 2, x0: comp.shape.x0, y0: comp.shape.y0, x1: comp.shape.x1, y1: comp.shape.y1 };
                    return (
                      <React.Fragment key={comp.id}>
                        <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                          <line
                            x1={`${p0.x * 100}%`}
                            y1={`${p0.y * 100}%`}
                            x2={`${p1.x * 100}%`}
                            y2={`${p1.y * 100}%`}
                            stroke="rgba(229,169,60,0.85)"
                            strokeWidth={1.5}
                            strokeDasharray="5 4"
                          />
                        </svg>
                        <div
                          className="mask-pin-handle"
                          title="Drag start of gradient"
                          style={{ left: `${p0.x * 100}%`, top: `${p0.y * 100}%`, background: '#e5a93c' }}
                          onPointerDown={(e) => startPin(e, comp.id, 'linear_p0', midSrc)}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                        <div
                          className="mask-pin-handle center"
                          title="Drag to move gradient"
                          style={{ left: `${mid.x * 100}%`, top: `${mid.y * 100}%` }}
                          onPointerDown={(e) => startPin(e, comp.id, 'linear_mid', midSrc)}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                        <div
                          className="mask-pin-handle"
                          title="Drag end of gradient"
                          style={{ left: `${p1.x * 100}%`, top: `${p1.y * 100}%`, background: '#60a5fa' }}
                          onPointerDown={(e) => startPin(e, comp.id, 'linear_p1', midSrc)}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                      </React.Fragment>
                    );
                  }
                  if (comp.shape.kind === 'radial') {
                    const c = toVp(comp.shape.cx, comp.shape.cy);
                    const rx = toVp(comp.shape.cx + comp.shape.rx, comp.shape.cy);
                    const ry = toVp(comp.shape.cx, comp.shape.cy + comp.shape.ry);
                    return (
                      <React.Fragment key={comp.id}>
                        <div
                          style={{
                            position: 'absolute',
                            left: `${c.x * 100}%`,
                            top: `${c.y * 100}%`,
                            width: `${(Math.abs(rx.x - c.x) * 2) * 100}%`,
                            height: `${(Math.abs(ry.y - c.y) * 2) * 100}%`,
                            transform: 'translate(-50%, -50%)',
                            border: '1.5px dashed rgba(229,169,60,0.85)',
                            borderRadius: '50%',
                            pointerEvents: 'none',
                          }}
                        />
                        <div
                          className="mask-pin-handle center"
                          title="Drag to move radial mask"
                          style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%` }}
                          onPointerDown={(e) => startPin(e, comp.id, 'radial_center', {})}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                        <div
                          className="mask-pin-handle"
                          title="Drag to resize width"
                          style={{ left: `${rx.x * 100}%`, top: `${rx.y * 100}%`, cursor: 'ew-resize' }}
                          onPointerDown={(e) => startPin(e, comp.id, 'radial_rx', {})}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                        <div
                          className="mask-pin-handle"
                          title="Drag to resize height"
                          style={{ left: `${ry.x * 100}%`, top: `${ry.y * 100}%`, cursor: 'ns-resize' }}
                          onPointerDown={(e) => startPin(e, comp.id, 'radial_ry', {})}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                      </React.Fragment>
                    );
                  }
                  if (comp.shape.kind === 'lighting') {
                    const lp = toVp(comp.shape.lx, comp.shape.ly);
                    const ctr = toVp(0.5, 0.5);
                    return (
                      <React.Fragment key={comp.id}>
                        <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}>
                          <line
                            x1={`${lp.x * 100}%`}
                            y1={`${lp.y * 100}%`}
                            x2={`${ctr.x * 100}%`}
                            y2={`${ctr.y * 100}%`}
                            stroke="rgba(251, 191, 36, 0.65)"
                            strokeWidth="1.5"
                            strokeDasharray="5 4"
                          />
                          <circle
                            cx={`${ctr.x * 100}%`}
                            cy={`${ctr.y * 100}%`}
                            r="3"
                            fill="rgba(255,255,255,0.6)"
                          />
                        </svg>
                        <div
                          className="mask-pin-handle"
                          title="Drag light source position (edge/outside for dramatic low-angle side light)"
                          style={{
                            left: `${lp.x * 100}%`,
                            top: `${lp.y * 100}%`,
                            width: 24,
                            height: 24,
                            background: 'radial-gradient(circle, #fef08a 0%, #f59e0b 65%, rgba(245,158,11,0.25) 100%)',
                            border: '2px solid #fff',
                            boxShadow: '0 0 14px rgba(245, 158, 11, 0.9)',
                            cursor: 'grab',
                          }}
                          onPointerDown={(e) => startPin(e, comp.id, 'lighting_src', {})}
                          onPointerMove={handleStagePointerMove}
                          onPointerUp={handleStagePointerUp}
                        />
                      </React.Fragment>
                    );
                  }
                  return null;
                })}
              </div>
            );
          })()}

        {/* Split-Screen Draggable Compare Curtain (Pixel-Aligned to Image Canvas!) */}
        {beforeAfterMode === 'split' && canvasBox.width > 0 && (
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              setDraggingSplit(true);
              (e.currentTarget as Element).setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (!draggingSplit) return;
              const pt = getNormCanvasCoords(e);
              if (pt) setSplitPos(pt.x);
            }}
            onPointerUp={() => setDraggingSplit(false)}
            style={{
              position: 'absolute',
              top: canvasBox.top,
              height: canvasBox.height,
              left: canvasBox.left + splitPos * canvasBox.width,
              width: 24,
              transform: 'translateX(-50%)',
              cursor: 'ew-resize',
              zIndex: 25,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {/* Crisp vertical split line */}
            <div
              style={{
                width: 2,
                height: '100%',
                background: 'var(--accent)',
                boxShadow: '0 0 8px rgba(0,0,0,0.95)',
              }}
            />
            {/* Circular draggable ◀ ▶ grip handle */}
            <div
              style={{
                position: 'absolute',
                width: 30,
                height: 30,
                borderRadius: '50%',
                background: 'rgba(18, 18, 18, 0.9)',
                border: '2px solid var(--accent)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 2,
                boxShadow: '0 2px 10px rgba(0,0,0,0.85)',
                userSelect: 'none',
              }}
            >
              ◀▶
            </div>
            {/* ORIGINAL / EDITED labels */}
            <div
              style={{
                position: 'absolute',
                top: 10,
                right: 18,
                background: 'rgba(14,14,14,0.82)',
                border: '1px solid rgba(255,255,255,0.2)',
                padding: '2px 7px',
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: '#e6e6e6',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
              }}
            >
              BEFORE (ORIGINAL)
            </div>
            <div
              style={{
                position: 'absolute',
                top: 10,
                left: 18,
                background: 'rgba(14,14,14,0.82)',
                border: '1px solid rgba(229,169,60,0.55)',
                padding: '2px 7px',
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: 'var(--accent)',
                whiteSpace: 'nowrap',
                pointerEvents: 'none',
              }}
            >
              AFTER (EDITED)
            </div>
          </div>
        )}

        {/* Single-View Original Banner */}
        {focusPeaking && (
          <div
            style={{
              position: 'absolute',
              top: beforeAfterMode === 'toggle' ? 40 : 12,
              left: 16,
              background: 'rgba(10,20,12,0.88)',
              border: '1px solid rgba(46,255,107,0.75)',
              padding: '3px 9px',
              borderRadius: 4,
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.05em',
              color: '#4dff7f',
              pointerEvents: 'none',
              zIndex: 20,
            }}
          >
            FOCUS PEAKING ON (Optical Edges) — Press F to turn off
          </div>
        )}
        {beforeAfterMode === 'toggle' && (
          <div
            style={{
              position: 'absolute',
              top: 12,
              left: 16,
              background: 'rgba(14,14,14,0.85)',
              border: '1px solid rgba(255,255,255,0.25)',
              padding: '3px 9px',
              borderRadius: 4,
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.06em',
              color: '#fff',
              pointerEvents: 'none',
              zIndex: 20,
            }}
          >
            BEFORE (ORIGINAL) — Press \ to return
          </div>
        )}

        {/* Pro Dual-Ring Brush / Spot Heal Cursor (Outer = Size, Inner Dashed = Feather Core) */}
        {(activeTool === 'mask_brush' || activeTool === 'mask_erase' || activeTool === 'heal') && cursorPos && canvasRef.current && (() => {
          const isHeal = activeTool === 'heal';
          const activeR = isHeal ? healRadius : brushRadius;
          const activeF = isHeal ? 0.45 : brushFeather;
          const outerD = activeR * Math.min(canvasRef.current.clientWidth, canvasRef.current.clientHeight) * 2;
          const innerD = Math.max(4, outerD * (1 - Math.min(0.95, Math.max(0, activeF))));
          const isErasing = activeTool === 'mask_erase' ? !altHeld : altHeld;
          const ringColor = isHeal ? (altHeld ? '#38bdf8' : '#e5a93c') : isErasing ? '#60a5fa' : '#f87171';
          return (
            <div
              style={{
                position: 'absolute',
                left: cursorPos.x,
                top: cursorPos.y,
                width: outerD,
                height: outerD,
                borderRadius: '50%',
                border: `1.5px solid ${ringColor}`,
                boxShadow: '0 0 0 1px rgba(0,0,0,0.75)',
                transform: 'translate(-50%, -50%)',
                pointerEvents: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 30,
              }}
            >
              {/* Inner feather core ring */}
              <div
                style={{
                  width: innerD,
                  height: innerD,
                  borderRadius: '50%',
                  border: `1px dashed ${ringColor}`,
                  opacity: 0.78,
                }}
              />
              {/* Center + / - sign */}
              <span
                style={{
                  position: 'absolute',
                  color: ringColor,
                  fontSize: 12,
                  fontWeight: 700,
                  textShadow: '0 1px 2px #000',
                  lineHeight: 1,
                }}
              >
                {isErasing ? '−' : '+'}
              </span>
              {/* Live floating HUD pill when scrolling Size / Feather / Flow */}
              {brushHud && (
                <div
                  style={{
                    position: 'absolute',
                    top: '100%',
                    marginTop: 8,
                    background: 'rgba(18, 18, 18, 0.92)',
                    border: '1px solid var(--accent)',
                    color: 'var(--accent)',
                    padding: '2px 7px',
                    borderRadius: 4,
                    fontSize: 10.5,
                    fontFamily: 'var(--font-mono)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {brushHud}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* UNDER-IMAGE QUICK CROP & HORIZON SHORTCUT BAR */}
      <div className="under-image-bar">
        {/* Crop Controls */}
        <div className="under-bar-group">
          <button
            className={`btn ${activeTool === 'crop' ? 'btn-primary' : ''}`}
            style={{ padding: '3px 9px' }}
            onClick={(e) => {
              e.currentTarget.blur();
              if (activeTool !== 'crop') {
                setZoom(0);
                setPan({ x: 0, y: 0 });
                setActiveTool('crop');
              } else {
                setActiveTool('hand');
              }
            }}
            title="Toggle Interactive Crop Box (R) • Press Enter or Double-Click box to apply"
          >
            {activeTool === 'crop' ? <Check size={12} /> : <Crop size={12} />}
            {activeTool === 'crop' ? 'Done Crop (Enter)' : 'Crop (R)'}
          </button>

          <div style={{ display: 'flex', gap: 3 }}>
            {ASPECT_PRESETS.map((p) => (
              <button
                key={p.id}
                className={`aspect-chip ${aspectPreset === p.id && activeTool === 'crop' ? 'active' : ''}`}
                onClick={(e) => {
                  e.currentTarget.blur();
                  applyAspectPreset(p.id);
                }}
                title={`Crop Aspect ${p.label}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="under-bar-divider" />

        {/* Horizon Straighten & Leveling Ruler */}
        <div className="under-bar-group">
          <button
            className={`btn ${activeTool === 'horizon' ? 'btn-primary' : ''}`}
            style={{ padding: '3px 8px' }}
            onClick={() => setActiveTool(activeTool === 'horizon' ? 'hand' : 'horizon')}
            title="Draw a line on the photo to auto-level the horizon"
          >
            <Compass size={12} />
            Level Line
          </button>

          <span
            style={{ fontSize: 10.5, color: 'var(--text-2)', cursor: 'pointer', marginLeft: 2 }}
            title="Double-click to reset Horizon to 0°"
            onDoubleClick={() => {
              snapshot();
              patchRecipe({ crop: { ...recipe.crop, straighten: 0 } });
            }}
          >
            Horizon
          </span>
          <input
            type="range"
            className="lr-slider"
            style={{ width: 118 }}
            min={-45}
            max={45}
            step={0.1}
            value={recipe.crop.straighten}
            onPointerDown={() => {
              snapshot();
              setAligningHorizon(true);
            }}
            onPointerUp={() => setAligningHorizon(false)}
            onDoubleClick={() => {
              snapshot();
              patchRecipe({ crop: { ...recipe.crop, straighten: 0 } });
            }}
            onChange={(e) =>
              patchRecipe({ crop: { ...recipe.crop, straighten: parseFloat(e.target.value) } })
            }
          />
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 10.5,
              color: recipe.crop.straighten !== 0 ? 'var(--accent)' : 'var(--text-2)',
              minWidth: 42,
              textAlign: 'right',
              cursor: 'pointer',
            }}
            title="Double-click to reset Horizon"
            onDoubleClick={() => {
              snapshot();
              patchRecipe({ crop: { ...recipe.crop, straighten: 0 } });
            }}
          >
            {recipe.crop.straighten > 0 ? '+' : ''}
            {recipe.crop.straighten.toFixed(1)}°
          </span>
        </div>

        <div className="under-bar-divider" />

        {/* Quick Split Compare & Virtual Copy right under image */}
        <div className="under-bar-group">
          <button
            className={`btn ${beforeAfterMode === 'split' ? 'btn-primary' : ''}`}
            style={{ padding: '3px 8px' }}
            onClick={(e) => {
              e.currentTarget.blur();
              setBeforeAfterMode(beforeAfterMode === 'split' ? 'off' : 'split');
            }}
            title="Drag Before/After Split Curtain across the image (S)"
          >
            <SplitSquareHorizontal size={12} />
            Compare (S)
          </button>

          <button
            className="btn"
            style={{ padding: '3px 8px' }}
            onClick={(e) => {
              e.currentTarget.blur();
              createVirtualCopyForActive();
            }}
            title="Create Virtual Copy of this edit (Ctrl+' or Ctrl+Shift+D) — 0 bytes duplicated"
          >
            <CopyPlus size={12} />
            Virtual Copy
          </button>

          {activeItem?.isVirtualCopy && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {renamingVc ? (
                <>
                  <input
                    className="dark-input"
                    style={{ width: 110, padding: '2px 5px', fontSize: 10.5 }}
                    value={vcRenameDraft}
                    onChange={(e) => setVcRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && vcRenameDraft.trim()) {
                        renameVirtualCopyItem(activeItem.path, vcRenameDraft);
                        setRenamingVc(false);
                      }
                      if (e.key === 'Escape') setRenamingVc(false);
                    }}
                    autoFocus
                  />
                  <button
                    className="btn btn-primary"
                    style={{ padding: '2px 5px' }}
                    onClick={() => {
                      renameVirtualCopyItem(activeItem.path, vcRenameDraft);
                      setRenamingVc(false);
                    }}
                  >
                    <Check size={11} />
                  </button>
                </>
              ) : (
                <>
                  <span
                    className="badge badge-vc"
                    style={{ cursor: 'pointer' }}
                    title="Click to rename Virtual Copy"
                    onClick={() => {
                      setVcRenameDraft(activeItem.copyName || '');
                      setRenamingVc(true);
                    }}
                  >
                    VC: {activeItem.copyName || 'Copy'} <Pencil size={9} style={{ marginLeft: 3 }} />
                  </span>
                  <button
                    className="btn btn-icon btn-ghost"
                    style={{ width: 22, height: 22, color: 'var(--danger)' }}
                    title="Delete Virtual Copy (original photo untouched)"
                    onClick={() => deleteVirtualCopyItem(activeItem.path)}
                  >
                    <Trash2 size={11} />
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="under-bar-divider" />

        {/* Quick Rotate / Flip / Reset */}
        <div className="under-bar-group">
          <button
            className="btn btn-icon btn-ghost"
            style={{ width: 24, height: 24 }}
            title="Rotate 90° Counter-Clockwise"
            onClick={() => {
              snapshot();
              patchRecipe({
                crop: { ...recipe.crop, rotate90: (recipe.crop.rotate90 + 270) % 360 },
              });
            }}
          >
            <RotateCcw size={12} />
          </button>
          <button
            className="btn btn-icon btn-ghost"
            style={{ width: 24, height: 24 }}
            title="Rotate 90° Clockwise"
            onClick={() => {
              snapshot();
              patchRecipe({
                crop: { ...recipe.crop, rotate90: (recipe.crop.rotate90 + 90) % 360 },
              });
            }}
          >
            <RotateCw size={12} />
          </button>
          <button
            className={`btn btn-icon ${recipe.crop.flipH ? 'btn-active' : 'btn-ghost'}`}
            style={{ width: 24, height: 24 }}
            title="Flip Horizontal"
            onClick={() => {
              snapshot();
              patchRecipe({ crop: { ...recipe.crop, flipH: !recipe.crop.flipH } });
            }}
          >
            <FlipHorizontal size={12} />
          </button>
          <button
            className={`btn btn-icon ${recipe.crop.flipV ? 'btn-active' : 'btn-ghost'}`}
            style={{ width: 24, height: 24 }}
            title="Flip Vertical"
            onClick={() => {
              snapshot();
              patchRecipe({ crop: { ...recipe.crop, flipV: !recipe.crop.flipV } });
            }}
          >
            <FlipVertical size={12} />
          </button>
          {cropModified && (
            <button
              className="btn btn-ghost"
              style={{ padding: '2px 6px', fontSize: 10.5, color: 'var(--accent)' }}
              onClick={() => {
                snapshot();
                patchRecipe({ crop: createDefaultRecipe().crop });
                setAspectPreset('free');
              }}
              title="Reset Crop, Horizon & Rotation"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Bottom Filmstrip (Ctrl+Click multi-select supported for Batch Export & Focus Peak check) */}
      <div className="filmstrip">
        {mediaItems.map((m) => {
          const isAct = m.path === activePath;
          const isSel = selectedPaths.includes(m.path);
          return (
            <div
              key={m.path}
              data-film-path={m.path}
              className={`film-item ${isAct ? 'active' : ''} ${isSel && !isAct ? 'selected' : ''}`}
              style={isSel && !isAct ? { outline: '2px solid rgba(229,169,60,0.65)', outlineOffset: -2 } : undefined}
              onClick={(e) => selectPhoto(m.path, e.ctrlKey || e.metaKey, e.shiftKey)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const targets = isSel && selectedPaths.length > 1 ? selectedPaths : [m.path];
                if (!isSel) selectPhoto(m.path);
                openPhotoContextMenu(e.clientX, e.clientY, m.path, targets);
              }}
              title={m.isVirtualCopy ? `${m.name} (Virtual Copy: ${m.copyName || 'Copy'})` : m.name}
            >
              <img
                src={
                  liveThumbs[m.path] ||
                  buildMediaUrl('thumb', {
                    path: m.path,
                    size: 420,
                    v: thumbVersions[m.path] || 0,
                  })
                }
                alt={m.name}
                loading="lazy"
                decoding="async"
              />
              {m.isVirtualCopy && (
                <span className="film-vc-badge" title={m.copyName || 'Virtual Copy'}>
                  VC
                </span>
              )}
              {m.hasSidecar && !m.isVirtualCopy && (
                <span
                  style={{
                    position: 'absolute',
                    bottom: 3,
                    right: 3,
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: '#74d9a8',
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
