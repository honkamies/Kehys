import React, { useMemo, useRef, useState } from 'react';
import { buildCurveLut1D } from '../../gl/curveLut';
import type { ToneCurves } from '../../types/edit';

type CurveChannel = 'rgb' | 'red' | 'green' | 'blue';

interface ToneCurveEditorProps {
  curves: ToneCurves;
  onStartDrag: () => void;
  onChange: (curves: ToneCurves) => void;
}

const CHANNEL_COLOR: Record<CurveChannel, string> = {
  rgb: '#e6e6e6',
  red: '#f87171',
  green: '#4ade80',
  blue: '#60a5fa',
};

export const ToneCurveEditor: React.FC<ToneCurveEditorProps> = ({
  curves,
  onStartDrag,
  onChange,
}) => {
  const [channel, setChannel] = useState<CurveChannel>('rgb');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const pts = curves[channel];
  const lut = useMemo(() => buildCurveLut1D(pts), [pts]);

  const size = 240;
  const pathD = useMemo(() => {
    let d = '';
    for (let i = 0; i < 256; i += 2) {
      const x = (i / 255) * size;
      const y = (1 - lut[i]) * size;
      d += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
  }, [lut]);

  const toNorm = (e: React.PointerEvent): [number, number] => {
    const rect = svgRef.current!.getBoundingClientRect();
    const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const ny = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));
    return [nx, ny];
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    const [nx, ny] = toNorm(e);
    onStartDrag();
    // Check if clicking an existing point
    let hit = -1;
    let bestD = 0.06;
    pts.forEach((p, idx) => {
      const d = Math.hypot(p[0] - nx, p[1] - ny);
      if (d < bestD) {
        bestD = d;
        hit = idx;
      }
    });

    if (hit >= 0) {
      setDragIdx(hit);
    } else {
      const nextPts = [...pts, [nx, ny] as [number, number]].sort((a, b) => a[0] - b[0]);
      const inserted = nextPts.findIndex((p) => p[0] === nx && p[1] === ny);
      onChange({ ...curves, [channel]: nextPts });
      setDragIdx(inserted);
    }
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (dragIdx === null) return;
    const [nx, ny] = toNorm(e);
    const next = pts.map((p) => [...p] as [number, number]);
    if (dragIdx === 0) {
      next[0] = [0, ny];
    } else if (dragIdx === next.length - 1) {
      next[next.length - 1] = [1, ny];
    } else {
      const minX = next[dragIdx - 1][0] + 0.02;
      const maxX = next[dragIdx + 1][0] - 0.02;
      next[dragIdx] = [Math.min(maxX, Math.max(minX, nx)), ny];
    }
    onChange({ ...curves, [channel]: next });
  };

  const handleDoubleClickPoint = (idx: number, e: React.MouseEvent) => {
    e.stopPropagation();
    if (idx === 0 || idx === pts.length - 1) return;
    onStartDrag();
    onChange({ ...curves, [channel]: pts.filter((_, i) => i !== idx) });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {(['rgb', 'red', 'green', 'blue'] as CurveChannel[]).map((ch) => (
            <button
              key={ch}
              className={`btn ${channel === ch ? 'btn-active' : ''}`}
              style={{
                padding: '2px 8px',
                fontSize: 10,
                color: channel === ch ? CHANNEL_COLOR[ch] : 'var(--text-2)',
              }}
              onClick={() => setChannel(ch)}
            >
              {ch.toUpperCase()}
            </button>
          ))}
        </div>
        <button
          className="btn btn-ghost"
          style={{ fontSize: 10, padding: '2px 6px' }}
          onClick={() => {
            onStartDrag();
            onChange({ ...curves, [channel]: [[0, 0], [1, 1]] });
          }}
        >
          Reset {channel.toUpperCase()}
        </button>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${size} ${size}`}
        style={{
          width: '100%',
          aspectRatio: '1',
          background: '#131313',
          border: '1px solid #2e2e2e',
          borderRadius: 4,
          cursor: 'crosshair',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => setDragIdx(null)}
      >
        {/* Grid lines */}
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g}>
            <line x1={g * size} y1={0} x2={g * size} y2={size} stroke="#242424" strokeWidth={1} />
            <line x1={0} y1={g * size} x2={size} y2={g * size} stroke="#242424" strokeWidth={1} />
          </g>
        ))}
        {/* Reference diagonal */}
        <line x1={0} y1={size} x2={size} y2={0} stroke="#333" strokeDasharray="3 3" strokeWidth={1} />

        {/* Spline path */}
        <path d={pathD} fill="none" stroke={CHANNEL_COLOR[channel]} strokeWidth={2} />

        {/* Control knots */}
        {pts.map(([px, py], i) => (
          <circle
            key={i}
            cx={px * size}
            cy={(1 - py) * size}
            r={4.5}
            fill="#181818"
            stroke={CHANNEL_COLOR[channel]}
            strokeWidth={2}
            onDoubleClick={(e) => handleDoubleClickPoint(i, e)}
          />
        ))}
      </svg>
      <div style={{ fontSize: 10, color: 'var(--text-3)' }}>
        Click curve to add point • Double-click point to remove
      </div>
    </div>
  );
};
