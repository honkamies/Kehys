import React, { useRef } from 'react';
import { ArrowDown, ArrowUp, Star } from 'lucide-react';

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  format?: (v: number) => string;
  gradient?: string;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  categoryHint?: string;
  onStartDrag?: () => void;
  onChange: (v: number) => void;
}

export const SliderRow: React.FC<SliderRowProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  format,
  gradient,
  isFavorite,
  onToggleFavorite,
  onMoveUp,
  onMoveDown,
  categoryHint,
  onStartDrag,
  onChange,
}) => {
  const draggedRef = useRef(false);
  const modified = Math.abs(value - defaultValue) > step * 0.4;
  const formatted = format
    ? format(value)
    : step < 1
      ? `${value > 0 ? '+' : ''}${value.toFixed(2)}`
      : `${value > 0 && min < 0 ? '+' : ''}${Math.round(value)}`;

  const handleReset = () => {
    if (modified) {
      onStartDrag?.();
      onChange(defaultValue);
    }
  };

  return (
    <div className="slider-row">
      <div className="slider-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
          {onToggleFavorite && (
            <button
              className={`slider-fav-btn ${isFavorite ? 'is-fav' : ''}`}
              title={isFavorite ? `Remove "${label}" from Develop Favorites` : `Pin "${label}" to Develop Favorites`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite();
              }}
            >
              <Star size={10} fill={isFavorite ? 'currentColor' : 'none'} />
            </button>
          )}
          <span
            className={`slider-label ${modified ? 'modified' : ''}`}
            title={categoryHint ? `${categoryHint} • Double-click to reset` : 'Double-click to reset'}
            onDoubleClick={handleReset}
          >
            {label}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          {onMoveUp && (
            <button
              className="slider-reorder-btn"
              title="Move up in Favorites"
              onClick={(e) => {
                e.stopPropagation();
                onMoveUp();
              }}
            >
              <ArrowUp size={10} />
            </button>
          )}
          {onMoveDown && (
            <button
              className="slider-reorder-btn"
              title="Move down in Favorites"
              onClick={(e) => {
                e.stopPropagation();
                onMoveDown();
              }}
            >
              <ArrowDown size={10} />
            </button>
          )}
          <span
            className="slider-val"
            title="Double-click to reset"
            onDoubleClick={handleReset}
          >
            {formatted}
          </span>
        </div>
      </div>
      <div className="slider-track-wrap">
        <input
          type="range"
          className="lr-slider"
          min={min}
          max={max}
          step={step}
          value={value}
          style={gradient ? { background: gradient } : undefined}
          onPointerDown={() => {
            if (!draggedRef.current) {
              draggedRef.current = true;
              onStartDrag?.();
            }
          }}
          onPointerUp={() => {
            draggedRef.current = false;
          }}
          onDoubleClick={handleReset}
          onChange={(e) => onChange(parseFloat(e.target.value))}
        />
      </div>
    </div>
  );
};
