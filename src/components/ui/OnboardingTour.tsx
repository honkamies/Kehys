import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  Sparkles,
  X,
} from 'lucide-react';
import { useAppStore } from '../../store/appStore';

interface TourStep {
  id: string;
  target?: string; // matches [data-tour="<target>"]
  title: string;
  body: string;
  tip?: string;
  preferredSide?: 'right' | 'left' | 'bottom' | 'top' | 'center';
}

const TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to Kehys RAW',
    body: 'A blazing-fast, catalog-free RAW browser, WebGL2 editor, and batch exporter. Your photos stay right in your real folders—every edit, mask, and Virtual Copy is stored in lightweight .kehys.json sidecars.',
    tip: 'This quick tour runs once on first launch. You can replay it anytime from the ? Help menu in the top-right corner.',
    preferredSide: 'center',
  },
  {
    id: 'folders',
    target: 'folder-tree',
    title: '1. Direct OS Folders & ★ Favorites',
    body: 'Browse your real computer drives and folders with zero importing or catalog files. Pin your go-to folders with ★ Favorites—leaf folders only show a › arrow when subfolders exist.',
    tip: 'Switching folders cancels background thumbnail work immediately so navigation stays instant.',
    preferredSide: 'right',
  },
  {
    id: 'grid',
    target: 'photo-grid',
    title: '2. All-Core Grid, Virtual Copies & Live Thumbnails',
    body: 'Previews build in parallel across all CPU threads and update live as you edit. Rate with 1–5, flag with P / X, and press Ctrl+Shift+D (or Ctrl+\') to create zero-space Virtual Copies.',
    tip: 'Double-click any photo or press Enter to open it in the Develop darkroom.',
    preferredSide: 'left',
  },
  {
    id: 'modules',
    target: 'module-tabs',
    title: '3. Browse & Develop Darkroom',
    body: 'Switch seamlessly between Browse (G) and the 60 FPS WebGL2 Develop darkroom (D). Inside Develop, you get a Left Presets Sidebar (with folders & live hover preview) and ★ Per-Slider Favorites on the right.',
    tip: 'Press Tab in Develop to hide/show both side panels via sleek edge nudges, or Esc to zoom out & return to Browse.',
    preferredSide: 'bottom',
  },
  {
    id: 'ai',
    target: 'ai-models-btn',
    title: '4. Free Local AI Denoise & AI Masking',
    body: 'Download open-source ONNX models (SCUNet Denoise, BiRefNet Subject, SegFormer Sky, MobileSAM Click-to-Mask) directly from Hugging Face—100% local on your GPU or CPU Safe Mode, no accounts required.',
    tip: 'Need diagnostics? Open Diagnostic Logs right inside the AI Models window.',
    preferredSide: 'bottom',
  },
  {
    id: 'export',
    target: 'export-btn',
    title: '5. Full-Resolution Export & Export Presets',
    body: 'Export JPEG, PNG, WebP, or 16-bit TIFF through the multi-core Rust pipeline (Ctrl+E). Save your own reusable Export Presets (Web 2048px, Print TIFF, Client Watermark) right inside the Export dialog.',
    tip: 'Master photos and Virtual Copies automatically export with distinct filenames.',
    preferredSide: 'bottom',
  },
  {
    id: 'help',
    target: 'help-menu-btn',
    title: '6. Replay Tour & Updates Anytime',
    body: 'Missed something? Click the ? button anytime to replay this Guided Tour, check for new Kehys RAW releases on GitHub, or open diagnostic logs.',
    tip: 'Pro shortcuts in Develop: R Crop • H Horizon • S Split Compare • \\ Before/After • Tab Hide Panels.',
    preferredSide: 'bottom',
  },
];

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export const OnboardingTour: React.FC = () => {
  const { tourOpen, setTourOpen, module, setModule } = useAppStore();
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<RectBox | null>(null);
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight });

  // Reset to step 0 each time the tour is opened
  useEffect(() => {
    if (tourOpen) {
      setStepIdx(0);
    }
  }, [tourOpen]);

  const step = TOUR_STEPS[stepIdx] ?? TOUR_STEPS[0];

  // If user is on a Browse-specific spotlight step while in Develop, gracefully jump to Browse for the tour
  useEffect(() => {
    if (!tourOpen) return;
    if ((step.target === 'folder-tree' || step.target === 'photo-grid') && module !== 'browse') {
      setModule('browse');
    }
  }, [tourOpen, step.target, module, setModule]);

  // Measure target element bounding box & track window resizes
  useEffect(() => {
    if (!tourOpen) return;

    const measure = () => {
      setVp({ w: window.innerWidth, h: window.innerHeight });
      if (!step.target) {
        setRect(null);
        return;
      }
      const el = document.querySelector(`[data-tour="${step.target}"]`) as HTMLElement | null;
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      // For very large containers like photo-grid, clamp spotlight to a neat visible upper window
      const pad = 4;
      setRect({
        top: Math.max(4, r.top - pad),
        left: Math.max(4, r.left - pad),
        width: Math.min(window.innerWidth - 8, r.width + pad * 2),
        height: Math.min(window.innerHeight - 8, r.height + pad * 2),
      });
    };

    measure();
    const t = setTimeout(measure, 80);
    window.addEventListener('resize', measure);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', measure);
    };
  }, [tourOpen, stepIdx, step.target, module]);

  // Keyboard navigation inside tour (Arrows, Enter, Esc)
  useEffect(() => {
    if (!tourOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setTourOpen(false);
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        if (stepIdx < TOUR_STEPS.length - 1) {
          setStepIdx((i) => i + 1);
        } else {
          setTourOpen(false);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (stepIdx > 0) setStepIdx((i) => i - 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [tourOpen, stepIdx, setTourOpen]);

  // Compute smart card placement + arrow direction so the tooltip never clips off-screen
  const cardLayout = useMemo(() => {
    const cardW = 360;
    const cardH = 225;
    const margin = 16;

    if (!rect || step.preferredSide === 'center') {
      return {
        left: Math.round((vp.w - cardW) / 2),
        top: Math.round((vp.h - cardH) / 2),
        arrow: null as null | { side: 'left' | 'right' | 'top' | 'bottom'; offset: number },
      };
    }

    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

    // Try preferred side first, fallback cleanly if tight
    const pref = step.preferredSide || 'bottom';

    if (pref === 'right' && rect.left + rect.width + margin + cardW < vp.w) {
      const left = rect.left + rect.width + margin;
      const top = clamp(Math.min(cy - cardH / 2, 160), 16, vp.h - cardH - 16);
      const arrowY = clamp(cy - top, 24, cardH - 24);
      return { left, top, arrow: { side: 'left' as const, offset: arrowY } };
    }

    if (pref === 'left' && rect.left - margin - cardW > 8) {
      const left = rect.left - margin - cardW;
      const top = clamp(Math.min(cy - cardH / 2, 180), 16, vp.h - cardH - 16);
      const arrowY = clamp(cy - top, 24, cardH - 24);
      return { left, top, arrow: { side: 'right' as const, offset: arrowY } };
    }

    if (rect.top + rect.height + margin + cardH < vp.h) {
      const left = clamp(cx - cardW / 2, 14, vp.w - cardW - 14);
      const top = rect.top + rect.height + margin;
      const arrowX = clamp(cx - left, 22, cardW - 22);
      return { left, top, arrow: { side: 'top' as const, offset: arrowX } };
    }

    // Fallback: centered-left inside viewport over large containers (e.g. photo-grid)
    const left = clamp(cx - cardW / 2, 14, vp.w - cardW - 14);
    const top = clamp(rect.top + 36, 16, vp.h - cardH - 16);
    return { left, top, arrow: null };
  }, [rect, step.preferredSide, vp.w, vp.h]);

  if (!tourOpen) return null;

  const isFirst = stepIdx === 0;
  const isLast = stepIdx === TOUR_STEPS.length - 1;

  return (
    <div className="tour-overlay" onClick={() => setTourOpen(false)}>
      {/* Spotlight Cutout Frame around target UI element */}
      {rect ? (
        <div
          className="tour-spotlight"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
        />
      ) : (
        <div className="tour-dim-full" />
      )}

      {/* Floating Guided Tour Card with Directional Arrow */}
      <div
        className="tour-card"
        style={{ left: cardLayout.left, top: cardLayout.top }}
        onClick={(e) => e.stopPropagation()}
      >
        {cardLayout.arrow && (
          <div
            className={`tour-arrow tour-arrow-${cardLayout.arrow.side}`}
            style={
              cardLayout.arrow.side === 'top' || cardLayout.arrow.side === 'bottom'
                ? { left: cardLayout.arrow.offset }
                : { top: cardLayout.arrow.offset }
            }
          />
        )}

        <div className="tour-card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            {isFirst ? (
              <Sparkles size={15} style={{ color: 'var(--accent)' }} />
            ) : (
              <Compass size={14} style={{ color: 'var(--accent)' }} />
            )}
            <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-1)' }}>
              {step.title}
            </span>
          </div>
          <button
            className="btn btn-ghost btn-icon"
            style={{ width: 22, height: 22 }}
            onClick={() => setTourOpen(false)}
            title="Close tour (Esc)"
          >
            <X size={13} />
          </button>
        </div>

        <div className="tour-card-body">
          <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: 'var(--text-1)' }}>
            {step.body}
          </p>
          {step.tip && (
            <div className="tour-tip-box">
              {step.tip}
            </div>
          )}
        </div>

        <div className="tour-card-footer">
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {TOUR_STEPS.map((s, idx) => (
              <button
                key={s.id}
                className={`tour-dot ${idx === stepIdx ? 'active' : ''}`}
                onClick={() => setStepIdx(idx)}
                title={`Step ${idx + 1}: ${s.title}`}
              />
            ))}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="btn btn-ghost"
              style={{ fontSize: 11, padding: '3px 7px', color: 'var(--text-3)' }}
              onClick={() => setTourOpen(false)}
            >
              Skip
            </button>
            {!isFirst && (
              <button
                className="btn"
                style={{ padding: '4px 8px' }}
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft size={12} /> Back
              </button>
            )}
            <button
              className="btn btn-primary"
              style={{ padding: '4px 11px' }}
              onClick={() => {
                if (isLast) {
                  setTourOpen(false);
                } else {
                  setStepIdx((i) => i + 1);
                }
              }}
            >
              {isFirst ? 'Start Tour' : isLast ? 'Finish' : 'Next'}
              {!isLast && <ChevronRight size={12} />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
