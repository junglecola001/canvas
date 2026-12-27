import { useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { cn } from '../../components/primitives';

export interface ResizeHandleProps {
  side: 'left' | 'right';
  width: number;
  min: number;
  max: number;
  defaultWidth: number;
  label: string;
  onChange: (width: number) => void;
  onCommit: () => void;
}

/** 可拖拽 / 键盘调整的边栏宽度调节柄。 */
export function ResizeHandle({ side, width, min, max, defaultWidth, label, onChange, onCommit }: ResizeHandleProps) {
  const draggingRef = useRef(false);
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
  const lastWidthRef = useRef(width);

  const apply = (next: number) => {
    const clamped = clamp(next);
    lastWidthRef.current = clamped;
    onChange(clamped);
  };

  const onMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    draggingRef.current = true;
    const startX = event.clientX;
    const startWidth = width;
    lastWidthRef.current = width;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const onMove = (moveEvent: globalThis.MouseEvent) => {
      if (!draggingRef.current) return;
      const delta = side === 'left' ? moveEvent.clientX - startX : startX - moveEvent.clientX;
      apply(startWidth + delta);
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      onCommit();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    // 对右侧边栏，向左方向键是加宽（与拖动方向一致）
    const delta = side === 'left' ? direction * 16 : -direction * 16;
    apply((draggingRef.current ? lastWidthRef.current : width) + delta);
    onCommit();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      data-testid={`${side}-panel-resizer`}
      title={label}
      className={cn(
        'group relative z-20 w-1.5 flex-none cursor-col-resize touch-none select-none outline-none',
        'focus-visible:bg-accentsoft'
      )}
      onMouseDown={onMouseDown}
      onDoubleClick={() => {
        apply(defaultWidth);
        onCommit();
      }}
      onKeyDown={onKeyDown}
    >
      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors group-hover:bg-accent/60 group-focus-visible:bg-accent" />
    </div>
  );
}
