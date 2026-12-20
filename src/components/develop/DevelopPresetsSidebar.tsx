import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Palette,
  PanelLeftClose,
} from 'lucide-react';
import { useAppStore } from '../../store/appStore';
import { PresetsPanel } from './PresetsPanel';

export const DevelopPresetsSidebar: React.FC = () => {
  const {
    presetsSidebarOpen,
    setPresetsSidebarOpen,
    presetHoverPreviewEnabled,
    setPresetHoverPreviewEnabled,
    hoverPresetPreview,
    presetBlend,
    setPresetBlendAmount,
    clearPresetBlend,
  } = useAppStore();

  if (!presetsSidebarOpen) {
    return (
      <button
        className="panel-edge-nudge left"
        onClick={() => setPresetsSidebarOpen(true)}
        title="Show Presets panel (F7 or Tab)"
        aria-label="Show Presets panel"
      >
        <ChevronRight size={14} />
        <span className="nudge-pill-label">PRESETS</span>
      </button>
    );
  }

  return (
    <aside className="side-panel presets-left-panel" data-tour="presets-left" style={{ position: 'relative' }}>
      <div className="panel-header" style={{ padding: '7px 10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Palette size={13} style={{ color: 'var(--accent)' }} />
          <span>Presets</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          <button
            className={`btn btn-ghost ${presetHoverPreviewEnabled ? 'btn-active' : ''}`}
            style={{ padding: '2px 6px', fontSize: 10 }}
            onClick={() => setPresetHoverPreviewEnabled(!presetHoverPreviewEnabled)}
            title={
              presetHoverPreviewEnabled
                ? 'Live Hover Preview is ON (click to pause)'
                : 'Live Hover Preview is OFF (click to enable)'
            }
          >
            {presetHoverPreviewEnabled ? <Eye size={11} /> : <EyeOff size={11} />}
            <span>Hover</span>
          </button>
          <button
            className="btn btn-ghost btn-icon"
            style={{ padding: 3 }}
            onClick={() => setPresetsSidebarOpen(false)}
            title="Hide Presets panel (F7 or Tab)"
          >
            <PanelLeftClose size={13} />
          </button>
        </div>
      </div>

      {/* Navigator-style Live Mini Preview (zero-cost WebGL2 mirror) */}
      <div className="preset-mini-preview-box">
        <canvas
          id="kehys-preset-mini-canvas"
          className="preset-mini-canvas"
          width={244}
          height={136}
        />
        <div
          className={`preset-mini-caption ${hoverPresetPreview ? 'is-preview' : ''}`}
          title={hoverPresetPreview ? `Previewing: ${hoverPresetPreview.name}` : 'Current Edit'}
        >
          {hoverPresetPreview
            ? `Preview: ${hoverPresetPreview.name}`
            : presetHoverPreviewEnabled
              ? 'Hover any preset to preview'
              : 'Hover preview paused'}
        </div>
      </div>

      {/* Preset Amount Slider (0–200%) shown right after applying a preset */}
      {presetBlend && (
        <div
          style={{
            padding: '8px 10px',
            borderBottom: '1px solid var(--border)',
            background: 'rgba(229,169,60,0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: 'var(--accent)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={presetBlend.label}
            >
              Amount: {presetBlend.label}
            </span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, color: 'var(--text-1)', fontWeight: 700 }}>
              {presetBlend.amount}%
            </span>
          </div>
          <input
            type="range"
            className="lr-slider"
            min={0}
            max={200}
            step={1}
            value={presetBlend.amount}
            onChange={(e) => setPresetBlendAmount(Number(e.target.value))}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button
              className="btn btn-ghost"
              style={{ padding: '1px 5px', fontSize: 10 }}
              onClick={() => setPresetBlendAmount(100)}
            >
              100%
            </button>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="btn btn-ghost"
                style={{ padding: '1px 5px', fontSize: 10 }}
                onClick={() => {
                  setPresetBlendAmount(0);
                  clearPresetBlend();
                }}
              >
                Revert
              </button>
              <button
                className="btn btn-primary"
                style={{ padding: '1px 7px', fontSize: 10 }}
                onClick={clearPresetBlend}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="panel-scroll">
        <PresetsPanel />
      </div>

      {/* Subtle inner edge nudge to collapse Presets from the middle edge */}
      <button
        className="panel-edge-nudge left-open"
        onClick={() => setPresetsSidebarOpen(false)}
        title="Hide Presets panel (F7 or Tab)"
        aria-label="Hide Presets panel"
      >
        <ChevronLeft size={13} />
      </button>
    </aside>
  );
};
