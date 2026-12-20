import React, { useEffect, useMemo } from 'react';
import { CopyPlus, Cpu, Flag, Search, SlidersHorizontal, Star, XCircle } from 'lucide-react';
import { buildMediaUrl } from '../../api/tauri';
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
  } = useAppStore();

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = mediaItems.filter((item) => {
      if (q && !item.name.toLowerCase().includes(q) && !item.exif.camera.toLowerCase().includes(q)) {
        return false;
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
    <main className="browse-center" data-tour="photo-grid">
      <div className="filter-bar">
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search size={12} style={{ position: 'absolute', left: 7, color: 'var(--text-3)' }} />
          <input
            className="dark-input"
            style={{ paddingLeft: 24, width: 170 }}
            placeholder="Filter filename / camera…"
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

        <span style={{ color: 'var(--text-3)', fontSize: 11 }}>
          {filtered.length} / {mediaItems.length}
        </span>

        <input
          type="range"
          className="lr-slider"
          style={{ width: 92 }}
          min={130}
          max={340}
          value={thumbSize}
          onChange={(e) => setThumbSize(parseInt(e.target.value, 10))}
          title="Thumbnail Size"
        />
      </div>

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
