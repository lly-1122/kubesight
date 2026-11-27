import { Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isPointerDragGesture } from '@/lib/promCustomApi';

export type AiProbeMode = 'idle' | 'drag' | 'pick';

export interface AiProbeDragState {
  mode: AiProbeMode;
  hoveredTargetId: string | null;
}

function findProbeTargetAtPoint(x: number, y: number): string | null {
  if (typeof document === 'undefined') return null;
  const elements = document.elementsFromPoint(x, y);
  for (const el of elements) {
    const host = el.closest?.('[data-ai-probe-id]') as HTMLElement | null;
    if (host?.dataset.aiProbeId) {
      return host.dataset.aiProbeId;
    }
  }
  return null;
}

interface AiProbeFabProps {
  visible: boolean;
  mode: AiProbeMode;
  hoveredTargetTitle: string | null;
  onModeChange: (mode: AiProbeMode) => void;
  onHoverTargetChange: (targetId: string | null) => void;
  onTriggerTarget: (targetId: string) => void;
}

export function AiProbeFab({
  visible,
  mode,
  hoveredTargetTitle,
  onModeChange,
  onHoverTargetChange,
  onTriggerTarget,
}: AiProbeFabProps) {
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const [fabHovered, setFabHovered] = useState(false);

  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    dragging: boolean;
    wasPickMode: boolean;
  } | null>(null);
  const latestHoveredIdRef = useRef<string | null>(null);

  // Global keyboard Escape & pick-mode hover/blank-click handling
  useEffect(() => {
    if (!visible || mode !== 'pick') return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        latestHoveredIdRef.current = null;
        onHoverTargetChange(null);
        onModeChange('idle');
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const targetId = findProbeTargetAtPoint(e.clientX, e.clientY);
      if (targetId !== latestHoveredIdRef.current) {
        latestHoveredIdRef.current = targetId;
        onHoverTargetChange(targetId);
      }
    };

    const onDocumentClick = (e: MouseEvent) => {
      const targetEl = e.target as HTMLElement | null;
      // Ignore clicks on the FAB itself (handled by FAB pointer handler)
      if (targetEl?.closest?.('[data-ai-probe-fab="true"]')) return;
      // Ignore clicks inside a probe target card (handled by card capture overlay)
      if (targetEl?.closest?.('[data-ai-probe-id]')) return;
      // Clicking blank space exits pick mode cleanly
      latestHoveredIdRef.current = null;
      onHoverTargetChange(null);
      onModeChange('idle');
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('click', onDocumentClick);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('click', onDocumentClick);
    };
  }, [visible, mode, onHoverTargetChange, onModeChange]);

  // Global pointer tracking while pressing/dragging the floating star probe
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const origin = dragOriginRef.current;
      if (!origin || e.pointerId !== origin.pointerId) return;

      const dx = e.clientX - origin.startX;
      const dy = e.clientY - origin.startY;
      if (!origin.dragging && isPointerDragGesture(dx, dy)) {
        origin.dragging = true;
        onModeChange('drag');
      }

      if (origin.dragging) {
        setCursorPos({ x: e.clientX, y: e.clientY });
        const targetId = findProbeTargetAtPoint(e.clientX, e.clientY);
        if (targetId !== latestHoveredIdRef.current) {
          latestHoveredIdRef.current = targetId;
          onHoverTargetChange(targetId);
        }
      }
    };

    const finishPointer = (e: PointerEvent, cancelled: boolean) => {
      const origin = dragOriginRef.current;
      if (!origin || e.pointerId !== origin.pointerId) return;
      dragOriginRef.current = null;
      setCursorPos(null);

      if (cancelled) {
        latestHoveredIdRef.current = null;
        onHoverTargetChange(null);
        onModeChange('idle');
        return;
      }

      if (origin.dragging) {
        const dropTargetId = findProbeTargetAtPoint(e.clientX, e.clientY);
        latestHoveredIdRef.current = null;
        onHoverTargetChange(null);
        onModeChange('idle');
        if (dropTargetId) {
          onTriggerTarget(dropTargetId);
        }
      } else {
        // Short click without dragging -> toggle Pick Mode cleanly
        latestHoveredIdRef.current = null;
        onHoverTargetChange(null);
        onModeChange(origin.wasPickMode ? 'idle' : 'pick');
      }
    };

    const onPointerUp = (e: PointerEvent) => finishPointer(e, false);
    const onPointerCancel = (e: PointerEvent) => finishPointer(e, true);

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [onHoverTargetChange, onModeChange, onTriggerTarget]);

  if (!visible) return null;

  const isDragging = mode === 'drag';
  const isPicking = mode === 'pick';

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      dragging: false,
      wasPickMode: mode === 'pick',
    };
  };

  return (
    <>
      {/* Pick-mode status bar at bottom-right beside FAB */}
      {isPicking && (
        <div
          data-ai-probe-fab="true"
          className="animate-fade-in fixed bottom-5 right-[72px] z-40 flex items-center gap-2 rounded-full border border-chart-1/50 bg-elevated/95 px-3.5 py-2 text-[11.5px] font-medium text-ink shadow-lg backdrop-blur-md"
        >
          <Sparkles className="h-3.5 w-3.5 animate-pulse text-chart-1" />
          <span>
            {hoveredTargetTitle
              ? `点击诊断：${hoveredTargetTitle}`
              : 'AI 拾取模式 · 点击任意监控卡片诊断'}
          </span>
          <span className="hidden rounded bg-chip px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline">
            Esc 退出
          </span>
        </div>
      )}

      {/* Floating Cursor-Follower Glow Pill during Drag */}
      {isDragging && cursorPos && (
        <div
          className="pointer-events-none fixed left-0 top-0 z-50 flex items-center gap-1.5 rounded-full border border-chart-1/70 bg-elevated/95 px-3 py-1.5 text-[11.5px] font-semibold text-ink shadow-[0_8px_28px_-4px_rgba(37,99,235,0.45)] backdrop-blur-md"
          style={{
            transform: `translate3d(${cursorPos.x + 14}px, ${cursorPos.y - 18}px, 0)`,
            willChange: 'transform',
          }}
        >
          <span className="relative flex h-4 w-4 items-center justify-center">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-chart-1/45" />
            <Sparkles className="relative h-3.5 w-3.5 text-chart-1" />
          </span>
          <span className="max-w-[200px] truncate">
            {hoveredTargetTitle ? `松手诊断 · ${hoveredTargetTitle}` : '拖到任意监控卡片诊断'}
          </span>
        </div>
      )}

      {/* Bottom-Right Floating Star Probe Button */}
      <div
        data-ai-probe-fab="true"
        className="fixed bottom-5 right-5 z-40 flex items-center gap-2.5"
      >
        {/* Subtle hover tooltip when idle */}
        {fabHovered && mode === 'idle' && (
          <div className="animate-fade-in pointer-events-none rounded-lg border border-line bg-elevated/95 px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap text-ink shadow-md backdrop-blur-sm">
            拖到卡片诊断 / 点击拾取
          </div>
        )}

        <button
          type="button"
          aria-label={isPicking ? '退出 AI 诊断拾取模式' : 'AI 诊断探针：拖到卡片诊断或点击拾取'}
          title="拖到卡片诊断 / 点击拾取"
          onPointerDown={handlePointerDown}
          onMouseEnter={() => setFabHovered(true)}
          onMouseLeave={() => setFabHovered(false)}
          className={`ks-tap group relative flex h-11 w-11 touch-none items-center justify-center rounded-full border shadow-lg transition-all select-none ${
            isDragging
              ? 'scale-95 border-chart-1 bg-chart-1/15 text-chart-1 opacity-70'
              : isPicking
                ? 'border-chart-1 bg-chart-1 text-white shadow-[0_0_24px_-4px_var(--ks-chart-1)]'
                : 'border-line-strong bg-elevated/95 text-chart-1 backdrop-blur-md hover:scale-105 hover:border-chart-1/70 hover:shadow-[0_8px_26px_-6px_rgba(37,99,235,0.38)]'
          }`}
        >
          {isPicking ? (
            <X className="h-4.5 w-4.5" />
          ) : (
            <Sparkles className="h-4.5 w-4.5 transition-transform duration-200 group-hover:rotate-12" />
          )}
        </button>
      </div>
    </>
  );
}
