import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, Download, FolderOpen, X } from 'lucide-react';
import { cancelExport, exportBatch, isTauriEnv } from '../../api/tauri';
import { useAppStore } from '../../store/appStore';
import type { ExportConfig, ExportProgressEvent } from '../../types/edit';

const DEFAULT_EXPORT: ExportConfig = {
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

export const ExportModal: React.FC = () => {
  const { exportModalOpen, setExportModalOpen, selectedPaths, currentFolder, setStatusMessage } =
    useAppStore();

  const [cfg, setCfg] = useState<ExportConfig>(() => ({
    ...DEFAULT_EXPORT,
    outputDir: currentFolder,
  }));
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (exportModalOpen && !cfg.outputDir && currentFolder) {
      setCfg((c) => ({ ...c, outputDir: currentFolder }));
    }
  }, [exportModalOpen, currentFolder, cfg.outputDir]);

  useEffect(() => {
    if (!exportModalOpen) return;
    let unlisten: (() => void) | null = null;
    if (isTauriEnv()) {
      listen<ExportProgressEvent>('export-progress', (ev) => {
        setProgress(ev.payload);
        if (ev.payload.status !== 'running') {
          setRunning(false);
        }
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      unlisten?.();
    };
  }, [exportModalOpen]);

  if (!exportModalOpen) return null;

  const chooseDir = async () => {
    const dir = await open({ directory: true, multiple: false, title: 'Choose Export Destination' });
    if (typeof dir === 'string') setCfg({ ...cfg, outputDir: dir });
  };

  const handleStart = async () => {
    if (!selectedPaths.length) return;
    setRunning(true);
    setProgress(null);
    const jobId = `job_${Date.now()}`;
    try {
      const files = await exportBatch(jobId, selectedPaths, cfg);
      setStatusMessage(`Exported ${files.length} photo(s) successfully.`);
    } catch (err) {
      setStatusMessage(`Export error: ${String(err)}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !running && setExportModalOpen(false)}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Download size={15} style={{ color: 'var(--accent)' }} />
            <span>Export {selectedPaths.length} Photo{selectedPaths.length === 1 ? '' : 's'} (Full Resolution Rust Pipeline)</span>
          </div>
          <button className="btn btn-ghost btn-icon" disabled={running} onClick={() => setExportModalOpen(false)}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          {/* Destination */}
          <Section title="Destination & File Naming">
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="dark-input"
                style={{ flex: 1 }}
                placeholder="Same folder as original"
                value={cfg.outputDir}
                onChange={(e) => setCfg({ ...cfg, outputDir: e.target.value })}
              />
              <button className="btn" onClick={chooseDir}>
                <FolderOpen size={13} /> Browse
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <Field label="Subfolder">
                <input
                  className="dark-input"
                  value={cfg.subfolder}
                  onChange={(e) => setCfg({ ...cfg, subfolder: e.target.value })}
                  placeholder="Optional"
                />
              </Field>
              <Field label="Naming ({orig}, {date}, {seq}, {camera})">
                <input
                  className="dark-input"
                  value={cfg.namingTemplate}
                  onChange={(e) => setCfg({ ...cfg, namingTemplate: e.target.value })}
                />
              </Field>
              <Field label="If File Exists">
                <select
                  className="dark-select"
                  value={cfg.conflictMode}
                  onChange={(e) => setCfg({ ...cfg, conflictMode: e.target.value as any })}
                >
                  <option value="rename">Auto-Rename (_2)</option>
                  <option value="overwrite">Overwrite</option>
                  <option value="skip">Skip Existing</option>
                </select>
              </Field>
            </div>
          </Section>

          {/* File Format */}
          <Section title="Format & Quality">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <Field label="File Format">
                <select
                  className="dark-select"
                  value={cfg.format}
                  onChange={(e) => setCfg({ ...cfg, format: e.target.value as any })}
                >
                  <option value="jpeg">JPEG (8-bit)</option>
                  <option value="png">PNG (Lossless)</option>
                  <option value="tiff8">TIFF (8-bit)</option>
                  <option value="tiff16">TIFF (16-bit Archival)</option>
                  <option value="webp">WebP (Modern Web)</option>
                </select>
              </Field>
              <Field label={`JPEG Quality (${cfg.quality})`}>
                <input
                  type="range"
                  className="lr-slider"
                  min={50}
                  max={100}
                  disabled={cfg.format !== 'jpeg'}
                  value={cfg.quality}
                  onChange={(e) => setCfg({ ...cfg, quality: parseInt(e.target.value, 10) })}
                />
              </Field>
              <Field label="Output Sharpening">
                <select
                  className="dark-select"
                  value={cfg.outputSharpen}
                  onChange={(e) => setCfg({ ...cfg, outputSharpen: e.target.value as any })}
                >
                  <option value="none">None</option>
                  <option value="screen">Sharpen for Screen</option>
                  <option value="print_low">Print (Standard)</option>
                  <option value="print_high">Print (High)</option>
                </select>
              </Field>
            </div>
          </Section>

          {/* Sizing */}
          <Section title="Image Sizing (Lanczos3 Resampling)">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="Resize Mode">
                <select
                  className="dark-select"
                  value={cfg.resizeMode}
                  onChange={(e) => setCfg({ ...cfg, resizeMode: e.target.value as any })}
                >
                  <option value="original">Full Original Resolution</option>
                  <option value="long_edge">Fit Long Edge (px)</option>
                  <option value="width">Fit Width (px)</option>
                  <option value="height">Fit Height (px)</option>
                  <option value="percent">Scale Percentage (%)</option>
                </select>
              </Field>
              <Field label={cfg.resizeMode === 'percent' ? 'Percent (%)' : 'Pixels'}>
                <input
                  type="number"
                  className="dark-input"
                  disabled={cfg.resizeMode === 'original'}
                  value={cfg.resizeValue}
                  onChange={(e) => setCfg({ ...cfg, resizeValue: parseInt(e.target.value, 10) || 2048 })}
                />
              </Field>
            </div>
          </Section>

          {/* Watermark */}
          <Section title="Text Watermark (Optional)">
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 8 }}>
              <Field label="Watermark Text">
                <input
                  className="dark-input"
                  placeholder="e.g. © 2026 Studio Name"
                  value={cfg.watermarkText}
                  onChange={(e) => setCfg({ ...cfg, watermarkText: e.target.value })}
                />
              </Field>
              <Field label="Position">
                <select
                  className="dark-select"
                  value={cfg.watermarkPosition}
                  onChange={(e) => setCfg({ ...cfg, watermarkPosition: e.target.value as any })}
                >
                  <option value="bottom_right">Bottom Right</option>
                  <option value="bottom_left">Bottom Left</option>
                  <option value="top_right">Top Right</option>
                  <option value="top_left">Top Left</option>
                  <option value="center">Center</option>
                </select>
              </Field>
              <Field label={`Opacity (${cfg.watermarkOpacity}%)`}>
                <input
                  type="range"
                  className="lr-slider"
                  min={10}
                  max={100}
                  value={cfg.watermarkOpacity}
                  onChange={(e) => setCfg({ ...cfg, watermarkOpacity: parseInt(e.target.value, 10) })}
                />
              </Field>
            </div>
          </Section>

          {/* Live Progress Bar */}
          {progress && (
            <div
              style={{
                background: '#161616',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {progress.status === 'done' && <CheckCircle2 size={14} style={{ color: 'var(--ok)' }} />}
                  {progress.status === 'done'
                    ? `Completed ${progress.total} photo(s)!`
                    : progress.status === 'error'
                      ? `Error: ${progress.error}`
                      : `Exporting ${progress.current} / ${progress.total}: ${progress.currentFile}`}
                </span>
                <span>{Math.round((progress.current / Math.max(1, progress.total)) * 100)}%</span>
              </div>
              <div style={{ height: 6, background: '#2b2b2b', borderRadius: 3, overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${(progress.current / Math.max(1, progress.total)) * 100}%`,
                    background: progress.status === 'error' ? 'var(--danger)' : 'var(--accent)',
                    transition: 'width 0.15s ease',
                  }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {running ? (
            <button className="btn" onClick={() => cancelExport()}>
              Cancel Export
            </button>
          ) : (
            <button className="btn" onClick={() => setExportModalOpen(false)}>
              Close
            </button>
          )}
          <button className="btn btn-primary" disabled={running || !selectedPaths.length} onClick={handleStart}>
            <Download size={13} />
            {running ? 'Exporting…' : `Export ${selectedPaths.length} File${selectedPaths.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--accent)' }}>
      {title}
    </div>
    {children}
  </div>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: 'var(--text-2)' }}>
    <span>{label}</span>
    {children}
  </label>
);
