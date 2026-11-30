import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyLogLevel,
  filterLogLines,
  formatK8sLogError,
  parseLogLines,
  splitHighlightSegments,
} from '../src/lib/logTools.ts';

describe('logTools log classification, filtering, and highlighting', () => {
  it('classifies error, warn, klog, compound exceptions, and info lines accurately', () => {
    assert.equal(classifyLogLevel('[FATAL] demo-biz config load failed: connection refused'), 'error');
    assert.equal(classifyLogLevel('E1126 15:28:07.123 pod_workers.go:191] Error syncing pod'), 'error');
    assert.equal(classifyLogLevel('ValueError: invalid port literal'), 'error');
    assert.equal(classifyLogLevel('java.lang.NullPointerException: cannot invoke get()'), 'error');
    assert.equal(classifyLogLevel('ConnectionRefusedError: upstream redis down'), 'error');
    assert.equal(classifyLogLevel('level=warn msg="retrying upstream in 2s"'), 'warn');
    assert.equal(classifyLogLevel('W1126 15:28:07.123 client.go:55] Deprecated API used'), 'warn');
    assert.equal(classifyLogLevel('2026-11-26T15:28:07Z INFO server listening on :8080'), 'info');
    assert.equal(classifyLogLevel(''), 'info');
  });

  it('parses lines and filters by severity level and case-insensitive keyword', () => {
    const raw = [
      'INFO starting worker',
      'WARN slow redis query (450ms)',
      'ERROR redis connection refused',
      'INFO healthz ok',
      '',
    ].join('\n');
    const parsed = parseLogLines(raw);
    assert.equal(parsed.length, 4);
    assert.equal(parsed[0].lineNumber, 1);

    const warnAndErr = filterLogLines(parsed, { levelFilter: 'warn_error', keyword: '' });
    assert.deepEqual(
      warnAndErr.map((l) => l.lineNumber),
      [2, 3],
    );

    const onlyErr = filterLogLines(parsed, { levelFilter: 'error', keyword: '' });
    assert.deepEqual(
      onlyErr.map((l) => l.lineNumber),
      [3],
    );

    const kwFiltered = filterLogLines(parsed, { levelFilter: 'all', keyword: 'REDIS' });
    assert.deepEqual(
      kwFiltered.map((l) => l.lineNumber),
      [2, 3],
    );
  });

  it('splits highlight segments safely for multiple matches and empty keywords', () => {
    const segs = splitHighlightSegments('Error: redis failed, retry redis now', 'REDIS');
    assert.deepEqual(segs, [
      { text: 'Error: ', match: false },
      { text: 'redis', match: true },
      { text: ' failed, retry ', match: false },
      { text: 'redis', match: true },
      { text: ' now', match: false },
    ]);

    assert.deepEqual(splitHighlightSegments('plain line', ''), [{ text: 'plain line', match: false }]);
  });

  it('formats Kubernetes Status JSON errors for --previous gracefully', () => {
    const k8sErr = JSON.stringify({
      kind: 'Status',
      apiVersion: 'v1',
      status: 'Failure',
      message: 'previous terminated container "nginx" in pod "web-1" not found',
      code: 400,
    });
    const friendly = formatK8sLogError(k8sErr, 400, true);
    assert.ok(friendly.includes('尚未发生崩溃重启'));

    const fallback = formatK8sLogError('', 502, false);
    assert.ok(fallback.includes('502'));
  });
});
