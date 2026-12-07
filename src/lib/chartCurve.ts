export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Builds a smooth, rounded SVG path using a Fritsch-Carlson monotone cubic
 * Hermite spline (equivalent to d3.curveMonotoneX).
 *
 * Unlike Catmull-Rom splines, monotone cubic interpolation keeps flat segments
 * completely flat and prevents peaks/valleys from overshooting above maxY or
 * dipping below the baseline.
 */
export function buildMonotoneSmoothPath(
  coords: ChartPoint[],
  minY: number,
  maxY: number,
): string {
  const n = coords.length;
  if (n === 0) return '';
  if (n === 1) {
    return `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  }
  if (n === 2) {
    return `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)} L${coords[1].x.toFixed(1)},${coords[1].y.toFixed(1)}`;
  }

  const dx = new Array<number>(n - 1);
  const slopes = new Array<number>(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = coords[i + 1].x - coords[i].x;
    const dy = coords[i + 1].y - coords[i].y;
    slopes[i] = dx[i] !== 0 ? dy / dx[i] : 0;
  }

  const tangents = new Array<number>(n).fill(0);

  // Interior tangents via weighted harmonic mean; 0 at local extrema/flats for rounded crests
  for (let i = 1; i < n - 1; i++) {
    const sPrev = slopes[i - 1];
    const sNext = slopes[i];
    if (sPrev * sNext <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / sPrev + w2 / sNext);
    }
  }

  // Endpoint tangents clamped to preserve monotonicity
  const clampEndpoint = (raw: number, secant: number): number => {
    if (secant === 0) return 0;
    if (raw * secant <= 0) return 0;
    const limit = 3 * Math.abs(secant);
    return Math.abs(raw) > limit ? Math.sign(secant) * limit : raw;
  };

  tangents[0] = clampEndpoint((3 * slopes[0] - tangents[1]) / 2, slopes[0]);
  tangents[n - 1] = clampEndpoint((3 * slopes[n - 2] - tangents[n - 2]) / 2, slopes[n - 2]);

  const clampY = (y: number) => Math.min(maxY, Math.max(minY, y));

  const parts: string[] = [`M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`];

  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const cp1x = coords[i].x + h;
    const cp1y = clampY(coords[i].y + tangents[i] * h);
    const cp2x = coords[i + 1].x - h;
    const cp2y = clampY(coords[i + 1].y - tangents[i + 1] * h);
    parts.push(
      `C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${coords[i + 1].x.toFixed(1)},${coords[i + 1].y.toFixed(1)}`,
    );
  }

  return parts.join(' ');
}

/**
 * Maps a pointer's viewport clientX onto the nearest data point index in an SVG
 * chart, accurately accounting for default `preserveAspectRatio="xMidYMid meet"`
 * scaling and horizontal centering when the DOM box differs from the viewBox.
 */
export function resolveHoverPointIndex(params: {
  clientX: number;
  rectLeft: number;
  rectWidth: number;
  rectHeight: number;
  viewBoxW: number;
  viewBoxH: number;
  padL: number;
  plotW: number;
  count: number;
}): number {
  const {
    clientX,
    rectLeft,
    rectWidth,
    rectHeight,
    viewBoxW,
    viewBoxH,
    padL,
    plotW,
    count,
  } = params;
  if (count <= 1 || rectWidth <= 0 || rectHeight <= 0 || viewBoxW <= 0 || viewBoxH <= 0 || plotW <= 0) {
    return 0;
  }
  const scale = Math.min(rectWidth / viewBoxW, rectHeight / viewBoxH);
  const renderedW = viewBoxW * scale;
  const offsetX = (rectWidth - renderedW) / 2;
  const svgX = (clientX - rectLeft - offsetX) / scale;
  const clampedX = Math.min(padL + plotW, Math.max(padL, svgX));
  return Math.round(((clampedX - padL) / plotW) * (count - 1));
}

/**
 * Computes a pixel `left` offset for a floating chart tooltip so it follows
 * right beside the active crosshair and flips to the left side near the right edge.
 */
export function computeTooltipLeftPx(params: {
  anchorX: number;
  containerWidth: number;
  tooltipWidth?: number;
  gap?: number;
  minLeft?: number;
  rightMargin?: number;
}): number {
  const {
    anchorX,
    containerWidth,
    tooltipWidth = 162,
    gap = 12,
    minLeft = 8,
    rightMargin = 8,
  } = params;
  const maxLeft = Math.max(minLeft, containerWidth - tooltipWidth - rightMargin);
  const preferredRight = anchorX + gap;
  if (preferredRight <= maxLeft) {
    return Math.max(minLeft, preferredRight);
  }
  const flippedLeft = anchorX - gap - tooltipWidth;
  return Math.max(minLeft, Math.min(maxLeft, flippedLeft));
}

export interface TimestampedValue {
  ts: number;
  value: number;
}

/**
 * Finds the point in a sorted timestamped array matching `targetTs` within `toleranceMs`.
 * Returns null if the series has no sample near `targetTs` (prevents frozen/stray dots on sparse topk series).
 */
export function findPointNearTimestamp<T extends TimestampedValue>(
  points: T[],
  targetTs: number,
  toleranceMs: number,
): T | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].ts < targetTs) lo = mid + 1;
    else hi = mid;
  }
  let best = points[lo];
  let bestDiff = Math.abs(best.ts - targetTs);
  if (lo > 0) {
    const prev = points[lo - 1];
    const diff = Math.abs(prev.ts - targetTs);
    if (diff < bestDiff) {
      best = prev;
      bestDiff = diff;
    }
  }
  return bestDiff <= toleranceMs ? best : null;
}

/**
 * Snaps a raw cursor timestamp to the nearest actual timestamp present in a unified sorted grid.
 */
export function snapTimestampToGrid(grid: number[], targetTs: number): number | null {
  if (grid.length === 0) return null;
  let lo = 0;
  let hi = grid.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid] < targetTs) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(grid[lo - 1] - targetTs) < Math.abs(grid[lo] - targetTs)) {
    return grid[lo - 1];
  }
  return grid[lo];
}
