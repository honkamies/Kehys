import React from 'react';
import { Download, Flag, Sliders, Star, XCircle } from 'lucide-react';
import { BUILTIN_PRESETS } from '../../presets/builtinPresets';
import { useAppStore } from '../../store/appStore';
import type { ColorLabel } from '../../types/edit';
import { Accordion } from '../ui/Accordion';

const COLORS: { id: ColorLabel; hex: string }[] = [
  { id: 'red', hex: '#e05252' },
  { id: 'yellow', hex: '#eab308' },
  { id: 'green', hex: '#4ade80' },
  { id: 'blue', hex: '#3b82f6' },
  { id: 'purple', hex: '#a855f7' },
];

export const BrowseInspector: React.FC = () => {
  const {
    mediaItems,
    activePath,
    selectedPaths,
    recipe,
    openInDevelop,
    setRatingForSelected,
    setFlagForSelected,
    setColorLabelForSelected,
    userPresets,
    applyPresetToSelected,
    setExportModalOpen,
  } = useAppStore();

  const item = mediaItems.find((m) => m.path === activePath) ?? null;

  return (
    <aside className="side-panel right">
      <div className="panel-header">
        <span>Inspector</span>
        {selectedPaths.length > 1 && (
          <span style={{ color: 'var(--accent)' }}>{selectedPaths.length} selected</span>
        )}
      </div>

      <div className="panel-scroll">
        {!item ? (
          <div style={{ padding: 16, color: 'var(--text-3)' }}>Select a photo to inspect metadata & quick edits.</div>
        ) : (
          <>
            <div style={{ padding: 12, borderBottom: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 12.5, wordBreak: 'break-all' }}>{item.name}</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="btn btn-primary"
                  style={{ flex: 1, justifyContent: 'center' }}
                  onClick={() => openInDevelop(item.path)}
                >
                  <Sliders size={13} />
                  Develop Photo
                </button>
                <button
                  className="btn"
                  onClick={() => setExportModalOpen(true)}
                  title="Export Selected"
                >
                  <Download size={13} />
                </button>
              </div>
            </div>

            <Accordion title="Culling & Sidecar Tags" defaultOpen>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-2)' }}>Rating (1–5)</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Star
                      key={n}
                      size={15}
                      style={{
                        cursor: 'pointer',
                        color: n <= recipe.rating ? 'var(--accent)' : '#444',
                        fill: n <= recipe.rating ? 'var(--accent)' : 'none',
                      }}
                      onClick={() => setRatingForSelected(n)}
                    />
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-2)' }}>Flag (P / X / U)</span>
                <div style={{ display: 'flex', gap: 5 }}>
                  <button
                    className={`btn ${recipe.flag === 'pick' ? 'btn-active' : ''}`}
                    style={{ padding: '3px 7px' }}
                    onClick={() => setFlagForSelected(recipe.flag === 'pick' ? 'none' : 'pick')}
                  >
                    <Flag size={11} /> Pick
                  </button>
                  <button
                    className={`btn ${recipe.flag === 'reject' ? 'btn-active' : ''}`}
                    style={{ padding: '3px 7px' }}
                    onClick={() => setFlagForSelected(recipe.flag === 'reject' ? 'none' : 'reject')}
                  >
                    <XCircle size={11} /> Reject
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ color: 'var(--text-2)' }}>Color Label (6–9)</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {COLORS.map((c) => (
                    <span
                      key={c.id}
                      className="color-pill"
                      style={{
                        width: 14,
                        height: 14,
                        background: c.hex,
                        outline: recipe.colorLabel === c.id ? '2px solid #fff' : 'none',
                        outlineOffset: 1,
                      }}
                      onClick={() => setColorLabelForSelected(c.id)}
                    />
                  ))}
                </div>
              </div>
            </Accordion>

            <Accordion title="Camera & File Metadata" defaultOpen>
              <MetaRow label="Format" value={`${item.ext}${item.isRaw ? ' (Camera RAW)' : ''}`} />
              <MetaRow label="Dimensions" value={item.width ? `${item.width} × ${item.height}` : '—'} />
              <MetaRow label="File Size" value={`${(item.sizeBytes / (1024 * 1024)).toFixed(2)} MB`} />
              <MetaRow label="Camera" value={item.exif.camera || '—'} />
              <MetaRow label="Lens" value={item.exif.lens || '—'} />
              <MetaRow label="Exposure" value={[item.exif.shutterSpeed, item.exif.aperture, item.exif.iso].filter(Boolean).join('  •  ') || '—'} />
              <MetaRow label="Focal Length" value={item.exif.focalLength || '—'} />
              <MetaRow label="Captured" value={item.exif.dateTaken || '—'} />
              <MetaRow label="Sidecar" value={item.hasSidecar ? '.kehys.json active' : 'Unedited original'} />
            </Accordion>

            <Accordion title={`Quick Presets${selectedPaths.length > 1 ? ` (Batch ×${selectedPaths.length})` : ''}`} defaultOpen={userPresets.length > 0}>
              {userPresets.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
                  <div style={{ fontSize: 10, color: 'var(--accent)', fontWeight: 700, textTransform: 'uppercase' }}>
                    Saved Presets
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                    {userPresets.map((p) => (
                      <button
                        key={p.id}
                        className="btn"
                        style={{ justifyContent: 'flex-start', fontSize: 10.5, overflow: 'hidden' }}
                        onClick={() => applyPresetToSelected(p.patch, p.name, false)}
                        title={`Apply "${p.name}" to ${selectedPaths.length} selected photo(s)`}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.name}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5 }}>
                {BUILTIN_PRESETS.slice(0, 8).map((p) => (
                  <button
                    key={p.id}
                    className="btn"
                    style={{ justifyContent: 'flex-start', fontSize: 10.5 }}
                    onClick={() => applyPresetToSelected(p.patch, p.name, true)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </Accordion>
          </>
        )}
      </div>
    </aside>
  );
};

const MetaRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
    <span style={{ color: 'var(--text-3)', flexShrink: 0 }}>{label}</span>
    <span style={{ color: 'var(--text-1)', textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis' }}>
      {value}
    </span>
  </div>
);
