import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  ClipboardCopy,
  ClipboardPaste,
  Compass,
  Cpu,
  Download,
  FolderOpen,
  Grid2x2,
  HardDriveDownload,
  HelpCircle,
  Mail,
  Redo2,
  RefreshCw,
  RotateCcw,
  Sliders,
  Undo2,
} from 'lucide-react';
import { openExternalUrl, openLogsFolder } from '../api/tauri';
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
    activeImport,
    appVersion,
    appUpdate,
    setAiModelsModalOpen,
    setExportModalOpen,
    setUpdateModalOpen,
    setTourOpen,
    setStatusMessage,
  } = useAppStore();

  const [helpMenuOpen, setHelpMenuOpen] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!helpMenuOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (helpRef.current && !helpRef.current.contains(e.target as Node)) {
        setHelpMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onClickOutside);
    return () => window.removeEventListener('mousedown', onClickOutside);
  }, [helpMenuOpen]);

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

      <nav className="module-tabs" data-tour="module-tabs">
        <button
          className={`module-tab ${module === 'import' ? 'active' : ''}`}
          onClick={() => setModule('import')}
          title="Import Photos from SD Card, Camera or Folder (Ctrl+Shift+I)"
        >
          <HardDriveDownload size={13} />
          IMPORT
          {activeImport?.running && (
            <span style={{ color: 'var(--accent)', fontSize: 9.5, fontFamily: 'var(--font-mono)' }}>
              {activeImport.current}/{activeImport.total}
            </span>
          )}
        </button>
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
          data-tour="ai-models-btn"
          onClick={() => setAiModelsModalOpen(true)}
          title="Manage Free Local AI Denoise & Masking Models (ONNX)"
        >
          <Cpu size={13} />
          AI Models ({installedCount}/{aiModels.length || 5})
        </button>

        <button
          className="btn btn-primary"
          data-tour="export-btn"
          onClick={() => setExportModalOpen(true)}
          disabled={selectedPaths.length === 0}
          title="Export Selected Photos (Ctrl+E)"
        >
          <Download size={13} />
          Export {selectedPaths.length > 1 ? `(${selectedPaths.length})` : ''}
        </button>

        {/* Help & First-Run Guided Tour Menu */}
        <div ref={helpRef} style={{ position: 'relative' }}>
          <button
            className={`btn btn-icon btn-ghost ${helpMenuOpen ? 'btn-active' : ''}`}
            data-tour="help-menu-btn"
            onClick={() => setHelpMenuOpen(!helpMenuOpen)}
            title="Help, Guided Tour & Updates"
          >
            <HelpCircle size={14} />
          </button>

          {helpMenuOpen && (
            <div className="topbar-dropdown-menu">
              <button
                className="topbar-dropdown-item"
                onClick={() => {
                  setHelpMenuOpen(false);
                  setTourOpen(true);
                }}
              >
                <Compass size={13} style={{ color: 'var(--accent)' }} />
                <span>Start Guided Tour</span>
              </button>
              <button
                className="topbar-dropdown-item"
                onClick={() => {
                  setHelpMenuOpen(false);
                  setUpdateModalOpen(true);
                }}
              >
                <RefreshCw size={13} style={{ color: 'var(--accent)' }} />
                <span>Check for App Updates</span>
              </button>
              <button
                className="topbar-dropdown-item"
                onClick={() => {
                  setHelpMenuOpen(false);
                  openLogsFolder().catch(() => {});
                }}
              >
                <FolderOpen size={13} style={{ color: 'var(--text-2)' }} />
                <span>Open Diagnostic Logs</span>
              </button>
              <div style={{ height: 1, background: 'var(--border)', margin: '4px 6px' }} />
              <button
                className="topbar-dropdown-item"
                onClick={() => {
                  setHelpMenuOpen(false);
                  const email = 'gncd123@gmail.com';
                  navigator.clipboard?.writeText(email).catch(() => {});
                  const subj = encodeURIComponent(
                    `Kehys RAW${appVersion ? ` v${appVersion}` : ''} Feedback / Feature Request`
                  );
                  openExternalUrl(`mailto:${email}?subject=${subj}`).catch(() => {});
                  setStatusMessage(`Contact: ${email} (copied to clipboard)`);
                }}
                title="Send feedback, bug reports, or feature requests to gncd123@gmail.com"
              >
                <Mail size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.25 }}>
                  <span>Contact &amp; Feature Requests</span>
                  <span style={{ fontSize: 10, color: 'var(--text-3)' }}>gncd123@gmail.com</span>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
