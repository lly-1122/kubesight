import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isProtectedApiUrl } from '../src/lib/authApi.ts';
import {
  DEFAULT_LOG_FILTER_STATE,
  addCustomFilterChip,
  buildBaseLogQueryRequest,
  buildLogAiDiagnosePrompt,
  computeNiceYAxisMax,
  filterLogEventForJsonView,
  formatBytesCompact,
  formatFacetPct,
  formatLatencyMs,
  formatStatusPill,
  getFacetChipSelection,
  normalizeFilterChipValue,
  parseStepDurationMs,
  removeFilterChip,
  toggleFacetChip,
  validateCustomFilterInput,
  type LogEvent,
  type LogSummaryResponse,
} from '../src/lib/logsApi.ts';
import { buildRouteHash, parseRouteFromHash } from '../src/lib/routeHash.ts';

const SAMPLE_EVENT: LogEvent = {
  timestamp: '2026-12-07T09:01:30Z',
  host_id: 'k3s-main',
  source_type: 'nginx_access',
  host: 'kubesight.example.com',
  method: 'POST',
  path: '/api/orders',
  query_string: 'page=2',
  status: 502,
  status_class: '5xx',
  latency_ms: 1520.4,
  client_ip: '203.0.113.10',
  level: 'error',
  message: 'POST /api/orders 502 1520.4ms',
  bytes_sent: 2048,
  request_id: 'req-abc-123',
  upstream_addr: '10.43.1.12:8080',
  upstream_status: '502',
  upstream_latency_ms: 1519.2,
  country: 'CN',
  service: 'orders-api',
  is_static: false,
  is_internal_poll: false,
  attrs: {
    env: 'prod',
    region: 'cn-east',
  },
};

describe('logsApi route & auth integration', () => {
  it('treats /core/* as auth-protected and parses/builds #/logs hash', () => {
    assert.equal(isProtectedApiUrl('/core/v1/logs/query'), true);
    assert.equal(isProtectedApiUrl('/core/v1/logs/facets'), true);
    assert.equal(isProtectedApiUrl('/core/v1/logs/schema'), true);
    assert.deepEqual(parseRouteFromHash('#/logs'), { tab: 'logs' });
    assert.deepEqual(parseRouteFromHash('#/logs/?from=nav'), { tab: 'logs' });
    assert.equal(buildRouteHash('logs'), '#/logs');
  });
});

describe('logsApi filter chips and query payload builder', () => {
  it('defaults to excluding static assets and internal polling', () => {
    const req = buildBaseLogQueryRequest(DEFAULT_LOG_FILTER_STATE);
    assert.equal(req.start, '1h');
    assert.equal(req.end, 'now');
    assert.equal(req.exclude_static, true);
    assert.equal(req.exclude_internal_poll, true);
    assert.equal(req.filters, undefined);
    assert.equal(req.search, undefined);
  });

  it('toggles include/exclude facet chips cleanly and resolves conflicts', () => {
    let chips = toggleFacetChip([], 'path', '/api/orders', 'include');
    assert.equal(chips.length, 1);
    assert.equal(getFacetChipSelection(chips, 'path', '/api/orders'), 'include');

    // Switching same value to exclude replaces include chip
    chips = toggleFacetChip(chips, 'path', '/api/orders', 'exclude');
    assert.equal(chips.length, 1);
    assert.equal(getFacetChipSelection(chips, 'path', '/api/orders'), 'exclude');

    // Clicking exclude again toggles it off
    chips = toggleFacetChip(chips, 'path', '/api/orders', 'exclude');
    assert.equal(chips.length, 0);
    assert.equal(getFacetChipSelection(chips, 'path', '/api/orders'), null);

    // Blank values are ignored safely
    assert.deepEqual(toggleFacetChip([], 'path', '   ', 'include'), []);
  });

  it('compiles multi-select facets, exclude paths, custom ranges, and extra filters to exact BFF schema', () => {
    let chips = toggleFacetChip([], 'status_class', '4xx', 'include');
    chips = toggleFacetChip(chips, 'status_class', '5xx', 'include');
    chips = toggleFacetChip(chips, 'method', 'POST', 'include');
    chips = toggleFacetChip(chips, 'path', '/api/orders', 'include');
    chips = toggleFacetChip(chips, 'path', '/healthz', 'exclude');
    chips = addCustomFilterChip(chips, 'status', 'eq', '502');
    chips = addCustomFilterChip(chips, 'service', 'contains', 'order');
    // Duplicate custom chip must be ignored
    chips = addCustomFilterChip(chips, 'service', 'contains', 'order');

    const req = buildBaseLogQueryRequest({
      ...DEFAULT_LOG_FILTER_STATE,
      customRange: {
        startIso: '2026-12-07T08:00:00.000Z',
        endIso: '2026-12-07T08:30:00.000Z',
      },
      search: '  timeout  ',
      minLatencyMs: 500,
      excludeStatic: false,
      chips,
    });

    assert.equal(req.start, '2026-12-07T08:00:00.000Z');
    assert.equal(req.end, '2026-12-07T08:30:00.000Z');
    assert.equal(req.exclude_static, false);
    assert.equal(req.exclude_internal_poll, true);
    assert.equal(req.search, 'timeout');
    assert.equal(req.min_latency_ms, 500);
    assert.deepEqual(req.status_classes, ['4xx', '5xx']);
    assert.deepEqual(req.methods, ['POST']);
    assert.equal(req.path_exact, '/api/orders');
    assert.deepEqual(req.exclude_paths, ['/healthz']);
    assert.deepEqual(req.statuses, [502]);
    assert.deepEqual(req.filters, [{ field: 'service', op: 'contains', value: 'order' }]);

    // Multiple exact path selections use `in` operator so OR semantics hold
    const twoPaths = toggleFacetChip(chips, 'path', '/api/checkout', 'include');
    const reqTwoPaths = buildBaseLogQueryRequest({
      ...DEFAULT_LOG_FILTER_STATE,
      chips: twoPaths,
    });
    assert.equal(reqTwoPaths.path_exact, undefined);
    assert.ok(
      reqTwoPaths.filters?.some(
        (f) =>
          f.field === 'path' &&
          f.op === 'in' &&
          f.values?.includes('/api/orders') &&
          f.values?.includes('/api/checkout'),
      ),
    );

    const afterRemove = removeFilterChip(twoPaths, twoPaths[0].id);
    assert.equal(afterRemove.length, twoPaths.length - 1);
  });

  it('compiles multi-select eq/neq on generic facet fields (service, country) as OR/not_in and normalizes case', () => {
    let chips = addCustomFilterChip([], 'method', 'eq', 'get');
    assert.equal(getFacetChipSelection(chips, 'method', 'GET'), 'include');
    // Toggling GET off matches the normalized chip added via lowercase custom filter
    chips = toggleFacetChip(chips, 'method', 'GET', 'include');
    assert.equal(chips.length, 0);

    chips = toggleFacetChip(chips, 'service', 'kubesight-ui', 'include');
    chips = toggleFacetChip(chips, 'service', 'kagent', 'include');
    chips = toggleFacetChip(chips, 'country', 'cn', 'exclude');
    chips = toggleFacetChip(chips, 'country', 'us', 'exclude');

    const req = buildBaseLogQueryRequest({
      ...DEFAULT_LOG_FILTER_STATE,
      chips,
    });
    assert.deepEqual(req.filters, [
      { field: 'service', op: 'in', values: ['kubesight-ui', 'kagent'] },
      { field: 'country', op: 'not_in', values: ['CN', 'US'] },
    ]);
    assert.equal(normalizeFilterChipValue('status_class', '5XX'), '5xx');
    assert.equal(normalizeFilterChipValue('country', 'cn'), 'CN');
  });

  it('validates custom filter inputs and parses step duration strings accurately', () => {
    assert.notEqual(validateCustomFilterInput('status', 'eq', 'abc'), null);
    assert.notEqual(validateCustomFilterInput('status', 'eq', '99'), null);
    assert.equal(validateCustomFilterInput('status', 'eq', '502'), null);
    assert.notEqual(validateCustomFilterInput('is_static', 'eq', 'yes'), null);
    assert.equal(validateCustomFilterInput('is_static', 'eq', 'FALSE'), null);
    assert.notEqual(validateCustomFilterInput('latency_ms', 'eq', '-5'), null);
    assert.equal(validateCustomFilterInput('latency_ms', 'eq', '250'), null);

    assert.equal(parseStepDurationMs('15s'), 15_000);
    assert.equal(parseStepDurationMs('5m'), 300_000);
    assert.equal(parseStepDurationMs('2h'), 7_200_000);
    assert.equal(parseStepDurationMs('1d'), 86_400_000);
    assert.equal(parseStepDurationMs('invalid'), null);
  });
});

describe('logsApi JSON property filter, formatters, and AI prompt builder', () => {
  it('filters log event JSON properties by key, value, and nested attrs cleanly', () => {
    const all = filterLogEventForJsonView(SAMPLE_EVENT, '');
    assert.equal(all.path, '/api/orders');
    assert.equal(all.request_id, 'req-abc-123');

    const byKey = filterLogEventForJsonView(SAMPLE_EVENT, 'upstream');
    assert.deepEqual(Object.keys(byKey).sort(), [
      'upstream_addr',
      'upstream_latency_ms',
      'upstream_status',
    ]);

    const byNestedAttr = filterLogEventForJsonView(SAMPLE_EVENT, 'cn-east');
    assert.deepEqual(byNestedAttr, { attrs: { region: 'cn-east' } });

    const noMatch = filterLogEventForJsonView(SAMPLE_EVENT, 'nonexistent_xyz_999');
    assert.deepEqual(noMatch, {});
  });

  it('builds structured HITL-safe AI prompts for both single log row and aggregate view', () => {
    const summary: LogSummaryResponse = {
      total: 420,
      ok_2xx: 390,
      redir_3xx: 5,
      err_4xx: 15,
      err_5xx: 10,
      error_rate_pct: 5.95,
      avg_latency_ms: 42.1,
      p50_latency_ms: 18.2,
      p95_latency_ms: 310.5,
      p99_latency_ms: 1420,
      unique_ips: 24,
      unique_paths: 19,
      start: '2026-12-07T08:00:00Z',
      end: '2026-12-07T09:00:00Z',
      compiled_query: '*',
      duration_ms: 3.1,
    };

    const viewPrompt = buildLogAiDiagnosePrompt(DEFAULT_LOG_FILTER_STATE, summary);
    assert.match(viewPrompt, /总计 420 次/);
    assert.match(viewPrompt, /错误率 5\.95%/);
    assert.match(viewPrompt, /人工审批门控/);

    const rowPrompt = buildLogAiDiagnosePrompt(DEFAULT_LOG_FILTER_STATE, summary, SAMPLE_EVENT);
    assert.match(rowPrompt, /POST \/api\/orders\?page=2/);
    assert.match(rowPrompt, /HTTP 502/);
    assert.match(rowPrompt, /req-abc-123/);
    assert.match(rowPrompt, /10\.43\.1\.12:8080/);
  });

  it('formats latency, facet percentages, nice Y-axis max, status pills, and bytes cleanly across boundary values', () => {
    assert.equal(formatLatencyMs(0), '0ms');
    assert.equal(formatLatencyMs(0.45), '0.45ms');
    assert.equal(formatLatencyMs(6), '6ms');
    assert.equal(formatLatencyMs(19.0), '19ms');
    assert.equal(formatLatencyMs(12.5), '13ms');
    assert.equal(formatLatencyMs(250.4), '250ms');
    assert.equal(formatLatencyMs(1520), '1.52s');
    assert.equal(formatLatencyMs(-1), '-');

    // Never round hits < totalHits up to 100% (e.g. 390/391 -> 99.7%, not 100%)
    assert.equal(formatFacetPct(99.74, 390, 391), '99.7%');
    assert.equal(formatFacetPct(99.99, 9999, 10000), '99.9%');
    assert.equal(formatFacetPct(0.26, 1, 391), '0.3%');
    assert.equal(formatFacetPct(100, 391, 391), '100%');
    assert.equal(formatFacetPct(23.24, 99, 426), '23%');

    // Friendly Nice Numbers Y-axis scale (0 / 50 / 100 for peak 89)
    assert.equal(computeNiceYAxisMax(0), 4);
    assert.equal(computeNiceYAxisMax(3), 4);
    assert.equal(computeNiceYAxisMax(23), 30);
    assert.equal(computeNiceYAxisMax(45), 50);
    assert.equal(computeNiceYAxisMax(89), 100);
    assert.equal(computeNiceYAxisMax(750), 800);

    assert.equal(formatStatusPill(200), '200 OK');
    assert.equal(formatStatusPill(502), '502 Bad GW');
    assert.equal(formatStatusPill(0), '-');
    assert.equal(formatBytesCompact(0), '0 B');
    assert.equal(formatBytesCompact(2048), '2.0 KiB');
  });
});
