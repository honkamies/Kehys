import type { ExportConfig } from '../types/edit';

export const DEFAULT_EXPORT_CONFIG: ExportConfig = {
  outputDir: '',
  subfolder: 'Exports',
  namingTemplate: '{orig}_edited',
  conflictMode: 'rename',
  format: 'jpeg',
  quality: 92,
  resizeMode: 'original',
  resizeValue: 2048,
  outputSharpen: 'screen',
  colorSpace: 'srgb',
  keepMetadata: true,
  watermarkText: '',
  watermarkPosition: 'bottom_right',
  watermarkOpacity: 65,
  watermarkSize: 28,
};

export interface BuiltinExportPreset {
  id: string;
  name: string;
  summary: string;
  config: Partial<ExportConfig>;
}

export const BUILTIN_EXPORT_PRESETS: BuiltinExportPreset[] = [
  {
    id: 'builtin_full_jpg',
    name: 'Full-Res JPEG (92%)',
    summary: 'JPG 92 • Full Res',
    config: {
      subfolder: 'Exports',
      namingTemplate: '{orig}_edited',
      format: 'jpeg',
      quality: 92,
      resizeMode: 'original',
      outputSharpen: 'screen',
      watermarkText: '',
    },
  },
  {
    id: 'builtin_web_2048',
    name: 'Web / Portfolio (2048px)',
    summary: 'JPG 86 • 2048px',
    config: {
      subfolder: 'Web',
      namingTemplate: '{orig}_web',
      format: 'jpeg',
      quality: 86,
      resizeMode: 'long_edge',
      resizeValue: 2048,
      outputSharpen: 'screen',
      watermarkText: '',
    },
  },
  {
    id: 'builtin_social_webp',
    name: 'Social Fast WebP (1600px)',
    summary: 'WebP • 1600px',
    config: {
      subfolder: 'WebP',
      namingTemplate: '{orig}_social',
      format: 'webp',
      quality: 88,
      resizeMode: 'long_edge',
      resizeValue: 1600,
      outputSharpen: 'screen',
      watermarkText: '',
    },
  },
  {
    id: 'builtin_print_tiff16',
    name: 'Print Master (16-bit TIFF)',
    summary: 'TIFF 16-bit • Print',
    config: {
      subfolder: 'Print',
      namingTemplate: '{orig}_print',
      format: 'tiff16',
      quality: 100,
      resizeMode: 'original',
      outputSharpen: 'print_low',
      watermarkText: '',
    },
  },
  {
    id: 'builtin_lossless_png',
    name: 'Lossless PNG (Full-Res)',
    summary: 'PNG • Full Res',
    config: {
      subfolder: 'PNG',
      namingTemplate: '{orig}',
      format: 'png',
      quality: 100,
      resizeMode: 'original',
      outputSharpen: 'none',
      watermarkText: '',
    },
  },
];

export function summarizeExportConfig(c: ExportConfig): string {
  const fmt =
    c.format === 'jpeg'
      ? `JPG ${c.quality}`
      : c.format === 'tiff16'
        ? 'TIFF 16b'
        : c.format === 'tiff8'
          ? 'TIFF 8b'
          : c.format.toUpperCase();
  const sz =
    c.resizeMode === 'original'
      ? 'Full'
      : c.resizeMode === 'percent'
        ? `${c.resizeValue}%`
        : `${c.resizeValue}px`;
  return c.watermarkText?.trim() ? `${fmt} • ${sz} • WM` : `${fmt} • ${sz}`;
}
