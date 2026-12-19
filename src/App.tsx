import React, { useEffect } from 'react';
import { TopBar } from './components/TopBar';
import { FolderTree } from './components/browse/FolderTree';
import { PhotoGrid } from './components/browse/PhotoGrid';
import { BrowseInspector } from './components/browse/BrowseInspector';
import { DevelopViewport } from './components/develop/DevelopViewport';
import { DevelopRightPanel } from './components/develop/DevelopRightPanel';
import { ExportModal } from './components/export/ExportModal';
import { AiModelsModal } from './components/ai/AiModelsModal';
import { useAppStore } from './store/appStore';

export const App: React.FC = () => {
  const {
    module,
    statusMessage,
    activePath,
    selectedPaths,
    initApp,
  } = useAppStore();

  useEffect(() => {
    initApp();
  }, [initApp]);

  // Global Lightroom-style keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }

      const s = useAppStore.getState();

      // Ctrl shortcuts
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          s.undo();
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          s.redo();
        } else if (k === 'e') {
          e.preventDefault();
          if (s.selectedPaths.length > 0) s.setExportModalOpen(true);
        } else if (k === 'c' && e.shiftKey) {
          e.preventDefault();
          s.copySettings();
        } else if (k === 'v' && e.shiftKey) {
          e.preventDefault();
          s.pasteSettingsToSelected();
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'g') {
        s.setModule('browse');
      } else if (key === 'd' && s.activePath) {
        s.setModule('develop');
      } else if (key === '\\') {
        s.setBeforeAfterMode(s.beforeAfterMode === 'toggle' ? 'off' : 'toggle');
      } else if (key === 'j') {
        s.setShowClipping(!s.showClipping);
      } else if (key === 'o') {
        s.setShowMaskOverlay(!s.showMaskOverlay);
      } else if (key === 'r' && s.module === 'develop') {
        s.setActiveTool(s.activeTool === 'crop' ? 'hand' : 'crop');
      } else if (key === 'escape' || (key === 'enter' && s.activeTool === 'crop')) {
        s.setActiveTool('hand');
      } else if (key === 'arrowright') {
        s.stepPhoto(1);
      } else if (key === 'arrowleft') {
        s.stepPhoto(-1);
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
        {module === 'browse' ? (
          <>
            <FolderTree />
            <PhotoGrid />
            <BrowseInspector />
          </>
        ) : (
          <>
            <DevelopViewport />
            <DevelopRightPanel />
          </>
        )}
      </div>

      <footer className="statusbar">
        <span>{statusMessage}</span>
        <span>
          {activePath ? activePath.split(/[\\/]/).pop() : 'No photo selected'}
          {selectedPaths.length > 1 ? ` (+${selectedPaths.length - 1} more)` : ''}
          {'  •  '}Keys: G Browse | D Develop | \ Before/After | O Mask | J Clipping | 1–5 Stars | Ctrl+E Export
        </span>
      </footer>

      <ExportModal />
      <AiModelsModal />
    </div>
  );
};
export default App;
