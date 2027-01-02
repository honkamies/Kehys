import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  ChevronLeft,
  ChevronRight,
  Circle,
  Cpu,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal,
  FlipVertical,
  Layers,
  Minus,
  MousePointerClick,
  Palette,
  PanelRightClose,
  Pipette,
  Plus,
  RotateCw,
  Sliders,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Wand2,
} from 'lucide-react';
import { generateAiMask, prepareAiDenoise } from '../../api/tauri';
import { useAppStore } from '../../store/appStore';
import {
  createDefaultRecipe,
  type HslBand,
  type LocalAdjustments,
} from '../../types/edit';
import { Accordion } from '../ui/Accordion';
import { SliderRow } from '../ui/SliderRow';
import { ColorWheelControl } from './ColorWheelControl';
import { HistogramPanel } from './HistogramPanel';
import { ToneCurveEditor } from './ToneCurveEditor';

const HSL_BANDS: { id: HslBand; label: string; color: string }[] = [
  { id: 'red', label: 'Red', color: '#ef4444' },
  { id: 'orange', label: 'Orange', color: '#f97316' },
  { id: 'yellow', label: 'Yellow', color: '#eab308' },
  { id: 'green', label: 'Green', color: '#22c55e' },
  { id: 'aqua', label: 'Aqua', color: '#06b6d4' },
  { id: 'blue', label: 'Blue', color: '#3b82f6' },
  { id: 'purple', label: 'Purple', color: '#a855f7' },
  { id: 'magenta', label: 'Magenta', color: '#ec4899' },
];

const DEV_FAV_KEY = 'kehys_develop_favorites_v1';
const DEFAULT_DEV_FAVORITES = [
  'exposure',
  'contrast',
  'clarity',
  'sharpenAmount',
  'vignetteAmount',
];

function loadDevFavorites(): string[] {
  try {
    const raw = localStorage.getItem(DEV_FAV_KEY);
    if (!raw) return DEFAULT_DEV_FAVORITES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : DEFAULT_DEV_FAVORITES;
  } catch {
    return DEFAULT_DEV_FAVORITES;
  }
}

export const DevelopRightPanel: React.FC = () => {
  const [dockTab, setDockTab] = useState<'develop' | 'masks'>('develop');
  const [hslMode, setHslMode] = useState<'h' | 's' | 'l'>('s');
  const [busyAi, setBusyAi] = useState<string | null>(null);
  const [devFavorites, setDevFavorites] = useState<string[]>(loadDevFavorites);

  const {
    activePath,
    mediaItems,
    recipe,
    patchRecipe,
    updateRecipe,
    commitHistoryPoint,
    activeTool,
    setActiveTool,
    activeMaskId,
    setActiveMaskId,
    addMaskLayer,
    removeMaskLayer,
    brushRadius,
    brushFeather,
    brushFlow,
    brushAutoMask,
    setBrushParams,
    showMaskOverlay,
    setShowMaskOverlay,
    aiModels,
    aiActivity,
    setAiActivity,
    setAiModelsModalOpen,
    bumpMaskRefresh,
    developSidebarOpen,
    setDevelopSidebarOpen,
    clearHealSpots,
    history,
    undo,
    addSnapshot,
    applySnapshot,
    deleteSnapshot,
    setStatusMessage,
  } = useAppStore();

  const [snapshotDraft, setSnapshotDraft] = useState('');
  const ctrlHeldRef = useRef(false);
  const draggingLocalSliderRef = useRef(false);
  const savedOverlayRef = useRef<boolean | null>(null);

  // Ensure the Ruby mask overlay never lingers after leaving the Develop panel (effects stay active!)
  useEffect(() => {
    if (dockTab !== 'masks') {
      ctrlHeldRef.current = false;
      draggingLocalSliderRef.current = false;
      savedOverlayRef.current = null;
      if (useAppStore.getState().showMaskOverlay) {
        setShowMaskOverlay(false);
      }
      const curTool = useAppStore.getState().activeTool;
      if (curTool.startsWith('mask_')) {
        setActiveTool('hand');
      }
    }
  }, [dockTab, setShowMaskOverlay, setActiveTool]);

  // Holding Ctrl in the Masks tab shows the Ruby Mask Overlay live (works while idle,
  // dragging the Sun/gradient pins, or dragging any mask-shaping slider!).
  useEffect(() => {
    if (dockTab !== 'masks') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Control' && !ctrlHeldRef.current) {
        ctrlHeldRef.current = true;
        if (savedOverlayRef.current === null) {
          savedOverlayRef.current = useAppStore.getState().showMaskOverlay;
        }
        setShowMaskOverlay(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control' && ctrlHeldRef.current) {
        ctrlHeldRef.current = false;
        if (draggingLocalSliderRef.current) {
          // Still dragging a slider without Ctrl -> hide overlay so user sees true photo
          setShowMaskOverlay(false);
        } else if (savedOverlayRef.current !== null) {
          setShowMaskOverlay(savedOverlayRef.current);
          savedOverlayRef.current = null;
        }
      }
    };
    const onBlur = () => {
      if (ctrlHeldRef.current) {
        ctrlHeldRef.current = false;
        if (!draggingLocalSliderRef.current && savedOverlayRef.current !== null) {
          setShowMaskOverlay(savedOverlayRef.current);
          savedOverlayRef.current = null;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [dockTab, setShowMaskOverlay]);

  useEffect(() => {
    return () => {
      if (useAppStore.getState().showMaskOverlay) {
        setShowMaskOverlay(false);
      }
    };
  }, [setShowMaskOverlay]);

  const snapshot = () => commitHistoryPoint(structuredClone(recipe));
  const def = createDefaultRecipe();
  // Dragging any mask slider auto-hides the Ruby overlay for true color — hold Ctrl to show live!
  const startLocalSliderDrag = () => {
    snapshot();
    draggingLocalSliderRef.current = true;
    if (savedOverlayRef.current === null) {
      savedOverlayRef.current = useAppStore.getState().showMaskOverlay;
    }
    setShowMaskOverlay(ctrlHeldRef.current);
    const finish = () => {
      draggingLocalSliderRef.current = false;
      if (ctrlHeldRef.current) {
        setShowMaskOverlay(true);
      } else if (savedOverlayRef.current !== null) {
        setShowMaskOverlay(savedOverlayRef.current);
        savedOverlayRef.current = null;
      }
    };
    window.addEventListener('pointerup', finish, { once: true });
    window.addEventListener('pointercancel', finish, { once: true });
  };
  const activeMask = recipe.masks.find((m) => m.id === activeMaskId) ?? null;
  const activeIsRaw = mediaItems.find((m) => m.path === activePath)?.isRaw ?? false;
  const autoMatchOn = recipe.autoMatchEnabled !== false;
  const autoMatchStrength = recipe.autoMatchStrength ?? 85;

  const saveDevFavorites = (next: string[]) => {
    setDevFavorites(next);
    try {
      localStorage.setItem(DEV_FAV_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const toggleDevFavorite = (id: string) => {
    if (devFavorites.includes(id)) {
      saveDevFavorites(devFavorites.filter((x) => x !== id));
    } else {
      saveDevFavorites([...devFavorites, id]);
    }
  };

  const moveDevFavorite = (id: string, delta: -1 | 1) => {
    const idx = devFavorites.indexOf(id);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= devFavorites.length) return;
    const next = [...devFavorites];
    [next[idx], next[target]] = [next[target], next[idx]];
    saveDevFavorites(next);
  };

  const setLocalAdj = <K extends keyof LocalAdjustments>(key: K, val: number) => {
    if (!activeMaskId) return;
    updateRecipe((r) => {
      const layer = r.masks.find((m) => m.id === activeMaskId);
      if (layer) layer.adjustments[key] = val;
      return r;
    });
  };

  const handleToggleAiDenoise = async (enabled: boolean) => {
    snapshot();
    if (!enabled) {
      patchRecipe({ aiDenoiseEnabled: false });
      return;
    }
    if (!activePath) return;
    setBusyAi('denoise');
    setAiActivity({
      kind: 'denoise',
      title: recipe.aiDenoiseModel === 'scunet_gan' ? 'AI Denoise (SCUNet GAN)' : 'AI Denoise (SCUNet PSNR)',
      detail: 'Preparing image for AI Noise Reduction…',
      percent: 4,
    });
    setStatusMessage('Running AI Noise Reduction (SCUNet / Edge-Aware)…');
    try {
      await prepareAiDenoise(activePath, recipe.aiDenoiseModel, 2048);
      patchRecipe({ aiDenoiseEnabled: true });
      const installed = aiModels.find((m) => m.id === recipe.aiDenoiseModel)?.installed;
      setStatusMessage(
        installed
          ? `AI Denoise ready (${recipe.aiDenoiseModel} via DirectML/CPU).`
          : 'Denoise preview active (classical fallback — install SCUNet in AI Models for full neural denoise).'
      );
    } catch (err) {
      setStatusMessage(`AI Denoise failed: ${String(err)}`);
    } finally {
      setBusyAi(null);
      setAiActivity(null);
    }
  };

  const handleCreateAiMask = async (
    aiKind: 'subject' | 'background' | 'sky' | 'water' | 'vegetation' | 'architecture' | 'person',
    label: string
  ) => {
    if (!activePath) return;
    setBusyAi(aiKind);
    setAiActivity({
      kind: 'mask',
      title: `AI Mask: ${label}`,
      detail: 'Running local ONNX segmentation…',
      percent: null,
    });
    setStatusMessage(`Generating AI ${label} mask…`);
    try {
      const maskId = `ai_${aiKind}_${Date.now().toString(36)}`;
      const res = await generateAiMask({
        photoPath: activePath,
        maskId,
        aiKind,
        expand: 0,
        feather: 2,
      });
      addMaskLayer(`AI ${label}`, {
        id: `c_${Date.now()}`,
        op: 'add',
        shape: {
          kind: 'ai_mask',
          aiKind,
          maskId: res.maskId,
          feather: 2,
          expand: 0,
        },
      });
      bumpMaskRefresh();
      setStatusMessage(`AI ${label} mask created via ${res.engine}`);
    } catch (err) {
      setStatusMessage(`AI Mask failed: ${String(err)}`);
    } finally {
      setBusyAi(null);
      setAiActivity(null);
    }
  };

  // Unified renderer for every individual Develop control — usable both in its section and in ★ Favorites!
  const renderControl = (id: string, inFavSection = false): React.ReactNode => {
    const isFav = devFavorites.includes(id);
    const favIdx = devFavorites.indexOf(id);
    const favProps = {
      isFavorite: isFav,
      onToggleFavorite: () => toggleDevFavorite(id),
      onMoveUp: inFavSection && favIdx > 0 ? () => moveDevFavorite(id, -1) : undefined,
      onMoveDown:
        inFavSection && favIdx >= 0 && favIdx < devFavorites.length - 1
          ? () => moveDevFavorite(id, 1)
          : undefined,
    };

    switch (id) {
      // Basic Tone & Color
      case 'brilliance':
        return (
          <SliderRow
            key={id}
            label="Brilliance AI"
            categoryHint="Basic"
            value={recipe.brilliance}
            min={0}
            max={100}
            gradient="linear-gradient(90deg, #2b2b2b, #c79333)"
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ brilliance: v })}
            {...favProps}
          />
        );
      case 'temperature':
        return (
          <SliderRow
            key={id}
            label="Temperature"
            categoryHint="Basic"
            value={recipe.temperature}
            min={-100}
            max={100}
            gradient="linear-gradient(90deg, #3b82f6, #555, #f59e0b)"
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ temperature: v })}
            {...favProps}
          />
        );
      case 'tint':
        return (
          <SliderRow
            key={id}
            label="Tint"
            categoryHint="Basic"
            value={recipe.tint}
            min={-100}
            max={100}
            gradient="linear-gradient(90deg, #22c55e, #555, #d946ef)"
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ tint: v })}
            {...favProps}
          />
        );
      case 'exposure':
        return (
          <SliderRow
            key={id}
            label="Exposure"
            categoryHint="Basic"
            value={recipe.exposure}
            min={-5}
            max={5}
            step={0.05}
            format={(v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)} EV`}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ exposure: v })}
            {...favProps}
          />
        );
      case 'contrast':
        return (
          <SliderRow
            key={id}
            label="Contrast"
            categoryHint="Basic"
            value={recipe.contrast}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ contrast: v })}
            {...favProps}
          />
        );
      case 'highlights':
        return (
          <SliderRow
            key={id}
            label="Highlights"
            categoryHint="Basic"
            value={recipe.highlights}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ highlights: v })}
            {...favProps}
          />
        );
      case 'shadows':
        return (
          <SliderRow
            key={id}
            label="Shadows"
            categoryHint="Basic"
            value={recipe.shadows}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ shadows: v })}
            {...favProps}
          />
        );
      case 'whites':
        return (
          <SliderRow
            key={id}
            label="Whites"
            categoryHint="Basic"
            value={recipe.whites}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ whites: v })}
            {...favProps}
          />
        );
      case 'blacks':
        return (
          <SliderRow
            key={id}
            label="Blacks"
            categoryHint="Basic"
            value={recipe.blacks}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ blacks: v })}
            {...favProps}
          />
        );

      // Presence
      case 'texture':
        return (
          <SliderRow
            key={id}
            label="Texture"
            categoryHint="Presence"
            value={recipe.texture}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ texture: v })}
            {...favProps}
          />
        );
      case 'clarity':
        return (
          <SliderRow
            key={id}
            label="Clarity"
            categoryHint="Presence"
            value={recipe.clarity}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ clarity: v })}
            {...favProps}
          />
        );
      case 'dehaze':
        return (
          <SliderRow
            key={id}
            label="Dehaze"
            categoryHint="Presence"
            value={recipe.dehaze}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ dehaze: v })}
            {...favProps}
          />
        );
      case 'vibrance':
        return (
          <SliderRow
            key={id}
            label="Vibrance"
            categoryHint="Presence"
            value={recipe.vibrance}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ vibrance: v })}
            {...favProps}
          />
        );
      case 'saturation':
        return (
          <SliderRow
            key={id}
            label="Saturation"
            categoryHint="Presence"
            value={recipe.saturation}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ saturation: v })}
            {...favProps}
          />
        );

      // Detail & AI Denoise
      case 'aiDenoise':
        return (
          <div
            key={id}
            className="fav-control-wrap"
            style={{
              background: '#1e1e1e',
              border: '1px solid #323232',
              borderRadius: 5,
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <button
                  className={`slider-fav-btn ${isFav ? 'is-fav' : ''}`}
                  title={isFav ? 'Remove AI Denoise from Favorites' : 'Pin AI Denoise to Favorites'}
                  onClick={() => toggleDevFavorite(id)}
                >
                  <Star size={10} fill={isFav ? 'currentColor' : 'none'} />
                </button>
                <span style={{ fontWeight: 600, fontSize: 11, display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Cpu size={12} style={{ color: 'var(--accent)' }} />
                  AI Noise Reduction
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                {favProps.onMoveUp && (
                  <button className="slider-reorder-btn" onClick={favProps.onMoveUp}>
                    <ArrowUp size={10} />
                  </button>
                )}
                {favProps.onMoveDown && (
                  <button className="slider-reorder-btn" onClick={favProps.onMoveDown}>
                    <ArrowDown size={10} />
                  </button>
                )}
                <button
                  className={`btn ${recipe.aiDenoiseEnabled ? 'btn-primary' : busyAi === 'denoise' ? 'btn-active' : ''}`}
                  style={{ padding: '2px 9px', fontSize: 10.5 }}
                  disabled={busyAi === 'denoise'}
                  onClick={() => handleToggleAiDenoise(!recipe.aiDenoiseEnabled)}
                >
                  {busyAi === 'denoise' ? (
                    <>
                      <span className="ai-btn-spinner" />
                      {aiActivity?.kind === 'denoise' && typeof aiActivity.percent === 'number'
                        ? `${aiActivity.percent}%`
                        : 'Working…'}
                    </>
                  ) : recipe.aiDenoiseEnabled ? (
                    'ON'
                  ) : (
                    'Enable AI'
                  )}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <select
                className="dark-select"
                style={{ flex: 1, fontSize: 10.5 }}
                value={recipe.aiDenoiseModel}
                onChange={(e) => {
                  const model = e.target.value as 'scunet_psnr' | 'scunet_gan';
                  patchRecipe({ aiDenoiseModel: model });
                  if (recipe.aiDenoiseEnabled) handleToggleAiDenoise(true);
                }}
              >
                <option value="scunet_psnr">SCUNet Real PSNR (Natural)</option>
                <option value="scunet_gan">SCUNet Real GAN (Crisp)</option>
              </select>
              <button
                className="btn btn-ghost"
                style={{ fontSize: 10, padding: '3px 6px' }}
                onClick={() => setAiModelsModalOpen(true)}
              >
                Models
              </button>
            </div>

            {busyAi === 'denoise' && (
              <div className="ai-inline-progress">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--accent)' }}>
                  <span>{aiActivity?.detail || 'Running AI Noise Reduction…'}</span>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>
                    {typeof aiActivity?.percent === 'number' ? `${aiActivity.percent}%` : ''}
                  </span>
                </div>
                <div className="ai-progress-track">
                  <div
                    className={`ai-progress-fill ${typeof aiActivity?.percent === 'number' ? '' : 'indeterminate'}`}
                    style={
                      typeof aiActivity?.percent === 'number'
                        ? { width: `${Math.max(4, aiActivity.percent)}%` }
                        : undefined
                    }
                  />
                </div>
              </div>
            )}

            {recipe.aiDenoiseEnabled && (
              <SliderRow
                label="AI Blend Strength"
                value={recipe.aiDenoiseStrength}
                min={0}
                max={100}
                defaultValue={80}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ aiDenoiseStrength: v })}
              />
            )}
          </div>
        );
      case 'denoiseLuma':
        return (
          <SliderRow
            key={id}
            label="Luminance Denoise"
            categoryHint="Detail"
            value={recipe.denoiseLuma}
            min={0}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ denoiseLuma: v })}
            {...favProps}
          />
        );
      case 'denoiseColor':
        return (
          <SliderRow
            key={id}
            label="Color Denoise"
            categoryHint="Detail"
            value={recipe.denoiseColor}
            min={0}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ denoiseColor: v })}
            {...favProps}
          />
        );
      case 'sharpenAmount':
        return (
          <SliderRow
            key={id}
            label="Sharpening"
            categoryHint="Detail"
            value={recipe.sharpenAmount}
            min={0}
            max={150}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ sharpenAmount: v })}
            {...favProps}
          />
        );
      case 'sharpenRadius':
        return (
          <SliderRow
            key={id}
            label="Sharpen Radius"
            categoryHint="Detail"
            value={recipe.sharpenRadius}
            min={0.5}
            max={3.0}
            step={0.1}
            defaultValue={1.0}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ sharpenRadius: v })}
            {...favProps}
          />
        );
      case 'sharpenMasking':
        return (
          <SliderRow
            key={id}
            label="Edge Masking"
            categoryHint="Detail"
            value={recipe.sharpenMasking}
            min={0}
            max={100}
            defaultValue={20}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ sharpenMasking: v })}
            {...favProps}
          />
        );

      // Effects
      case 'bwEnabled':
        return (
          <div
            key={id}
            className="fav-control-wrap"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                className={`slider-fav-btn ${isFav ? 'is-fav' : ''}`}
                title={isFav ? 'Remove B&W from Favorites' : 'Pin B&W to Favorites'}
                onClick={() => toggleDevFavorite(id)}
              >
                <Star size={10} fill={isFav ? 'currentColor' : 'none'} />
              </button>
              <span style={{ color: 'var(--text-2)', fontSize: 11 }}>Black & White Conversion</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {favProps.onMoveUp && (
                <button className="slider-reorder-btn" onClick={favProps.onMoveUp}>
                  <ArrowUp size={10} />
                </button>
              )}
              {favProps.onMoveDown && (
                <button className="slider-reorder-btn" onClick={favProps.onMoveDown}>
                  <ArrowDown size={10} />
                </button>
              )}
              <input
                type="checkbox"
                checked={recipe.bwEnabled}
                onChange={(e) => {
                  snapshot();
                  patchRecipe({ bwEnabled: e.target.checked });
                }}
              />
            </div>
          </div>
        );
      case 'dynamicContrast':
        return (
          <SliderRow
            key={id}
            label="Dynamic Contrast"
            categoryHint="Effects"
            value={recipe.dynamicContrast}
            min={0}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ dynamicContrast: v })}
            {...favProps}
          />
        );
      case 'glowAmount':
        return (
          <SliderRow
            key={id}
            label="Orton Glow"
            categoryHint="Effects"
            value={recipe.glowAmount}
            min={0}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ glowAmount: v })}
            {...favProps}
          />
        );
      case 'glowRadius':
        return (
          <SliderRow
            key={id}
            label="Glow Radius"
            categoryHint="Effects"
            value={recipe.glowRadius}
            min={5}
            max={100}
            defaultValue={35}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ glowRadius: v })}
            {...favProps}
          />
        );
      case 'vignetteAmount':
        return (
          <SliderRow
            key={id}
            label="Vignette Amount"
            categoryHint="Effects"
            value={recipe.vignetteAmount}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ vignetteAmount: v })}
            {...favProps}
          />
        );
      case 'vignetteMidpoint':
        return (
          <SliderRow
            key={id}
            label="Vignette Midpoint"
            categoryHint="Effects"
            value={recipe.vignetteMidpoint}
            min={0}
            max={100}
            defaultValue={50}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ vignetteMidpoint: v })}
            {...favProps}
          />
        );
      case 'vignetteFeather':
        return (
          <SliderRow
            key={id}
            label="Vignette Feather"
            categoryHint="Effects"
            value={recipe.vignetteFeather}
            min={0}
            max={100}
            defaultValue={55}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ vignetteFeather: v })}
            {...favProps}
          />
        );
      case 'grainAmount':
        return (
          <SliderRow
            key={id}
            label="Film Grain"
            categoryHint="Effects"
            value={recipe.grainAmount}
            min={0}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ grainAmount: v })}
            {...favProps}
          />
        );
      case 'grainSize':
        return (
          <SliderRow
            key={id}
            label="Grain Size"
            categoryHint="Effects"
            value={recipe.grainSize}
            min={0}
            max={100}
            defaultValue={25}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ grainSize: v })}
            {...favProps}
          />
        );

      // Crop & Transform
      case 'straighten':
        return (
          <SliderRow
            key={id}
            label="Straighten"
            categoryHint="Crop"
            value={recipe.crop.straighten}
            min={-45}
            max={45}
            step={0.2}
            format={(v) => `${v.toFixed(1)}°`}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ crop: { ...recipe.crop, straighten: v } })}
            {...favProps}
          />
        );
      case 'cropZoom':
        return (
          <SliderRow
            key={id}
            label="Crop Zoom"
            categoryHint="Crop"
            value={Math.round((1 - recipe.crop.w) * 100)}
            min={0}
            max={75}
            format={(v) => `${100 - v}%`}
            onStartDrag={snapshot}
            onChange={(v) => {
              const s = 1 - v / 100;
              patchRecipe({
                crop: { ...recipe.crop, w: s, h: s, x: (1 - s) / 2, y: (1 - s) / 2 },
              });
            }}
            {...favProps}
          />
        );
      case 'perspectiveV':
        return (
          <SliderRow
            key={id}
            label="Vertical Keystone"
            categoryHint="Crop"
            value={recipe.crop.perspectiveV}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ crop: { ...recipe.crop, perspectiveV: v } })}
            {...favProps}
          />
        );
      case 'perspectiveH':
        return (
          <SliderRow
            key={id}
            label="Horizontal Keystone"
            categoryHint="Crop"
            value={recipe.crop.perspectiveH}
            min={-100}
            max={100}
            onStartDrag={snapshot}
            onChange={(v) => patchRecipe({ crop: { ...recipe.crop, perspectiveH: v } })}
            {...favProps}
          />
        );
      default:
        return null;
    }
  };

  if (!developSidebarOpen) {
    return (
      <button
        className="panel-edge-nudge right"
        onClick={() => setDevelopSidebarOpen(true)}
        title="Show Develop & Masks panel (F8 or Tab)"
        aria-label="Show Develop panel"
      >
        <ChevronLeft size={14} />
        <span className="nudge-pill-label">DEVELOP</span>
      </button>
    );
  }

  return (
    <aside className="side-panel right" data-tour="develop-right" style={{ position: 'relative' }}>
      <HistogramPanel />

      <div className="dock-tabs">
        <button
          className={`dock-tab ${dockTab === 'develop' ? 'active' : ''}`}
          onClick={() => setDockTab('develop')}
        >
          <Sliders size={12} /> Develop
        </button>
        <button
          className={`dock-tab ${dockTab === 'masks' ? 'active' : ''}`}
          onClick={() => setDockTab('masks')}
        >
          <Layers size={12} /> Masks {recipe.masks.length > 0 ? `(${recipe.masks.length})` : ''}
        </button>
        <button
          className="btn btn-ghost btn-icon"
          style={{ padding: '0 7px', borderRadius: 0, borderLeft: '1px solid var(--border)' }}
          onClick={() => setDevelopSidebarOpen(false)}
          title="Hide Develop & Masks panel (F8 or Tab)"
        >
          <PanelRightClose size={13} />
        </button>
      </div>

      <div className="panel-scroll">
        {dockTab === 'develop' && (
          <>
            {/* ★ CUSTOM PER-SLIDER FAVORITES */}
            <Accordion
              title={`★ Favorites (${devFavorites.length})`}
              defaultOpen
              modified={devFavorites.length > 0}
            >
              {devFavorites.length === 0 ? (
                <div style={{ fontSize: 10.5, color: 'var(--text-3)', lineHeight: 1.45 }}>
                  Hover any slider or tool below and click ★ to pin your personal controls here (e.g. Vignette, Exposure, Clarity, Denoise, Sharpening).
                </div>
              ) : (
                <>
                  {devFavorites.map((id) => renderControl(id, true))}
                  <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 2 }}>
                    Hover any slider below & click ★ to pin • Use ↑↓ to reorder
                  </div>
                </>
              )}
            </Accordion>

            {/* BASIC TONE & COLOR */}
            <Accordion
              title="Basic Tone & Color"
              defaultOpen
              modified={
                recipe.temperature !== 0 ||
                recipe.tint !== 0 ||
                recipe.exposure !== 0 ||
                recipe.contrast !== 0 ||
                recipe.highlights !== 0 ||
                recipe.shadows !== 0 ||
                recipe.whites !== 0 ||
                recipe.blacks !== 0 ||
                recipe.brilliance !== 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({
                  temperature: 0,
                  tint: 0,
                  exposure: 0,
                  contrast: 0,
                  highlights: 0,
                  shadows: 0,
                  whites: 0,
                  blacks: 0,
                  brilliance: 0,
                });
              }}
            >
              {/* RAW Auto-Matched Camera Curve (only shown on RAW files) */}
              {activeIsRaw && (
                <div
                  style={{
                    marginBottom: 8,
                    padding: '5px 7px',
                    borderRadius: 5,
                    background: autoMatchOn ? 'rgba(229,169,60,0.08)' : 'rgba(255,255,255,0.03)',
                    border: `1px solid ${autoMatchOn ? 'rgba(229,169,60,0.3)' : 'var(--border)'}`,
                  }}
                  title="Automatically matches your camera's embedded JPEG tone curve so RAW files look natural and punchy right away while keeping all sliders at 0. Turn off for flat linear output."
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: autoMatchOn ? 'var(--accent)' : 'var(--text-2)',
                        cursor: 'pointer',
                        userSelect: 'none',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={autoMatchOn}
                        onChange={(e) => {
                          snapshot();
                          patchRecipe({ autoMatchEnabled: e.target.checked });
                        }}
                        style={{ accentColor: 'var(--accent)', margin: 0 }}
                      />
                      <Sparkles size={11} />
                      RAW Camera Match
                    </label>
                    <span style={{ fontSize: 10, color: 'var(--text-3)', fontVariantNumeric: 'tabular-nums' }}>
                      {autoMatchOn ? `${Math.round(autoMatchStrength)}%` : 'Linear'}
                    </span>
                  </div>
                  {autoMatchOn && (
                    <div style={{ marginTop: 4 }}>
                      <SliderRow
                        label="Match"
                        value={autoMatchStrength}
                        min={0}
                        max={100}
                        step={1}
                        defaultValue={85}
                        format={(v) => `${Math.round(v)}%`}
                        onStartDrag={snapshot}
                        onChange={(v) => patchRecipe({ autoMatchStrength: v })}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Auto Tone + White Balance Eyedropper + Spot Heal quick row */}
              <div style={{ display: 'flex', gap: 5, marginBottom: 8 }}>
                <button
                  className="btn"
                  style={{ flex: 1, justifyContent: 'center', padding: '4px 6px', fontSize: 10.5 }}
                  onClick={() => window.dispatchEvent(new CustomEvent('kehys-auto-tone'))}
                  title="Analyze image histogram and automatically balance Exposure, Highlights, Shadows, Whites, Blacks, Contrast & Vibrance"
                >
                  <Wand2 size={12} style={{ color: 'var(--accent)' }} />
                  Auto Tone
                </button>
                <button
                  className={`btn ${activeTool === 'wb_picker' ? 'btn-primary' : ''}`}
                  style={{ flex: 1, justifyContent: 'center', padding: '4px 6px', fontSize: 10.5 }}
                  onClick={() => setActiveTool(activeTool === 'wb_picker' ? 'hand' : 'wb_picker')}
                  title="White Balance Eyedropper (W) — Click any neutral grey or white surface"
                >
                  <Pipette size={12} />
                  WB Pick (W)
                </button>
              </div>
              {(recipe.healSpots?.length ?? 0) > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 7px',
                    marginBottom: 8,
                    borderRadius: 4,
                    background: 'rgba(229,169,60,0.1)',
                    border: '1px solid rgba(229,169,60,0.35)',
                    fontSize: 10.5,
                  }}
                >
                  <span style={{ color: 'var(--accent)', fontWeight: 600 }}>
                    Heal Spots: {recipe.healSpots.length} (Q)
                  </span>
                  <button
                    className="btn btn-ghost"
                    style={{ padding: '1px 5px', fontSize: 10, color: 'var(--danger)' }}
                    onClick={() => clearHealSpots()}
                  >
                    Clear All
                  </button>
                </div>
              )}
              {['brilliance', 'temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'].map((id) =>
                renderControl(id)
              )}
            </Accordion>

            {/* PRESENCE */}
            <Accordion
              title="Presence"
              defaultOpen
              modified={
                recipe.texture !== 0 ||
                recipe.clarity !== 0 ||
                recipe.dehaze !== 0 ||
                recipe.vibrance !== 0 ||
                recipe.saturation !== 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({ texture: 0, clarity: 0, dehaze: 0, vibrance: 0, saturation: 0 });
              }}
            >
              {['texture', 'clarity', 'dehaze', 'vibrance', 'saturation'].map((id) => renderControl(id))}
            </Accordion>

            {/* TONE CURVE */}
            <Accordion
              title="Tone Curve"
              defaultOpen={false}
              modified={
                recipe.curves.rgb.length > 2 ||
                recipe.curves.red.length > 2 ||
                recipe.curves.green.length > 2 ||
                recipe.curves.blue.length > 2
              }
              onReset={() => {
                snapshot();
                patchRecipe({ curves: def.curves });
              }}
            >
              <ToneCurveEditor
                curves={recipe.curves}
                onStartDrag={snapshot}
                onChange={(curves) => patchRecipe({ curves })}
              />
            </Accordion>

            {/* HSL COLOR MIXER */}
            <Accordion
              title="HSL / Color Mixer"
              defaultOpen={false}
              modified={Object.values(recipe.hsl).some((c) => c.h !== 0 || c.s !== 0 || c.l !== 0)}
              onReset={() => {
                snapshot();
                patchRecipe({ hsl: def.hsl });
              }}
            >
              <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                {(['h', 's', 'l'] as const).map((m) => (
                  <button
                    key={m}
                    className={`btn ${hslMode === m ? 'btn-active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center', padding: '3px 0' }}
                    onClick={() => setHslMode(m)}
                  >
                    {m === 'h' ? 'Hue' : m === 's' ? 'Saturation' : 'Luminance'}
                  </button>
                ))}
              </div>
              {HSL_BANDS.map((band) => (
                <SliderRow
                  key={band.id}
                  label={band.label}
                  value={recipe.hsl[band.id]?.[hslMode] ?? 0}
                  min={-100}
                  max={100}
                  gradient={`linear-gradient(90deg, #323232, ${band.color})`}
                  onStartDrag={snapshot}
                  onChange={(v) =>
                    updateRecipe((r) => {
                      r.hsl[band.id][hslMode] = v;
                      return r;
                    })
                  }
                />
              ))}
            </Accordion>

            {/* 3-WAY COLOR GRADING */}
            <Accordion
              title="Color Grading"
              defaultOpen={false}
              modified={
                recipe.gradingShadows.sat > 0 ||
                recipe.gradingMidtones.sat > 0 ||
                recipe.gradingHighlights.sat > 0 ||
                recipe.gradingShadows.lum !== 0 ||
                recipe.gradingMidtones.lum !== 0 ||
                recipe.gradingHighlights.lum !== 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({
                  gradingShadows: { hue: 0, sat: 0, lum: 0 },
                  gradingMidtones: { hue: 0, sat: 0, lum: 0 },
                  gradingHighlights: { hue: 0, sat: 0, lum: 0 },
                  gradingBalance: 0,
                });
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                <ColorWheelControl
                  title="Shadows"
                  wheel={recipe.gradingShadows}
                  onStartDrag={snapshot}
                  onChange={(w) => patchRecipe({ gradingShadows: w })}
                />
                <ColorWheelControl
                  title="Midtones"
                  wheel={recipe.gradingMidtones}
                  onStartDrag={snapshot}
                  onChange={(w) => patchRecipe({ gradingMidtones: w })}
                />
                <ColorWheelControl
                  title="Highlights"
                  wheel={recipe.gradingHighlights}
                  onStartDrag={snapshot}
                  onChange={(w) => patchRecipe({ gradingHighlights: w })}
                />
              </div>
              <SliderRow
                label="Balance"
                value={recipe.gradingBalance}
                min={-100}
                max={100}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ gradingBalance: v })}
              />
            </Accordion>

            {/* DETAIL & AI DENOISE */}
            <Accordion
              title="Detail & AI Denoise (NoNoise)"
              defaultOpen
              modified={
                recipe.aiDenoiseEnabled ||
                recipe.denoiseLuma > 0 ||
                recipe.denoiseColor > 0 ||
                recipe.sharpenAmount > 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({
                  aiDenoiseEnabled: false,
                  denoiseLuma: 0,
                  denoiseColor: 0,
                  sharpenAmount: 0,
                  sharpenRadius: 1,
                  sharpenMasking: 20,
                });
              }}
            >
              {['aiDenoise', 'denoiseLuma', 'denoiseColor', 'sharpenAmount', 'sharpenRadius', 'sharpenMasking'].map((id) =>
                renderControl(id)
              )}
            </Accordion>

            {/* EFFECTS (ON1 STYLE) */}
            <Accordion
              title="Effects & Finishing"
              defaultOpen={false}
              modified={
                recipe.bwEnabled ||
                recipe.dynamicContrast > 0 ||
                recipe.glowAmount > 0 ||
                recipe.vignetteAmount !== 0 ||
                recipe.grainAmount > 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({
                  bwEnabled: false,
                  dynamicContrast: 0,
                  glowAmount: 0,
                  vignetteAmount: 0,
                  grainAmount: 0,
                });
              }}
            >
              {[
                'bwEnabled',
                'dynamicContrast',
                'glowAmount',
                'glowRadius',
                'vignetteAmount',
                'vignetteMidpoint',
                'vignetteFeather',
                'grainAmount',
                'grainSize',
              ].map((id) => renderControl(id))}
              <SliderRow
                label="Vignette Roundness"
                value={recipe.vignetteRoundness}
                min={-100}
                max={100}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ vignetteRoundness: v })}
              />
              <SliderRow
                label="Grain Roughness"
                value={recipe.grainRoughness}
                min={0}
                max={100}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ grainRoughness: v })}
              />
            </Accordion>

            {/* CROP & TRANSFORM */}
            <Accordion
              title="Crop & Transform"
              defaultOpen={activeTool === 'crop'}
              modified={
                recipe.crop.straighten !== 0 ||
                recipe.crop.rotate90 !== 0 ||
                recipe.crop.flipH ||
                recipe.crop.flipV ||
                recipe.crop.w < 0.999 ||
                recipe.crop.h < 0.999 ||
                recipe.crop.perspectiveV !== 0 ||
                recipe.crop.perspectiveH !== 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({ crop: def.crop });
              }}
            >
              <div style={{ display: 'flex', gap: 5 }}>
                <button
                  className="btn"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => {
                    snapshot();
                    patchRecipe({ crop: { ...recipe.crop, rotate90: (recipe.crop.rotate90 + 90) % 360 } });
                  }}
                >
                  <RotateCw size={12} /> 90°
                </button>
                <button
                  className={`btn ${recipe.crop.flipH ? 'btn-active' : ''}`}
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => {
                    snapshot();
                    patchRecipe({ crop: { ...recipe.crop, flipH: !recipe.crop.flipH } });
                  }}
                >
                  <FlipHorizontal size={12} /> Flip H
                </button>
                <button
                  className={`btn ${recipe.crop.flipV ? 'btn-active' : ''}`}
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => {
                    snapshot();
                    patchRecipe({ crop: { ...recipe.crop, flipV: !recipe.crop.flipV } });
                  }}
                >
                  <FlipVertical size={12} /> Flip V
                </button>
              </div>
              {['straighten', 'cropZoom', 'perspectiveV', 'perspectiveH'].map((id) => renderControl(id))}
            </Accordion>

            {/* OPTICS & LENS CORRECTIONS */}
            <Accordion
              title="Optics & Lens Corrections"
              defaultOpen={false}
              modified={
                (recipe.lensDistortion ?? 0) !== 0 ||
                (recipe.caRedCyan ?? 0) !== 0 ||
                (recipe.caBlueYellow ?? 0) !== 0
              }
              onReset={() => {
                snapshot();
                patchRecipe({ lensDistortion: 0, caRedCyan: 0, caBlueYellow: 0 });
              }}
            >
              <SliderRow
                label="Lens Distortion"
                value={recipe.lensDistortion ?? 0}
                min={-100}
                max={100}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ lensDistortion: v })}
              />
              <SliderRow
                label="CA Red / Cyan"
                value={recipe.caRedCyan ?? 0}
                min={-100}
                max={100}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ caRedCyan: v })}
              />
              <SliderRow
                label="CA Blue / Yellow"
                value={recipe.caBlueYellow ?? 0}
                min={-100}
                max={100}
                onStartDrag={snapshot}
                onChange={(v) => patchRecipe({ caBlueYellow: v })}
              />
            </Accordion>

            {/* SNAPSHOTS & HISTORY STACK */}
            <Accordion
              title={`Snapshots & History (${(recipe.snapshots?.length ?? 0)})`}
              defaultOpen={false}
            >
              <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
                <input
                  className="dark-input"
                  style={{ flex: 1, fontSize: 10.5 }}
                  placeholder="Snapshot name (e.g. Warm Print)"
                  value={snapshotDraft}
                  onChange={(e) => setSnapshotDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      addSnapshot(snapshotDraft);
                      setSnapshotDraft('');
                    }
                  }}
                />
                <button
                  className="btn btn-primary"
                  style={{ padding: '2px 7px', fontSize: 10.5 }}
                  onClick={() => {
                    addSnapshot(snapshotDraft);
                    setSnapshotDraft('');
                  }}
                >
                  <Plus size={11} /> Save
                </button>
              </div>
              {(recipe.snapshots?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginBottom: 8 }}>
                  {recipe.snapshots.map((sn) => (
                    <div
                      key={sn.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '4px 6px',
                        borderRadius: 4,
                        background: '#1e1e1e',
                        border: '1px solid var(--border-subtle)',
                        fontSize: 10.5,
                      }}
                    >
                      <button
                        className="btn btn-ghost"
                        style={{ padding: 0, textAlign: 'left', flex: 1, justifyContent: 'flex-start' }}
                        onClick={() => applySnapshot(sn.id)}
                        title={`Restore snapshot saved ${sn.createdAt}`}
                      >
                        {sn.name}
                      </button>
                      <button
                        className="btn btn-ghost"
                        style={{ padding: 2, color: 'var(--danger)' }}
                        onClick={() => deleteSnapshot(sn.id)}
                        title="Delete snapshot"
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-3)', marginBottom: 4, textTransform: 'uppercase' }}>
                Session Undo Stack ({history.length})
              </div>
              {history.length === 0 ? (
                <div style={{ fontSize: 10.5, color: 'var(--text-3)' }}>No changes yet.</div>
              ) : (
                <button
                  className="btn"
                  style={{ width: '100%', justifyContent: 'center', fontSize: 10.5 }}
                  onClick={() => undo()}
                >
                  Step Back (Ctrl+Z) — {history.length} step{history.length === 1 ? '' : 's'}
                </button>
              )}
            </Accordion>
          </>
        )}

        {/* MASKING TAB (AI + GEOMETRIC + PARAMETRIC) */}
        {dockTab === 'masks' && (
          <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ background: '#1c1c1c', border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--accent)', marginBottom: 6, textTransform: 'uppercase' }}>
                One-Click AI Masks (Local ONNX)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                <button className="btn" disabled={!!busyAi} onClick={() => handleCreateAiMask('subject', 'Subject')}>
                  {busyAi === 'subject' ? 'Working…' : 'AI Subject'}
                </button>
                <button className="btn" disabled={!!busyAi} onClick={() => handleCreateAiMask('background', 'Background')}>
                  {busyAi === 'background' ? 'Working…' : 'AI Background'}
                </button>
                <button className="btn" disabled={!!busyAi} onClick={() => handleCreateAiMask('sky', 'Sky')}>
                  {busyAi === 'sky' ? 'Working…' : 'AI Sky'}
                </button>
                <button className="btn" disabled={!!busyAi} onClick={() => handleCreateAiMask('vegetation', 'Foliage')}>
                  {busyAi === 'vegetation' ? 'Working…' : 'AI Foliage'}
                </button>
                <button className="btn" disabled={!!busyAi} onClick={() => handleCreateAiMask('water', 'Water')}>
                  {busyAi === 'water' ? 'Working…' : 'AI Water'}
                </button>
                <button className="btn" disabled={!!busyAi} onClick={() => handleCreateAiMask('architecture', 'Architecture')}>
                  {busyAi === 'architecture' ? 'Working…' : 'AI Buildings'}
                </button>
              </div>
              <button
                className={`btn ${activeTool === 'mask_sam' ? 'btn-primary' : ''}`}
                style={{ width: '100%', justifyContent: 'center', marginTop: 6 }}
                onClick={() => {
                  if (!activeMaskId) {
                    addMaskLayer('AI Super Select');
                  }
                  setShowMaskOverlay(true);
                  setActiveTool(activeTool === 'mask_sam' ? 'hand' : 'mask_sam');
                }}
              >
                <MousePointerClick size={13} />
                Super Select AI (Click Object)
              </button>
            </div>

            <div style={{ background: '#1c1c1c', border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-2)', marginBottom: 6, textTransform: 'uppercase' }}>
                Manual & Range Masks
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                <button
                  className="btn"
                  onClick={() => {
                    addMaskLayer('Linear Gradient', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'linear', x0: 0.5, y0: 0.0, x1: 0.5, y1: 0.55 },
                    });
                    setActiveTool('mask_linear');
                  }}
                >
                  <Minus size={12} /> Linear Grad
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    addMaskLayer('Radial Gradient', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'radial', cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.3, rotation: 0, feather: 0.55, invert: false },
                    });
                    setActiveTool('mask_radial');
                  }}
                >
                  <Circle size={12} /> Radial Grad
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    addMaskLayer('Brush Mask', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'brush', strokes: [] },
                    });
                    setActiveTool('mask_brush');
                  }}
                >
                  <Brush size={12} /> Paint Brush
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    addMaskLayer('Luminosity Range', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'luminosity', min: 0.55, max: 1.0, feather: 0.15 },
                    });
                    setActiveTool('hand');
                  }}
                >
                  <Sun size={12} /> Luminosity
                </button>
                <button
                  className="btn"
                  style={{ gridColumn: 'span 2', justifyContent: 'center' }}
                  onClick={() => {
                    addMaskLayer('Color Range', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'color_range', targetHue: 210, targetSat: 0.5, hueRange: 45, satMin: 0.15, feather: 0.3 },
                    });
                    setActiveTool('hand');
                  }}
                >
                  <Palette size={12} /> Color Range Mask
                </button>
              </div>
            </div>

            <div style={{ background: '#1c1c1c', border: '1px solid rgba(229,169,60,0.35)', borderRadius: 6, padding: 8 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--accent)', marginBottom: 6, textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Sun size={12} /> Directional Lighting Masks
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 5 }}>
                <button
                  className="btn"
                  style={{ justifyContent: 'center', fontSize: 10.5 }}
                  title="Directional lighting mask following surface contours — drag the Sun pin on the photo!"
                  onClick={() => {
                    addMaskLayer('Lighting Mask', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'lighting', lx: 0.2, ly: 0.22, spread: 55, ambient: 15, softness: 55, edge: 0 },
                    });
                    setActiveTool('hand');
                  }}
                >
                  Lighting
                </button>
                <button
                  className="btn"
                  style={{ justifyContent: 'center', fontSize: 10.5 }}
                  title="Warm golden-hour directional light mask"
                  onClick={() => {
                    addMaskLayer('Warm Lighting', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'lighting', lx: 0.8, ly: 0.2, spread: 60, ambient: 10, softness: 62, edge: 0 },
                    });
                    updateRecipe((r) => {
                      const l = r.masks[r.masks.length - 1];
                      if (l) {
                        l.adjustments.exposure = 0.45;
                        l.adjustments.temperature = 24;
                        l.adjustments.highlights = 15;
                      }
                      return r;
                    }, true);
                    setActiveTool('hand');
                  }}
                >
                  Warm
                </button>
                <button
                  className="btn"
                  style={{ justifyContent: 'center', fontSize: 10.5 }}
                  title="Directional dodge & burn / sculptural contrast mask"
                  onClick={() => {
                    addMaskLayer('Sculpt Light', {
                      id: `c_${Date.now()}`,
                      op: 'add',
                      shape: { kind: 'lighting', lx: 0.15, ly: 0.35, spread: 38, ambient: 0, softness: 40, edge: 25 },
                    });
                    updateRecipe((r) => {
                      const l = r.masks[r.masks.length - 1];
                      if (l) {
                        l.adjustments.exposure = 0.35;
                        l.adjustments.contrast = 26;
                        l.adjustments.clarity = 22;
                      }
                      return r;
                    }, true);
                    setActiveTool('hand');
                  }}
                >
                  Sculpt
                </button>
              </div>
              <div style={{ fontSize: 9.5, color: 'var(--text-3)', marginTop: 5 }}>
                Drag the glowing Sun pin on the canvas to aim the light source.
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase' }}>
                  Mask Layers ({recipe.masks.length})
                </span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: 'var(--text-2)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={brushAutoMask}
                    onChange={(e) => setBrushParams({ autoMask: e.target.checked })}
                  />
                  Auto-Mask (edge snap)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, color: 'var(--text-2)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={showMaskOverlay}
                    onChange={(e) => setShowMaskOverlay(e.target.checked)}
                  />
                  Ruby Overlay (O)
                </label>
              </div>

              {recipe.masks.map((m) => {
                const isAct = m.id === activeMaskId;
                return (
                  <div
                    key={m.id}
                    onClick={() => setActiveMaskId(m.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 8px',
                      borderRadius: 5,
                      background: isAct ? 'var(--accent-dim)' : '#1c1c1c',
                      border: `1px solid ${isAct ? 'var(--accent)' : 'var(--border)'}`,
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button
                        className="btn btn-ghost"
                        style={{ padding: 2 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateRecipe((r) => {
                            const l = r.masks.find((x) => x.id === m.id);
                            if (l) l.enabled = !l.enabled;
                            return r;
                          }, true);
                        }}
                      >
                        {m.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                      </button>
                      <span style={{ fontWeight: isAct ? 600 : 400 }}>{m.name}</span>
                    </div>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: 2, color: 'var(--danger)' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeMaskLayer(m.id);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>

            {activeMask && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    className={`btn ${activeTool === 'mask_brush' ? 'btn-active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center' }}
                    onClick={() => setActiveTool(activeTool === 'mask_brush' ? 'hand' : 'mask_brush')}
                  >
                    <Brush size={12} /> Add Brush
                  </button>
                  <button
                    className={`btn ${activeTool === 'mask_erase' ? 'btn-active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center' }}
                    onClick={() => setActiveTool(activeTool === 'mask_erase' ? 'hand' : 'mask_erase')}
                  >
                    <Eraser size={12} /> Erase
                  </button>
                  <button
                    className={`btn ${activeMask.invert ? 'btn-active' : ''}`}
                    onClick={() =>
                      updateRecipe((r) => {
                        const l = r.masks.find((x) => x.id === activeMask.id);
                        if (l) l.invert = !l.invert;
                        return r;
                      }, true)
                    }
                  >
                    Invert
                  </button>
                </div>

                {(activeTool === 'mask_brush' || activeTool === 'mask_erase') && (
                  <div style={{ background: '#1c1c1c', padding: 7, borderRadius: 5, display: 'flex', flexDirection: 'column', gap: 5 }}>
                    <SliderRow label="Brush Size" value={Math.round(brushRadius * 100)} min={1} max={25} defaultValue={6} onChange={(v) => setBrushParams({ radius: v / 100 })} />
                    <SliderRow label="Brush Feather" value={Math.round(brushFeather * 100)} min={0} max={100} defaultValue={50} onChange={(v) => setBrushParams({ feather: v / 100 })} />
                    <SliderRow label="Brush Flow" value={Math.round(brushFlow * 100)} min={5} max={100} defaultValue={85} onChange={(v) => setBrushParams({ flow: v / 100 })} />
                  </div>
                )}

                <SliderRow
                  label="Mask Opacity"
                  value={activeMask.opacity}
                  min={0}
                  max={100}
                  defaultValue={100}
                  onStartDrag={startLocalSliderDrag}
                  onChange={(v) =>
                    updateRecipe((r) => {
                      const l = r.masks.find((x) => x.id === activeMask.id);
                      if (l) l.opacity = v;
                      return r;
                    })
                  }
                />

                {activeMask.components.map((c) => {
                  if (c.shape.kind === 'luminosity') {
                    return (
                      <div key={c.id} style={{ background: '#1c1c1c', padding: 7, borderRadius: 5, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <SliderRow
                          label="Luma Min"
                          value={Math.round(c.shape.min * 100)}
                          min={0}
                          max={100}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'luminosity') comp.shape.min = v / 100;
                              return r;
                            })
                          }
                        />
                        <SliderRow
                          label="Luma Max"
                          value={Math.round(c.shape.max * 100)}
                          min={0}
                          max={100}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'luminosity') comp.shape.max = v / 100;
                              return r;
                            })
                          }
                        />
                        <SliderRow
                          label="Luma Feather"
                          value={Math.round(c.shape.feather * 100)}
                          min={1}
                          max={50}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'luminosity') comp.shape.feather = v / 100;
                              return r;
                            })
                          }
                        />
                      </div>
                    );
                  }
                  if (c.shape.kind === 'color_range') {
                    return (
                      <div key={c.id} style={{ background: '#1c1c1c', padding: 7, borderRadius: 5, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <SliderRow
                          label="Target Hue"
                          value={c.shape.targetHue}
                          min={0}
                          max={360}
                          gradient="linear-gradient(90deg, #ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444)"
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'color_range') comp.shape.targetHue = v;
                              return r;
                            })
                          }
                        />
                        <SliderRow
                          label="Hue Range"
                          value={c.shape.hueRange}
                          min={5}
                          max={180}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'color_range') comp.shape.hueRange = v;
                              return r;
                            })
                          }
                        />
                      </div>
                    );
                  }
                  if (c.shape.kind === 'lighting') {
                    const ls = c.shape;
                    return (
                      <div key={c.id} style={{ background: '#1c1c1c', border: '1px solid rgba(229,169,60,0.3)', padding: 7, borderRadius: 5, display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', display: 'flex', justifyContent: 'space-between' }}>
                          <span>Light Source</span>
                          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-3)' }}>
                            X:{Math.round(ls.lx * 100)}% Y:{Math.round(ls.ly * 100)}%
                          </span>
                        </div>
                        <SliderRow
                          label="Spread"
                          value={ls.spread}
                          min={0}
                          max={100}
                          defaultValue={55}
                          format={(v) => `${Math.round(v)}%`}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'lighting') comp.shape.spread = v;
                              return r;
                            })
                          }
                        />
                        <SliderRow
                          label="Ambient"
                          value={ls.ambient}
                          min={0}
                          max={100}
                          defaultValue={15}
                          format={(v) => `${Math.round(v)}%`}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'lighting') comp.shape.ambient = v;
                              return r;
                            })
                          }
                        />
                        <SliderRow
                          label="Softness"
                          value={ls.softness}
                          min={0}
                          max={100}
                          defaultValue={55}
                          format={(v) => `${Math.round(v)}%`}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'lighting') comp.shape.softness = v;
                              return r;
                            })
                          }
                        />
                        <SliderRow
                          label="Edge"
                          value={ls.edge}
                          min={-100}
                          max={100}
                          defaultValue={0}
                          onStartDrag={startLocalSliderDrag}
                          onChange={(v) =>
                            updateRecipe((r) => {
                              const comp = r.masks.find((x) => x.id === activeMask.id)?.components.find((y) => y.id === c.id);
                              if (comp && comp.shape.kind === 'lighting') comp.shape.edge = v;
                              return r;
                            })
                          }
                        />
                      </div>
                    );
                  }
                  return null;
                })}

                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-2)', textTransform: 'uppercase', marginTop: 4, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Local Adjustments</span>
                    <span style={{ fontSize: 9, fontWeight: 500, color: 'var(--text-3)', textTransform: 'none' }}>Hold Ctrl to preview mask</span>
                  </div>
                <SliderRow label="Exposure" value={activeMask.adjustments.exposure} min={-4} max={4} step={0.05} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('exposure', v)} />
                <SliderRow label="Contrast" value={activeMask.adjustments.contrast} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('contrast', v)} />
                <SliderRow label="Highlights" value={activeMask.adjustments.highlights} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('highlights', v)} />
                <SliderRow label="Shadows" value={activeMask.adjustments.shadows} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('shadows', v)} />
                <SliderRow label="Temperature" value={activeMask.adjustments.temperature} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('temperature', v)} />
                <SliderRow label="Tint" value={activeMask.adjustments.tint} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('tint', v)} />
                <SliderRow label="Saturation" value={activeMask.adjustments.saturation} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('saturation', v)} />
                <SliderRow label="Clarity" value={activeMask.adjustments.clarity} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('clarity', v)} />
                <SliderRow label="Dehaze" value={activeMask.adjustments.dehaze} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('dehaze', v)} />
                <SliderRow label="Sharpness" value={activeMask.adjustments.sharpness} min={-100} max={100} onStartDrag={startLocalSliderDrag} onChange={(v) => setLocalAdj('sharpness', v)} />
                <SliderRow
                  label="AI Denoise"
                  value={activeMask.adjustments.denoise ?? 0}
                  min={0}
                  max={100}
                  format={(v) => `${Math.round(v)}%`}
                  onStartDrag={startLocalSliderDrag}
                  onChange={(v) => setLocalAdj('denoise', v)}
                />
                {(activeMask.adjustments.denoise ?? 0) > 0 && (
                  <div style={{ fontSize: 10, color: 'var(--text-3)', lineHeight: 1.35, marginTop: -2 }}>
                    Uses one shared SCUNet pass — give Subject and Background masks different AI Denoise levels!
                  </div>
                )}
              </div>
            )}
          </div>
        )}

      </div>

      {/* Subtle inner edge nudge to collapse Develop panel from the middle edge */}
      <button
        className="panel-edge-nudge right-open"
        onClick={() => setDevelopSidebarOpen(false)}
        title="Hide Develop & Masks panel (F8 or Tab)"
        aria-label="Hide Develop panel"
      >
        <ChevronRight size={13} />
      </button>
    </aside>
  );
};
