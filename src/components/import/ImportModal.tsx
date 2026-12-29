import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Check,
  FolderOpen,
  HardDrive,
  HardDriveDownload,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  buildMediaUrl,
  cancelImportJob,
  getImportConfig,
  listImportDevices,
  saveImportConfig,
  scanImportSource,
  startImportJob,
  type ImportConfig,
  type ImportDevice,
  type ImportPhotoItem,
  type ImportProgressEvent,
} from '../../api/tauri';
import { useAppStore } from '../../store/appStore';

interface MarqueeRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  additive: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sanitizePreviewSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/\.\./g, '')
    .trim();
}

export const ImportModal: React.FC = () => {
  const {
    importModalOpen,
    importInitialSource,
    setImportModalOpen,
    openFolder,
    setModule,
    setStatusMessage,
  } = useAppStore();

  const [devices, setDevices] = useState<ImportDevice[]>([]);
  const [sourcePath, setSourcePath] = useState<string>('');
  const [items, setItems] = useState<ImportPhotoItem[]>([]);
  const [scanning, setScanning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [config, setConfig] = useState<ImportConfig>({
    destDir: '',
    backupEnabled: false,
    backupDir: '',
    dateFolderMode: 'yyyy_ymd',
    subfolderSuffix: '',
    renameMode: 'keep',
    renameText: '',
    skipDuplicates: true,
    autoPromptDevices: true,
  });

  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const baseSelectionRef = useRef<Set<string>>(new Set());

  const runScan = useCallback(async (src: string, dest: string) => {
    if (!src) {
      setItems([]);
      setSelected(new Set());
      return;
    }
    setScanning(true);
    setErrorMsg(null);
    try {
      const list = await scanImportSource(src, dest);
      setItems(list);
      // Pre-select all photos not already in destination (or all if none are duplicates)
      const fresh = list.filter((it) => !it.alreadyImported).map((it) => it.path);
      setSelected(new Set(fresh.length > 0 ? fresh : list.map((it) => it.path)));
      setLastClickedIdx(null);
    } catch (e) {
      setErrorMsg(`Scan failed: ${String(e)}`);
      setItems([]);
      setSelected(new Set());
    } finally {
      setScanning(false);
    }
  }, []);

  // Load saved config & connected devices when modal opens
  useEffect(() => {
    if (!importModalOpen) return;
    let cancelled = false;
    setProgress(null);
    setErrorMsg(null);

    (async () => {
      const [cfg, devs] = await Promise.all([
        getImportConfig().catch(() => null),
        listImportDevices().catch(() => [] as ImportDevice[]),
      ]);
      if (cancelled) return;
      const mergedCfg = cfg ?? config;
      setConfig(mergedCfg);
      setDevices(devs);

      const initial =
        importInitialSource ||
        devs.find((d) => d.photoCount > 0)?.path ||
        devs[0]?.path ||
        '';
      setSourcePath(initial);
      if (initial) {
        await runScan(initial, mergedCfg.destDir);
      } else {
        setItems([]);
        setSelected(new Set());
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [importModalOpen, importInitialSource]);

  // Listen for live import progress events
  useEffect(() => {
    if (!importModalOpen) return;
    let unlisten: (() => void) | null = null;
    listen<ImportProgressEvent>('import-progress', (ev) => {
      setProgress(ev.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [importModalOpen]);

  const updateConfig = (patch: Partial<ImportConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      saveImportConfig(next).catch(() => {});
      return next;
    });
  };

  const handleBrowseSource = async () => {
    const picked = await open({ directory: true, title: 'Select Source Folder or Camera Card' });
    if (typeof picked === 'string' && picked) {
      setSourcePath(picked);
      await runScan(picked, config.destDir);
    }
  };

  const handleBrowseDest = async () => {
    const picked = await open({ directory: true, title: 'Select Primary Import Destination' });
    if (typeof picked === 'string' && picked) {
      updateConfig({ destDir: picked });
      if (sourcePath) await runScan(sourcePath, picked);
    }
  };

  const handleBrowseBackup = async () => {
    const picked = await open({ directory: true, title: 'Select Second Backup Folder' });
    if (typeof picked === 'string' && picked) {
      updateConfig({ backupDir: picked, backupEnabled: true });
    }
  };

  const handleRefreshDevices = async () => {
    const devs = await listImportDevices().catch(() => [] as ImportDevice[]);
    setDevices(devs);
    if (sourcePath) {
      await runScan(sourcePath, config.destDir);
    }
  };

  const handleCardClick = (e: React.MouseEvent, idx: number, path: string) => {
    e.stopPropagation();
    if (e.shiftKey && lastClickedIdx !== null) {
      const lo = Math.min(lastClickedIdx, idx);
      const hi = Math.max(lastClickedIdx, idx);
      const next = new Set(e.ctrlKey || e.metaKey ? selected : []);
      for (let i = lo; i <= hi; i++) next.add(items[i].path);
      setSelected(next);
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      setSelected(next);
      setLastClickedIdx(idx);
    } else {
      const next = new Set(selected);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      setSelected(next);
      setLastClickedIdx(idx);
    }
  };

  // Mouse rubber-band / marquee drag selection across preview grid
  const onGridMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || importing) return;
    // Start marquee when dragging on empty space OR when holding Ctrl/Alt over cards
    const target = e.target as HTMLElement;
    const isCard = Boolean(target.closest('.import-card'));
    if (isCard && !(e.ctrlKey || e.metaKey)) return;

    const grid = gridRef.current;
    if (!grid) return;
    const gr = grid.getBoundingClientRect();
    const x0 = e.clientX - gr.left + grid.scrollLeft;
    const y0 = e.clientY - gr.top + grid.scrollTop;
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    baseSelectionRef.current = additive ? new Set(selected) : new Set();
    setMarquee({ x0, y0, x1: x0, y1: y0, additive });
  };

  useEffect(() => {
    if (!marquee) return;
    const onMove = (e: MouseEvent) => {
      const grid = gridRef.current;
      if (!grid) return;
      const gr = grid.getBoundingClientRect();
      const x1 = e.clientX - gr.left + grid.scrollLeft;
      const y1 = e.clientY - gr.top + grid.scrollTop;
      setMarquee((prev) => (prev ? { ...prev, x1, y1 } : null));

      const left = Math.min(marquee.x0, x1);
      const right = Math.max(marquee.x0, x1);
      const top = Math.min(marquee.y0, y1);
      const bottom = Math.max(marquee.y0, y1);

      if (Math.abs(right - left) < 4 && Math.abs(bottom - top) < 4) return;

      const next = new Set(baseSelectionRef.current);
      cardRefs.current.forEach((el, path) => {
        const cr = el.getBoundingClientRect();
        const cl = cr.left - gr.left + grid.scrollLeft;
        const crt = cl + cr.width;
        const ct = cr.top - gr.top + grid.scrollTop;
        const cb = ct + cr.height;
        const intersects = !(crt < left || cl > right || cb < top || ct > bottom);
        if (intersects) next.add(path);
      });
      setSelected(next);
    };
    const onUp = () => setMarquee(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [marquee]);

  const selectedItems = useMemo(
    () => items.filter((it) => selected.has(it.path)),
    [items, selected]
  );
  const selectedBytes = useMemo(
    () => selectedItems.reduce((acc, it) => acc + it.sizeBytes, 0),
    [selectedItems]
  );
  const sampleItem = selectedItems[0] || items[0] || null;
  const sampleDate = sampleItem?.dateFolder || '2026-12-29';
  const sampleYear = sampleDate.slice(0, 4);
  const sampleName = sampleItem?.name || 'I29A0197.CR3';

  const previewFolder = useMemo(() => {
    const base = (config.destDir || 'D:\\Photos').replace(/[\\/]+$/, '');
    const lbl = sanitizePreviewSegment(config.subfolderSuffix);
    const day = lbl ? `${sampleDate}_${lbl}` : sampleDate;
    if (config.dateFolderMode === 'ymd') return `${base}\\${day}\\`;
    if (config.dateFolderMode === 'none') return lbl ? `${base}\\${lbl}\\` : `${base}\\`;
    return `${base}\\${sampleYear}\\${day}\\`;
  }, [config.destDir, config.dateFolderMode, config.subfolderSuffix, sampleDate, sampleYear]);

  const previewFilename = useMemo(() => {
    const dot = sampleName.lastIndexOf('.');
    const stem = dot > 0 ? sampleName.slice(0, dot) : sampleName;
    const ext = dot > 0 ? sampleName.slice(dot) : '';
    const tag = sanitizePreviewSegment(config.renameText);
    if (config.renameMode === 'suffix' && tag) return `${stem}${tag}${ext}`;
    if (config.renameMode === 'prefix' && tag) return `${tag}${stem}${ext}`;
    return sampleName;
  }, [sampleName, config.renameMode, config.renameText]);

  const handleStartImport = async () => {
    if (selectedItems.length === 0) return;
    if (!config.destDir.trim()) {
      setErrorMsg('Please choose a destination folder first.');
      return;
    }
    if (config.backupEnabled && !config.backupDir.trim()) {
      setErrorMsg('Please choose a backup folder or turn off backup copy.');
      return;
    }
    setImporting(true);
    setErrorMsg(null);
    const jobId = `imp_${Date.now()}`;
    try {
      const res = await startImportJob(
        jobId,
        selectedItems.map((it) => it.path),
        config
      );
      const summary = `Imported ${res.imported} photo${res.imported === 1 ? '' : 's'}${
        res.backedUp > 0 ? ` (${res.backedUp} backed up)` : ''
      }${res.skipped > 0 ? `, skipped ${res.skipped} duplicate${res.skipped === 1 ? '' : 's'}` : ''}.`;
      setStatusMessage(summary);
      if (res.errors.length > 0) {
        setErrorMsg(`${res.errors.length} error(s): ${res.errors[0]}`);
      } else {
        setImportModalOpen(false);
        if (res.lastDestFolder) {
          setModule('browse');
          openFolder(res.lastDestFolder);
        }
      }
    } catch (e) {
      setErrorMsg(`Import failed: ${String(e)}`);
    } finally {
      setImporting(false);
    }
  };

  if (!importModalOpen) return null;

  const pct = progress
    ? Math.min(100, Math.round((progress.current / Math.max(1, progress.total)) * 100))
    : 0;

  return (
    <div className="modal-backdrop" onClick={() => !importing && setImportModalOpen(false)}>
      <div
        className="modal import-modal"
        onClick={(e) => e.stopPropagation()}
        style={{ width: 'min(1160px, 95vw)', height: 'min(760px, 90vh)' }}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <HardDriveDownload size={16} style={{ color: 'var(--accent)' }} />
            <span>Import Photos</span>
            <span style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 400 }}>
              Direct copy to your folders — zero catalog required
            </span>
          </div>
          <button
            className="btn btn-icon btn-ghost"
            onClick={() => !importing && setImportModalOpen(false)}
            disabled={importing}
          >
            <X size={15} />
          </button>
        </div>

        <div className="import-body">
          {/* LEFT: Source selector + thumbnail preview grid with Ctrl/Shift/drag-box selection */}
          <div className="import-left">
            <div className="import-source-bar">
              <HardDrive size={13} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              <select
                className="select"
                style={{ flex: 1, minWidth: 160 }}
                value={devices.some((d) => d.path === sourcePath) ? sourcePath : '__custom__'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__custom__') {
                    handleBrowseSource();
                  } else {
                    setSourcePath(val);
                    runScan(val, config.destDir);
                  }
                }}
              >
                {devices.map((d) => (
                  <option key={d.path} value={d.path}>
                    {d.label} — {d.photoCount} photo{d.photoCount === 1 ? '' : 's'}
                  </option>
                ))}
                {(!devices.some((d) => d.path === sourcePath) || devices.length === 0) && (
                  <option value="__custom__">
                    {sourcePath ? sourcePath : 'Choose a source folder or card…'}
                  </option>
                )}
              </select>
              <button className="btn" onClick={handleBrowseSource} title="Choose any folder or camera card">
                <FolderOpen size={13} />
                Browse…
              </button>
              <button
                className="btn btn-icon"
                onClick={handleRefreshDevices}
                title="Rescan connected devices and photos"
                disabled={scanning}
              >
                <RefreshCw size={13} className={scanning ? 'spin' : ''} />
              </button>
            </div>

            <div className="import-select-bar">
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                <button
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 10.5 }}
                  onClick={() => setSelected(new Set(items.map((it) => it.path)))}
                  disabled={items.length === 0}
                >
                  All
                </button>
                <button
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 10.5 }}
                  onClick={() => setSelected(new Set())}
                  disabled={selected.size === 0}
                >
                  None
                </button>
                <button
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 10.5 }}
                  onClick={() =>
                    setSelected(new Set(items.filter((it) => !it.alreadyImported).map((it) => it.path)))
                  }
                  disabled={items.length === 0}
                  title="Select only photos that are not yet in the destination folder"
                >
                  New Only
                </button>
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-2)' }}>
                <strong>{selectedItems.length}</strong> / {items.length} selected ({formatBytes(selectedBytes)})
                {' • '}
                <span style={{ color: 'var(--text-3)' }}>Drag box, Ctrl+click or Shift+click</span>
              </span>
            </div>

            <div
              ref={gridRef}
              className="import-grid"
              onMouseDown={onGridMouseDown}
            >
              {scanning && (
                <div className="import-empty">
                  <div className="thumb-spinner" />
                  <span>Scanning photos…</span>
                </div>
              )}
              {!scanning && items.length === 0 && (
                <div className="import-empty">
                  <HardDrive size={28} style={{ opacity: 0.35 }} />
                  <span>Plug in an SD card / camera or click <strong>Browse…</strong> to pick a folder.</span>
                </div>
              )}
              {!scanning &&
                items.map((it, idx) => {
                  const isSel = selected.has(it.path);
                  return (
                    <div
                      key={it.path}
                      ref={(el) => {
                        if (el) cardRefs.current.set(it.path, el);
                        else cardRefs.current.delete(it.path);
                      }}
                      className={`import-card ${isSel ? 'selected' : ''} ${it.alreadyImported ? 'dup' : ''}`}
                      onClick={(e) => handleCardClick(e, idx, it.path)}
                      title={`${it.name}\n${it.dateFolder} • ${formatBytes(it.sizeBytes)}${
                        it.alreadyImported ? '\nAlready exists in destination' : ''
                      }`}
                    >
                      <div className="import-thumb-wrap">
                        <img
                          src={buildMediaUrl('thumb', { path: it.path, size: 260 })}
                          alt={it.name}
                          loading="lazy"
                          draggable={false}
                        />
                        <span className={`import-check ${isSel ? 'checked' : ''}`}>
                          {isSel && <Check size={11} strokeWidth={3} />}
                        </span>
                        {it.isRaw && <span className="import-badge raw">{it.ext}</span>}
                        {it.alreadyImported && <span className="import-badge dup">EXISTS</span>}
                      </div>
                      <div className="import-meta">
                        <span className="import-name">{it.name}</span>
                        <span className="import-date">{it.dateFolder}</span>
                      </div>
                    </div>
                  );
                })}

              {marquee &&
                Math.abs(marquee.x1 - marquee.x0) >= 4 &&
                Math.abs(marquee.y1 - marquee.y0) >= 4 && (
                  <div
                    className="import-marquee"
                    style={{
                      left: Math.min(marquee.x0, marquee.x1),
                      top: Math.min(marquee.y0, marquee.y1),
                      width: Math.abs(marquee.x1 - marquee.x0),
                      height: Math.abs(marquee.y1 - marquee.y0),
                    }}
                  />
                )}
            </div>
          </div>

          {/* RIGHT: Destination, Date Folder, Rename Suffix & Backup Settings */}
          <div className="import-right">
            <div className="import-section">
              <div className="import-section-title">Destination Folder</div>
              <div style={{ display: 'flex', gap: 5 }}>
                <input
                  className="input"
                  style={{ flex: 1, fontSize: 11 }}
                  value={config.destDir}
                  placeholder="Choose where to copy photos…"
                  onChange={(e) => updateConfig({ destDir: e.target.value })}
                />
                <button className="btn" onClick={handleBrowseDest}>
                  Browse…
                </button>
              </div>
            </div>

            <div className="import-section">
              <div className="import-section-title">Auto Date Folders</div>
              <select
                className="select"
                value={config.dateFolderMode}
                onChange={(e) =>
                  updateConfig({ dateFolderMode: e.target.value as ImportConfig['dateFolderMode'] })
                }
              >
                <option value="yyyy_ymd">YYYY / YYYY-MM-DD (e.g. 2026/2026-12-29)</option>
                <option value="ymd">YYYY-MM-DD (flat by day)</option>
                <option value="none">No date subfolder</option>
              </select>
              <input
                className="input"
                style={{ marginTop: 6, fontSize: 11 }}
                placeholder="Optional folder label (e.g. Lapland)"
                value={config.subfolderSuffix}
                onChange={(e) => updateConfig({ subfolderSuffix: e.target.value })}
              />
              <div className="import-preview-path" title={previewFolder}>
                {previewFolder}
              </div>
            </div>

            <div className="import-section">
              <div className="import-section-title">File Naming on Transfer</div>
              <select
                className="select"
                value={config.renameMode}
                onChange={(e) =>
                  updateConfig({ renameMode: e.target.value as ImportConfig['renameMode'] })
                }
              >
                <option value="keep">Keep original filename</option>
                <option value="suffix">Add suffix before extension</option>
                <option value="prefix">Add prefix before filename</option>
              </select>
              {config.renameMode !== 'keep' && (
                <input
                  className="input"
                  style={{ marginTop: 6, fontSize: 11 }}
                  placeholder={config.renameMode === 'suffix' ? 'e.g. _Lapland' : 'e.g. 2026_'}
                  value={config.renameText}
                  onChange={(e) => updateConfig({ renameText: e.target.value })}
                />
              )}
              <div className="import-preview-path">
                {sampleName} → <strong style={{ color: 'var(--accent)' }}>{previewFilename}</strong>
              </div>
            </div>

            <div className="import-section">
              <label className="import-checkbox-row">
                <input
                  type="checkbox"
                  checked={config.skipDuplicates}
                  onChange={(e) => updateConfig({ skipDuplicates: e.target.checked })}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span>Skip photos already in destination</span>
              </label>

              <label className="import-checkbox-row" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={config.backupEnabled}
                  onChange={(e) => updateConfig({ backupEnabled: e.target.checked })}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <ShieldCheck size={13} style={{ color: config.backupEnabled ? 'var(--accent)' : 'var(--text-3)' }} />
                <span>Also copy a backup to:</span>
              </label>

              {config.backupEnabled && (
                <div style={{ display: 'flex', gap: 5, marginTop: 6 }}>
                  <input
                    className="input"
                    style={{ flex: 1, fontSize: 11 }}
                    value={config.backupDir}
                    placeholder="Select backup drive / NAS…"
                    onChange={(e) => updateConfig({ backupDir: e.target.value })}
                  />
                  <button className="btn" onClick={handleBrowseBackup}>
                    Browse…
                  </button>
                </div>
              )}

              <label className="import-checkbox-row" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={config.autoPromptDevices}
                  onChange={(e) => updateConfig({ autoPromptDevices: e.target.checked })}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span>Prompt automatically when a card is plugged in</span>
              </label>
            </div>

            {errorMsg && (
              <div className="import-error">{errorMsg}</div>
            )}
          </div>
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            {progress && importing && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                  <span style={{ color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    Copying {progress.fileName}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                    {progress.current}/{progress.total} ({pct}%)
                  </span>
                </div>
                <div className="ai-progress-track">
                  <div className="ai-progress-fill" style={{ width: `${Math.max(4, pct)}%` }} />
                </div>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            {importing ? (
              <button className="btn" onClick={() => cancelImportJob()}>
                Cancel
              </button>
            ) : (
              <button className="btn" onClick={() => setImportModalOpen(false)}>
                Close
              </button>
            )}
            <button
              className="btn btn-primary"
              disabled={importing || selectedItems.length === 0}
              onClick={handleStartImport}
            >
              <HardDriveDownload size={13} />
              Import {selectedItems.length} Photo{selectedItems.length === 1 ? '' : 's'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
