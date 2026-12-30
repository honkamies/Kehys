import { listen } from '@tauri-apps/api/event';
import { create } from 'zustand';
import {
  cancelExport,
  cancelFolderThumbs,
  cancelImportJob,
  checkAppUpdate,
  countFolderItems,
  createVirtualCopy,
  deleteVirtualCopy,
  exportBatch,
  getAppVersion,
  getQuickRoots,
  type ImportDevice,
  type ImportProgressEvent,
  listAiModels,
  listExportPresets,
  listPresetFolders,
  listUserPresets,
  loadRecipe,
  readPhotoExif,
  renameVirtualCopy,
  resetRecipe,
  saveRecipe,
  scanFolder,
  startFolderThumbs,
} from '../api/tauri';
import {
  type AiModelInfo,
  type AppUpdateInfo,
  type ColorLabel,
  createDefaultLocalAdjustments,
  createDefaultRecipe,
  type EditRecipe,
  type ExportConfig,
  type ExportPreset,
  type ExportProgressEvent,
  type FlagState,
  type FolderNode,
  type HealSpot,
  type MaskComponent,
  type MaskLayer,
  type MediaItem,
  type ThumbBatchEvent,
  type UserPreset,
} from '../types/edit';

export type AppModule = 'import' | 'browse' | 'develop';
export type BeforeAfterMode = 'off' | 'toggle' | 'split';
export type ActiveTool =
  | 'hand'
  | 'crop'
  | 'horizon'
  | 'heal'
  | 'wb_picker'
  | 'mask_linear'
  | 'mask_radial'
  | 'mask_brush'
  | 'mask_erase'
  | 'mask_sam';

export interface PresetBlendState {
  label: string;
  baseRecipe: EditRecipe;
  targetRecipe: EditRecipe;
  amount: number; // 0..200 (%)
}

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  l: Uint32Array;
  shadowClip: boolean;
  highlightClip: boolean;
}

export interface ThumbProgress {
  folder: string;
  completed: number;
  total: number;
  threads: number;
  active: boolean;
}

export interface AiActivityState {
  kind: 'denoise' | 'mask';
  title: string;
  detail: string;
  percent: number | null;
  tile?: number;
  totalTiles?: number;
  backend?: string;
}

interface AiDenoiseProgressPayload {
  modelId: string;
  stage: string;
  tile: number;
  totalTiles: number;
  percent: number;
  backend: string;
}

const FAV_STORAGE_KEY = 'kehys_favorite_folders_v1';
const LAST_EXPORT_STORAGE_KEY = 'kehys_last_export_v1';

export interface SavedLastExport {
  config: ExportConfig;
  label: string;
}

export interface FastExportState {
  running: boolean;
  current: number;
  total: number;
  currentFile: string;
  label: string;
}

export interface PhotoContextMenuState {
  x: number;
  y: number;
  paths: string[];
  primaryPath: string;
}

function loadLastExport(): SavedLastExport | null {
  try {
    const raw = localStorage.getItem(LAST_EXPORT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.config && typeof parsed.label === 'string') {
      return parsed as SavedLastExport;
    }
    return null;
  } catch {
    return null;
  }
}

function loadSavedFavorites(): FolderNode[] {
  try {
    const raw = localStorage.getItem(FAV_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

interface AppState {
  module: AppModule;
  quickRoots: FolderNode[];
  favoriteFolders: FolderNode[];
  folderCounts: Record<string, number>;
  currentFolder: string;
  mediaItems: MediaItem[];
  scanning: boolean;
  scanError: string | null;
  thumbProgress: ThumbProgress;
  treeRefreshNonce: number;

  // Browse Filters & Layout
  thumbSize: number;
  searchQuery: string;
  minRating: number;
  flagFilter: 'all' | FlagState;
  colorFilter: 'all' | ColorLabel;
  rawOnly: boolean;
  sortBy: 'name' | 'date' | 'rating' | 'size';

  // Selection
  selectedPaths: string[];
  activePath: string | null;

  // Develop State
  recipe: EditRecipe;
  history: EditRecipe[];
  future: EditRecipe[];
  copiedRecipe: EditRecipe | null;
  savingSidecar: boolean;
  activeTool: ActiveTool;
  activeMaskId: string | null;
  brushRadius: number;
  brushFeather: number;
  brushFlow: number;
  brushAutoMask: boolean;
  showMaskOverlay: boolean;
  showClipping: boolean;
  softProof: boolean;
  focusPeaking: boolean;
  beforeAfterMode: BeforeAfterMode;
  splitPos: number;
  zoom: number;
  histogram: HistogramData | null;

  // AI & Modals & Presets
  aiModels: AiModelInfo[];
  aiActivity: AiActivityState | null;
  userPresets: UserPreset[];
  presetFolders: string[];
  exportPresets: ExportPreset[];
  lastExport: SavedLastExport | null;
  fastExport: FastExportState | null;
  photoContextMenu: PhotoContextMenuState | null;
  hoverPresetPreview: { name: string; recipe: EditRecipe } | null;
  presetBlend: PresetBlendState | null;
  presetHoverPreviewEnabled: boolean;
  presetsSidebarOpen: boolean;
  developSidebarOpen: boolean;
  aiModelsModalOpen: boolean;
  exportModalOpen: boolean;
  importModalOpen: boolean;
  importInitialSource: string | null;
  detectedDevice: ImportDevice | null;
  activeImport: {
    running: boolean;
    current: number;
    total: number;
    fileName: string;
    destFolder: string;
    skipped: number;
    error: string | null;
  } | null;
  updateModalOpen: boolean;
  tourOpen: boolean;
  appVersion: string;
  appUpdate: AppUpdateInfo | null;
  checkingAppUpdate: boolean;
  statusMessage: string;
  maskRefreshNonce: number;
  liveThumbs: Record<string, string>;
  thumbVersions: Record<string, number>;

  // Actions
  initApp: () => Promise<void>;
  setModule: (m: AppModule) => void;
  openFolder: (path: string) => Promise<void>;
  refreshFolder: () => Promise<void>;
  toggleFavoriteFolder: (node: { name: string; path: string }) => void;
  loadFolderCounts: (paths: string[]) => Promise<void>;
  selectPhoto: (path: string, multi?: boolean, range?: boolean) => Promise<void>;
  openInDevelop: (path: string) => Promise<void>;
  stepPhoto: (delta: number) => Promise<void>;
  jumpPhotoEdge: (edge: 'first' | 'last') => Promise<void>;
  createVirtualCopyForActive: (sourcePath?: string, customName?: string) => Promise<void>;
  renameVirtualCopyItem: (virtualPath: string, newName: string) => Promise<void>;
  deleteVirtualCopyItem: (virtualPath: string) => Promise<void>;
  applyPresetToSelected: (patch: Partial<EditRecipe>, label: string, resetBeforeApply?: boolean) => Promise<void>;
  refreshUserPresets: () => Promise<void>;
  refreshExportPresets: () => Promise<void>;
  setLastExport: (config: ExportConfig, label: string) => void;
  runFastExport: (paths: string[], config: ExportConfig, label: string) => Promise<void>;
  exportWithPrevious: (paths?: string[]) => Promise<void>;
  cancelFastExport: () => void;
  openPhotoContextMenu: (x: number, y: number, primaryPath: string, paths: string[]) => void;
  closePhotoContextMenu: () => void;
  setHoverPresetPreview: (
    preview: { name: string; patch: Partial<EditRecipe>; resetBeforeApply?: boolean } | null
  ) => void;
  setPresetHoverPreviewEnabled: (enabled: boolean) => void;
  setPresetBlendAmount: (amount: number) => void;
  clearPresetBlend: () => void;
  addHealSpot: (spot: HealSpot) => void;
  removeHealSpot: (id: string) => void;
  clearHealSpots: () => void;
  setPresetsSidebarOpen: (open: boolean) => void;
  setDevelopSidebarOpen: (open: boolean) => void;
  toggleBothDevelopSidebars: () => void;

  updateRecipe: (updater: (r: EditRecipe) => EditRecipe, pushHistory?: boolean) => void;
  patchRecipe: (patch: Partial<EditRecipe>, pushHistory?: boolean) => void;
  commitHistoryPoint: (prev: EditRecipe) => void;
  undo: () => void;
  redo: () => void;
  resetActiveRecipe: () => Promise<void>;
  copySettings: () => void;
  pasteSettingsToSelected: () => Promise<void>;

  setRatingForSelected: (rating: number) => Promise<void>;
  setFlagForSelected: (flag: FlagState) => Promise<void>;
  setColorLabelForSelected: (color: ColorLabel) => Promise<void>;

  addMaskLayer: (name: string, initialComponent?: MaskComponent) => string;
  removeMaskLayer: (id: string) => void;
  setActiveMaskId: (id: string | null) => void;
  bumpMaskRefresh: () => void;

  setActiveTool: (tool: ActiveTool) => void;
  setBrushParams: (p: { radius?: number; feather?: number; flow?: number; autoMask?: boolean }) => void;
  setShowMaskOverlay: (v: boolean) => void;
  setShowClipping: (v: boolean) => void;
  setSoftProof: (v: boolean) => void;
  setFocusPeaking: (v: boolean) => void;
  addSnapshot: (name: string) => void;
  applySnapshot: (id: string) => void;
  deleteSnapshot: (id: string) => void;
  setBeforeAfterMode: (m: BeforeAfterMode) => void;
  setSplitPos: (p: number) => void;
  setZoom: (z: number) => void;
  setHistogram: (h: HistogramData) => void;
  setLiveThumb: (path: string, dataUrl: string) => void;
  bumpThumbVersions: (paths: string[], clearLive?: boolean) => void;

  setThumbSize: (sz: number) => void;
  setFilter: (
    patch: Partial<
      Pick<AppState, 'searchQuery' | 'minRating' | 'flagFilter' | 'colorFilter' | 'rawOnly' | 'sortBy'>
    >
  ) => void;
  setExportModalOpen: (v: boolean) => void;
  setImportModalOpen: (v: boolean, initialSource?: string | null) => void;
  setActiveImport: (st: AppState['activeImport']) => void;
  cancelActiveImport: () => void;
  dismissDetectedDevice: () => void;
  setAiModelsModalOpen: (v: boolean) => void;
  setUpdateModalOpen: (v: boolean) => void;
  setTourOpen: (v: boolean) => void;
  checkForAppUpdate: (manual?: boolean) => Promise<void>;
  setAiActivity: (a: AiActivityState | null) => void;
  refreshAiModels: () => Promise<void>;
  setStatusMessage: (msg: string) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let thumbListenerBound = false;
let nextClientJobId = 1;
let activeThumbJobId = 0;

function scheduleSidecarSave(
  path: string,
  recipe: EditRecipe,
  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void
) {
  if (saveTimer) clearTimeout(saveTimer);
  set({ savingSidecar: true });
  saveTimer = setTimeout(async () => {
    try {
      await saveRecipe(path, recipe);
      set((s) => ({
        savingSidecar: false,
        thumbVersions: {
          ...s.thumbVersions,
          [path]: (s.thumbVersions[path] || 0) + 1,
        },
      }));
    } catch (err) {
      set({ savingSidecar: false, statusMessage: `Sidecar save failed: ${String(err)}` });
    }
  }, 240);
}

export const useAppStore = create<AppState>((set, get) => ({
  module: 'browse',
  quickRoots: [],
  favoriteFolders: loadSavedFavorites(),
  folderCounts: {},
  currentFolder: '',
  mediaItems: [],
  scanning: false,
  scanError: null,
  thumbProgress: { folder: '', completed: 0, total: 0, threads: 0, active: false },
  treeRefreshNonce: 0,

  thumbSize: 210,
  searchQuery: '',
  minRating: 0,
  flagFilter: 'all',
  colorFilter: 'all',
  rawOnly: false,
  sortBy: 'name',

  selectedPaths: [],
  activePath: null,

  recipe: createDefaultRecipe(),
  history: [],
  future: [],
  copiedRecipe: null,
  savingSidecar: false,
  activeTool: 'hand',
  activeMaskId: null,
  brushRadius: 0.06,
  brushFeather: 0.5,
  brushFlow: 0.85,
  brushAutoMask: false,
  showMaskOverlay: false,
  showClipping: false,
  softProof: false,
  focusPeaking: false,
  beforeAfterMode: 'off',
  splitPos: 0.5,
  zoom: 0,
  histogram: null,

  aiModels: [],
  aiActivity: null,
  userPresets: [],
  presetFolders: ['My Presets'],
  exportPresets: [],
  lastExport: loadLastExport(),
  fastExport: null,
  photoContextMenu: null,
  hoverPresetPreview: null,
  presetBlend: null,
  presetHoverPreviewEnabled: (() => {
    try {
      return localStorage.getItem('kehys_preset_hover_preview_v1') !== '0';
    } catch {
      return true;
    }
  })(),
  presetsSidebarOpen: (() => {
    try {
      return localStorage.getItem('kehys_presets_sidebar_open_v1') !== '0';
    } catch {
      return true;
    }
  })(),
  developSidebarOpen: (() => {
    try {
      return localStorage.getItem('kehys_develop_sidebar_open_v1') !== '0';
    } catch {
      return true;
    }
  })(),
  aiModelsModalOpen: false,
  exportModalOpen: false,
  importModalOpen: false,
  importInitialSource: null,
  detectedDevice: null,
  activeImport: null,
  updateModalOpen: false,
  tourOpen: (() => {
    try {
      const isDemo =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('demo') === '1';
      if (isDemo) return false;
      return localStorage.getItem('kehys_onboarding_seen_v1') !== '1';
    } catch {
      return false;
    }
  })(),
  appVersion: '',
  appUpdate: null,
  checkingAppUpdate: false,
  statusMessage: 'Ready — No catalog required. Browse any folder directly.',
  maskRefreshNonce: 0,
  liveThumbs: {},
  thumbVersions: {},

  initApp: async () => {
    if (!thumbListenerBound) {
      thumbListenerBound = true;
      listen<ThumbBatchEvent>('thumbs-batch', (ev) => {
        const payload = ev.payload;
        if (payload.jobId !== activeThumbJobId) return;
        const cur = get().currentFolder;
        if (payload.folder.toLowerCase() !== cur.toLowerCase()) return;

        const updates = new Map(payload.items.map((it) => [it.path, it]));
        set((s) => ({
          mediaItems: s.mediaItems.map((m) => {
            const u = updates.get(m.path) ?? updates.get(m.sourcePath);
            if (!u) return m;
            return {
              ...m,
              thumbReady: u.ok,
              thumbFailed: !u.ok,
              width: u.width || m.width,
              height: u.height || m.height,
              exif: u.exif.camera || u.exif.focalLength || u.exif.iso ? u.exif : m.exif,
            };
          }),
          thumbProgress: {
            folder: payload.folder,
            completed: payload.completed,
            total: payload.total,
            threads: payload.threads,
            active: !payload.done,
          },
          statusMessage: payload.done
            ? `${s.mediaItems.length} photos ready in ${payload.folder}`
            : `Generating previews: ${payload.completed} / ${payload.total} (${payload.threads} threads)`,
        }));
      }).catch(() => {});

      listen<ImportDevice>('import-device-detected', (ev) => {
        const dev = ev.payload;
        if (!dev?.path) return;
        set({
          detectedDevice: dev,
          statusMessage: `Camera card detected: ${dev.label} (${dev.photoCount} photos)`,
        });
      }).catch(() => {});

      listen<ImportProgressEvent>('import-progress', (ev) => {
        const p = ev.payload;
        set({
          activeImport: {
            running: !p.done,
            current: p.current,
            total: p.total,
            fileName: p.fileName,
            destFolder: p.destFolder,
            skipped: p.skipped,
            error: p.errors?.length ? p.errors[0] : null,
          },
        });
      }).catch(() => {});

      listen<AiDenoiseProgressPayload>('ai-denoise-progress', (ev) => {
        const p = ev.payload;
        if (p.stage === 'done' || p.stage === 'error') {
          set({ aiActivity: null });
          return;
        }
        const detail =
          p.stage === 'decoding'
            ? 'Decoding image for neural denoising…'
            : p.stage === 'loading'
              ? 'Loading SCUNet ONNX model…'
              : p.totalTiles > 1
                ? `Denoising tile ${p.tile} / ${p.totalTiles}`
                : 'Applying neural noise reduction…';
        set({
          aiActivity: {
            kind: 'denoise',
            title: p.modelId === 'scunet_gan' ? 'AI Denoise (SCUNet GAN)' : 'AI Denoise (SCUNet PSNR)',
            detail,
            percent: Math.round(Math.min(100, Math.max(0, p.percent))),
            tile: p.tile,
            totalTiles: p.totalTiles,
            backend: p.backend || undefined,
          },
        });
      }).catch(() => {});
    }

    try {
      const [roots, models, diskPresets, diskFolders, diskExportPresets] = await Promise.all([
        getQuickRoots(),
        listAiModels(),
        listUserPresets().catch(() => [] as UserPreset[]),
        listPresetFolders().catch(() => ['My Presets']),
        listExportPresets().catch(() => [] as ExportPreset[]),
      ]);
      set({
        quickRoots: roots,
        aiModels: models,
        userPresets: diskPresets,
        presetFolders: diskFolders.length ? diskFolders : ['My Presets'],
        exportPresets: diskExportPresets,
      });

      // Load photo counts asynchronously for quick roots + favorites (non-recursive)
      const countTargets = [
        ...roots.filter((r) => !r.isDrive).map((r) => r.path),
        ...get().favoriteFolders.map((f) => f.path),
      ];
      if (countTargets.length) {
        get().loadFolderCounts(countTargets);
      }

      const pics = roots.find((r) => r.name === 'Pictures') ?? roots[0];
      if (pics) {
        await get().openFolder(pics.path);
      }

      // Read current version and check GitHub Releases silently in background
      getAppVersion()
        .then((v) => set({ appVersion: v }))
        .catch(() => {});
      get().checkForAppUpdate(false);
    } catch (e) {
      set({ statusMessage: `Init warning: ${String(e)}` });
    }
  },

  setModule: (m) =>
    set((s) => ({
      module: m,
      hoverPresetPreview: null,
      showMaskOverlay: m === 'develop' ? s.showMaskOverlay : false,
    })),

  toggleFavoriteFolder: (node) => {
    const cur = get().favoriteFolders;
    const exists = cur.some((f) => f.path.toLowerCase() === node.path.toLowerCase());
    const next = exists
      ? cur.filter((f) => f.path.toLowerCase() !== node.path.toLowerCase())
      : [
          ...cur,
          { name: node.name || node.path.split(/[\\/]/).pop() || node.path, path: node.path, hasChildren: true },
        ];
    try {
      localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
    set({ favoriteFolders: next });
    if (!exists) {
      get().loadFolderCounts([node.path]);
    }
  },

  loadFolderCounts: async (paths) => {
    const unique = Array.from(new Set(paths)).filter((p) => p && get().folderCounts[p] === undefined);
    if (!unique.length) return;
    try {
      const counts = await countFolderItems(unique);
      set((s) => ({ folderCounts: { ...s.folderCounts, ...counts } }));
    } catch {
      // ignore count errors on restricted system dirs
    }
  },

  openFolder: async (path) => {
    const curFolder = get().currentFolder;
    const isSameFolder =
      !!curFolder && curFolder.toLowerCase() === path.toLowerCase() && get().mediaItems.length > 0;
    if (isSameFolder) {
      await get().refreshFolder();
      return;
    }

    // Cancel any previous folder's thumbnail generation immediately
    activeThumbJobId = 0;
    cancelFolderThumbs().catch(() => {});

    set({
      currentFolder: path,
      scanning: true,
      scanError: null,
      thumbProgress: { folder: path, completed: 0, total: 0, threads: 0, active: false },
    });

    try {
      const items = await scanFolder(path, 420);
      const prevActive = get().activePath;
      const keepActive = items.find((i) => i.path === prevActive)?.path ?? items[0]?.path ?? null;

      const missing = items
        .filter((i) => !i.thumbReady && !i.isVirtualCopy)
        .map((i) => i.path);
      const cachedCount = items.length - missing.length;

      set((s) => ({
        mediaItems: items,
        scanning: false,
        selectedPaths: keepActive ? [keepActive] : [],
        activePath: keepActive,
        liveThumbs: {},
        folderCounts: { ...s.folderCounts, [path]: items.length },
        thumbProgress:
          missing.length > 0
            ? { folder: path, completed: 0, total: missing.length, threads: 0, active: true }
            : { folder: path, completed: items.length, total: items.length, threads: 0, active: false },
        statusMessage:
          missing.length > 0
            ? `${items.length} photos (${cachedCount} cached) — generating ${missing.length} previews in parallel…`
            : `${items.length} photo${items.length === 1 ? '' : 's'} in ${path}`,
      }));

      // Kick off multi-core batched thumbnail + EXIF generation strictly for missing items in THIS folder
      if (missing.length > 0) {
        const jobId = nextClientJobId++;
        activeThumbJobId = jobId;
        startFolderThumbs(jobId, path, missing, 420).catch(() => {});
      }

      if (keepActive) {
        const rec = await loadRecipe(keepActive);
        set({ recipe: rec, history: [], future: [], activeMaskId: rec.masks[0]?.id ?? null });
        // Fetch EXIF lazily for active photo if not loaded yet
        const activeItem = items.find((i) => i.path === keepActive);
        if (activeItem && !activeItem.exif.camera && activeItem.width === 0) {
          readPhotoExif(keepActive)
            .then((info) => {
              set((s) => ({
                mediaItems: s.mediaItems.map((m) =>
                  m.path === keepActive
                    ? { ...m, exif: info.exif, width: info.width || m.width, height: info.height || m.height }
                    : m
                ),
              }));
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      set({ scanning: false, scanError: String(err), mediaItems: [] });
    }
  },

  refreshFolder: async () => {
    const path = get().currentFolder;
    if (!path) return;

    // Non-destructive in-place refresh: keeps grid mounted, scroll position, selection,
    // expanded folder tree, and live edited thumbnails intact!
    set((s) => ({
      treeRefreshNonce: s.treeRefreshNonce + 1,
      statusMessage: `Refreshing ${path}…`,
    }));

    try {
      const prevItems = get().mediaItems;
      const prevPaths = new Set(prevItems.map((m) => m.path));
      const prevByPath = new Map(prevItems.map((m) => [m.path, m]));
      const items = await scanFolder(path, 420);

      // Keep any already-loaded EXIF/dimensions from previous scan if unchanged
      const merged = items.map((it) => {
        const old = prevByPath.get(it.path);
        if (!old) return it;
        return {
          ...it,
          width: it.width || old.width,
          height: it.height || old.height,
          exif: it.exif.camera || it.exif.focalLength || it.exif.iso ? it.exif : old.exif,
        };
      });

      const newCount = merged.filter((it) => !prevPaths.has(it.path)).length;
      const removedCount = prevItems.filter((old) => !merged.some((it) => it.path === old.path)).length;
      const missing = merged
        .filter((i) => !i.thumbReady && !i.isVirtualCopy)
        .map((i) => i.path);

      const newSet = new Set(merged.map((m) => m.path));
      const keptSelected = get().selectedPaths.filter((p) => newSet.has(p));
      const prevActive = get().activePath;
      const keepActive =
        prevActive && newSet.has(prevActive) ? prevActive : merged[0]?.path ?? null;

      set((s) => {
        const nextLive: Record<string, string> = {};
        for (const [k, v] of Object.entries(s.liveThumbs)) {
          if (newSet.has(k)) nextLive[k] = v;
        }
        const summary =
          newCount > 0 || removedCount > 0
            ? `Refreshed: ${newCount > 0 ? `+${newCount} new` : ''}${newCount > 0 && removedCount > 0 ? ', ' : ''}${removedCount > 0 ? `-${removedCount} removed` : ''} (${merged.length} total)`
            : `Folder up to date (${merged.length} photo${merged.length === 1 ? '' : 's'})`;
        return {
          mediaItems: merged,
          scanning: false,
          selectedPaths: keptSelected.length ? keptSelected : keepActive ? [keepActive] : [],
          activePath: keepActive,
          liveThumbs: nextLive,
          folderCounts: { ...s.folderCounts, [path]: merged.length },
          thumbProgress:
            missing.length > 0
              ? { folder: path, completed: 0, total: missing.length, threads: 0, active: true }
              : { folder: path, completed: merged.length, total: merged.length, threads: 0, active: false },
          statusMessage:
            missing.length > 0
              ? `${summary} — generating ${missing.length} new preview${missing.length === 1 ? '' : 's'}…`
              : summary,
        };
      });

      if (missing.length > 0) {
        const jobId = nextClientJobId++;
        activeThumbJobId = jobId;
        startFolderThumbs(jobId, path, missing, 420).catch(() => {});
      }
    } catch (err) {
      set({ statusMessage: `Refresh failed: ${String(err)}` });
    }
  },

  selectPhoto: async (path, multi = false, range = false) => {
    const { selectedPaths, activePath, mediaItems } = get();
    let nextSelected: string[];
    if (range && activePath) {
      const i0 = mediaItems.findIndex((m) => m.path === activePath);
      const i1 = mediaItems.findIndex((m) => m.path === path);
      if (i0 >= 0 && i1 >= 0) {
        const lo = Math.min(i0, i1);
        const hi = Math.max(i0, i1);
        nextSelected = mediaItems.slice(lo, hi + 1).map((m) => m.path);
      } else {
        nextSelected = [path];
      }
    } else if (multi) {
      if (selectedPaths.includes(path)) {
        nextSelected = selectedPaths.length > 1 ? selectedPaths.filter((p) => p !== path) : [path];
      } else {
        nextSelected = [...selectedPaths, path];
      }
    } else {
      nextSelected = [path];
    }

    set({ selectedPaths: nextSelected, activePath: path });
    try {
      const rec = await loadRecipe(path);
      set({
        recipe: rec,
        history: [],
        future: [],
        activeMaskId: rec.masks[0]?.id ?? null,
      });
    } catch {
      set({ recipe: createDefaultRecipe(), history: [], future: [], activeMaskId: null });
    }

    // Populate EXIF on demand for selected item if not yet loaded
    const item = mediaItems.find((m) => m.path === path);
    if (item && !item.exif.camera && item.width === 0) {
      readPhotoExif(path)
        .then((info) => {
          set((s) => ({
            mediaItems: s.mediaItems.map((m) =>
              m.path === path
                ? { ...m, exif: info.exif, width: info.width || m.width, height: info.height || m.height }
                : m
            ),
          }));
        })
        .catch(() => {});
    }
  },

  openInDevelop: async (path) => {
    await get().selectPhoto(path, false, false);
    set({ module: 'develop', zoom: 0 });
  },

  stepPhoto: async (delta) => {
    const { mediaItems, activePath } = get();
    if (!mediaItems.length) return;
    const idx = mediaItems.findIndex((m) => m.path === activePath);
    const nextIdx = Math.min(mediaItems.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + delta));
    const next = mediaItems[nextIdx];
    if (next && next.path !== activePath) {
      await get().selectPhoto(next.path, false, false);
    }
  },

  jumpPhotoEdge: async (edge) => {
    const { mediaItems, activePath } = get();
    if (!mediaItems.length) return;
    const target = edge === 'first' ? mediaItems[0] : mediaItems[mediaItems.length - 1];
    if (target && target.path !== activePath) {
      await get().selectPhoto(target.path, false, false);
    }
  },

  createVirtualCopyForActive: async (overridePath, customName) => {
    const { activePath, mediaItems, recipe } = get();
    const targetPath = overridePath ?? activePath;
    if (!targetPath) return;

    // Flush any pending unsaved recipe edits to disk before cloning so the copy inherits exact latest edits
    if (targetPath === activePath && saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveRecipe(targetPath, recipe).catch(() => {});
    }

    try {
      const newItem = await createVirtualCopy(targetPath, customName, 420);
      const srcIdx = mediaItems.findIndex((m) => m.path === targetPath);
      // Inherit cached EXIF & dimensions from source item immediately
      const srcItem = srcIdx >= 0 ? mediaItems[srcIdx] : null;
      if (srcItem) {
        newItem.width = srcItem.width;
        newItem.height = srcItem.height;
        newItem.exif = srcItem.exif;
        newItem.thumbReady = srcItem.thumbReady;
      }

      // Insert right after the source photo (and any existing virtual copies of it)
      const nextItems = [...mediaItems];
      if (srcIdx >= 0) {
        let insertAt = srcIdx + 1;
        while (
          insertAt < nextItems.length &&
          nextItems[insertAt].sourcePath === newItem.sourcePath
        ) {
          insertAt++;
        }
        nextItems.splice(insertAt, 0, newItem);
      } else {
        nextItems.push(newItem);
      }

      const vcRecipe = await loadRecipe(newItem.path);
      set({
        mediaItems: nextItems,
        activePath: newItem.path,
        selectedPaths: [newItem.path],
        recipe: vcRecipe,
        history: [],
        future: [],
        hoverPresetPreview: null,
        statusMessage: `Created Virtual Copy "${newItem.copyName}" (0 bytes duplicated — sidecar only).`,
      });
    } catch (err) {
      set({ statusMessage: `Create Virtual Copy failed: ${String(err)}` });
    }
  },

  renameVirtualCopyItem: async (virtualPath, newName) => {
    try {
      const updated = await renameVirtualCopy(virtualPath, newName);
      const label = updated.copyName || newName.trim() || 'Copy';
      set((s) => ({
        mediaItems: s.mediaItems.map((m) =>
          m.path === virtualPath ? { ...m, copyName: label } : m
        ),
        recipe: s.activePath === virtualPath ? { ...s.recipe, copyName: label } : s.recipe,
        statusMessage: `Renamed Virtual Copy to "${label}".`,
      }));
    } catch (err) {
      set({ statusMessage: `Rename Virtual Copy failed: ${String(err)}` });
    }
  },

  deleteVirtualCopyItem: async (virtualPath) => {
    try {
      await deleteVirtualCopy(virtualPath);
      const { mediaItems, activePath, selectedPaths } = get();
      const idx = mediaItems.findIndex((m) => m.path === virtualPath);
      const nextItems = mediaItems.filter((m) => m.path !== virtualPath);
      const nextSel = selectedPaths.filter((p) => p !== virtualPath);
      let nextActive = activePath;
      if (activePath === virtualPath) {
        const fallback = nextItems[Math.max(0, idx - 1)] ?? nextItems[0] ?? null;
        nextActive = fallback ? fallback.path : null;
      }

      set({
        mediaItems: nextItems,
        selectedPaths: nextSel.length ? nextSel : nextActive ? [nextActive] : [],
        activePath: nextActive,
        hoverPresetPreview: null,
        statusMessage: 'Deleted Virtual Copy (original photo file untouched).',
      });

      if (nextActive && nextActive !== activePath) {
        const loaded = await loadRecipe(nextActive);
        set({ recipe: loaded, history: [], future: [] });
      }
    } catch (err) {
      set({ statusMessage: `Delete Virtual Copy failed: ${String(err)}` });
    }
  },

  refreshUserPresets: async () => {
    try {
      const [list, folders] = await Promise.all([listUserPresets(), listPresetFolders()]);
      set({
        userPresets: list,
        presetFolders: folders.length ? folders : ['My Presets'],
      });
    } catch {
      // ignore
    }
  },

  refreshExportPresets: async () => {
    try {
      const list = await listExportPresets();
      set({ exportPresets: list });
    } catch {
      // ignore
    }
  },

  setLastExport: (config, label) => {
    const saved: SavedLastExport = { config: structuredClone(config), label };
    try {
      localStorage.setItem(LAST_EXPORT_STORAGE_KEY, JSON.stringify(saved));
    } catch {
      // ignore
    }
    set({ lastExport: saved });
  },

  runFastExport: async (paths, config, label) => {
    if (!paths.length) return;
    if (get().fastExport?.running) {
      set({ statusMessage: 'An export is already running — wait for it to finish or cancel it.' });
      return;
    }

    // Flush any pending unsaved sidecar changes for active photo before exporting
    const { activePath, recipe, currentFolder } = get();
    if (activePath && paths.includes(activePath) && saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveRecipe(activePath, recipe).catch(() => {});
    }

    // Resolve outputDir: if preset didn't pin a fixed folder, use currentFolder (or photo's folder)
    const resolvedConfig: ExportConfig = {
      ...config,
      outputDir: config.outputDir?.trim() ? config.outputDir : currentFolder || '',
    };

    get().setLastExport(resolvedConfig, label);

    const jobId = `fast_${Date.now()}`;
    set({
      fastExport: {
        running: true,
        current: 0,
        total: paths.length,
        currentFile: '',
        label,
      },
      statusMessage: `Fast Export (${label}): starting ${paths.length} photo(s)…`,
    });

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listen<ExportProgressEvent>('export-progress', (ev) => {
        if (ev.payload.jobId !== jobId) return;
        set({
          fastExport: {
            running: ev.payload.status === 'running',
            current: ev.payload.current,
            total: ev.payload.total,
            currentFile: ev.payload.currentFile,
            label,
          },
        });
      });
    } catch {
      // ignore non-tauri env
    }

    try {
      const files = await exportBatch(jobId, paths, resolvedConfig);
      set({
        fastExport: null,
        statusMessage: `Fast Export (${label}) complete: ${files.length} file${files.length === 1 ? '' : 's'} saved.`,
      });
    } catch (err) {
      set({
        fastExport: null,
        statusMessage: `Fast Export failed: ${String(err)}`,
      });
    } finally {
      unlisten?.();
    }
  },

  exportWithPrevious: async (overridePaths) => {
    const { lastExport, module, activePath, selectedPaths } = get();
    if (!lastExport) {
      set({ statusMessage: 'No previous export settings yet — run an export first.' });
      return;
    }
    const targets =
      overridePaths && overridePaths.length > 0
        ? overridePaths
        : module === 'develop' && activePath
          ? [activePath]
          : selectedPaths;
    if (!targets.length) return;
    await get().runFastExport(targets, lastExport.config, lastExport.label);
  },

  cancelFastExport: () => {
    cancelExport().catch(() => {});
    set({ fastExport: null, statusMessage: 'Export cancelled.' });
  },

  openPhotoContextMenu: (x, y, primaryPath, paths) => {
    set({ photoContextMenu: { x, y, primaryPath, paths } });
  },

  closePhotoContextMenu: () => {
    if (get().photoContextMenu !== null) {
      set({ photoContextMenu: null });
    }
  },

  setHoverPresetPreview: (preview) => {
    if (!preview) {
      if (get().hoverPresetPreview !== null) {
        set({ hoverPresetPreview: null });
      }
      return;
    }
    if (!get().presetHoverPreviewEnabled) return;
    const existing = get().recipe;
    const base = preview.resetBeforeApply
      ? {
          ...createDefaultRecipe(),
          rating: existing.rating,
          flag: existing.flag,
          colorLabel: existing.colorLabel,
          tags: existing.tags,
          crop: existing.crop,
          masks: existing.masks,
          aiDenoiseEnabled: existing.aiDenoiseEnabled,
          aiDenoiseModel: existing.aiDenoiseModel,
          aiDenoiseStrength: existing.aiDenoiseStrength,
        }
      : structuredClone(existing);
    const merged: EditRecipe = {
      ...base,
      ...structuredClone(preview.patch),
      // Keep organization, masks, crop, and loaded AI denoise texture untouched during fast hover preview
      rating: existing.rating,
      flag: existing.flag,
      colorLabel: existing.colorLabel,
      tags: existing.tags,
      masks: existing.masks,
      crop: existing.crop,
      aiDenoiseEnabled: existing.aiDenoiseEnabled,
      aiDenoiseModel: existing.aiDenoiseModel,
    };
    set({ hoverPresetPreview: { name: preview.name, recipe: merged } });
  },

  setPresetHoverPreviewEnabled: (enabled) => {
    try {
      localStorage.setItem('kehys_preset_hover_preview_v1', enabled ? '1' : '0');
    } catch {
      // ignore
    }
    set({ presetHoverPreviewEnabled: enabled, hoverPresetPreview: enabled ? get().hoverPresetPreview : null });
  },

  setPresetsSidebarOpen: (open) => {
    try {
      localStorage.setItem('kehys_presets_sidebar_open_v1', open ? '1' : '0');
    } catch {
      // ignore
    }
    set({ presetsSidebarOpen: open, hoverPresetPreview: open ? get().hoverPresetPreview : null });
  },

  setDevelopSidebarOpen: (open) => {
    try {
      localStorage.setItem('kehys_develop_sidebar_open_v1', open ? '1' : '0');
    } catch {
      // ignore
    }
    set({ developSidebarOpen: open });
  },

  toggleBothDevelopSidebars: () => {
    const { presetsSidebarOpen, developSidebarOpen } = get();
    const next = !(presetsSidebarOpen || developSidebarOpen);
    try {
      localStorage.setItem('kehys_presets_sidebar_open_v1', next ? '1' : '0');
      localStorage.setItem('kehys_develop_sidebar_open_v1', next ? '1' : '0');
    } catch {
      // ignore
    }
    set({
      presetsSidebarOpen: next,
      developSidebarOpen: next,
      hoverPresetPreview: next ? get().hoverPresetPreview : null,
    });
  },

  applyPresetToSelected: async (patch, label, resetBeforeApply = false) => {
    const { module, selectedPaths, activePath, recipe } = get();
    const targets = module === 'develop' && activePath ? [activePath] : selectedPaths;
    if (!targets.length) return;

    const applyTo = (existing: EditRecipe): EditRecipe => {
      const base = resetBeforeApply
        ? {
            ...createDefaultRecipe(),
            rating: existing.rating,
            flag: existing.flag,
            colorLabel: existing.colorLabel,
            tags: existing.tags,
            crop: existing.crop,
            masks: existing.masks,
          }
        : structuredClone(existing);
      return {
        ...base,
        ...structuredClone(patch),
        // Always keep per-photo organization unless explicitly overridden
        rating: existing.rating,
        flag: existing.flag,
        colorLabel: existing.colorLabel,
        tags: existing.tags,
        masks: existing.masks,
        crop: patch.crop ? structuredClone(patch.crop) : existing.crop,
      };
    };

    if (targets.length === 1 && targets[0] === activePath) {
      const baseSnap = structuredClone(recipe);
      const next = applyTo(recipe);
      set({
        hoverPresetPreview: null,
        presetBlend: {
          label,
          baseRecipe: baseSnap,
          targetRecipe: structuredClone(next),
          amount: 100,
        },
      });
      get().updateRecipe(() => next, true);
      set({ statusMessage: `Applied preset "${label}" (adjust Amount slider 0–200% in Presets).` });
      return;
    }

    for (const p of targets) {
      const existing = p === activePath ? recipe : await loadRecipe(p);
      const next = applyTo(existing);
      await saveRecipe(p, next);
      if (p === activePath) {
        set((s) => ({
          history: [...s.history.slice(-49), s.recipe],
          recipe: next,
        }));
      }
    }
    set((s) => {
      const nextVers = { ...s.thumbVersions };
      const nextLive = { ...s.liveThumbs };
      for (const p of targets) {
        nextVers[p] = (nextVers[p] || 0) + 1;
        delete nextLive[p];
      }
      return {
        mediaItems: s.mediaItems.map((m) =>
          targets.includes(m.path) ? { ...m, hasSidecar: true } : m
        ),
        thumbVersions: nextVers,
        liveThumbs: nextLive,
        statusMessage: `Applied preset "${label}" to ${targets.length} photo(s).`,
      };
    });
  },

  updateRecipe: (updater, pushHistory = false) => {
    const { recipe, activePath, history, mediaItems } = get();
    const next = updater(structuredClone(recipe));
    const nextHistory = pushHistory ? [...history.slice(-49), recipe] : history;

    const nextMedia = activePath
      ? mediaItems.map((m) =>
          m.path === activePath
            ? {
                ...m,
                hasSidecar: true,
                rating: next.rating,
                flag: next.flag,
                colorLabel: next.colorLabel,
              }
            : m
        )
      : mediaItems;

    set({
      recipe: next,
      history: nextHistory,
      future: pushHistory ? [] : get().future,
      mediaItems: nextMedia,
    });
    if (activePath) {
      scheduleSidecarSave(activePath, next, set);
    }
  },

  patchRecipe: (patch, pushHistory = false) => {
    get().updateRecipe((r) => ({ ...r, ...patch }), pushHistory);
  },

  commitHistoryPoint: (prev) => {
    set((s) => ({ history: [...s.history.slice(-49), prev], future: [] }));
  },

  undo: () => {
    const { history, recipe, future, activePath } = get();
    if (!history.length) return;
    const prev = history[history.length - 1];
    set({
      recipe: prev,
      history: history.slice(0, -1),
      future: [recipe, ...future.slice(0, 49)],
    });
    if (activePath) scheduleSidecarSave(activePath, prev, set);
  },

  redo: () => {
    const { history, recipe, future, activePath } = get();
    if (!future.length) return;
    const next = future[0];
    set({
      recipe: next,
      history: [...history, recipe],
      future: future.slice(1),
    });
    if (activePath) scheduleSidecarSave(activePath, next, set);
  },

  resetActiveRecipe: async () => {
    const { activePath, recipe } = get();
    if (!activePath) return;
    const prev = structuredClone(recipe);
    const fresh = await resetRecipe(activePath);
    set((s) => {
      const nextLive = { ...s.liveThumbs };
      delete nextLive[activePath];
      return {
        recipe: fresh,
        history: [...s.history.slice(-49), prev],
        future: [],
        activeMaskId: null,
        liveThumbs: nextLive,
        thumbVersions: {
          ...s.thumbVersions,
          [activePath]: (s.thumbVersions[activePath] || 0) + 1,
        },
        mediaItems: s.mediaItems.map((m) =>
          m.path === activePath
            ? { ...m, hasSidecar: m.isVirtualCopy, rating: 0, flag: 'none', colorLabel: 'none' }
            : m
        ),
        statusMessage: 'Reset all edits.',
      };
    });
  },

  copySettings: () => {
    set({
      copiedRecipe: structuredClone(get().recipe),
      statusMessage: 'Copied Develop settings to clipboard.',
    });
  },

  pasteSettingsToSelected: async () => {
    const { copiedRecipe, selectedPaths, activePath } = get();
    if (!copiedRecipe || !selectedPaths.length) return;
    for (const p of selectedPaths) {
      const existing = await loadRecipe(p);
      const merged: EditRecipe = {
        ...structuredClone(copiedRecipe),
        rating: existing.rating,
        flag: existing.flag,
        colorLabel: existing.colorLabel,
        tags: existing.tags,
        masks: existing.masks,
      };
      await saveRecipe(p, merged);
      if (p === activePath) {
        set((s) => ({
          history: [...s.history.slice(-49), s.recipe],
          recipe: merged,
        }));
      }
    }
    set((s) => {
      const nextVers = { ...s.thumbVersions };
      const nextLive = { ...s.liveThumbs };
      for (const p of selectedPaths) {
        nextVers[p] = (nextVers[p] || 0) + 1;
        delete nextLive[p];
      }
      return {
        mediaItems: s.mediaItems.map((m) =>
          selectedPaths.includes(m.path) ? { ...m, hasSidecar: true } : m
        ),
        thumbVersions: nextVers,
        liveThumbs: nextLive,
        statusMessage: `Pasted Develop settings to ${selectedPaths.length} photo(s).`,
      };
    });
  },

  setRatingForSelected: async (rating) => {
    const { selectedPaths, activePath } = get();
    for (const p of selectedPaths) {
      const rec = p === activePath ? structuredClone(get().recipe) : await loadRecipe(p);
      rec.rating = rec.rating === rating ? 0 : rating;
      await saveRecipe(p, rec);
      if (p === activePath) set({ recipe: rec });
    }
    set((s) => ({
      mediaItems: s.mediaItems.map((m) =>
        selectedPaths.includes(m.path)
          ? { ...m, hasSidecar: true, rating: m.rating === rating ? 0 : rating }
          : m
      ),
    }));
  },

  setFlagForSelected: async (flag) => {
    const { selectedPaths, activePath } = get();
    for (const p of selectedPaths) {
      const rec = p === activePath ? structuredClone(get().recipe) : await loadRecipe(p);
      rec.flag = flag;
      await saveRecipe(p, rec);
      if (p === activePath) set({ recipe: rec });
    }
    set((s) => ({
      mediaItems: s.mediaItems.map((m) =>
        selectedPaths.includes(m.path) ? { ...m, hasSidecar: true, flag } : m
      ),
    }));
  },

  setColorLabelForSelected: async (colorLabel) => {
    const { selectedPaths, activePath } = get();
    for (const p of selectedPaths) {
      const rec = p === activePath ? structuredClone(get().recipe) : await loadRecipe(p);
      rec.colorLabel = rec.colorLabel === colorLabel ? 'none' : colorLabel;
      await saveRecipe(p, rec);
      if (p === activePath) set({ recipe: rec });
    }
    set((s) => ({
      mediaItems: s.mediaItems.map((m) =>
        selectedPaths.includes(m.path)
          ? { ...m, hasSidecar: true, colorLabel: m.colorLabel === colorLabel ? 'none' : colorLabel }
          : m
      ),
    }));
  },

  addMaskLayer: (name, initialComponent) => {
    const id = `mask_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const newLayer: MaskLayer = {
      id,
      name,
      enabled: true,
      invert: false,
      opacity: 100,
      components: initialComponent ? [initialComponent] : [],
      adjustments: createDefaultLocalAdjustments(),
    };
    get().updateRecipe((r) => {
      r.masks.push(newLayer);
      return r;
    }, true);
    set({ activeMaskId: id, showMaskOverlay: true });
    return id;
  },

  removeMaskLayer: (id) => {
    get().updateRecipe((r) => {
      r.masks = r.masks.filter((m) => m.id !== id);
      return r;
    }, true);
    const remaining = get().recipe.masks;
    set({ activeMaskId: remaining[0]?.id ?? null });
  },

  setActiveMaskId: (id) => set({ activeMaskId: id }),
  bumpMaskRefresh: () => set((s) => ({ maskRefreshNonce: s.maskRefreshNonce + 1 })),

  setActiveTool: (tool) => set({ activeTool: tool }),
  setBrushParams: (p) =>
    set((s) => ({
      brushRadius: p.radius ?? s.brushRadius,
      brushFeather: p.feather ?? s.brushFeather,
      brushFlow: p.flow ?? s.brushFlow,
      brushAutoMask: p.autoMask ?? s.brushAutoMask,
    })),
  setShowMaskOverlay: (v) => set({ showMaskOverlay: v }),
  setShowClipping: (v) => set({ showClipping: v }),
  setSoftProof: (v) => set({ softProof: v }),
  setFocusPeaking: (v) => set({ focusPeaking: v }),
  addSnapshot: (name) => {
    const clean = name.trim() || `Snapshot ${(get().recipe.snapshots?.length ?? 0) + 1}`;
    const snap = structuredClone(get().recipe);
    const { snapshots: _ignore, ...stateOnly } = snap;
    get().updateRecipe((r) => {
      if (!r.snapshots) r.snapshots = [];
      r.snapshots.unshift({
        id: `snap_${Date.now().toString(36)}`,
        name: clean,
        createdAt: new Date().toLocaleString(),
        state: stateOnly,
      });
      return r;
    }, false);
    set({ statusMessage: `Saved snapshot "${clean}".` });
  },
  applySnapshot: (id) => {
    const found = (get().recipe.snapshots ?? []).find((s) => s.id === id);
    if (!found) return;
    get().updateRecipe((r) => ({
      ...r,
      ...structuredClone(found.state),
      snapshots: r.snapshots,
    }), true);
    set({ statusMessage: `Restored snapshot "${found.name}".` });
  },
  deleteSnapshot: (id) => {
    get().updateRecipe((r) => ({
      ...r,
      snapshots: (r.snapshots ?? []).filter((s) => s.id !== id),
    }), false);
  },
  setBeforeAfterMode: (m) => set({ beforeAfterMode: m }),
  setSplitPos: (p) => set({ splitPos: Math.min(0.98, Math.max(0.02, p)) }),
  setZoom: (z) => set({ zoom: z }),
  setHistogram: (h) => set({ histogram: h }),
  setPresetBlendAmount: (amount) => {
    const blend = get().presetBlend;
    if (!blend) return;
    const clamped = Math.max(0, Math.min(200, Math.round(amount)));
    const t = clamped / 100;
    const b = blend.baseRecipe;
    const g = blend.targetRecipe;
    const lerp = (a: number, c: number, lo: number, hi: number) =>
      Math.max(lo, Math.min(hi, +(a + (c - a) * t).toFixed(3)));
    const next: EditRecipe = {
      ...structuredClone(t >= 0.5 ? g : b),
      rating: b.rating,
      flag: b.flag,
      colorLabel: b.colorLabel,
      tags: b.tags,
      masks: b.masks,
      healSpots: b.healSpots,
      crop: b.crop,
      temperature: lerp(b.temperature, g.temperature, -100, 100),
      tint: lerp(b.tint, g.tint, -100, 100),
      exposure: lerp(b.exposure, g.exposure, -5, 5),
      contrast: lerp(b.contrast, g.contrast, -100, 100),
      highlights: lerp(b.highlights, g.highlights, -100, 100),
      shadows: lerp(b.shadows, g.shadows, -100, 100),
      whites: lerp(b.whites, g.whites, -100, 100),
      blacks: lerp(b.blacks, g.blacks, -100, 100),
      brilliance: lerp(b.brilliance, g.brilliance, 0, 100),
      texture: lerp(b.texture, g.texture, -100, 100),
      clarity: lerp(b.clarity, g.clarity, -100, 100),
      dehaze: lerp(b.dehaze, g.dehaze, -100, 100),
      vibrance: lerp(b.vibrance, g.vibrance, -100, 100),
      saturation: lerp(b.saturation, g.saturation, -100, 100),
      sharpenAmount: lerp(b.sharpenAmount, g.sharpenAmount, 0, 150),
      denoiseLuma: lerp(b.denoiseLuma, g.denoiseLuma, 0, 100),
      denoiseColor: lerp(b.denoiseColor, g.denoiseColor, 0, 100),
      dynamicContrast: lerp(b.dynamicContrast, g.dynamicContrast, 0, 100),
      glowAmount: lerp(b.glowAmount, g.glowAmount, 0, 100),
      vignetteAmount: lerp(b.vignetteAmount, g.vignetteAmount, -100, 100),
      grainAmount: lerp(b.grainAmount, g.grainAmount, 0, 100),
    };
    set({ presetBlend: { ...blend, amount: clamped } });
    get().updateRecipe(() => next, false);
  },

  clearPresetBlend: () => set({ presetBlend: null }),

  addHealSpot: (spot) => {
    get().updateRecipe((r) => {
      if (!r.healSpots) r.healSpots = [];
      r.healSpots.push(spot);
      return r;
    }, true);
  },

  removeHealSpot: (id) => {
    get().updateRecipe((r) => {
      r.healSpots = (r.healSpots ?? []).filter((s) => s.id !== id);
      return r;
    }, true);
  },

  clearHealSpots: () => {
    get().updateRecipe((r) => {
      r.healSpots = [];
      return r;
    }, true);
  },

  setLiveThumb: (path, dataUrl) =>
    set((s) => {
      const next: Record<string, string> = { ...s.liveThumbs };
      if (path in next) delete next[path];
      next[path] = dataUrl;
      const keys = Object.keys(next);
      // Cap in-memory live thumbnail LRU cache at 16 entries so large sessions stay lean
      if (keys.length > 16) {
        const dropCount = keys.length - 16;
        for (let i = 0; i < dropCount; i++) {
          const k = keys[i];
          const oldUrl = next[k];
          if (oldUrl && oldUrl.startsWith('blob:')) {
            try {
              URL.revokeObjectURL(oldUrl);
            } catch {
              // ignore
            }
          }
          delete next[k];
        }
      }
      return { liveThumbs: next };
    }),
  bumpThumbVersions: (paths, clearLive = false) =>
    set((s) => {
      const nextVers = { ...s.thumbVersions };
      const nextLive = clearLive ? { ...s.liveThumbs } : s.liveThumbs;
      for (const p of paths) {
        nextVers[p] = (nextVers[p] || 0) + 1;
        if (clearLive) delete nextLive[p];
      }
      return { thumbVersions: nextVers, liveThumbs: nextLive };
    }),

  setThumbSize: (thumbSize) => set({ thumbSize }),
  setFilter: (patch) => set(patch),
  setExportModalOpen: (exportModalOpen) => set({ exportModalOpen }),
  setImportModalOpen: (open, initialSource) =>
    set({
      importModalOpen: open,
      module: open ? 'import' : 'browse',
      importInitialSource: open ? (initialSource ?? null) : null,
      detectedDevice: open ? null : get().detectedDevice,
    }),
  setActiveImport: (activeImport) => set({ activeImport }),
  cancelActiveImport: () => {
    cancelImportJob().catch(() => {});
  },
  dismissDetectedDevice: () => set({ detectedDevice: null }),
  setAiModelsModalOpen: (aiModelsModalOpen) => set({ aiModelsModalOpen }),
  setUpdateModalOpen: (updateModalOpen) => set({ updateModalOpen }),
  setTourOpen: (tourOpen) => {
    if (!tourOpen) {
      try {
        localStorage.setItem('kehys_onboarding_seen_v1', '1');
      } catch {
        // ignore
      }
    }
    set({ tourOpen });
  },
  checkForAppUpdate: async (manual = false) => {
    set({ checkingAppUpdate: true });
    try {
      const info = await checkAppUpdate();
      set({
        appVersion: info.currentVersion,
        appUpdate: info,
        checkingAppUpdate: false,
      });
      if (info.updateAvailable) {
        set({
          statusMessage: `Update available: Kehys RAW v${info.latestVersion} (click the Update pill in the top bar).`,
        });
      } else if (manual) {
        set({ statusMessage: `Kehys RAW v${info.currentVersion} is up to date.` });
      }
    } catch (err) {
      set({ checkingAppUpdate: false });
      if (manual) {
        set({ statusMessage: `Update check failed: ${String(err)}` });
      }
    }
  },
  setAiActivity: (aiActivity) => set({ aiActivity }),
  refreshAiModels: async () => {
    try {
      const models = await listAiModels();
      set({ aiModels: models });
    } catch {
      // ignore
    }
  },
  setStatusMessage: (statusMessage) => set({ statusMessage }),
}));
