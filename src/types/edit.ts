export type FlagState = 'none' | 'pick' | 'reject';
export type ColorLabel = 'none' | 'red' | 'yellow' | 'green' | 'blue' | 'purple';

export type HslBand =
  | 'red'
  | 'orange'
  | 'yellow'
  | 'green'
  | 'aqua'
  | 'blue'
  | 'purple'
  | 'magenta';

export interface HslChannel {
  h: number; // -100..100
  s: number; // -100..100
  l: number; // -100..100
}

export interface ColorWheel {
  hue: number; // 0..360
  sat: number; // 0..100
  lum: number; // -100..100
}

export interface ToneCurves {
  rgb: [number, number][];
  red: [number, number][];
  green: [number, number][];
  blue: [number, number][];
}

export interface LocalAdjustments {
  exposure: number;    // -4..4
  contrast: number;    // -100..100
  highlights: number;  // -100..100
  shadows: number;     // -100..100
  temperature: number; // -100..100
  tint: number;        // -100..100
  saturation: number;  // -100..100
  clarity: number;     // -100..100
  dehaze: number;      // -100..100
  sharpness: number;   // -100..100
  denoise: number;     // 0..100
}

export interface BrushPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface BrushStroke {
  points: BrushPoint[];
  radius: number;   // normalized to image min dimension (0.005..0.3)
  feather: number;  // 0..1
  flow: number;     // 0..1
  erase: boolean;
  autoMask?: boolean;
}

export type MaskBlendOp = 'add' | 'subtract' | 'intersect';

export type MaskShape =
  | {
      kind: 'linear';
      x0: number;
      y0: number;
      x1: number;
      y1: number;
    }
  | {
      kind: 'radial';
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotation: number; // degrees
      feather: number;  // 0..1
      invert: boolean;
    }
  | {
      kind: 'brush';
      strokes: BrushStroke[];
    }
  | {
      kind: 'luminosity';
      min: number;     // 0..1
      max: number;     // 0..1
      feather: number; // 0..0.5
    }
  | {
      kind: 'color_range';
      targetHue: number; // 0..360
      targetSat: number; // 0..1
      hueRange: number;  // 5..180
      satMin: number;    // 0..1
      feather: number;   // 0..1
    }
  | {
      kind: 'lighting';
      lx: number;       // light source position X (-0.5..1.5, normalized source coords)
      ly: number;       // light source position Y (-0.5..1.5)
      spread: number;   // 0..100 (light wrap & beam spread)
      ambient: number;  // 0..100 (shadow/indirect fill)
      softness: number; // 0..100 (hard strobe <-> soft window)
      edge: number;     // -100..100 (contour relief & edge sensitivity)
    }
  | {
      kind: 'ai_mask';
      aiKind: 'subject' | 'background' | 'sky' | 'water' | 'vegetation' | 'architecture' | 'person' | 'object';
      maskId: string; // references cached grayscale PNG mask in sidecar folder or inline base64
      feather: number;
      expand: number; // -20..20 px
      points?: { x: number; y: number; positive: boolean }[];
    };

export interface MaskComponent {
  id: string;
  op: MaskBlendOp;
  shape: MaskShape;
}

export interface MaskLayer {
  id: string;
  name: string;
  enabled: boolean;
  invert: boolean;
  opacity: number; // 0..100
  components: MaskComponent[];
  adjustments: LocalAdjustments;
}

export interface Snapshot {
  id: string;
  name: string;
  createdAt: string;
  state: Partial<EditRecipe>;
}

export interface HealSpot {
  id: string;
  dstX: number; // normalized 0..1 (source image coordinates)
  dstY: number; // normalized 0..1
  srcX: number; // normalized 0..1
  srcY: number; // normalized 0..1
  radius: number; // normalized to image min dimension
  feather: number; // 0.05..1.0
}

export interface CropTransform {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
  straighten: number; // -45..45
  rotate90: number;   // 0 | 90 | 180 | 270
  flipH: boolean;
  flipV: boolean;
  perspectiveV: number; // -100..100
  perspectiveH: number; // -100..100
}

export interface EditRecipe {
  version: number;
  // Organization (stored in sidecar, no catalog)
  rating: number; // 0..5
  flag: FlagState;
  colorLabel: ColorLabel;
  tags: string[];
  copyName?: string | null;

  // Basic Tone & Color
  temperature: number; // -100..100
  tint: number;        // -100..100
  exposure: number;    // -5..5
  contrast: number;    // -100..100
  highlights: number;  // -100..100
  shadows: number;     // -100..100
  whites: number;      // -100..100
  blacks: number;      // -100..100
  brilliance: number;  // 0..100 (ON1-style smart tone/color)
  autoMatchEnabled?: boolean; // RAW Auto-Matched camera JPEG tone curve (default true)
  autoMatchStrength?: number; // 0..100 (default 85)

  // Presence
  texture: number;     // -100..100
  clarity: number;     // -100..100
  dehaze: number;      // -100..100
  vibrance: number;    // -100..100
  saturation: number;  // -100..100

  // Tone Curve
  curves: ToneCurves;

  // HSL 8-band
  hsl: Record<HslBand, HslChannel>;

  // Color Grading 3-way
  gradingShadows: ColorWheel;
  gradingMidtones: ColorWheel;
  gradingHighlights: ColorWheel;
  gradingBlending: number; // 0..100
  gradingBalance: number;  // -100..100

  // Detail & Denoise
  sharpenAmount: number;   // 0..150
  sharpenRadius: number;   // 0.5..3.0
  sharpenMasking: number;  // 0..100
  denoiseLuma: number;     // 0..100
  denoiseColor: number;    // 0..100
  denoiseDetail: number;   // 0..100
  aiDenoiseEnabled: boolean;
  aiDenoiseModel: 'scunet_psnr' | 'scunet_gan';
  aiDenoiseStrength: number; // 0..100
  aiDenoiseDetail: number;   // 0..100

  // Effects Stack (ON1-style)
  bwEnabled: boolean;
  dynamicContrast: number;  // 0..100
  glowAmount: number;       // 0..100
  glowRadius: number;       // 0..100
  vignetteAmount: number;   // -100..100
  vignetteMidpoint: number; // 0..100
  vignetteRoundness: number;// -100..100
  vignetteFeather: number;  // 0..100
  grainAmount: number;      // 0..100
  grainSize: number;        // 0..100
  grainRoughness: number;   // 0..100

  // Crop & Geometry
  crop: CropTransform;

  // Optical Lens Corrections
  lensDistortion: number;  // -100..100 (barrel / pincushion)
  caRedCyan: number;       // -100..100 (lateral chromatic aberration R/C)
  caBlueYellow: number;    // -100..100 (lateral chromatic aberration B/Y)

  // Spot Healing / Dust Removal (source image coordinates)
  healSpots: HealSpot[];

  // Named Snapshots (stored inside .kehys.json sidecar)
  snapshots: Snapshot[];

  // Local Adjustment Mask Layers
  masks: MaskLayer[];
}

export interface MediaItem {
  path: string;
  sourcePath: string;
  name: string;
  ext: string;
  isRaw: boolean;
  isVirtualCopy: boolean;
  virtualCopyId?: string | null;
  copyName?: string | null;
  sizeBytes: number;
  modifiedMs: number;
  width: number;
  height: number;
  hasSidecar: boolean;
  thumbReady: boolean;
  thumbFailed?: boolean;
  rating: number;
  flag: FlagState;
  colorLabel: ColorLabel;
  exif: ExifSummary;
}

export interface ThumbReadyItem {
  path: string;
  ok: boolean;
  width: number;
  height: number;
  exif: ExifSummary;
}

export interface ThumbBatchEvent {
  folder: string;
  jobId: number;
  completed: number;
  total: number;
  threads: number;
  done: boolean;
  items: ThumbReadyItem[];
}

export interface ExifSummary {
  camera: string;
  lens: string;
  focalLength: string;
  aperture: string;
  shutterSpeed: string;
  iso: string;
  dateTaken: string;
}

export interface FolderNode {
  name: string;
  path: string;
  hasChildren: boolean;
  isDrive?: boolean;
}

export interface ExportConfig {
  outputDir: string;
  subfolder: string;
  namingTemplate: string; // e.g. "{orig}_edited"
  conflictMode: 'rename' | 'overwrite' | 'skip';
  format: 'jpeg' | 'png' | 'tiff8' | 'tiff16' | 'webp';
  quality: number; // 1..100
  resizeMode: 'original' | 'long_edge' | 'width' | 'height' | 'percent';
  resizeValue: number;
  outputSharpen: 'none' | 'screen' | 'print_low' | 'print_high';
  colorSpace: 'srgb' | 'display_p3' | 'adobe_rgb';
  keepMetadata: boolean;
  watermarkText: string;
  watermarkPosition: 'bottom_right' | 'bottom_left' | 'top_right' | 'top_left' | 'center';
  watermarkOpacity: number; // 0..100
  watermarkSize: number;    // 12..96
  watermarkLogoPath?: string;
}

export interface ExportPreset {
  id: string;
  name: string;
  group: string;
  createdAt: string;
  config: ExportConfig;
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string;
  installerName?: string | null;
  installerUrl?: string | null;
  installerSize: number;
}

export interface AiModelInfo {
  id: string;
  name: string;
  category: string;
  description: string;
  license: string;
  sizeMb: number;
  installed: boolean;
  installedAt?: string | null;
  updateAvailable?: boolean;
  files: { name: string; url: string }[];
}

export interface ExportProgressEvent {
  jobId: string;
  current: number;
  total: number;
  currentFile: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  error?: string;
}

export interface UserPreset {
  id: string;
  name: string;
  group: string;
  createdAt: string;
  patch: Partial<EditRecipe>;
}

export function createDefaultLocalAdjustments(): LocalAdjustments {
  return {
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    temperature: 0,
    tint: 0,
    saturation: 0,
    clarity: 0,
    dehaze: 0,
    sharpness: 0,
    denoise: 0,
  };
}

export function createDefaultRecipe(): EditRecipe {
  return {
    version: 1,
    rating: 0,
    flag: 'none',
    colorLabel: 'none',
    tags: [],
    temperature: 0,
    tint: 0,
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    brilliance: 0,
    autoMatchEnabled: true,
    autoMatchStrength: 85,
    texture: 0,
    clarity: 0,
    dehaze: 0,
    vibrance: 0,
    saturation: 0,
    curves: {
      rgb: [[0, 0], [1, 1]],
      red: [[0, 0], [1, 1]],
      green: [[0, 0], [1, 1]],
      blue: [[0, 0], [1, 1]],
    },
    hsl: {
      red: { h: 0, s: 0, l: 0 },
      orange: { h: 0, s: 0, l: 0 },
      yellow: { h: 0, s: 0, l: 0 },
      green: { h: 0, s: 0, l: 0 },
      aqua: { h: 0, s: 0, l: 0 },
      blue: { h: 0, s: 0, l: 0 },
      purple: { h: 0, s: 0, l: 0 },
      magenta: { h: 0, s: 0, l: 0 },
    },
    gradingShadows: { hue: 0, sat: 0, lum: 0 },
    gradingMidtones: { hue: 0, sat: 0, lum: 0 },
    gradingHighlights: { hue: 0, sat: 0, lum: 0 },
    gradingBlending: 50,
    gradingBalance: 0,
    sharpenAmount: 0,
    sharpenRadius: 1.0,
    sharpenMasking: 20,
    denoiseLuma: 0,
    denoiseColor: 0,
    denoiseDetail: 50,
    aiDenoiseEnabled: false,
    aiDenoiseModel: 'scunet_psnr',
    aiDenoiseStrength: 80,
    aiDenoiseDetail: 35,
    bwEnabled: false,
    dynamicContrast: 0,
    glowAmount: 0,
    glowRadius: 35,
    vignetteAmount: 0,
    vignetteMidpoint: 50,
    vignetteRoundness: 0,
    vignetteFeather: 55,
    grainAmount: 0,
    grainSize: 25,
    grainRoughness: 50,
    crop: {
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      straighten: 0,
      rotate90: 0,
      flipH: false,
      flipV: false,
      perspectiveV: 0,
      perspectiveH: 0,
    },
    lensDistortion: 0,
    caRedCyan: 0,
    caBlueYellow: 0,
    healSpots: [],
    snapshots: [],
    masks: [],
  };
}
