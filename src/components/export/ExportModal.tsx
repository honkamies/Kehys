import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  Bookmark,
  CheckCircle2,
  Download,
  FolderOpen,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  cancelExport,
  deleteExportPreset,
  exportBatch,
  exportExportPreset,
  importExportPreset,
  isTauriEnv,
  listExportPresets,
  saveExportPreset,
} from '../../api/tauri';
import { useAppStore } from '../../store/appStore';
import type { ExportConfig, ExportPreset, ExportProgressEvent } from '../../types/edit';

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

const BUILTIN_EXPORT_PRESETS: { id: string; name: string; summary: string; config: Partial<ExportConfig> }[] = [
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

function summarizeConfig(c: ExportConfig): string {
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
  return c.watermarkText.trim() ? `${fmt} • ${sz} • WM` : `${fmt} • ${sz}`;
}

export const ExportModal: React.FC = () => {
  const { exportModalOpen, setExportModalOpen, selectedPaths, currentFolder, setStatusMessage } =
    useAppStore();

  const [cfg, setCfg] = useState<ExportConfig>(() => ({
    ...DEFAULT_EXPORT,
    outputDir: currentFolder,
  }));
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null);
  const [running, setRunning] = useState(false);

  const [userPresets, setUserPresets] = useState<ExportPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [savingForm, setSavingForm] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [includeDestDir, setIncludeDestDir] = useState(false);

  const refreshExportPresets = async () => {
    try {
      const list = await listExportPresets();
      setUserPresets(list);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (exportModalOpen) {
      refreshExportPresets();
      if (!cfg.outputDir && currentFolder) {
        setCfg((c) => ({ ...c, outputDir: currentFolder }));
      }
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

  const applyUserPreset = (p: ExportPreset) => {
    setActivePresetId(p.id);
    setCfg({
      ...DEFAULT_EXPORT,
      ...p.config,
      // Keep current working folder unless the preset explicitly saved a fixed destination
      outputDir: p.config.outputDir?.trim() ? p.config.outputDir : cfg.outputDir || currentFolder,
    });
    setStatusMessage(`Loaded export preset "${p.name}".`);
  };

  const applyBuiltinPreset = (b: (typeof BUILTIN_EXPORT_PRESETS)[number]) => {
    setActivePresetId(b.id);
    setCfg((prev) => ({
      ...DEFAULT_EXPORT,
      ...b.config,
      outputDir: prev.outputDir || currentFolder,
    }));
    setStatusMessage(`Loaded export preset "${b.name}".`);
  };

  const handleSaveNewPreset = async () => {
    const name = newPresetName.trim();
    if (!name) return;
    const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`;
    const configToSave: ExportConfig = {
      ...cfg,
      outputDir: includeDestDir ? cfg.outputDir : '',
    };
    try {
      const saved = await saveExportPreset({
        id,
        name,
        group: 'My Export Presets',
        createdAt: '',
        config: configToSave,
      });
      await refreshExportPresets();
      setActivePresetId(saved.id);
      setNewPresetName('');
      setSavingForm(false);
      setStatusMessage(`Saved export preset "${saved.name}".`);
    } catch (err) {
      setStatusMessage(`Save export preset failed: ${String(err)}`);
    }
  };

  const handleUpdateUserPreset = async (p: ExportPreset) => {
    try {
      const configToSave: ExportConfig = {
        ...cfg,
        outputDir: p.config.outputDir?.trim() ? cfg.outputDir : '',
      };
      await saveExportPreset({ ...p, config: configToSave });
      await refreshExportPresets();
      setStatusMessage(`Updated export preset "${p.name}" with current settings.`);
    } catch (err) {
      setStatusMessage(`Update export preset failed: ${String(err)}`);
    }
  };

  const handleDeleteUserPreset = async (p: ExportPreset) => {
    try {
      await deleteExportPreset(p.id);
      if (activePresetId === p.id) setActivePresetId(null);
      await refreshExportPresets();
      setStatusMessage(`Deleted export preset "${p.name}".`);
    } catch (err) {
      setStatusMessage(`Delete export preset failed: ${String(err)}`);
    }
  };

  const handleExportPresetFile = async (p: ExportPreset) => {
    try {
      const dest = await save({
        title: `Export Preset "${p.name}"`,
        defaultPath: `${p.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.kehys-export-preset.json`,
        filters: [{ name: 'Kehys Export Preset', extensions: ['json'] }],
      });
      if (dest) {
        await exportExportPreset(p.id, dest);
        setStatusMessage(`Exported preset to ${dest}`);
      }
    } catch (err) {
      setStatusMessage(`Export preset file failed: ${String(err)}`);
    }
  };

  const handleImportPresetFile = async () => {
    try {
      const selected = await open({
        title: 'Import Kehys Export Preset (.kehys-export-preset.json)',
        multiple: true,
        filters: [{ name: 'Kehys Export Preset', extensions: ['json'] }],
      });
      const files = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (!files.length) return;
      for (const f of files) {
        await importExportPreset(f);
      }
      await refreshExportPresets();
      setStatusMessage(`Imported ${files.length} export preset(s).`);
    } catch (err) {
      setStatusMessage(`Import export preset failed: ${String(err)}`);
    }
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
      <div
        className="modal-card"
        style={{ width: 920, maxWidth: '94vw', maxHeight: '90vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Download size={15} style={{ color: 'var(--accent)' }} />
            <span>
              Export {selectedPaths.length} Photo{selectedPaths.length === 1 ? '' : 's'} (Full Resolution Rust Pipeline)
            </span>
          </div>
          <button className="btn btn-ghost btn-icon" disabled={running} onClick={() => setExportModalOpen(false)}>
            <X size={15} />
          </button>
        </div>

        <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {/* LEFT COLUMN: EXPORT PRESETS */}
          <aside
            style={{
              width: 262,
              borderRight: '1px solid var(--border)',
              background: '#161616',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                padding: '9px 10px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    color: 'var(--text-2)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <Bookmark size={11} style={{ color: 'var(--accent)' }} />
                  Export Presets
                </span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    className="btn btn-primary"
                    style={{ padding: '2px 7px', fontSize: 10.5 }}
                    disabled={running}
                    onClick={() => setSavingForm(!savingForm)}
                    title="Save current export settings as a reusable preset"
                  >
                    <Plus size={11} /> Save
                  </button>
                  <button
                    className="btn"
                    style={{ padding: '2px 6px', fontSize: 10.5 }}
                    disabled={running}
                    onClick={handleImportPresetFile}
                    title="Import .kehys-export-preset.json"
                  >
                    <Upload size={11} />
                  </button>
                </div>
              </div>

              {savingForm && (
                <div
                  style={{
                    background: '#1d1d1d',
                    border: '1px solid var(--accent)',
                    borderRadius: 5,
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase' }}>
                    New Export Preset
                  </div>
                  <input
                    className="dark-input"
                    style={{ fontSize: 11 }}
                    placeholder="e.g. Client Web 2048px"
                    value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newPresetName.trim()) handleSaveNewPreset();
                      if (e.key === 'Escape') setSavingForm(false);
                    }}
                    autoFocus
                  />
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 10.5,
                      color: 'var(--text-2)',
                      cursor: 'pointer',
                    }}
                    title="If unchecked, preset exports into whichever photo folder you are currently working in"
                  >
                    <input
                      type="checkbox"
                      checked={includeDestDir}
                      onChange={(e) => setIncludeDestDir(e.target.checked)}
                    />
                    <span>Pin fixed destination folder</span>
                  </label>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                    <button className="btn" style={{ padding: '2px 7px', fontSize: 10.5 }} onClick={() => setSavingForm(false)}>
                      Cancel
                    </button>
                    <button
                      className="btn btn-primary"
                      style={{ padding: '2px 8px', fontSize: 10.5 }}
                      disabled={!newPresetName.trim()}
                      onClick={handleSaveNewPreset}
                    >
                      Save
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="panel-scroll" style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* User Saved Export Presets */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 9.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-3)', paddingLeft: 2 }}>
                  My Export Presets ({userPresets.length})
                </div>
                {userPresets.length === 0 ? (
                  <div style={{ fontSize: 10.5, color: 'var(--text-3)', padding: '4px 4px', lineHeight: 1.4 }}>
                    No custom export presets yet. Configure settings on the right and click <strong>+ Save</strong>.
                  </div>
                ) : (
                  userPresets.map((p) => {
                    const isAct = activePresetId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`preset-row ${isAct ? 'previewing' : ''}`}
                        style={{ padding: '6px 7px', alignItems: 'center' }}
                        onClick={() => !running && applyUserPreset(p)}
                        title={`Load "${p.name}" (${summarizeConfig(p.config)})`}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {p.name}
                          </div>
                          <div style={{ fontSize: 9.5, color: 'var(--text-3)', marginTop: 1 }}>
                            {summarizeConfig(p.config)}
                          </div>
                        </div>
                        <div className="preset-row-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="btn btn-ghost"
                            style={{ padding: 2 }}
                            title="Update preset with current export settings"
                            onClick={() => handleUpdateUserPreset(p)}
                          >
                            <RefreshCw size={10.5} />
                          </button>
                          <button
                            className="btn btn-ghost"
                            style={{ padding: 2 }}
                            title="Export preset JSON file"
                            onClick={() => handleExportPresetFile(p)}
                          >
                            <Download size={10.5} />
                          </button>
                          <button
                            className="btn btn-ghost"
                            style={{ padding: 2, color: 'var(--danger)' }}
                            title="Delete export preset"
                            onClick={() => handleDeleteUserPreset(p)}
                          >
                            <Trash2 size={10.5} />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Built-in Export Presets */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div
                  style={{
                    fontSize: 9.5,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    color: 'var(--text-3)',
                    paddingLeft: 2,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <Sparkles size={10} style={{ color: 'var(--accent)' }} />
                  Quick Presets
                </div>
                {BUILTIN_EXPORT_PRESETS.map((b) => {
                  const isAct = activePresetId === b.id;
                  return (
                    <div
                      key={b.id}
                      className={`preset-row ${isAct ? 'previewing' : ''}`}
                      style={{ padding: '6px 7px' }}
                      onClick={() => !running && applyBuiltinPreset(b)}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 11, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {b.name}
                        </div>
                        <div style={{ fontSize: 9.5, color: 'var(--text-3)', marginTop: 1 }}>
                          {b.summary}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* RIGHT COLUMN: EXPORT SETTINGS */}
          <div className="modal-body" style={{ flex: 1 }}>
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
