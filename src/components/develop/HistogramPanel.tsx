import React, { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useAppStore } from '../../store/appStore';

export const HistogramPanel: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { histogram, showClipping, setShowClipping, mediaItems, activePath } = useAppStore();
  const item = mediaItems.find((m) => m.path === activePath);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle darkroom grid
    ctx.fillStyle = '#141414';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#252525';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = (w / 4) * i;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }

    if (!histogram) return;
    let maxVal = 1;
    for (let i = 2; i < 254; i++) {
      maxVal = Math.max(maxVal, histogram.r[i], histogram.g[i], histogram.b[i], histogram.l[i]);
    }
    maxVal = Math.max(maxVal, 10);

    const drawChannel = (arr: Uint32Array, fill: string, stroke: string) => {
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * w;
        const norm = Math.min(1, arr[i] / maxVal);
        const y = h - norm * (h - 6);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    ctx.globalCompositeOperation = 'screen';
    drawChannel(histogram.r, 'rgba(235, 70, 70, 0.35)', 'rgba(245, 95, 95, 0.8)');
    drawChannel(histogram.g, 'rgba(70, 210, 100, 0.35)', 'rgba(90, 230, 120, 0.8)');
    drawChannel(histogram.b, 'rgba(65, 130, 245, 0.35)', 'rgba(95, 160, 255, 0.85)');
    ctx.globalCompositeOperation = 'source-over';
    drawChannel(histogram.l, 'rgba(220, 220, 220, 0.14)', 'rgba(235, 235, 235, 0.45)');
  }, [histogram]);

  return (
    <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)', background: '#161616' }}>
      <div style={{ position: 'relative' }}>
        <canvas
          ref={canvasRef}
          width={292}
          height={86}
          style={{ width: '100%', height: 86, borderRadius: 4, border: '1px solid #2b2b2b', display: 'block' }}
        />
        {/* Shadow Clip Indicator */}
        <button
          title="Toggle Shadow/Highlight Clipping Overlay (J)"
          onClick={() => setShowClipping(!showClipping)}
          style={{
            position: 'absolute',
            top: 4,
            left: 5,
            background: showClipping ? 'rgba(59,130,246,0.35)' : 'rgba(0,0,0,0.45)',
            border: `1px solid ${histogram?.shadowClip ? '#3b82f6' : '#3a3a3a'}`,
            borderRadius: 3,
            color: histogram?.shadowClip ? '#60a5fa' : '#666',
            padding: '1px 4px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <AlertTriangle size={10} />
        </button>
        {/* Highlight Clip Indicator */}
        <button
          title="Toggle Shadow/Highlight Clipping Overlay (J)"
          onClick={() => setShowClipping(!showClipping)}
          style={{
            position: 'absolute',
            top: 4,
            right: 5,
            background: showClipping ? 'rgba(239,68,68,0.35)' : 'rgba(0,0,0,0.45)',
            border: `1px solid ${histogram?.highlightClip ? '#ef4444' : '#3a3a3a'}`,
            borderRadius: 3,
            color: histogram?.highlightClip ? '#f87171' : '#666',
            padding: '1px 4px',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <AlertTriangle size={10} />
        </button>
      </div>

      {item && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 6,
            fontSize: 10.5,
            fontFamily: 'var(--font-mono)',
            color: 'var(--text-2)',
          }}
        >
          <span>{item.exif.iso || (item.isRaw ? item.ext : 'RGB')}</span>
          <span>{item.exif.focalLength || (item.width ? `${item.width}×${item.height}` : '')}</span>
          <span>{item.exif.aperture || ''}</span>
          <span>{item.exif.shutterSpeed || ''}</span>
        </div>
      )}
    </div>
  );
};
