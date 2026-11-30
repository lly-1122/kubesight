import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMonotoneSmoothPath,
  computeTooltipLeftPx,
  resolveHoverPointIndex,
} from '../src/lib/chartCurve.ts';

describe('buildMonotoneSmoothPath', () => {
  it('handles empty, 1-point, and 2-point inputs cleanly', () => {
    assert.equal(buildMonotoneSmoothPath([], 10, 126), '');
    assert.equal(buildMonotoneSmoothPath([{ x: 50, y: 100 }], 10, 126), 'M50.0,100.0');
    assert.equal(
      buildMonotoneSmoothPath(
        [
          { x: 40, y: 120 },
          { x: 100, y: 60 },
        ],
        10,
        126,
      ),
      'M40.0,120.0 L100.0,60.0',
    );
  });

  it('produces rounded cubic Bezier segments without overshooting plot bounds on sharp spikes', () => {
    const pts = [
      { x: 40, y: 120 },
      { x: 70, y: 120 },
      { x: 100, y: 20 }, // sharp spike peak
      { x: 130, y: 120 },
      { x: 160, y: 120 },
    ];
    const path = buildMonotoneSmoothPath(pts, 10, 126);

    assert.ok(path.startsWith('M40.0,120.0 C'), `expected cubic Bezier path, got: ${path}`);
    assert.equal((path.match(/\bC/g) ?? []).length, 4);

    // Every Y coordinate in the path must stay within [20, 120] (no overshoot/undershoot)
    const yValues = Array.from(path.matchAll(/,(-?\d+(?:\.\d+)?)/g), (m) => Number(m[1]));
    assert.ok(yValues.length > 0);
    for (const y of yValues) {
      assert.ok(y >= 20 && y <= 120, `expected monotone y within [20, 120], got ${y}`);
    }
  });
});

describe('chart hover coordinate mapping & tooltip positioning', () => {
  it('maps pointer clientX accurately to first, mid, and last points even with SVG letterboxing', () => {
    // Simulates a 700x148 DOM box containing a 540x148 viewBox (80px letterbox on each side)
    const base = {
      rectLeft: 100,
      rectWidth: 700,
      rectHeight: 148,
      viewBoxW: 540,
      viewBoxH: 148,
      padL: 44,
      plotW: 484,
      count: 61,
    };
    // Rendered viewBox starts at 100 + 80 = 180; plot area starts at 180 + 44 = 224 and ends at 224 + 484 = 708
    assert.equal(resolveHoverPointIndex({ ...base, clientX: 224 }), 0);
    assert.equal(resolveHoverPointIndex({ ...base, clientX: 224 + 242 }), 30);
    assert.equal(resolveHoverPointIndex({ ...base, clientX: 708 }), 60);
    // Clamping outside plot bounds stays safely at 0 and count - 1
    assert.equal(resolveHoverPointIndex({ ...base, clientX: 110 }), 0);
    assert.equal(resolveHoverPointIndex({ ...base, clientX: 790 }), 60);
  });

  it('tracks tooltip next to crosshair and flips left near the right edge', () => {
    // Left side -> placed to the right of crosshair (anchorX + 12)
    assert.equal(
      computeTooltipLeftPx({ anchorX: 120, containerWidth: 680, tooltipWidth: 162, gap: 12, minLeft: 44, rightMargin: 6 }),
      132,
    );
    // Near right edge (640 + 12 + 162 > 680 - 6) -> flips cleanly to the left (640 - 12 - 162 = 466)
    assert.equal(
      computeTooltipLeftPx({ anchorX: 640, containerWidth: 680, tooltipWidth: 162, gap: 12, minLeft: 44, rightMargin: 6 }),
      466,
    );
  });
});
