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
