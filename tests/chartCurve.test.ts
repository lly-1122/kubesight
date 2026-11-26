import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMonotoneSmoothPath } from '../src/lib/chartCurve.ts';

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
