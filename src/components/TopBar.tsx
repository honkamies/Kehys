import React from 'react';
import {
  ArrowUpCircle,
  ClipboardCopy,
  ClipboardPaste,
  Cpu,
  Download,
  Grid2x2,
  Redo2,
  RotateCcw,
  Sliders,
  Undo2,
} from 'lucide-react';
import { useAppStore } from '../store/appStore';

export const TopBar: React.FC = () => {
  const {
    module,
    setModule,
    activePath,
    selectedPaths,
    history,
    future,
    undo,
    redo,
    resetActiveRecipe,
    copySettings,
    pasteSettingsToSelected,
    copiedRecipe,
    savingSidecar,
    aiModels,
    appVersion,
    appUpdate,
    setAiModelsModalOpen,
    setExportModalOpen,
    setUpdateModalOpen,
  } = useAppStore();

  const installedCount = aiModels.filter((m) => m.installed).length;

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-dot" />
        <span>KEHYS RAW</span>
        {appVersion && (
          <button
            className="btn btn-ghost"
            style={{
              padding: '1px 5px',
              fontSize: 9.5,
              color: 'var(--text-3)',
              fontFamily: 'var(--font-mono)',
            }}
            onClick={() => setUpdateModalOpen(true)}
            title="Check for Kehys RAW updates"
          >
            v{appVersion}
          </button>
        )}
        <span
          style={{
            fontSize: 10,
            fontWeight: 500,
            color: 'var(--text-3)',
            letterSpacing: '0.02em',
            marginLeft: 2,
          }}
        >
          {savingSidecar ? 'Saving sidecar…' : 'Direct FS • Sidecar'}
        </span>
      </div>

      <nav className="module-tabs">
        <button
          className={`module-tab ${module === 'browse' ? 'active' : ''}`}
          onClick={() => setModule('browse')}
          title="Browse Folder Tree & Grid (G)"
        >
          <Grid2x2 size={13} />
          BROWSE
        </button>
        <button
          className={`module-tab ${module === 'develop' ? 'active' : ''}`}
          onClick={() => activePath && setModule('develop')}
          disabled={!activePath}
          title="Develop & Masking Darkroom (D)"
        >
          <Sliders size={13} />
          DEVELOP
        </button>
      </nav>

      <div className="topbar-actions">
        <button
          className="btn btn-icon btn-ghost"
          onClick={undo}
          disabled={history.length === 0}
          title="Undo (Ctrl+Z)"
        >
          <Undo2 size={14} />
        </button>
        <button
          className="btn btn-icon btn-ghost"
          onClick={redo}
          disabled={future.length === 0}
          title="Redo (Ctrl+Y)"
        >
          <Redo2 size={14} />
        </button>
        <button
          className="btn btn-icon btn-ghost"
          onClick={copySettings}
          disabled={!activePath}
          title="Copy Develop Settings (Ctrl+Shift+C)"
        >
          <ClipboardCopy size={14} />
        </button>
        <button
          className="btn btn-icon btn-ghost"
          onClick={pasteSettingsToSelected}
          disabled={!copiedRecipe || selectedPaths.length === 0}
          title="Paste Develop Settings to Selected (Ctrl+Shift+V)"
        >
          <ClipboardPaste size={14} />
        </button>
        <button
          className="btn btn-icon btn-ghost"
          onClick={resetActiveRecipe}
          disabled={!activePath}
          title="Reset All Edits on Active Photo"
        >
          <RotateCcw size={14} />
        </button>

        <div style={{ width: 1, height: 18, background: 'var(--border)', margin: '0 2px' }} />

        {appUpdate?.updateAvailable && (
          <button
            className="btn btn-active"
            onClick={() => setUpdateModalOpen(true)}
            title={`New version v${appUpdate.latestVersion} available on GitHub — click to download & install`}
          >
            <ArrowUpCircle size={13} />
            Update v{appUpdate.latestVersion}
          </button>
        )}

        <button
          className="btn"
          onClick={() => setAiModelsModalOpen(true)}
          title="Manage Free Local AI Denoise & Masking Models (ONNX)"
        >
          <Cpu size={13} />
          AI Models ({installedCount}/{aiModels.length || 5})
        </button>

        <button
          className="btn btn-primary"
          onClick={() => setExportModalOpen(true)}
          disabled={selectedPaths.length === 0}
          title="Export Selected Photos (Ctrl+E)"
        >
          <Download size={13} />
          Export {selectedPaths.length > 1 ? `(${selectedPaths.length})` : ''}
        </button>
      </div>
    </header>
  );
};
