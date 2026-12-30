import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArrowLeft,
  Check,
  FolderOpen,
  HardDrive,
  HardDriveDownload,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  buildMediaUrl,
  getImportConfig,
  listImportDevices,
  saveImportConfig,
  scanImportSource,
  startImportJob,
  type ImportConfig,
  type ImportDevice,
  type ImportPhotoItem,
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

export const ImportView: React.FC = () => {
  const {
    importInitialSource,
    activeImport,
    setActiveImport,
    cancelActiveImport,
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

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const baseSelectionRef = useRef<Set<string>>(new Set());
  const importing = Boolean(activeImport?.running);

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

  useEffect(() => {
    let cancelled = false;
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
  }, [importInitialSource]);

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

  const onGridMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || importing) return;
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
  const sampleDate = sampleItem?.dateFolder || '2026-12-30';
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
    setErrorMsg(null);
    const total = selectedItems.length;
    setActiveImport({
      running: true,
      current: 0,
      total,
      fileName: 'Starting…',
      destFolder: config.destDir,
      skipped: 0,
      error: null,
    });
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
      setActiveImport({
        running: false,
        current: total,
        total,
        fileName: 'Complete',
        destFolder: res.lastDestFolder,
        skipped: res.skipped,
        error: res.errors[0] ?? null,
      });
      if (res.errors.length > 0) {
        setErrorMsg(`${res.errors.length} error(s): ${res.errors[0]}`);
      } else if (res.lastDestFolder && useAppStore.getState().module === 'import') {
        setModule('browse');
        openFolder(res.lastDestFolder);
      }
    } catch (e) {
      setErrorMsg(`Import failed: ${String(e)}`);
      setActiveImport(null);
    }
  };

  const pct = activeImport
    ? Math.min(100, Math.round((activeImport.current / Math.max(1, activeImport.total)) * 100))
    : 0;

  return (
    <div className="import-workspace">
      <div className="import-body">
        {/* LEFT: Source selector + full-height scrollable thumbnail preview grid */}
        <div className="import-left">
          <div className="import-source-bar">
            <button
              className="btn btn-ghost"
              style={{ padding: '4px 8px', marginRight: 4, gap: 4 }}
              onClick={() => setModule('browse')}
              title="Back to Browse (Esc) — active imports continue in background"
            >
              <ArrowLeft size={13} />
              Back
            </button>
            <div style={{ width: 1, height: 18, background: 'var(--border)', marginRight: 4 }} />
            <HardDrive size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-1)', marginRight: 4 }}>
              Import from
            </span>
            <select
              className="select"
              style={{ flex: 1, minWidth: 180 }}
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
                  {sourcePath ? sourcePath : 'Choose a source folder or camera card…'}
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
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button
                className="btn"
                style={{ padding: '3px 9px', fontSize: 11 }}
                onClick={() => setSelected(new Set(items.map((it) => it.path)))}
                disabled={items.length === 0}
              >
                All
              </button>
              <button
                className="btn"
                style={{ padding: '3px 9px', fontSize: 11 }}
                onClick={() => setSelected(new Set())}
                disabled={selected.size === 0}
              >
                None
              </button>
              <button
                className="btn"
                style={{ padding: '3px 9px', fontSize: 11 }}
                onClick={() =>
                  setSelected(new Set(items.filter((it) => !it.alreadyImported).map((it) => it.path)))
                }
                disabled={items.length === 0}
                title="Select only photos that are not yet in the destination folder"
              >
                New Only
              </button>
            </div>
            <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
              <strong>{selectedItems.length}</strong> / {items.length} selected ({formatBytes(selectedBytes)})
              {' • '}
              <span style={{ color: 'var(--text-3)' }}>Drag box, Ctrl+click or Shift+click</span>
            </span>
          </div>

          <div ref={gridRef} className="import-grid" onMouseDown={onGridMouseDown}>
            {scanning && (
              <div className="import-empty">
                <div className="thumb-spinner" />
                <span>Scanning photos…</span>
              </div>
            )}
            {!scanning && items.length === 0 && (
              <div className="import-empty">
                <HardDrive size={34} style={{ opacity: 0.35 }} />
                <span>
                  Plug in an SD card / camera or click <strong>Browse…</strong> to choose a source folder.
                </span>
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

        {/* RIGHT: Destination, Auto Date Folders, Rename Suffix & Backup Settings */}
        <aside className="import-right">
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
              <option value="yyyy_ymd">YYYY / YYYY-MM-DD (e.g. 2026/2026-12-30)</option>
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
              <ShieldCheck
                size={13}
                style={{ color: config.backupEnabled ? 'var(--accent)' : 'var(--text-3)' }}
              />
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

          {errorMsg && <div className="import-error">{errorMsg}</div>}

          <div className="import-actions">
            {importing && activeImport && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                  <span
                    style={{
                      color: 'var(--text-2)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: 210,
                    }}
                  >
                    Copying {activeImport.fileName}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>
                    {activeImport.current}/{activeImport.total} ({pct}%)
                  </span>
                </div>
                <div className="ai-progress-track">
                  <div className="ai-progress-fill" style={{ width: `${Math.max(4, pct)}%` }} />
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-3)' }}>
                  Runs in background — feel free to switch to Browse or Develop!
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              {importing ? (
                <button className="btn" style={{ flex: 1, justifyContent: 'center' }} onClick={cancelActiveImport}>
                  Cancel Import
                </button>
              ) : (
                <button
                  className="btn btn-primary"
                  style={{ flex: 1, justifyContent: 'center', padding: '9px 12px', fontSize: 12.5 }}
                  disabled={selectedItems.length === 0}
                  onClick={handleStartImport}
                >
                  <HardDriveDownload size={14} />
                  Import {selectedItems.length} Photo{selectedItems.length === 1 ? '' : 's'}
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
