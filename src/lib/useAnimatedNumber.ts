import { useEffect, useRef, useState } from 'react';

/**
 * Smoothly interpolates numeric telemetry values via requestAnimationFrame (easeOutCubic).
 */
export function useAnimatedNumber(target: number | null, durationMs = 520): number | null {
  const [display, setDisplay] = useState<number | null>(target);
  const currentRef = useRef<number | null>(target);

  useEffect(() => {
    if (target === null) {
      currentRef.current = null;
      return;
    }

    const from = currentRef.current ?? target;
    let rafId = 0;
    const startAt = performance.now();

    const step = (now: number) => {
      if (Math.abs(target - from) < 1e-4) {
        currentRef.current = target;
        setDisplay(target);
        return;
      }
      const elapsed = now - startAt;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - (1 - t) ** 3;
      const nextVal = from + (target - from) * eased;
      currentRef.current = nextVal;
      setDisplay(nextVal);
      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      } else {
        currentRef.current = target;
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [target, durationMs]);

  if (target === null) return null;
  return display ?? target;
}
