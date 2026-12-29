import { invoke } from '@tauri-apps/api/core';
import {
  createDefaultRecipe,
  type AiModelInfo,
  type AppUpdateInfo,
  type EditRecipe,
  type ExportConfig,
  type ExportPreset,
  type FolderNode,
  type MediaItem,
  type UserPreset,
} from '../types/edit';

export function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isDemoMode(): boolean {
  return (
    !isTauriEnv() &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('demo') === '1'
  );
}

const DEMO_ITEMS: MediaItem[] = [
  {
    path: '/demo/lapland.jpg',
    sourcePath: '/demo/lapland.jpg',
    name: 'DSC04821_Lapland_Aurora.ARW',
    ext: 'ARW',
    isRaw: true,
    isVirtualCopy: false,
    sizeBytes: 64_200_000,
    modifiedMs: Date.now() - 86400_000,
    width: 9504,
    height: 6336,
    hasSidecar: true,
    thumbReady: true,
    rating: 5,
    flag: 'pick',
    colorLabel: 'blue',
    exif: {
      camera: 'SONY ILCE-7RM5',
      lens: 'FE 24mm F1.4 GM',
      focalLength: '24mm',
      aperture: 'f/2.0',
      shutterSpeed: '4s',
      iso: 'ISO 1600',
      dateTaken: '2026-11-18 22:14:05',
    },
  },
  {
    path: '/demo/ruska.jpg',
    sourcePath: '/demo/ruska.jpg',
    name: 'IMG_9104_Ruska_Morning.CR3',
    ext: 'CR3',
    isRaw: true,
    isVirtualCopy: false,
    sizeBytes: 49_800_000,
    modifiedMs: Date.now() - 172800_000,
    width: 8192,
    height: 5464,
    hasSidecar: true,
    thumbReady: true,
    rating: 5,
    flag: 'pick',
    colorLabel: 'yellow',
    exif: {
      camera: 'Canon EOS R5',
      lens: 'RF 35mm F1.8 MACRO',
      focalLength: '35mm',
      aperture: 'f/5.6',
      shutterSpeed: '1/125s',
      iso: 'ISO 200',
      dateTaken: '2026-10-04 07:42:19',
    },
  },
  {
    path: '/demo/fox.jpg',
    sourcePath: '/demo/fox.jpg',
    name: 'Z8A_2041_Arctic_Fox.NEF',
    ext: 'NEF',
    isRaw: true,
    isVirtualCopy: false,
    sizeBytes: 54_100_000,
    modifiedMs: Date.now() - 259200_000,
    width: 8256,
    height: 5504,
    hasSidecar: true,
    thumbReady: true,
    rating: 4,
    flag: 'pick',
    colorLabel: 'green',
    exif: {
      camera: 'NIKON Z 8',
      lens: 'NIKKOR Z 85mm f/1.8 S',
      focalLength: '85mm',
      aperture: 'f/1.8',
      shutterSpeed: '1/800s',
      iso: 'ISO 800',
      dateTaken: '2026-12-02 15:28:44',
    },
  },
  {
    path: '/demo/helsinki.jpg',
    sourcePath: '/demo/helsinki.jpg',
    name: 'DSCF7712_Helsinki_Harbor.RAF',
    ext: 'RAF',
    isRaw: true,
    isVirtualCopy: false,
    sizeBytes: 42_500_000,
    modifiedMs: Date.now() - 345600_000,
    width: 7728,
    height: 5152,
    hasSidecar: false,
    thumbReady: true,
    rating: 4,
    flag: 'none',
    colorLabel: 'none',
    exif: {
      camera: 'FUJIFILM X-T5',
      lens: 'XF23mmF1.4 R LM WR',
      focalLength: '23mm',
      aperture: 'f/2.8',
      shutterSpeed: '1/500s',
      iso: 'ISO 125',
      dateTaken: '2026-09-21 19:03:11',
    },
  },
];

const DEMO_MODELS: AiModelInfo[] = [
  {
    id: 'scunet_psnr',
    name: 'SCUNet Real Denoise (Detail-Faithful)',
    category: 'denoise',
    description: 'Swin-Conv-UNet blind real-world photo denoiser (PSNR). Removes high-ISO luminance & chroma noise while preserving natural texture.',
    license: 'Apache-2.0',
    sizeMb: 72,
    installed: true,
    installedAt: '2026-12-19 17:45',
    files: [],
  },
  {
    id: 'scunet_gan',
    name: 'SCUNet Real Denoise (Crisp / GAN)',
    category: 'denoise',
    description: 'Perceptual GAN-trained SCUNet denoiser for sharper micro-contrast on extreme high-ISO shots.',
    license: 'Apache-2.0',
    sizeMb: 72,
    installed: false,
    files: [],
  },
  {
    id: 'birefnet_lite',
    name: 'BiRefNet Lite (AI Subject & Background Mask)',
    category: 'mask_subject',
    description: 'High-resolution salient subject matting with fine hair, fur, and edge accuracy for one-click Subject & Background masks.',
    license: 'MIT',
    sizeMb: 224,
    installed: true,
    installedAt: '2026-12-19 17:46',
    files: [],
  },
  {
    id: 'segformer_ade',
    name: 'SegFormer-B2 (AI Sky, Water, Flora & Architecture)',
    category: 'mask_sky',
    description: 'ADE20K 150-class semantic scene segmentation powering one-click Sky, Water, Vegetation, Architecture, and Person masks.',
    license: 'NVIDIA Open / Apache-2.0',
    sizeMb: 105,
    installed: false,
    files: [],
  },
  {
    id: 'mobilesam',
    name: 'MobileSAM (AI Super Select Click-to-Mask)',
    category: 'mask_sam',
    description: 'Promptable TinyViT Segment Anything model. Click anywhere on the photo with +/- points to mask any object interactively.',
    license: 'MIT / Apache-2.0',
    sizeMb: 45,
    installed: true,
    installedAt: '2026-12-19 17:47',
    files: [],
  },
];

/**
 * Cross-platform Tauri v2 custom protocol URL:
 * - Windows WebView2: `http://kehys.localhost/<route>?<query>`
 * - macOS / Linux WebKit: `kehys://localhost/<route>?<query>`
 */
export function buildMediaUrl(
  route: 'thumb' | 'preview' | 'denoise' | 'mask',
  params: Record<string, string | number>
): string {
  if (isDemoMode()) {
    return String(params.path || '');
  }
  const qs = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  const isWindows =
    typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent || navigator.platform || '');
  const origin = isWindows ? 'http://kehys.localhost' : 'kehys://localhost';
  return `${origin}/${route}?${qs}`;
}

export async function getQuickRoots(): Promise<FolderNode[]> {
  if (isDemoMode()) {
    return [
      { name: 'Pictures', path: 'D:\\Nordic_2026\\Lapland_RAW', hasChildren: true, isDrive: false },
      { name: 'Desktop', path: 'C:\\Users\\Studio\\Desktop', hasChildren: true, isDrive: false },
      { name: 'Local Disk (C:)', path: 'C:\\', hasChildren: true, isDrive: true },
      { name: 'Photos SSD (D:)', path: 'D:\\', hasChildren: true, isDrive: true },
      { name: 'Backup NAS (E:)', path: 'E:\\', hasChildren: true, isDrive: true },
    ];
  }
  return invoke<FolderNode[]>('cmd_get_quick_roots');
}

export async function listSubfolders(path: string): Promise<FolderNode[]> {
  if (isDemoMode()) return [];
  return invoke<FolderNode[]>('cmd_list_subfolders', { path });
}

export async function countFolderItems(folders: string[]): Promise<Record<string, number>> {
  if (isDemoMode()) {
    const out: Record<string, number> = {};
    for (const f of folders) out[f] = f.includes('Lapland') ? 230 : 48;
    return out;
  }
  return invoke<Record<string, number>>('cmd_count_folder_items', { folders });
}

export async function scanFolder(path: string, thumbSize = 420): Promise<MediaItem[]> {
  if (isDemoMode()) return DEMO_ITEMS;
  return invoke<MediaItem[]>('cmd_scan_folder', { path, thumbSize });
}

export async function startFolderThumbs(
  jobId: number,
  folder: string,
  paths: string[],
  thumbSize = 420
): Promise<number> {
  if (isDemoMode()) return jobId;
  return invoke<number>('cmd_start_folder_thumbs', { jobId, folder, paths, thumbSize });
}

export async function cancelFolderThumbs(): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_cancel_folder_thumbs');
}

export async function readPhotoExif(
  path: string
): Promise<{ exif: MediaItem['exif']; width: number; height: number }> {
  if (isDemoMode()) {
    const found = DEMO_ITEMS.find((i) => i.path === path) ?? DEMO_ITEMS[0];
    return { exif: found.exif, width: found.width, height: found.height };
  }
  return invoke('cmd_read_photo_exif', { path });
}

export async function loadRecipe(path: string): Promise<EditRecipe> {
  if (isDemoMode()) {
    const base = createDefaultRecipe();
    if (path.includes('lapland')) {
      base.rating = 5;
      base.flag = 'pick';
      base.colorLabel = 'blue';
      base.exposure = 0.25;
      base.contrast = 18;
      base.highlights = -24;
      base.shadows = 28;
      base.clarity = 16;
      base.vibrance = 18;
      base.sharpenAmount = 35;
      base.vignetteAmount = -18;
    }
    return base;
  }
  return invoke<EditRecipe>('cmd_load_recipe', { path });
}

export async function saveRecipe(path: string, recipe: EditRecipe): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_save_recipe', { path, recipe });
}

export async function saveEditedThumb(
  path: string,
  jpegBase64: string,
  maxDim = 420
): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_save_edited_thumb', { path, maxDim, jpegBase64 });
}

export async function resetRecipe(path: string): Promise<EditRecipe> {
  if (isDemoMode()) return createDefaultRecipe();
  return invoke<EditRecipe>('cmd_reset_recipe', { path });
}

export async function createVirtualCopy(
  sourcePath: string,
  copyName?: string,
  thumbSize = 420
): Promise<MediaItem> {
  return invoke<MediaItem>('cmd_create_virtual_copy', {
    sourcePath,
    copyName: copyName || null,
    thumbSize,
  });
}

export async function renameVirtualCopy(
  virtualPath: string,
  newName: string
): Promise<EditRecipe> {
  return invoke<EditRecipe>('cmd_rename_virtual_copy', { virtualPath, newName });
}

export async function deleteVirtualCopy(virtualPath: string): Promise<void> {
  return invoke<void>('cmd_delete_virtual_copy', { virtualPath });
}

export async function listUserPresets(): Promise<UserPreset[]> {
  if (isDemoMode()) return [];
  return invoke<UserPreset[]>('cmd_list_user_presets');
}

export async function saveUserPreset(preset: UserPreset): Promise<UserPreset> {
  if (isDemoMode()) return preset;
  return invoke<UserPreset>('cmd_save_user_preset', { preset });
}

export async function deleteUserPreset(id: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_delete_user_preset', { id });
}

export async function exportUserPreset(id: string, destPath: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_export_user_preset', { id, destPath });
}

export async function importUserPreset(srcPath: string): Promise<UserPreset> {
  return invoke<UserPreset>('cmd_import_user_preset', { srcPath });
}

export async function getPresetsDir(): Promise<string> {
  if (isDemoMode()) return '%LOCALAPPDATA%\\KehysRAW\\presets';
  return invoke<string>('cmd_get_presets_dir');
}

export async function listPresetFolders(): Promise<string[]> {
  if (isDemoMode()) return ['My Presets', 'Nordic Looks', 'Portraits'];
  return invoke<string[]>('cmd_list_preset_folders');
}

export async function createPresetFolder(name: string): Promise<string[]> {
  if (isDemoMode()) return ['My Presets', name];
  return invoke<string[]>('cmd_create_preset_folder', { name });
}

export async function renamePresetFolder(oldName: string, newName: string): Promise<string[]> {
  if (isDemoMode()) return ['My Presets', newName];
  return invoke<string[]>('cmd_rename_preset_folder', { oldName, newName });
}

export async function deletePresetFolder(name: string): Promise<string[]> {
  if (isDemoMode()) return ['My Presets'];
  return invoke<string[]>('cmd_delete_preset_folder', { name });
}

export async function movePresetToFolder(
  presetId: string,
  targetFolder: string
): Promise<UserPreset> {
  return invoke<UserPreset>('cmd_move_preset_to_folder', { presetId, targetFolder });
}

export async function listExportPresets(): Promise<ExportPreset[]> {
  if (isDemoMode()) return [];
  return invoke<ExportPreset[]>('cmd_list_export_presets');
}

export async function saveExportPreset(preset: ExportPreset): Promise<ExportPreset> {
  if (isDemoMode()) return preset;
  return invoke<ExportPreset>('cmd_save_export_preset', { preset });
}

export async function deleteExportPreset(id: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_delete_export_preset', { id });
}

export async function exportExportPreset(id: string, destPath: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_export_export_preset', { id, destPath });
}

export async function importExportPreset(srcPath: string): Promise<ExportPreset> {
  return invoke<ExportPreset>('cmd_import_export_preset', { srcPath });
}

export async function listAiModels(): Promise<AiModelInfo[]> {
  if (isDemoMode()) return DEMO_MODELS;
  return invoke<AiModelInfo[]>('cmd_list_ai_models');
}

export async function downloadAiModel(modelId: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_download_ai_model', { modelId });
}

export async function cancelAiModelDownload(): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_cancel_ai_model_download');
}

export async function checkAiModelUpdates(): Promise<Record<string, boolean>> {
  if (isDemoMode()) return { scunet_psnr: false, birefnet_lite: false, mobilesam: false };
  return invoke<Record<string, boolean>>('cmd_check_ai_model_updates');
}

export async function getModelsDir(): Promise<string> {
  if (isDemoMode()) return '%LOCALAPPDATA%\\KehysRAW\\models';
  return invoke<string>('cmd_get_models_dir');
}

export async function deleteAiModel(modelId: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_delete_ai_model', { modelId });
}

export async function getAiBackend(): Promise<string> {
  if (isDemoMode()) return 'auto';
  return invoke<string>('cmd_get_ai_backend');
}

export async function setAiBackend(mode: 'auto' | 'cpu'): Promise<string> {
  if (isDemoMode()) return mode;
  return invoke<string>('cmd_set_ai_backend', { mode });
}

export async function getLogPath(): Promise<string> {
  if (isDemoMode()) return '%LOCALAPPDATA%\\KehysRAW\\logs\\kehys.log';
  return invoke<string>('cmd_get_log_path');
}

export async function readRecentLogs(maxLines = 120): Promise<string> {
  if (isDemoMode()) return '[Demo] Diagnostic logging active.';
  return invoke<string>('cmd_read_recent_logs', { maxLines });
}

export async function openLogsFolder(): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_open_logs_folder');
}

export async function revealInExplorer(path: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_reveal_in_explorer', { path });
}

export async function getAutoMatchCurve(path: string): Promise<[number, number][] | null> {
  if (isDemoMode()) return null;
  return invoke<[number, number][] | null>('cmd_get_auto_match_curve', { path });
}

export async function generateAiMask(params: {
  photoPath: string;
  maskId: string;
  aiKind: string;
  points?: { x: number; y: number; positive: boolean }[];
  expand: number;
  feather: number;
}): Promise<{ width: number; height: number; engine: string; maskId: string }> {
  return invoke('cmd_generate_ai_mask', params);
}

export async function prepareAiDenoise(
  photoPath: string,
  modelId: string,
  maxDim = 2048
): Promise<boolean> {
  return invoke<boolean>('cmd_prepare_ai_denoise', {
    photoPath,
    modelId,
    maxDim,
  });
}

export async function exportBatch(
  jobId: string,
  paths: string[],
  config: ExportConfig
): Promise<string[]> {
  return invoke<string[]>('cmd_export_batch', { jobId, paths, config });
}

export async function cancelExport(): Promise<void> {
  return invoke<void>('cmd_cancel_export');
}

export async function getAppVersion(): Promise<string> {
  if (isDemoMode()) return '0.2.10';
  return invoke<string>('cmd_get_app_version');
}

export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  if (isDemoMode()) {
    return {
      currentVersion: '0.2.10',
      latestVersion: '0.2.10',
      updateAvailable: false,
      releaseName: 'Kehys RAW 0.2.10',
      releaseNotes: '',
      releaseUrl: 'https://github.com/honkamies/Kehys/releases',
      publishedAt: '',
      installerSize: 0,
    };
  }
  return invoke<AppUpdateInfo>('cmd_check_app_update');
}

export async function downloadAndLaunchInstaller(
  url: string,
  fileName: string
): Promise<string> {
  return invoke<string>('cmd_download_and_launch_installer', { url, fileName });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_open_external_url', { url });
}

export async function exportXmpSidecar(path: string): Promise<string> {
  return invoke<string>('cmd_export_xmp', { path });
}

export async function importXmpSidecar(path: string): Promise<EditRecipe> {
  return invoke<EditRecipe>('cmd_import_xmp', { path });
}

export async function batchRenamePhotos(
  paths: string[],
  template: string,
  startSeq = 1
): Promise<[string, string][]> {
  return invoke<[string, string][]>('cmd_batch_rename', { paths, template, startSeq });
}

export async function importLightroomPresetFolder(folder: string): Promise<[number, number]> {
  return invoke<[number, number]>('cmd_import_lightroom_preset_folder', { folder });
}

export async function getSystemCapabilities(): Promise<Record<string, string>> {
  if (isDemoMode()) {
    return {
      platform: 'windows',
      cpuThreads: '32',
      onnxEnabled: 'true',
      gpuProvider: 'DirectML (DX12 GPU) / CoreML (macOS)',
    };
  }
  return invoke<Record<string, string>>('cmd_get_system_capabilities');
}

export interface ImportDevice {
  path: string;
  label: string;
  photoCount: number;
  isRemovable: boolean;
  hasDcim: boolean;
}

export interface ImportPhotoItem {
  path: string;
  name: string;
  ext: string;
  isRaw: boolean;
  sizeBytes: number;
  modifiedMs: number;
  dateTaken: string;
  dateFolder: string;
  alreadyImported: boolean;
}

export interface ImportConfig {
  destDir: string;
  backupEnabled: boolean;
  backupDir: string;
  dateFolderMode: 'yyyy_ymd' | 'ymd' | 'none';
  subfolderSuffix: string;
  renameMode: 'keep' | 'suffix' | 'prefix';
  renameText: string;
  skipDuplicates: boolean;
  autoPromptDevices: boolean;
}

export interface ImportProgressEvent {
  jobId: string;
  current: number;
  total: number;
  fileName: string;
  copiedBytes: number;
  destFolder: string;
  skipped: number;
  done: boolean;
  errors: string[];
}

export interface ImportResult {
  imported: number;
  backedUp: number;
  skipped: number;
  errors: string[];
  lastDestFolder: string;
}

export async function listImportDevices(): Promise<ImportDevice[]> {
  if (isDemoMode()) return [];
  return invoke<ImportDevice[]>('cmd_list_import_devices');
}

export async function scanImportSource(
  sourcePath: string,
  destDir: string
): Promise<ImportPhotoItem[]> {
  if (isDemoMode()) return [];
  return invoke<ImportPhotoItem[]>('cmd_scan_import_source', { sourcePath, destDir });
}

export async function getImportConfig(): Promise<ImportConfig> {
  if (isDemoMode()) {
    return {
      destDir: '',
      backupEnabled: false,
      backupDir: '',
      dateFolderMode: 'yyyy_ymd',
      subfolderSuffix: '',
      renameMode: 'keep',
      renameText: '',
      skipDuplicates: true,
      autoPromptDevices: true,
    };
  }
  return invoke<ImportConfig>('cmd_get_import_config');
}

export async function saveImportConfig(config: ImportConfig): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_save_import_config', { config });
}

export async function startImportJob(
  jobId: string,
  paths: string[],
  config: ImportConfig
): Promise<ImportResult> {
  return invoke<ImportResult>('cmd_start_import', { jobId, paths, config });
}

export async function cancelImportJob(): Promise<void> {
  if (isDemoMode()) return;
  return invoke<void>('cmd_cancel_import');
}
