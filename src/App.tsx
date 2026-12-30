import React, { useEffect } from 'react';
import { TopBar } from './components/TopBar';
import { FolderTree } from './components/browse/FolderTree';
import { PhotoGrid } from './components/browse/PhotoGrid';
import { BrowseInspector } from './components/browse/BrowseInspector';
import { DevelopPresetsSidebar } from './components/develop/DevelopPresetsSidebar';
import { DevelopViewport } from './components/develop/DevelopViewport';
import { DevelopRightPanel } from './components/develop/DevelopRightPanel';
import { ExportModal } from './components/export/ExportModal';
import { ImportView } from './components/import/ImportView';
import { AiModelsModal } from './components/ai/AiModelsModal';
import { UpdateModal } from './components/ui/UpdateModal';
import { OnboardingTour } from './components/ui/OnboardingTour';
import { PhotoContextMenu } from './components/ui/PhotoContextMenu';
import { useAppStore } from './store/appStore';

function getBrowseGridColumns(): number {
  const grid = document.querySelector('.photo-grid');
  if (!grid) return 1;
  const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
  return Math.max(1, cols);
}

export const App: React.FC = () => {
  const {
    module,
    statusMessage,
    activePath,
    mediaItems,
    selectedPaths,
    fastExport,
    cancelFastExport,
    activeImport,
    cancelActiveImport,
    detectedDevice,
    dismissDetectedDevice,
    setImportModalOpen,
    setModule,
    initApp,
  } = useAppStore();
  const activeItem = mediaItems.find((m) => m.path === activePath) ?? null;

  useEffect(() => {
    initApp();
  }, [initApp]);

  // Global Lightroom-style keyboard navigation & shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        if (e.key === 'Escape') target.blur();
        return;
      }

      const s = useAppStore.getState();

      // Escape: close modals -> exit active tool -> zoom out to Fit -> go back to Browse grid
      if (e.key === 'Escape') {
        e.preventDefault();
        if (s.tourOpen) {
          s.setTourOpen(false);
        } else if (s.exportModalOpen) {
          s.setExportModalOpen(false);
        } else if (s.aiModelsModalOpen) {
          s.setAiModelsModalOpen(false);
        } else if (s.updateModalOpen) {
          s.setUpdateModalOpen(false);
        } else if (s.module === 'import') {
          s.setModule('browse');
        } else if (s.module === 'develop') {
          if (s.activeTool !== 'hand') {
            s.setActiveTool('hand');
          } else if (s.zoom > 0) {
            s.setZoom(0);
          } else {
            s.setModule('browse');
          }
        }
        return;
      }

      // Skip other shortcuts while modal dialogs are open
      if (s.tourOpen || s.exportModalOpen || s.aiModelsModalOpen || s.updateModalOpen) return;

      // F5: Refresh current folder cleanly (never reload the whole WebView!)
      if (e.key === 'F5') {
        e.preventDefault();
        s.refreshFolder();
        return;
      }

      // Ctrl / Cmd shortcuts
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'r') {
          e.preventDefault();
          s.refreshFolder();
          return;
        }
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          s.undo();
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          s.redo();
        } else if (k === 'i' && e.shiftKey) {
          e.preventDefault();
          s.setImportModalOpen(true);
        } else if (k === 'e' && e.altKey && e.shiftKey) {
          e.preventDefault();
          s.exportWithPrevious();
        } else if (k === 'e') {
          e.preventDefault();
          if (s.selectedPaths.length > 0) s.setExportModalOpen(true);
        } else if (k === 'c' && e.shiftKey) {
          e.preventDefault();
          s.copySettings();
        } else if (k === 'v' && e.shiftKey) {
          e.preventDefault();
          s.pasteSettingsToSelected();
        } else if ((k === "'" || (k === 'd' && e.shiftKey)) && s.activePath) {
          e.preventDefault();
          s.createVirtualCopyForActive();
        } else if (k === 'a' && s.module === 'browse' && s.mediaItems.length > 0) {
          e.preventDefault();
          useAppStore.setState({ selectedPaths: s.mediaItems.map((m) => m.path) });
        }
        return;
      }

      // Tab / F7 / F8: Lightroom-style panel hide/show in Develop mode
      if (s.module === 'develop' && e.key === 'Tab') {
        e.preventDefault();
        s.toggleBothDevelopSidebars();
        return;
      }
      if (s.module === 'develop' && e.key === 'F7') {
        e.preventDefault();
        s.setPresetsSidebarOpen(!s.presetsSidebarOpen);
        return;
      }
      if (s.module === 'develop' && e.key === 'F8') {
        e.preventDefault();
        s.setDevelopSidebarOpen(!s.developSidebarOpen);
        return;
      }

      const key = e.key.toLowerCase();

      // Prevent focused toolbar buttons from re-firing onClick when pressing Enter/Space
      if (
        (key === 'enter' || e.code === 'Space') &&
        document.activeElement instanceof HTMLButtonElement
      ) {
        document.activeElement.blur();
      }

      // Navigation arrows & Home/End
      if (key === 'arrowright') {
        e.preventDefault();
        s.stepPhoto(1);
      } else if (key === 'arrowleft') {
        e.preventDefault();
        s.stepPhoto(-1);
      } else if (key === 'arrowdown') {
        e.preventDefault();
        s.stepPhoto(s.module === 'browse' ? getBrowseGridColumns() : 1);
      } else if (key === 'arrowup') {
        e.preventDefault();
        s.stepPhoto(s.module === 'browse' ? -getBrowseGridColumns() : -1);
      } else if (key === 'home') {
        e.preventDefault();
        s.jumpPhotoEdge('first');
      } else if (key === 'end') {
        e.preventDefault();
        s.jumpPhotoEdge('last');
      } else if (key === 'enter') {
        if (s.module === 'browse' && s.activePath) {
          e.preventDefault();
          s.openInDevelop(s.activePath);
        } else if (s.module === 'develop' && s.activeTool === 'crop') {
          e.preventDefault();
          s.setActiveTool('hand');
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        if (s.module === 'browse' && s.activePath) {
          s.openInDevelop(s.activePath);
        } else if (s.module === 'develop') {
          s.setZoom(s.zoom > 0 ? 0 : 1.5);
        }
      } else if (key === 'g') {
        s.setModule('browse');
      } else if ((key === 'd' || key === 'e') && s.activePath) {
        s.setModule('develop');
      } else if (key === 'z' && s.module === 'develop') {
        s.setZoom(s.zoom > 0 ? 0 : 1.5);
      } else if ((key === '+' || key === '=') && s.module === 'develop') {
        s.setZoom(s.zoom === 0 ? 1.5 : Math.min(4, +(s.zoom + 0.5).toFixed(1)));
      } else if (key === '-' && s.module === 'develop') {
        const next = s.zoom - 0.5;
        s.setZoom(next < 1.1 ? 0 : +next.toFixed(1));
      } else if (key === '0') {
        if (s.module === 'develop') {
          s.setZoom(0);
        } else {
          s.setRatingForSelected(0);
        }
      } else if (key === '\\') {
        s.setBeforeAfterMode(s.beforeAfterMode === 'toggle' ? 'off' : 'toggle');
      } else if (key === 's' && s.module === 'develop') {
        s.setBeforeAfterMode(s.beforeAfterMode === 'split' ? 'off' : 'split');
      } else if (key === 'j') {
        s.setShowClipping(!s.showClipping);
      } else if (key === 'o') {
        s.setShowMaskOverlay(!s.showMaskOverlay);
      } else if (key === 'f' && s.module === 'develop') {
        s.setFocusPeaking(!s.focusPeaking);
      } else if (key === 'r' && s.module === 'develop') {
        s.setActiveTool(s.activeTool === 'crop' ? 'hand' : 'crop');
      } else if (key === 'h' && s.module === 'develop') {
        s.setActiveTool(s.activeTool === 'horizon' ? 'hand' : 'horizon');
      } else if (key === 'q' && s.module === 'develop') {
        s.setActiveTool(s.activeTool === 'heal' ? 'hand' : 'heal');
      } else if (key === 'w' && s.module === 'develop') {
        s.setActiveTool(s.activeTool === 'wb_picker' ? 'hand' : 'wb_picker');
      } else if (key === 'b' && s.module === 'develop') {
        if (s.activeTool === 'mask_brush') {
          s.setActiveTool('hand');
        } else {
          if (!s.activeMaskId) {
            s.addMaskLayer('Brush Mask', {
              id: `c_${Date.now()}`,
              op: 'add',
              shape: { kind: 'brush', strokes: [] },
            });
          }
          s.setShowMaskOverlay(true);
          s.setActiveTool('mask_brush');
        }
      } else if ((e.key === '[' || e.key === '{') && (s.activeTool === 'mask_brush' || s.activeTool === 'mask_erase')) {
        if (e.shiftKey || e.key === '{') {
          s.setBrushParams({ feather: Math.max(0, +(s.brushFeather - 0.08).toFixed(2)) });
        } else {
          s.setBrushParams({ radius: Math.max(0.008, +(s.brushRadius - 0.012).toFixed(3)) });
        }
      } else if ((e.key === ']' || e.key === '}') && (s.activeTool === 'mask_brush' || s.activeTool === 'mask_erase')) {
        if (e.shiftKey || e.key === '}') {
          s.setBrushParams({ feather: Math.min(1, +(s.brushFeather + 0.08).toFixed(2)) });
        } else {
          s.setBrushParams({ radius: Math.min(0.28, +(s.brushRadius + 0.012).toFixed(3)) });
        }
      } else if (key >= '1' && key <= '5') {
        s.setRatingForSelected(parseInt(key, 10));
      } else if (key === '6') {
        s.setColorLabelForSelected('red');
      } else if (key === '7') {
        s.setColorLabelForSelected('yellow');
      } else if (key === '8') {
        s.setColorLabelForSelected('green');
      } else if (key === '9') {
        s.setColorLabelForSelected('blue');
      } else if (key === 'p') {
        s.setFlagForSelected('pick');
      } else if (key === 'x') {
        s.setFlagForSelected('reject');
      } else if (key === 'u') {
        s.setFlagForSelected('none');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="app-shell">
      <TopBar />

      <div className="workspace-body">
        {module === 'import' ? (
          <ImportView />
        ) : module === 'browse' ? (
          <>
            <FolderTree />
            <PhotoGrid />
            <BrowseInspector />
          </>
        ) : (
          <>
            <DevelopPresetsSidebar />
            <DevelopViewport />
            <DevelopRightPanel />
          </>
        )}
      </div>

      <footer className="statusbar">
        <span>{statusMessage}</span>
        <span>
          {activeItem
            ? `${activeItem.name}${activeItem.isVirtualCopy ? ` [VC: ${activeItem.copyName || 'Copy'}]` : ''}`
            : 'No photo selected'}
          {selectedPaths.length > 1 ? ` (+${selectedPaths.length - 1} more)` : ''}
          {'  •  '}Esc Back/Fit | Tab Panels | Ctrl+Shift+D Virtual Copy | R Crop | S Split | \ Before | Ctrl+E Export
        </span>
      </footer>

      <ExportModal />
      <AiModelsModal />
      <UpdateModal />
      <OnboardingTour />
      <PhotoContextMenu />

      {/* Background Import Progress Toast (when user switches to Browse or Develop) */}
      {activeImport && activeImport.running && module !== 'import' && (
        <div className="fast-export-toast" style={{ bottom: fastExport?.running ? 92 : 36 }}>
          <div className="thumb-spinner" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 195 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 600 }}>
              <span style={{ color: 'var(--accent)' }}>Importing: {activeImport.fileName}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                {activeImport.current}/{activeImport.total}
              </span>
            </div>
            <div className="ai-progress-track">
              <div
                className="ai-progress-fill"
                style={{
                  width: `${Math.max(4, Math.round((activeImport.current / Math.max(1, activeImport.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
          <button
            className="btn"
            style={{ padding: '2px 7px', fontSize: 10 }}
            onClick={() => setModule('import')}
          >
            View
          </button>
          <button
            className="btn"
            style={{ padding: '2px 7px', fontSize: 10 }}
            onClick={cancelActiveImport}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Auto-Detected Camera Card / Device Prompt Toast */}
      {detectedDevice && (
        <div className="import-device-toast">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 210 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--accent)' }}>
              New device detected: {detectedDevice.label}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-2)' }}>
              {detectedDevice.photoCount} photo{detectedDevice.photoCount === 1 ? '' : 's'} found — import now?
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn btn-primary"
              style={{ padding: '4px 10px', fontSize: 11 }}
              onClick={() => setImportModalOpen(true, detectedDevice.path)}
            >
              Import
            </button>
            <button
              className="btn"
              style={{ padding: '4px 8px', fontSize: 11 }}
              onClick={dismissDetectedDevice}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Live Non-Blocking Fast Export Toast */}
      {fastExport && fastExport.running && (
        <div className="fast-export-toast">
          <div className="thumb-spinner" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 190 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 600 }}>
              <span style={{ color: 'var(--accent)' }}>Fast Export: {fastExport.label}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}>
                {fastExport.current}/{fastExport.total}
              </span>
            </div>
            <div className="ai-progress-track">
              <div
                className="ai-progress-fill"
                style={{
                  width: `${Math.max(5, Math.round((fastExport.current / Math.max(1, fastExport.total)) * 100))}%`,
                }}
              />
            </div>
          </div>
          <button
            className="btn"
            style={{ padding: '2px 7px', fontSize: 10 }}
            onClick={cancelFastExport}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
};
export default App;
