import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Columns2, CopyPlus, Cpu, FileEdit, Flag, RefreshCw, Search, SlidersHorizontal, Star, X, XCircle } from 'lucide-react';
import { batchRenamePhotos, buildMediaUrl } from '../../api/tauri';
import { useAppStore } from '../../store/appStore';
import type { ColorLabel, MediaItem } from '../../types/edit';

const LABEL_HEX: Record<ColorLabel, string> = {
  none: 'transparent',
  red: '#e05252',
  yellow: '#eab308',
  green: '#4ade80',
  blue: '#3b82f6',
  purple: '#a855f7',
};

export const PhotoGrid: React.FC = () => {
  const {
    mediaItems,
    scanning,
    scanError,
    currentFolder,
    thumbProgress,
    selectedPaths,
    activePath,
    thumbSize,
    searchQuery,
    minRating,
    flagFilter,
    colorFilter,
    rawOnly,
    sortBy,
    selectPhoto,
    openInDevelop,
    createVirtualCopyForActive,
    openPhotoContextMenu,
    liveThumbs,
    thumbVersions,
    setThumbSize,
    setFilter,
    refreshFolder,
    setRatingForSelected,
    setFlagForSelected,
    setStatusMessage,
  } = useAppStore();

  const [compareOpen, setCompareOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTmpl, setRenameTmpl] = useState('{orig}_{seq}');
  const [renameStart, setRenameStart] = useState(1);
  const [bgMenu, setBgMenu] = useState<{ x: number; y: number } | null>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!bgMenu) return;
    const close = () => setBgMenu(null);
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
    };
  }, [bgMenu]);

  // Non-passive wheel listener so Ctrl+MouseWheel zooms Browse thumbnails smoothly
  // instead of zooming the WebView page.
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const cur = useAppStore.getState().thumbSize;
        const step = e.deltaY < 0 ? 24 : -24;
        setThumbSize(Math.min(520, Math.max(120, cur + step)));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [setThumbSize]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = mediaItems.filter((item) => {
      if (q) {
        const hay = [
          item.name,
          item.exif.camera,
          item.exif.lens,
          item.exif.iso,
          item.exif.aperture,
          item.exif.focalLength,
          item.copyName ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (minRating > 0 && item.rating < minRating) return false;
      if (flagFilter !== 'all' && item.flag !== flagFilter) return false;
      if (colorFilter !== 'all' && item.colorLabel !== colorFilter) return false;
      if (rawOnly && !item.isRaw) return false;
      return true;
    });

    list.sort((a: MediaItem, b: MediaItem) => {
      if (sortBy === 'date') return b.modifiedMs - a.modifiedMs;
      if (sortBy === 'rating') return b.rating - a.rating || a.name.localeCompare(b.name);
      if (sortBy === 'size') return b.sizeBytes - a.sizeBytes;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
    return list;
  }, [mediaItems, searchQuery, minRating, flagFilter, colorFilter, rawOnly, sortBy]);

  const pct =
    thumbProgress.total > 0
      ? Math.min(100, Math.round((thumbProgress.completed / thumbProgress.total) * 100))
      : 0;

  // Keep active photo scrolled into view when navigating with arrow keys
  useEffect(() => {
    if (!activePath) return;
    const el = document.querySelector(`[data-photo-path="${CSS.escape(activePath)}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activePath]);

  return (
    <main
      ref={mainRef}
      className="browse-center"
      data-tour="photo-grid"
      onContextMenu={(e) => {
        // Replace native WebView2 context menu ("Refresh" which reloads the whole app!)
        // with a clean in-place folder refresh menu.
        if ((e.target as HTMLElement)?.closest('.photo-card')) return;
        e.preventDefault();
        setBgMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      {bgMenu && (
        <div
          className="ctx-menu"
          style={{ left: Math.min(bgMenu.x, window.innerWidth - 200), top: Math.min(bgMenu.y, window.innerHeight - 60), width: 190 }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            className="ctx-menu-item"
            onClick={() => {
              setBgMenu(null);
              refreshFolder();
            }}
          >
            <RefreshCw size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span style={{ flex: 1 }}>Refresh Folder</span>
            <span className="ctx-menu-kbd">F5</span>
          </button>
        </div>
      )}
      <div className="filter-bar">
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search size={12} style={{ position: 'absolute', left: 7, color: 'var(--text-3)' }} />
          <input
            className="dark-input"
            style={{ paddingLeft: 24, width: 190 }}
            placeholder="Search name, camera, lens, ISO…"
            value={searchQuery}
            onChange={(e) => setFilter({ searchQuery: e.target.value })}
          />
        </div>

        {/* Min Star Rating */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }} title="Minimum Star Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <Star
              key={n}
              size={13}
              style={{
                cursor: 'pointer',
                color: n <= minRating ? 'var(--accent)' : 'var(--text-3)',
                fill: n <= minRating ? 'var(--accent)' : 'none',
              }}
              onClick={() => setFilter({ minRating: minRating === n ? 0 : n })}
            />
          ))}
        </div>

        {/* Flag filter */}
        <select
          className="dark-select"
          value={flagFilter}
          onChange={(e) => setFilter({ flagFilter: e.target.value as any })}
          title="Filter by Pick/Reject Flag"
        >
          <option value="all">All Flags</option>
          <option value="pick">Picked Only</option>
          <option value="reject">Rejected Only</option>
          <option value="none">Unflagged</option>
        </select>

        {/* Color Label filter */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {(['red', 'yellow', 'green', 'blue', 'purple'] as ColorLabel[]).map((c) => (
            <span
              key={c}
              className="color-pill"
              title={`Filter ${c}`}
              style={{
                background: LABEL_HEX[c],
                outline: colorFilter === c ? '2px solid #fff' : 'none',
                outlineOffset: 1,
              }}
              onClick={() => setFilter({ colorFilter: colorFilter === c ? 'all' : c })}
            />
          ))}
        </div>

        <button
          className={`btn ${rawOnly ? 'btn-active' : ''}`}
          style={{ padding: '3px 8px' }}
          onClick={() => setFilter({ rawOnly: !rawOnly })}
        >
          RAW Only
        </button>

        <select
          className="dark-select"
          value={sortBy}
          onChange={(e) => setFilter({ sortBy: e.target.value as any })}
        >
          <option value="name">Sort: Name</option>
          <option value="date">Sort: Date</option>
          <option value="rating">Sort: Rating</option>
          <option value="size">Sort: Size</option>
        </select>

        <div style={{ flex: 1 }} />

        <button
          className="btn btn-ghost btn-icon"
          style={{ width: 24, height: 24 }}
          onClick={() => refreshFolder()}
          title="Refresh current folder for new photos (F5 / Ctrl+R)"
        >
          <RefreshCw size={13} />
        </button>

        {selectedPaths.length >= 2 && (
          <button
            className={`btn ${compareOpen ? 'btn-primary' : ''}`}
            style={{ padding: '3px 8px' }}
            onClick={() => setCompareOpen(!compareOpen)}
            title="Side-by-side Compare / Survey View for selected photos"
          >
            <Columns2 size={12} /> Compare ({selectedPaths.length})
          </button>
        )}
        {selectedPaths.length >= 1 && (
          <button
            className="btn"
            style={{ padding: '3px 8px' }}
            onClick={() => setRenameOpen(true)}
            title="Batch rename selected photos (preserves .kehys.json sidecars & virtual copies)"
          >
            <FileEdit size={12} /> Rename
          </button>
        )}

        <span style={{ color: 'var(--text-3)', fontSize: 11 }}>
          {filtered.length} / {mediaItems.length}
        </span>

        <input
          type="range"
          className="lr-slider"
          style={{ width: 92 }}
          min={120}
          max={520}
          value={thumbSize}
          onChange={(e) => setThumbSize(parseInt(e.target.value, 10))}
          title="Thumbnail Size (or Ctrl+Scroll anywhere in grid)"
        />
      </div>

      {/* Side-by-Side Compare / Survey Modal Overlay */}
      {compareOpen && selectedPaths.length >= 2 && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 120,
            background: 'rgba(10,10,10,0.95)',
            display: 'flex',
            flexDirection: 'column',
            padding: 16,
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 700, color: 'var(--text-1)', fontSize: 13 }}>
              Compare / Survey View — {selectedPaths.length} Photos
            </span>
            <button className="btn" onClick={() => setCompareOpen(false)}>
              <X size={13} /> Close Compare
            </button>
          </div>
          <div
            style={{
              flex: 1,
              display: 'grid',
              gap: 12,
              gridTemplateColumns:
                selectedPaths.length <= 2
                  ? '1fr 1fr'
                  : selectedPaths.length <= 4
                    ? '1fr 1fr'
                    : 'repeat(3, 1fr)',
              overflow: 'auto',
            }}
          >
            {selectedPaths.map((p) => {
              const it = mediaItems.find((m) => m.path === p);
              if (!it) return null;
              return (
                <div
                  key={p}
                  style={{
                    background: '#161616',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <img
                    src={liveThumbs[p] || buildMediaUrl('preview', { path: p, size: 1280 })}
                    alt={it.name}
                    style={{ width: '100%', flex: 1, minHeight: 160, objectFit: 'contain', background: '#0e0e0e', borderRadius: 4 }}
                    onDoubleClick={() => {
                      setCompareOpen(false);
                      openInDevelop(p);
                    }}
                  />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
                    <span style={{ color: 'var(--text-3)' }}>
                      {[it.exif.shutterSpeed, it.exif.aperture, it.exif.iso].filter(Boolean).join(' • ')}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                    <button
                      className={`btn ${it.flag === 'pick' ? 'btn-primary' : ''}`}
                      style={{ padding: '2px 7px', fontSize: 10 }}
                      onClick={() => {
                        selectPhoto(p);
                        setTimeout(() => setFlagForSelected('pick'), 20);
                      }}
                    >
                      <Flag size={10} /> Pick
                    </button>
                    <button
                      className={`btn ${it.flag === 'reject' ? 'btn-active' : ''}`}
                      style={{ padding: '2px 7px', fontSize: 10 }}
                      onClick={() => {
                        selectPhoto(p);
                        setTimeout(() => setFlagForSelected('reject'), 20);
                      }}
                    >
                      <XCircle size={10} /> Reject
                    </button>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: '2px 6px', fontSize: 10, marginLeft: 'auto' }}
                      onClick={() => {
                        selectPhoto(p);
                        setTimeout(() => setRatingForSelected(5), 20);
                      }}
                    >
                      5★
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Batch Rename Modal */}
      {renameOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 120,
            background: 'rgba(0,0,0,0.68)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onClick={() => setRenameOpen(false)}
        >
          <div
            style={{
              width: 390,
              background: '#1c1c1c',
              border: '1px solid var(--border)',
              borderRadius: 8,
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontWeight: 700, fontSize: 13 }}>Batch Rename ({selectedPaths.length} selected)</div>
            <div style={{ fontSize: 11, color: 'var(--text-2)' }}>
              Tokens: <code>{'{orig}'}</code>, <code>{'{seq}'}</code>, <code>{'{date}'}</code>. Sidecars & virtual copies follow automatically.
            </div>
            <input
              className="dark-input"
              value={renameTmpl}
              onChange={(e) => setRenameTmpl(e.target.value)}
              placeholder="{orig}_{seq}"
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
              <span>Start Seq:</span>
              <input
                type="number"
                min={1}
                className="dark-input"
                style={{ width: 80 }}
                value={renameStart}
                onChange={(e) => setRenameStart(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 4 }}>
              <button className="btn" onClick={() => setRenameOpen(false)}>Cancel</button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    const res = await batchRenamePhotos(selectedPaths, renameTmpl, renameStart);
                    setRenameOpen(false);
                    setStatusMessage(`Renamed ${res.length} photo(s) and updated sidecars.`);
                    await refreshFolder();
                  } catch (err) {
                    setStatusMessage(`Batch rename failed: ${String(err)}`);
                  }
                }}
              >
                Rename Files
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Batched Multi-Core Thumbnail Progress Bar */}
      {thumbProgress.active && thumbProgress.total > 0 && (
        <div className="thumb-progress-bar">
          <div className="thumb-spinner" />
          <Cpu size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span>
            Building folder previews in batches:{' '}
            <strong style={{ color: 'var(--text-1)' }}>
              {thumbProgress.completed} / {thumbProgress.total}
            </strong>
            {thumbProgress.threads > 0 ? ` (${thumbProgress.threads} threads)` : ''}
          </span>
          <div className="thumb-progress-track">
            <div className="thumb-progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--accent)' }}>
            {pct}%
          </span>
        </div>
      )}

      {scanning ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            color: 'var(--text-2)',
          }}
        >
          <div className="thumb-spinner" />
          <span>Reading folder contents…</span>
        </div>
      ) : scanError ? (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--danger)' }}>
          {scanError}
        </div>
      ) : filtered.length === 0 ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            color: 'var(--text-3)',
          }}
        >
          <SlidersHorizontal size={28} />
          <div>{currentFolder ? 'No matching photos in this folder.' : 'Select a folder from the left tree.'}</div>
        </div>
      ) : (
        <div
          className="photo-grid"
          style={{
            gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize}px, 1fr))`,
          }}
        >
          {filtered.map((item) => {
            const isSel = selectedPaths.includes(item.path);
            const thumbSrc =
              liveThumbs[item.path] ||
              (item.thumbReady
                ? buildMediaUrl('thumb', {
                    path: item.path,
                    size: 420,
                    v: thumbVersions[item.path] || 0,
                  })
                : null);
            return (
              <div
                key={item.path}
                data-photo-path={item.path}
                className={`photo-card ${isSel ? 'selected' : ''}`}
                style={{ opacity: item.flag === 'reject' ? 0.48 : 1 }}
                onClick={(e) => selectPhoto(item.path, e.ctrlKey || e.metaKey, e.shiftKey)}
                onDoubleClick={() => openInDevelop(item.path)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const alreadySelected = selectedPaths.includes(item.path);
                  const targets = alreadySelected ? selectedPaths : [item.path];
                  if (!alreadySelected) {
                    selectPhoto(item.path, false, false);
                  }
                  openPhotoContextMenu(e.clientX, e.clientY, item.path, targets);
                }}
              >
                {item.colorLabel !== 'none' && (
                  <div
                    style={{
                      height: 3,
                      width: '100%',
                      background: LABEL_HEX[item.colorLabel],
                    }}
                  />
                )}
                <div className="photo-thumb-box">
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={item.name}
                      className="thumb-img-loaded"
                      loading="lazy"
                      decoding="async"
                    />
                  ) : item.thumbFailed ? (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        color: 'var(--text-3)',
                        fontSize: 10,
                      }}
                    >
                      <SlidersHorizontal size={18} />
                      <span>No preview ({item.ext})</span>
                    </div>
                  ) : (
                    <div className="thumb-skeleton">
                      <div className="thumb-spinner" />
                      <span>Previewing {item.ext}…</span>
                    </div>
                  )}

                  <div
                    style={{
                      position: 'absolute',
                      top: 5,
                      left: 5,
                      display: 'flex',
                      gap: 4,
                      flexWrap: 'wrap',
                    }}
                  >
                    {item.isRaw && <span className="badge badge-raw">{item.ext}</span>}
                    {item.isVirtualCopy && (
                      <span className="badge badge-vc" title={`Virtual Copy: ${item.copyName || 'Copy'}`}>
                        VC • {item.copyName || 'Copy'}
                      </span>
                    )}
                    {!item.isVirtualCopy && item.hasSidecar && (
                      <span className="badge badge-edited">EDITED</span>
                    )}
                  </div>
                  {item.isVirtualCopy && (
                    <div
                      className="vc-corner-fold"
                      title={`Virtual Copy (${item.copyName || 'Copy'}) — shares original file on disk`}
                    />
                  )}
                  <button
                    className="photo-card-vc-btn"
                    title="Create Virtual Copy (Ctrl+' or Ctrl+Shift+D)"
                    onClick={(e) => {
                      e.stopPropagation();
                      createVirtualCopyForActive(item.path);
                    }}
                  >
                    <CopyPlus size={11} />
                  </button>
                  {item.flag !== 'none' && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 5,
                        right: 6,
                        color: item.flag === 'pick' ? '#ffffff' : 'var(--danger)',
                        filter: 'drop-shadow(0 1px 2px rgba(0,0,0,0.8))',
                      }}
                    >
                      {item.flag === 'pick' ? <Flag size={13} fill="#fff" /> : <XCircle size={13} />}
                    </div>
                  )}
                </div>

                <div className="photo-meta-bar">
                  <div
                    style={{
                      fontSize: 11,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      color: 'var(--text-1)',
                    }}
                    title={item.isVirtualCopy ? `${item.name} (${item.copyName || 'Copy'})` : item.name}
                  >
                    {item.isVirtualCopy ? (
                      <>
                        <span>{item.name}</span>
                        <span style={{ color: 'var(--accent)', marginLeft: 4, fontSize: 10 }}>
                          [{item.copyName || 'Copy'}]
                        </span>
                      </>
                    ) : (
                      item.name
                    )}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 10,
                      color: 'var(--text-3)',
                    }}
                  >
                    <span style={{ display: 'flex', gap: 1 }}>
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star
                          key={s}
                          size={10}
                          style={{
                            color: s <= item.rating ? 'var(--accent)' : '#3d3d3d',
                            fill: s <= item.rating ? 'var(--accent)' : 'none',
                          }}
                        />
                      ))}
                    </span>
                    <span>
                      {item.exif.focalLength || item.exif.aperture
                        ? `${item.exif.focalLength} ${item.exif.aperture}`.trim()
                        : `${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB`}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
};
