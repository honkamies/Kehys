import React, { useState } from 'react';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';

interface AccordionProps {
  title: string;
  defaultOpen?: boolean;
  modified?: boolean;
  onReset?: () => void;
  children: React.ReactNode;
}

export const Accordion: React.FC<AccordionProps> = ({
  title,
  defaultOpen = true,
  modified = false,
  onReset,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="accordion">
      <div className="accordion-head" onClick={() => setOpen(!open)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <span>{title}</span>
          {modified && (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--accent)',
                display: 'inline-block',
              }}
            />
          )}
        </div>
        {onReset && modified && (
          <button
            className="btn btn-ghost"
            style={{ padding: '2px 4px', fontSize: 10 }}
            title={`Reset ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onReset();
            }}
          >
            <RotateCcw size={11} />
          </button>
        )}
      </div>
      {open && <div className="accordion-body">{children}</div>}
    </div>
  );
};
