import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  CopyPlus,
  Download,
  FastForward,
  FolderOpen,
  ScanEye,
  Sliders,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  BUILTIN_EXPORT_PRESETS,
  DEFAULT_EXPORT_CONFIG,
  summarizeExportConfig,
} from '../../presets/exportPresets';
import { revealInExplorer } from '../../api/tauri';
import { useAppStore } from '../../store/appStore';

export const PhotoContextMenu: React.FC = () => {
  const {
    photoContextMenu,
    closePhotoContextMenu,
    module,
    mediaItems,
    exportPresets,
    lastExport,
    copiedRecipe,
    openInDevelop,
    createVirtualCopyForActive,
    deleteVirtualCopyItem,
    copySettings,
    pasteSettingsToSelected,
    setExportModalOpen,
    runFastExport,
    exportWithPrevious,
    focusPeaking,
    setFocusPeaking,
    setStatusMessage,
  } = useAppStore();

  const [presetSubOpen, setPresetSubOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPresetSubOpen(false);
  }, [photoContextMenu]);

  useEffect(() => {
    if (!photoContextMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closePhotoContextMenu();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePhotoContextMenu();
    };
    const onBlur = () => closePhotoContextMenu();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [photoContextMenu, closePhotoContextMenu]);

  if (!photoContextMenu) return null;

  const { x, y, paths, primaryPath } = photoContextMenu;
  const primaryItem = mediaItems.find((m) => m.path === primaryPath) ?? null;
  const count = paths.length;

  const menuW = 248;
  const menuH = 348;
  const isMac =
    typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '');
  const revealLabel = isMac ? 'Reveal in Finder' : 'Reveal in Explorer';
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(8, Math.min(x, vw - menuW - 8));
  const top = Math.max(8, Math.min(y, vh - menuH - 8));
  const subOpenLeft = left + menuW + 258 > vw;

  const titleLabel =
    count > 1
      ? `${count} Selected Photos`
      : primaryItem
        ? `${primaryItem.name}${primaryItem.isVirtualCopy ? ` [${primaryItem.copyName || 'VC'}]` : ''}`
        : primaryPath.split(/[\\/]/).pop() || 'Photo';

  return (
    <div
      ref={menuRef}
      className="ctx-menu"
      style={{ left, top, width: menuW }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="ctx-menu-header" title={titleLabel}>
        {titleLabel}
      </div>

      {/* Export as Previous */}
      <button
        className="ctx-menu-item"
        disabled={!lastExport}
        onClick={() => {
          closePhotoContextMenu();
          exportWithPrevious(paths);
        }}
        title={
          lastExport
            ? `Re-run "${lastExport.label}" (${summarizeExportConfig(lastExport.config)})`
            : 'Run any export first to enable Export as Previous'
        }
      >
        <FastForward size={13} style={{ color: lastExport ? 'var(--accent)' : 'var(--text-3)', flexShrink: 0 }} />
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
          <span>Export as Previous{count > 1 ? ` (${count})` : ''}</span>
          {lastExport && (
            <span className="ctx-menu-sub">
              {lastExport.label} • {summarizeExportConfig(lastExport.config)}
            </span>
          )}
        </div>
        <span className="ctx-menu-kbd">Ctrl+Alt+Shift+E</span>
      </button>

      {/* Fast Export with Preset Submenu */}
      <div
        className="ctx-submenu-wrap"
        onMouseEnter={() => setPresetSubOpen(true)}
        onMouseLeave={() => setPresetSubOpen(false)}
      >
        <button
          className={`ctx-menu-item ${presetSubOpen ? 'active' : ''}`}
          onClick={() => setPresetSubOpen((o) => !o)}
        >
          <Zap size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ flex: 1 }}>Fast Export with Preset</span>
          <ChevronRight size={12} style={{ color: 'var(--text-3)' }} />
        </button>

        {presetSubOpen && (
          <div
            className="ctx-submenu"
            style={subOpenLeft ? { right: 'calc(100% - 4px)', left: 'auto' } : { left: 'calc(100% - 4px)' }}
          >
            {exportPresets.length > 0 && (
              <>
                <div className="ctx-submenu-section">My Export Presets</div>
                {exportPresets.map((p) => (
                  <button
                    key={p.id}
                    className="ctx-menu-item"
                    onClick={() => {
                      closePhotoContextMenu();
                      runFastExport(paths, { ...DEFAULT_EXPORT_CONFIG, ...p.config }, p.name);
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </span>
                      <span className="ctx-menu-sub">{summarizeExportConfig(p.config)}</span>
                    </div>
                  </button>
                ))}
                <div className="ctx-menu-divider" />
              </>
            )}

            <div className="ctx-submenu-section">
              <Sparkles size={10} style={{ color: 'var(--accent)' }} /> Quick Presets
            </div>
            {BUILTIN_EXPORT_PRESETS.map((b) => (
              <button
                key={b.id}
                className="ctx-menu-item"
                onClick={() => {
                  closePhotoContextMenu();
                  runFastExport(paths, { ...DEFAULT_EXPORT_CONFIG, ...b.config }, b.name);
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                  <span>{b.name}</span>
                  <span className="ctx-menu-sub">{b.summary}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Full Export Dialog */}
      <button
        className="ctx-menu-item"
        onClick={() => {
          closePhotoContextMenu();
          setExportModalOpen(true);
        }}
      >
        <Download size={13} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
        <span style={{ flex: 1 }}>Export Dialog…</span>
        <span className="ctx-menu-kbd">Ctrl+E</span>
      </button>

      <div className="ctx-menu-divider" />

      {module === 'browse' && (
        <button
          className="ctx-menu-item"
          onClick={() => {
            closePhotoContextMenu();
            openInDevelop(primaryPath);
          }}
        >
          <Sliders size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
          <span style={{ flex: 1 }}>Open in Develop</span>
          <span className="ctx-menu-kbd">Enter</span>
        </button>
      )}

      <button
        className="ctx-menu-item"
        onClick={() => {
          closePhotoContextMenu();
          if (module !== 'develop') {
            setFocusPeaking(true);
            openInDevelop(primaryPath);
          } else {
            setFocusPeaking(!focusPeaking);
          }
        }}
        title="Toggle real-time optical Focus Peaking overlay (green edges highlight sharpest focus)"
      >
        <ScanEye size={13} style={{ color: focusPeaking ? '#4dff7f' : 'var(--text-2)', flexShrink: 0 }} />
        <span style={{ flex: 1 }}>
          {focusPeaking && module === 'develop'
            ? 'Hide Focus Peaking'
            : `Show Focus Peaking${count > 1 ? ` (${count} selected)` : ''}`}
        </span>
        <span className="ctx-menu-kbd">F</span>
      </button>

      <button
        className="ctx-menu-item"
        onClick={() => {
          closePhotoContextMenu();
          createVirtualCopyForActive(primaryPath);
        }}
      >
        <CopyPlus size={13} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
        <span style={{ flex: 1 }}>Create Virtual Copy</span>
        <span className="ctx-menu-kbd">Ctrl+Shift+D</span>
      </button>

      <button
        className="ctx-menu-item"
        onClick={() => {
          closePhotoContextMenu();
          copySettings();
        }}
      >
        <ClipboardCopy size={13} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
        <span style={{ flex: 1 }}>Copy Develop Settings</span>
        <span className="ctx-menu-kbd">Ctrl+Shift+C</span>
      </button>

      <button
        className="ctx-menu-item"
        disabled={!copiedRecipe}
        onClick={() => {
          closePhotoContextMenu();
          pasteSettingsToSelected();
        }}
      >
        <ClipboardPaste size={13} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
        <span style={{ flex: 1 }}>Paste Develop Settings</span>
        <span className="ctx-menu-kbd">Ctrl+Shift+V</span>
      </button>

      <div className="ctx-menu-divider" />

      <button
        className="ctx-menu-item"
        onClick={() => {
          closePhotoContextMenu();
          revealInExplorer(primaryPath).catch((err) => {
            setStatusMessage(`Could not open file manager: ${String(err)}`);
          });
        }}
      >
        <FolderOpen size={13} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
        <span style={{ flex: 1 }}>{revealLabel}</span>
      </button>

      {primaryItem?.isVirtualCopy && (
        <>
          <div className="ctx-menu-divider" />
          <button
            className="ctx-menu-item danger"
            onClick={() => {
              closePhotoContextMenu();
              deleteVirtualCopyItem(primaryPath);
            }}
          >
            <Trash2 size={13} style={{ flexShrink: 0 }} />
            <span>Delete Virtual Copy</span>
          </button>
        </>
      )}
    </div>
  );
};
