import React, { useRef, useState } from 'react';
import type { ColorWheel } from '../../types/edit';
import { SliderRow } from '../ui/SliderRow';

interface ColorWheelControlProps {
  title: string;
  wheel: ColorWheel;
  onStartDrag: () => void;
  onChange: (w: ColorWheel) => void;
}

export const ColorWheelControl: React.FC<ColorWheelControlProps> = ({
  title,
  wheel,
  onStartDrag,
  onChange,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const updateFromPointer = (e: React.PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const rMax = rect.width / 2 - 4;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const dist = Math.min(rMax, Math.hypot(dx, dy));
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;
    const sat = Math.round((dist / rMax) * 100);
    onChange({ ...wheel, hue: Math.round(deg) % 360, sat });
  };

  const rad = ((wheel.hue - 90) * Math.PI) / 180;
  const rPct = (wheel.sat / 100) * 44;
  const puckX = 50 + Math.cos(rad) * rPct;
  const puckY = 50 + Math.sin(rad) * rPct;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
      <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-2)' }}>{title}</div>
      <div
        ref={ref}
        title="Drag to tint • Double-click to reset"
        onDoubleClick={() => {
          onStartDrag();
          onChange({ hue: 0, sat: 0, lum: 0 });
        }}
        onPointerDown={(e) => {
          onStartDrag();
          setDragging(true);
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          updateFromPointer(e);
        }}
        onPointerMove={(e) => dragging && updateFromPointer(e)}
        onPointerUp={() => setDragging(false)}
        style={{
          width: 82,
          height: 82,
          borderRadius: '50%',
          position: 'relative',
          cursor: 'crosshair',
          border: '1px solid #3a3a3a',
          background:
            'radial-gradient(circle, rgba(34,34,34,0.92) 0%, rgba(34,34,34,0.2) 60%, transparent 100%), conic-gradient(#ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444)',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: 3,
            height: 3,
            borderRadius: '50%',
            background: '#666',
            transform: 'translate(-50%, -50%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: `${puckX}%`,
            top: `${puckY}%`,
            width: 10,
            height: 10,
            borderRadius: '50%',
            background: '#fff',
            border: '2px solid #121212',
            transform: 'translate(-50%, -50%)',
            boxShadow: '0 0 4px rgba(0,0,0,0.8)',
          }}
        />
      </div>
      <div style={{ width: '100%' }}>
        <SliderRow
          label="Lum"
          value={wheel.lum}
          min={-100}
          max={100}
          onStartDrag={onStartDrag}
          onChange={(v) => onChange({ ...wheel, lum: v })}
        />
      </div>
    </div>
  );
};
