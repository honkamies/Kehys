import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Compass,
  CopyPlus,
  Crop,
  Eye,
  FlipHorizontal,
  FlipVertical,
  Hand,
  Maximize2,
  Pencil,
  RotateCcw,
  RotateCw,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import { buildMediaUrl, generateAiMask, saveEditedThumb } from '../../api/tauri';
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
    showMaskOverlay,
    setShowMaskOverlay,
    showClipping,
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

  // Brush / Gradient drag state
  const drawingMaskRef = useRef(false);
  const gradStartRef = useRef<{ x: number; y: number } | null>(null);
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

  // Load AI-denoised image when AI denoise is enabled
  useEffect(() => {
    if (!activePath || !engineRef.current) return;
    if (!recipe.aiDenoiseEnabled) {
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
  }, [activePath, recipe.aiDenoiseEnabled, recipe.aiDenoiseModel]);

  // Load any AI mask PNGs referenced in recipe.masks
  useEffect(() => {
    if (!activePath || !engineRef.current) return;
    for (const layer of recipe.masks) {
      for (const comp of layer.components) {
        if (comp.shape.kind === 'ai_mask') {
          const mid = comp.shape.maskId;
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            engineRef.current?.setAiMaskImage(mid, img);
            setImgVersion((v) => v + 1);
          };
          img.src = buildMediaUrl('mask', {
            path: activePath,
            id: mid,
            t: maskRefreshNonce,
          });
        }
      }
    }
  }, [activePath, recipe.masks, maskRefreshNonce]);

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
        const dataUrl = tc.toDataURL('image/jpeg', 0.85);
        setLiveThumb(capturePath, dataUrl);
        if (persistDisk) {
          saveEditedThumb(capturePath, dataUrl, 420).catch(() => {});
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
        let brushComp = layer.components.find((c) => c.shape.kind === 'brush');
        if (!brushComp) {
          brushComp = {
            id: `c_${Date.now()}`,
            op: 'add',
            shape: { kind: 'brush', strokes: [] },
          };
          layer.components.push(brushComp);
        }
        if (brushComp.shape.kind === 'brush') {
          brushComp.shape.strokes.push({
            points: [pt],
            radius: brushRadius,
            feather: brushFeather,
            flow: brushFlow,
            erase: isErase,
          });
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
        const brushComp = layer?.components.find((c) => c.shape.kind === 'brush');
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
            title="Draw Horizon Level Line"
          >
            <Compass size={14} />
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
          <button className={`btn ${zoom === 1.5 ? 'btn-active' : ''}`} onClick={() => setZoom(1.5)}>
            <ZoomIn size={12} /> 150%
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
            activeTool === 'mask_brush' || activeTool === 'mask_erase'
              ? 'none'
              : activeTool === 'mask_sam' || activeTool === 'horizon'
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
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerLeave={() => setCursorPos(null)}
        onWheel={(e) => {
          if (activeTool === 'crop') return;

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
          </div>
        )}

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

        {/* Pro Dual-Ring Brush Cursor (Outer = Size, Inner Dashed = Feather Core) */}
        {(activeTool === 'mask_brush' || activeTool === 'mask_erase') && cursorPos && canvasRef.current && (() => {
          const outerD = brushRadius * Math.min(canvasRef.current.clientWidth, canvasRef.current.clientHeight) * 2;
          const innerD = Math.max(4, outerD * (1 - Math.min(0.95, Math.max(0, brushFeather))));
          const isErasing = activeTool === 'mask_erase' ? !altHeld : altHeld;
          const ringColor = isErasing ? '#60a5fa' : '#f87171';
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

      {/* Bottom Filmstrip */}
      <div className="filmstrip">
        {mediaItems.map((m) => {
          const isAct = m.path === activePath;
          return (
            <div
              key={m.path}
              data-film-path={m.path}
              className={`film-item ${isAct ? 'active' : ''}`}
              onClick={() => selectPhoto(m.path)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (m.path !== activePath) selectPhoto(m.path);
                openPhotoContextMenu(e.clientX, e.clientY, m.path, [m.path]);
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
