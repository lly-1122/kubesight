#!/usr/bin/env node
/**
 * KubeSight 常驻 E2E 巡检（Playwright）。
 *
 * 设计：加载【目标站点的真实部署静态资源】（HTML/JS/CSS/字体），通过 Playwright 在浏览器网络层
 * 拦截并 mock 全部后端 API（/auth /api /prom /dispatcher /guard /headlamp），因此：
 *   - 无需登录凭据即可验证真实部署产物的字体/布局/交互；
 *   - 数据可确定性注入（错误降级、历史事件、超时等）以覆盖回归项。
 *
 * 用法：
 *   npm run test:e2e                         # 默认针对 http://192.168.1.150
 *   E2E_BASE_URL=http://localhost:4173 npm run test:e2e   # 针对本地 preview
 *   E2E_CHROME=/path/to/chrome npm run test:e2e           # 指定 Chrome 可执行文件
 *
 * 退出码：任一检查 FAIL → 1，全绿 → 0。失败截图写入系统临时目录（不落仓库）。
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = (process.env.E2E_BASE_URL || 'http://192.168.1.150').replace(/\/$/, '');
const SHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kubesight-e2e-'));
const VIEWPORTS = [
  { w: 1920, h: 1080, tag: '1920x1080' },
  { w: 1440, h: 900, tag: '1440x900' },
  { w: 1280, h: 720, tag: '1280x720' },
];

const launchOptions = () => {
  const o = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const candidates = [
    process.env.E2E_CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (found) o.executablePath = found;
  else o.channel = 'chrome';
  return o;
};

const iso = (ms) => new Date(ms).toISOString();
const now = Date.now();
const NS_LIST = ['biz-test', 'monitoring', 'demo-biz', 'kagent'].map((n, i) => ({ kind: 'Namespace', metadata: { name: n, uid: 'ns' + i, creationTimestamp: iso(now - 86400000) }, status: { phase: 'Active' } }));
const POD = { kind: 'Pod', metadata: { name: 'demo-biz-7d9', namespace: 'biz-test', uid: 'pod1', creationTimestamp: iso(now - 3600000) }, spec: { containers: [{ name: 'app', image: 'demo-biz:1.0' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'app', ready: true, restartCount: 0 }] } };
const CM = { kind: 'ConfigMap', metadata: { name: 'app-config', namespace: 'biz-test', uid: 'cm1', creationTimestamp: iso(now - 7200000) }, data: { 'app.properties': 'server.port=8080\nlog.level=info\nfeature.x=enabled' } };

const SESSIONS = [
  { id: 'q1', name: '排查 demo-biz 崩溃', user_id: 'e2e', agent_id: 'kagent__kagent__sre-orchestrator', created_at: iso(now - 600000), updated_at: iso(now - 120000), source: 'user' },
  { id: 'q2', name: '检查节点 CPU 水位', user_id: 'e2e', agent_id: 'kagent__kagent__sre-orchestrator', created_at: iso(now - 700000), updated_at: iso(now - 300000), source: 'user' },
  { id: 'a1', name: '告警 · NodeClockSkewDetected (monitoring)', user_id: 'e2e', agent_id: 'kagent__kagent__auto-ops-agent', created_at: iso(now - 800000), updated_at: iso(now - 60000), source: 'dispatcher' },
];
const AGENT = [
  { id: 'kagent__kagent__sre-orchestrator', agent: { metadata: { name: 'sre-orchestrator', namespace: 'kagent' } }, deploymentReady: true, tools: [] },
  { id: 'kagent__kagent__auto-ops-agent', agent: { metadata: { name: 'auto-ops-agent', namespace: 'kagent' } }, deploymentReady: true, tools: [] },
  { id: 'kagent__kagent__my-first-k8s-agent', agent: { metadata: { name: 'my-first-k8s-agent', namespace: 'kagent' } }, deploymentReady: true, tools: [] },
];
const ARCHIVE_EVENTS = [
  { uid: 'e1', namespace: 'biz-test', type: 'Warning', reason: 'BackOff', object: 'Pod/demo-biz', message: 'Back-off restarting failed container (CrashLoopBackOff)', count: 5, lastTimestamp: iso(now - 3600000), ts: Math.floor((now - 3600000) / 1000) },
  { uid: 'e2', namespace: 'monitoring', type: 'Warning', reason: 'NodeClockSkewDetected', object: 'Node/gpu-1', message: 'Clock skew detected', count: 2, lastTimestamp: iso(now - 7200000), ts: Math.floor((now - 7200000) / 1000) },
  { uid: 'e3', namespace: 'kagent', type: 'Normal', reason: 'Scheduled', object: 'Pod/agent', message: 'Scheduled', count: 1, lastTimestamp: iso(now - 900000), ts: Math.floor((now - 900000) / 1000) },
];

const json = (route, obj, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });

function headlampList(pathname) {
  const map = {
    '/api/v1/namespaces': NS_LIST,
    '/api/v1/pods': [POD],
    '/apis/apps/v1/deployments': [{ kind: 'Deployment', metadata: { name: 'demo-biz', namespace: 'biz-test', uid: 'd1', creationTimestamp: iso(now - 86400000) }, spec: { replicas: 1 }, status: { replicas: 1, readyReplicas: 1 } }],
    '/apis/batch/v1/cronjobs': [],
    '/api/v1/persistentvolumeclaims': [],
    '/api/v1/configmaps': [CM],
    '/api/v1/services': [],
    '/apis/networking.k8s.io/v1/ingresses': [],
    '/api/v1/events': [],
    '/api/v1/nodes': [{ kind: 'Node', metadata: { name: 'node-1', uid: 'n1', creationTimestamp: iso(now - 86400000) }, status: { conditions: [{ type: 'Ready', status: 'True' }], capacity: { cpu: '8', memory: '16Gi' } } }],
  };
  return map[pathname];
}

async function mockHandler(route) {
  const req = route.request();
  const url = new URL(req.url());
  const p = url.pathname;
  try {
    if (p === '/auth/status') return json(route, { authenticated: true, configured: true, username: 'e2e', totpRequired: false, idleTimeoutSeconds: 14400 });
    if (p === '/api/agents') return json(route, AGENT);
    if (p.startsWith('/api/sessions') && p.includes('/tasks')) return json(route, []);
    if (p.startsWith('/api/sessions')) return json(route, SESSIONS);
    if (p.startsWith('/api/a2a')) return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: 'data: {}\n\n' });
    if (p === '/prom/api/v1/alerts') return json(route, { status: 'success', data: { alerts: [{ labels: { alertname: 'DemoBusinessFiring', severity: 'warning', namespace: 'biz-test', business: 'true' }, state: 'firing', annotations: { summary: 'Demo business alert summary for e2e check' } }] } });
    if (p === '/prom/api/v1/query_range') {
      const q = url.searchParams.get('query') || '';
      const baseSec = Math.floor(now / 1000);
      const isNet = /node_network_/.test(q);
      const pts = Array.from({ length: 12 }, (_, idx) => [
        baseSec - (11 - idx) * 300,
        isNet ? String(18432 + idx * 1024) : String(12 + (idx % 4) * 3.2),
      ]);
      return json(route, { status: 'success', data: { result: [{ metric: {}, values: pts }] } });
    }
    if (p === '/prom/api/v1/query') {
      const q = url.searchParams.get('query') || '';
      if (/count by \(namespace\).*kube_pod_info/.test(q)) {
        return json(route, { status: 'success', data: { result: [
          { metric: { namespace: 'biz-test' }, value: [now / 1000, '9'] },
          { metric: { namespace: 'monitoring' }, value: [now / 1000, '7'] },
          { metric: { namespace: 'demo-biz' }, value: [now / 1000, '5'] },
          { metric: { namespace: 'kagent' }, value: [now / 1000, '3'] },
        ] } });
      }
      if (/kube_node_info/.test(q) && !/and on/.test(q)) {
        return json(route, { status: 'success', data: { result: [
          { metric: { node: 'node-1', internal_ip: '10.0.0.10' }, value: [now / 1000, '1'] },
        ] } });
      }
      if (/container_cpu_cfs_throttled_periods_total/.test(q)) {
        return json(route, { status: 'success', data: { result: [
          { metric: { namespace: 'biz-test', pod: 'demo-biz-7d9' }, value: [now / 1000, '0'] },
        ] } });
      }
      if (/by \(phase\)/.test(q)) return json(route, { status: 'success', data: { result: [{ metric: { phase: 'Running' }, value: [now / 1000, '12'] }] } });
      return json(route, { status: 'success', data: { result: [{ metric: {}, value: [now / 1000, '0'] }] } });
    }
    if (p.startsWith('/dispatcher/events/archive')) return json(route, { ok: true, range: '24h', count: ARCHIVE_EVENTS.length, events: ARCHIVE_EVENTS });
    if (p === '/dispatcher/alerts') return json(route, { alerts: [], cooldown_seconds: 300 });
    if (p === '/dispatcher/am/alerts') {
      return json(route, {
        ok: true,
        alerts: [{
          fingerprint: 'fp-e2e-1',
          alertname: 'DemoBusinessFiring',
          severity: 'warning',
          cluster: 'main',
          namespace: 'biz-test',
          pod: 'demo-biz-7d9',
          service: 'demo-biz',
          state: 'active',
          silencedBy: [],
          inhibitedBy: [],
          startsAt: iso(now - 3600000),
          updatedAt: iso(now - 60000),
          endsAt: iso(now + 300000),
          summary: 'Demo business alert summary for e2e check',
          description: 'Container restarts detected',
          labels: { alertname: 'DemoBusinessFiring', severity: 'warning', namespace: 'biz-test', pod: 'demo-biz-7d9' },
          annotations: { summary: 'Demo business alert summary for e2e check' },
          promql: 'kube_pod_container_status_restarts_total > 0',
          claimedBy: '',
          claimedAt: null,
          ackedBy: '',
          ackedAt: null,
          timeline: [],
        }],
      });
    }
    if (p === '/dispatcher/am/silences') return json(route, { ok: true, silences: [] });
    if (p === '/dispatcher/channels') return json(route, { ok: true, channels: [], envTelegramConfigured: false });
    if (p === '/dispatcher/channels/logs') return json(route, { ok: true, logs: [], stats24h: { total: 0, ok: 0, fail: 0 } });
    if (p === '/dispatcher/templates') {
      return json(route, {
        ok: true,
        templates: [
          { id: 'tpl-dingtalk-card', name: '钉钉 ActionCard 告警', channelType: 'dingtalk', format: 'ActionCard', title: '【{{severity_cn}}】{{alertname}}', body: '{{summary}}', builtin: true, enabled: true },
        ],
      });
    }
    if (p.startsWith('/dispatcher/drill')) return json(route, { ok: true, pods: [] });
    if (p.startsWith('/prom/api/v1/label/')) return json(route, { status: 'success', data: ['up', 'node_cpu_seconds_total', 'container_cpu_usage_seconds_total'] });
    if (p.startsWith('/guard/')) return json(route, { ok: true, mode: 'standard', remainingSeconds: 0, limits: {} });
    if (p === '/aegis/status') {
      return json(route, {
        installed: true,
        running: false,
        healthy: false,
        version: null,
        startedAt: null,
        memoryMiB: 0,
        cpuPercent: 0,
        port: 5200,
        bootstrapped: null,
        dataDir: '/opt/aegisops-data',
        transition: null,
        lastError: null,
        tokenConfigured: true,
        eventStats: { total: 1, pending: 1, triaged: 0, highOrCritical: 1, confirmedAttacks: 0, lastScanAt: iso(now - 30000) },
      });
    }
    if (p === '/aegis/events') {
      return json(route, {
        ok: true,
        events: [{
          id: 'sec-e2e-1',
          fingerprint: 'fp-e2e',
          ruleId: 'sqli_probe',
          attackType: 'sqli',
          title: '【演练】SQL 注入探测',
          severity: 'high',
          mitreTactic: 'TA0001 / T1190',
          srcIp: '203.0.113.45',
          target: '/api/orders',
          sourcePod: 'demo-business/web',
          hits: 14,
          samples: ['GET /api/orders?id=1%27%20OR%201=1--'],
          suggestion: '核查业务接口并在网关限流',
          simulated: true,
          status: 'pending',
          firstSeen: iso(now - 60000),
          lastSeen: iso(now - 30000),
          triage: null,
          aegisSessionId: null,
          aegisCaseId: null,
        }],
        stats: { total: 1, pending: 1, triaged: 0, highOrCritical: 1, confirmedAttacks: 0, lastScanAt: iso(now - 30000) },
      });
    }
    if (p === '/aegis/cases') return json(route, { ok: true, engineRunning: false, cases: [] });
    if (p.startsWith('/aegis/')) return json(route, { ok: true });
    if (p === '/core/v1/logs/schema') {
      return json(route, {
        schema_version: 'v1',
        stream_fields: ['host_id', 'source_type'],
        filterable_fields: ['host_id', 'source_type', 'host', 'method', 'path', 'status', 'status_class', 'client_ip', 'service', 'request_id'],
        facet_fields: ['path', 'status_class', 'method', 'host', 'client_ip', 'host_id', 'source_type', 'status', 'level'],
        group_by_fields: ['status_class', 'method', 'host_id', 'source_type', 'level', 'host'],
        filter_operators: ['eq', 'neq', 'prefix', 'not_prefix', 'contains', 'not_contains', 'in', 'not_in'],
        default_facets: ['path', 'status_class', 'method', 'host', 'client_ip', 'host_id', 'source_type'],
        default_noise_rules: {
          static_prefixes: ['/assets/', '/static/'],
          static_extensions: ['.js', '.css', '.png', '.woff2'],
          poll_exact_paths: ['/auth/status', '/prom/api/v1/query'],
          poll_prefixes: ['/headlamp/clusters/', '/core/v1/logs/'],
          readonly_post_poll_paths: ['/core/v1/logs/query'],
          safe_methods_only: ['GET', 'HEAD', 'OPTIONS'],
        },
        limits: { max_query_limit: 1000, max_query_offset: 100000, max_query_range_sec: 2592000, max_facet_limit: 50 },
      });
    }
    if (p === '/core/v1/logs/summary') {
      return json(route, {
        total: 320,
        ok_2xx: 302,
        redir_3xx: 4,
        err_4xx: 11,
        err_5xx: 3,
        error_rate_pct: 4.38,
        avg_latency_ms: 28.4,
        p50_latency_ms: 14.2,
        p95_latency_ms: 145.6,
        p99_latency_ms: 620.0,
        unique_ips: 8,
        unique_paths: 14,
        start: iso(now - 3600000),
        end: iso(now),
        compiled_query: '-is_static:="true" -is_internal_poll:="true"',
        duration_ms: 3.1,
      });
    }
    if (p === '/core/v1/logs/hits') {
      const buckets = Array.from({ length: 12 }, (_, idx) => iso(now - (11 - idx) * 300000));
      return json(route, {
        step: '5m',
        group_by: 'status_class',
        total: 320,
        series: [
          { key: '2xx', fields: { status_class: '2xx' }, timestamps: buckets, values: [18, 24, 21, 30, 28, 35, 22, 26, 29, 25, 20, 24], total: 302 },
          { key: '4xx', fields: { status_class: '4xx' }, timestamps: buckets, values: [0, 1, 0, 2, 1, 3, 0, 1, 1, 0, 1, 1], total: 11 },
          { key: '5xx', fields: { status_class: '5xx' }, timestamps: buckets, values: [0, 0, 0, 1, 0, 2, 0, 0, 0, 0, 0, 0], total: 3 },
        ],
        start: iso(now - 3600000),
        end: iso(now),
        compiled_query: '-is_static:="true" -is_internal_poll:="true"',
        duration_ms: 2.2,
      });
    }
    if (p === '/core/v1/logs/facets') {
      return json(route, {
        total_hits: 320,
        facets: [
          {
            field: 'path',
            values: [
              { value: '/api/agents', hits: 140, pct: 43.75 },
              { value: '/api/sessions', hits: 95, pct: 29.69 },
              { value: '/api/orders', hits: 32, pct: 10.0 },
            ],
          },
          {
            field: 'status_class',
            values: [
              { value: '2xx', hits: 302, pct: 94.38 },
              { value: '4xx', hits: 11, pct: 3.44 },
              { value: '5xx', hits: 3, pct: 0.94 },
            ],
          },
          {
            field: 'method',
            values: [
              { value: 'GET', hits: 280, pct: 87.5 },
              { value: 'POST', hits: 40, pct: 12.5 },
            ],
          },
          {
            field: 'client_ip',
            values: [{ value: '10.42.0.1', hits: 290, pct: 90.63 }],
          },
        ],
        start: iso(now - 3600000),
        end: iso(now),
        compiled_query: '-is_static:="true" -is_internal_poll:="true"',
        duration_ms: 4.5,
      });
    }
    if (p === '/core/v1/logs/query') {
      return json(route, {
        items: [
          {
            timestamp: iso(now - 15000),
            host_id: 'k3s-main',
            source_type: 'nginx_access',
            host: 'kubesight.local',
            method: 'POST',
            path: '/api/orders',
            query_string: 'dryRun=false',
            status: 502,
            status_class: '5xx',
            latency_ms: 812.4,
            client_ip: '10.42.0.1',
            level: 'error',
            message: 'POST /api/orders 502 812.4ms',
            bytes_sent: 512,
            request_id: 'req-e2e-502',
            upstream_addr: '10.43.0.21:8080',
            upstream_status: '502',
            upstream_latency_ms: 810.1,
            service: 'kubesight-ui',
            is_static: false,
            is_internal_poll: false,
          },
          {
            timestamp: iso(now - 45000),
            host_id: 'k3s-main',
            source_type: 'nginx_access',
            host: 'kubesight.local',
            method: 'GET',
            path: '/api/agents',
            status: 200,
            status_class: '2xx',
            latency_ms: 11.2,
            client_ip: '10.42.0.1',
            level: 'info',
            message: 'GET /api/agents 200 11.2ms',
            bytes_sent: 4096,
            request_id: 'req-e2e-200',
            service: 'kubesight-ui',
            is_static: false,
            is_internal_poll: false,
          },
        ],
        count: 2,
        has_more: false,
        limit: 100,
        offset: 0,
        start: iso(now - 3600000),
        end: iso(now),
        compiled_query: '-is_static:="true" -is_internal_poll:="true" | sort by (_time desc)',
        duration_ms: 2.9,
      });
    }
    if (p.startsWith('/headlamp/clusters/main')) {
      const sub = p.slice('/headlamp/clusters/main'.length) || '/';
      const list = headlampList(sub);
      if (list) return json(route, { items: list });
      return json(route, { items: [] });
    }
    return json(route, {});
  } catch (e) {
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  }
}

const RESULTS = [];
function record(group, name, pass, detail = '') {
  RESULTS.push({ group, name, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  [${group}] ${name}${detail ? ' — ' + detail : ''}`);
}

async function newPage(browser, viewport, routeExtra) {
  const ctx = await browser.newContext({ viewport: { width: viewport.w, height: viewport.h } });
  const extFonts = [];
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    const p = new URL(u).pathname;
    if (/^https?:/.test(u) && !u.includes(new URL(BASE).host) && /fonts\.googleapis|fonts\.gstatic|\.(woff2?|ttf|otf)(\?|$)/.test(u)) { extFonts.push(u); return route.abort(); }
    if (['/auth/', '/api/', '/prom/', '/dispatcher/', '/guard/', '/headlamp/', '/aegis/', '/core/'].some((x) => p.startsWith(x)) || p === '/auth/status') {
      return routeExtra ? routeExtra(route, p) : mockHandler(route);
    }
    return route.continue();
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  return { ctx, page, errs, extFonts };
}

const documentMetrics = (page) => page.evaluate(() => ({
  docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  bodyFont: getComputedStyle(document.body).fontFamily,
}));

async function run() {
  console.log(`\n=== KubeSight E2E smoke ===\n  target: ${BASE}\n  screenshots: ${SHOT_DIR}\n`);
  const browser = await chromium.launch(launchOptions());
  const pages = [
    ['/#/overview', 'overview'],
    ['/#/alerts', 'alerts'],
    ['/#/metrics', 'metrics'],
    ['/#/logs', 'logs'],
    ['/#/chat', 'chat'],
    ['/#/cluster', 'cluster'],
    ['/#/approvals', 'approvals'],
    ['/#/security', 'security'],
  ];

  for (const vp of VIEWPORTS) {
    // ---- 渲染/错误/溢出/字体（四页） ----
    for (const [route, name] of pages) {
      const { ctx, page, errs, extFonts } = await newPage(browser, vp);
      try {
        await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(2600);
        const m = await documentMetrics(page);
        const navFont = await page.evaluate(() => { const el = document.querySelector('nav button, aside nav button, aside button'); return el ? getComputedStyle(el).fontFamily : ''; });
        const themeAnchorVisible = await page.evaluate(() => document.body.innerText.length > 20);
        record(`${vp.tag} ${name}`, '页面渲染', themeAnchorVisible, 'body has content');
        record(`${vp.tag} ${name}`, 'console.error=0 & pageerror=0', errs.length === 0, errs.slice(0, 2).join(' | '));
        record(`${vp.tag} ${name}`, '无页面级横向滚动', !m.docOverflow);
        record(`${vp.tag} ${name}`, '字体统一(Noto, 导航非等宽) & 无外网字体', /Noto Sans SC/.test(m.bodyFont) && !/JetBrains/.test(navFont) && extFonts.length === 0, `nav=${navFont.split(',')[0]}`);

        if (name === 'overview') {
          const card = await page.evaluate(() => {
            const btns = [...document.querySelectorAll('button[title*="命名空间 Pod"]')];
            const cont = btns[0] ? btns[0].closest('.overflow-hidden') : null;
            const cb = cont ? cont.getBoundingClientRect().bottom : null;
            const clipped = btns.filter((b) => { const r = b.getBoundingClientRect(); return cb != null && r.bottom > cb + 1; }).length;
            return { count: btns.length, clipped };
          });
          record(`${vp.tag} overview`, '命名空间负载分布无裁切(≤Top5, 无半行)', card.count >= 4 && card.count <= 5 && card.clipped === 0, `items=${card.count}, clipped=${card.clipped}`);

          if (vp.w >= 1440) {
            const view1Audit = await page.evaluate(() => {
              const cards = [...document.querySelectorAll('.ks-dash-card')];
              const cardOverflow = [];
              for (const c of cards) {
                const body = c.querySelector('.min-h-0.flex-1');
                if (body && body.scrollHeight > body.clientHeight + 2) {
                  cardOverflow.push(`frame:${body.scrollHeight}>${body.clientHeight}`);
                }
                const scrollables = [...c.querySelectorAll('.overflow-y-auto')];
                for (const s of scrollables) {
                  if (s.scrollHeight > s.clientHeight + 2) {
                    cardOverflow.push(`scroll:${s.scrollHeight}>${s.clientHeight}`);
                  }
                }
              }
              const statCards = [...document.querySelectorAll('[data-widget-viz="stat"]')];
              const statHeights = statCards.map((el) => Math.round(el.closest('.ks-dash-card')?.getBoundingClientRect().height || el.getBoundingClientRect().height));
              const statHasPlaceholder = statCards.some((el) => el.innerText.includes('--'));
              const quickBtns = [...document.querySelectorAll('button')].filter((b) =>
                ['集群全面巡检', 'biz-test 核查', '控制面自检', 'Warning 风险梳理'].some((t) => b.innerText.includes(t)),
              );
              const agentsCard = quickBtns[0]?.closest('.ks-dash-card');
              const agentsBottom = agentsCard ? agentsCard.getBoundingClientRect().bottom : 0;
              const quickClipped = quickBtns.filter((b) => b.getBoundingClientRect().bottom > agentsBottom + 1).length;
              return {
                cardCount: cards.length,
                cardOverflow,
                statCount: statCards.length,
                statHeights,
                statHasPlaceholder,
                quickCount: quickBtns.length,
                quickClipped,
              };
            });
            record(
              `${vp.tag} overview`,
              '总览视图全部卡片零裁切(scrollHeight<=clientHeight+2)',
              view1Audit.cardCount === 9 && view1Audit.cardOverflow.length === 0 && view1Audit.quickCount === 4 && view1Audit.quickClipped === 0,
              `cards=${view1Audit.cardCount}, overflow=${view1Audit.cardOverflow.join(',') || 'none'}, quick=${view1Audit.quickCount}(clipped=${view1Audit.quickClipped})`,
            );
            record(
              `${vp.tag} overview`,
              '第二行健康状态卡高度<105px且数据有效',
              view1Audit.statCount === 4 && view1Audit.statHeights.every((h) => h >= 72 && h < 105) && !view1Audit.statHasPlaceholder,
              `heights=${view1Audit.statHeights.join('/')}, placeholder=${view1Audit.statHasPlaceholder}`,
            );

            // 验证 + 新建 按钮与 ⋯ 菜单可用
            const newBtn = page.getByRole('button', { name: '新建', exact: true });
            const newVisible = await newBtn.isVisible();
            let createFlowOk = false;
            if (newVisible) {
              await newBtn.click();
              await page.waitForTimeout(250);
              const inputVisible = await page.getByPlaceholder('输入视图名称').isVisible();
              if (inputVisible) {
                await page.getByPlaceholder('输入视图名称').press('Escape');
                await page.waitForTimeout(150);
              }
              const moreBtn = page.getByRole('button', { name: '仪表盘更多操作' });
              await moreBtn.click();
              await page.waitForTimeout(200);
              const menuVisible = await page.getByRole('menuitem', { name: /自定义布局/ }).isVisible();
              if (menuVisible) await page.keyboard.press('Escape');
              createFlowOk = inputVisible && menuVisible;
            }
            record(`${vp.tag} overview`, '+新建与⋯更多菜单链路可用', newVisible && createFlowOk);

            // 切换到「性能与容量预警」视图校验细节
            await page.getByRole('tab', { name: '性能与容量预警' }).click();
            await page.waitForTimeout(1800);
            const capAudit = await page.evaluate(() => {
              const cards = [...document.querySelectorAll('.ks-dash-card')];
              const cardOverflow = [];
              for (const c of cards) {
                const body = c.querySelector('.min-h-0.flex-1');
                if (body && body.scrollHeight > body.clientHeight + 2) {
                  cardOverflow.push(`${body.scrollHeight}>${body.clientHeight}`);
                }
              }
              const netCard = cards.find((c) => c.innerText.includes('节点网络吞吐速率'));
              const netHasUnit = netCard ? /[KM]B\/s/.test(netCard.innerHTML) : false;
              const throttleCard = cards.find((c) => c.innerText.includes('容器 CPU 限流率 Top 5'));
              let zeroBarWidth = -1;
              if (throttleCard) {
                const zeroBar = throttleCard.querySelector('.bg-\\[var\\(--ks-track\\)\\] > div');
                if (zeroBar) zeroBarWidth = Math.round(zeroBar.getBoundingClientRect().width);
              }
              const nodeCard = cards.find((c) => c.innerText.includes('节点水位对比'));
              const nodeCardH = nodeCard ? Math.round(nodeCard.getBoundingClientRect().height) : 0;
              return {
                cardCount: cards.length,
                cardOverflow,
                netHasUnit,
                zeroBarWidth,
                nodeCardH,
              };
            });
            record(
              `${vp.tag} capacity`,
              '性能与容量预警视图零裁切+网络单位+0%进度条宽度为0',
              capAudit.cardCount === 9 && capAudit.cardOverflow.length === 0 && capAudit.netHasUnit && capAudit.zeroBarWidth === 0 && capAudit.nodeCardH > 0 && capAudit.nodeCardH < 150,
              `cards=${capAudit.cardCount}, overflow=${capAudit.cardOverflow.length}, netUnit=${capAudit.netHasUnit}, zeroBarW=${capAudit.zeroBarWidth}, nodeH=${capAudit.nodeCardH}`,
            );
          }
        }
        if (name === 'chat') {
          const cat = page.getByTestId('session-cat-toggle');
          const hasToggle = (await cat.count()) > 0;
          let toggleOK = false;
          if (hasToggle) {
            await cat.getByRole('button', { name: /告警/ }).click();
            await page.waitForTimeout(400);
            const alertShown = (await page.getByText('NodeClockSkewDetected', { exact: false }).count()) > 0;
            await cat.getByRole('button', { name: /问答/ }).click();
            await page.waitForTimeout(300);
            const qaShown = (await page.getByText('检查节点 CPU 水位', { exact: false }).count()) > 0;
            toggleOK = alertShown && qaShown;
          }
          record(`${vp.tag} chat`, '问答/告警切换', toggleOK);
          const composer = await page.locator('textarea').count();
          record(`${vp.tag} chat`, '输入框/发送控件存在(停止态可复位结构)', composer > 0);
        }
        if (name === 'cluster') {
          const tabs = page.locator('button.whitespace-nowrap');
          const n = await tabs.count();
          const boxes = [];
          for (let i = 0; i < n; i++) { const b = await tabs.nth(i).boundingBox(); if (b) boxes.push(b); }
          const rows = new Set(boxes.map((b) => Math.round(b.y))).size;
          record(`${vp.tag} cluster`, '10个英文Tab单行无裁切', n === 10 && rows === 1, `tabs=${n}, rows=${rows}`);
          // Events 24h 历史切换 + 徽章同步
          let eventsOK = false;
          try {
            await page.getByRole('button', { name: /^Events/ }).first().click();
            await page.waitForTimeout(300);
            await page.getByTestId('session-cat-toggle').count().catch(() => 0);
            const seg = page.getByRole('button', { name: '24h', exact: true });
            await seg.first().click();
            await page.waitForTimeout(800);
            const evTabText = await page.getByRole('button', { name: /^Events/ }).first().innerText();
            const badgeHas3 = /\b3\b/.test(evTabText) || evTabText.includes(String(ARCHIVE_EVENTS.length));
            const listShows = (await page.getByText('CrashLoopBackOff', { exact: false }).count()) > 0 || (await page.getByText('BackOff', { exact: false }).count()) > 0;
            eventsOK = badgeHas3 && listShows;
          } catch (e) { eventsOK = false; }
          record(`${vp.tag} cluster`, 'Events 24h 历史切换+徽章同步', eventsOK);
          // ConfigMap YAML/JSON 切换（行内 YAML 按钮打开 spec 视图，再在抽屉内切 JSON）
          let cmOK = false;
          try {
            await page.getByRole('button', { name: /^Config/ }).first().click();
            await page.waitForTimeout(500);
            const row = page.locator('tr', { hasText: 'app-config' }).first();
            await row.getByRole('button', { name: 'YAML', exact: true }).click();
            await page.waitForTimeout(800);
            const specMarker = (await page.getByText('已自动隐藏冗余 managedFields 字段', { exact: false }).count()) > 0;
            const drawer = page.locator('div.fixed.inset-0').last();
            const jsonBtn = drawer.getByRole('button', { name: 'JSON', exact: true });
            const hasJson = (await jsonBtn.count()) > 0;
            if (hasJson) await jsonBtn.first().click({ timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(300);
            const content = (await page.getByText('app.properties', { exact: false }).count()) > 0 || (await drawer.locator('pre, code').count()) > 0;
            cmOK = specMarker && hasJson && content;
          } catch (e) { cmOK = false; }
          record(`${vp.tag} cluster`, 'ConfigMap 详情 YAML/JSON 切换无遮挡', cmOK);
        }
      } catch (e) {
        record(`${vp.tag} ${name}`, '页面异常', false, e.message);
      } finally {
        try { await page.screenshot({ path: path.join(SHOT_DIR, `${vp.tag}_${name}.png`) }); } catch {}
        await ctx.close();
      }
    }
  }

  // ---- 接口挂起 8s 超时恢复 + 轮询不卡死 ----
  {
    const vp = VIEWPORTS[0];
    const { ctx, page } = await newPage(browser, vp, async (route, p) => {
      if (p === '/headlamp/clusters/main/apis/apps/v1/deployments') {
        await new Promise((r) => setTimeout(r, 9000)); // 超过 apiJson 8s 超时
        return json(route, { items: [] });
      }
      return mockHandler(route);
    });
    let recovered = false;
    try {
      await page.goto(BASE + '/#/cluster', { waitUntil: 'domcontentloaded' });
      const start = Date.now();
      let tabsVisible = false;
      let sawLoading = false;
      while (Date.now() - start < 13000) {
        if ((await page.locator('button.whitespace-nowrap').count()) === 10) tabsVisible = true;
        const loading = (await page.getByText('正在通过集群网关同步', { exact: false }).count()) > 0;
        if (loading) sawLoading = true;
        if (tabsVisible && !loading) break;
        await page.waitForTimeout(400);
      }
      record('timeout', '接口挂起 8s 超时恢复 + 轮询不卡死', tabsVisible, `tabs=${tabsVisible}, sawLoading=${sawLoading}`);
    } catch (e) {
      record('timeout', '接口挂起 8s 超时恢复 + 轮询不卡死', false, e.message);
    } finally { await ctx.close(); }
  }

  // ---- 指标查询台稀疏 topk 悬停对齐与无残影回归（折线图 / 柱状图真实鼠标轨迹） ----
  {
    const vp = VIEWPORTS[0];
    const baseSec = Math.floor(now / 1000);
    const fullPts = (offset) => Array.from({ length: 40 }, (_, idx) => [baseSec - (39 - idx) * 60, String((0.006 + offset + (idx % 3) * 0.001).toFixed(4))]);
    const rightOnlyPts = (offset) => Array.from({ length: 3 }, (_, idx) => [baseSec - (2 - idx) * 60, String((0.005 + offset).toFixed(4))]);
    const { ctx, page, errs } = await newPage(browser, vp, async (route, p) => {
      if (p === '/prom/api/v1/query_range') {
        return json(route, {
          status: 'success',
          data: {
            result: [
              { metric: { pod: 'frontend-a' }, values: fullPts(0.004) },
              { metric: { pod: 'currency-b' }, values: fullPts(0.002) },
              { metric: { pod: 'checkout-c' }, values: fullPts(0.001) },
              { metric: { pod: 'transient-d' }, values: rightOnlyPts(0.0005) },
              { metric: { pod: 'transient-e' }, values: rightOnlyPts(0.0002) },
            ],
          },
        });
      }
      return mockHandler(route);
    });
    try {
      await page.goto(BASE + '/#/metrics', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2000);

      const svg = page.locator('[data-testid="explorer-chart-svg"]').first();
      await svg.scrollIntoViewIfNeeded();
      const box = await svg.boundingBox();
      let alignOk = false;
      let detail = '';
      if (box) {
        const leftMouseX = box.x + box.width * 0.3;
        const rightMouseX = box.x + box.width * 0.96;
        const midY = box.y + box.height * 0.5;

        // 1) Line mode: left has 3 aligned dots, right has 5 aligned dots (no frozen dots!)
        await page.mouse.move(leftMouseX, midY);
        await page.waitForTimeout(200);
        const lineLeft = await page.evaluate(() => {
          const line = document.querySelector('[data-testid="explorer-crosshair"]');
          const dots = [...document.querySelectorAll('[data-testid="explorer-hover-dot"]')];
          const lx = line ? Number(line.getAttribute('x1')) : -1;
          const lineRect = line ? line.getBoundingClientRect() : null;
          const allAligned = dots.length > 0 && dots.every((d) => Math.abs(Number(d.getAttribute('cx')) - lx) < 0.5);
          return { lx, dotCount: dots.length, allAligned, lineClientX: lineRect ? lineRect.left : -1 };
        });

        await page.mouse.move(rightMouseX, midY);
        await page.waitForTimeout(200);
        const lineRight = await page.evaluate(() => {
          const line = document.querySelector('[data-testid="explorer-crosshair"]');
          const dots = [...document.querySelectorAll('[data-testid="explorer-hover-dot"]')];
          const lx = line ? Number(line.getAttribute('x1')) : -1;
          const lineRect = line ? line.getBoundingClientRect() : null;
          const allAligned = dots.length > 0 && dots.every((d) => Math.abs(Number(d.getAttribute('cx')) - lx) < 0.5);
          return { lx, dotCount: dots.length, allAligned, lineClientX: lineRect ? lineRect.left : -1 };
        });

        // 2) Stacked bar mode: crosshair tracks cursor & tooltip shows 合计 + exact series count
        await page.getByRole('button', { name: '柱状图' }).click();
        await page.waitForTimeout(250);
        await page.mouse.move(leftMouseX, midY);
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, 'metrics_hover_left.png') });
        const barLeft = await page.evaluate(() => {
          const tip = document.querySelector('[data-testid="explorer-tooltip"]');
          const rows = tip ? tip.querySelectorAll('.justify-between.gap-2').length - 1 : 0;
          const hasTotal = tip ? tip.textContent.includes('合计') : false;
          return { rows, hasTotal };
        });
        await page.mouse.move(rightMouseX, midY);
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, 'metrics_hover_right.png') });
        const barRight = await page.evaluate(() => {
          const tip = document.querySelector('[data-testid="explorer-tooltip"]');
          const rows = tip ? tip.querySelectorAll('.justify-between.gap-2').length - 1 : 0;
          const hasTotal = tip ? tip.textContent.includes('合计') : false;
          return { rows, hasTotal };
        });

        const leftCursorErr = Math.abs(lineLeft.lineClientX - leftMouseX);
        const rightCursorErr = Math.abs(lineRight.lineClientX - rightMouseX);
        alignOk =
          lineLeft.allAligned &&
          lineRight.allAligned &&
          lineLeft.dotCount === 3 &&
          lineRight.dotCount === 5 &&
          barLeft.hasTotal &&
          barLeft.rows === 3 &&
          barRight.hasTotal &&
          barRight.rows === 5 &&
          leftCursorErr < 25 &&
          rightCursorErr < 25 &&
          errs.length === 0;
        detail = `line(L=${lineLeft.dotCount}/err=${leftCursorErr.toFixed(1)}px, R=${lineRight.dotCount}/err=${rightCursorErr.toFixed(1)}px), bar(L=${barLeft.rows}, R=${barRight.rows})`;
      }
      record('metrics-hover', '稀疏topk柱状图悬停精准对齐且无右侧滞留圆点', alignOk, detail);
    } catch (e) {
      record('metrics-hover', '稀疏topk柱状图悬停精准对齐且无右侧滞留圆点', false, e.message);
    } finally {
      await ctx.close();
    }
  }

  // ---- 告警中心交互 + 多渠道弹窗 + 指挥大屏全流程实测 ----
  {
    const vp = VIEWPORTS[0];
    const { ctx, page, errs } = await newPage(browser, vp);
    try {
      await page.goto(BASE + '/#/alerts', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1800);
      await page.getByRole('button', { name: '新建通知路径' }).click();
      await page.waitForTimeout(300);
      const modalVisible = (await page.getByText('新建多渠道告警路径').count()) > 0;
      await page.getByRole('button', { name: '取消' }).click();
      await page.waitForTimeout(200);

      await page.getByRole('button', { name: '监控指挥大屏' }).click();
      await page.waitForTimeout(500);
      const ccVisible = (await page.getByText('KubeSight 监控指挥中心').count()) > 0 && (await page.getByText('综合健康度').count()) > 0;
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      record('alerts-flow', '告警中心新建路径弹窗与监控指挥大屏交互正常', modalVisible && ccVisible && errs.length === 0, `modal=${modalVisible}, cc=${ccVisible}, errs=${errs.length}`);
    } catch (e) {
      record('alerts-flow', '告警中心新建路径弹窗与监控指挥大屏交互正常', false, e.message);
    } finally {
      await ctx.close();
    }
  }

  // ---- 日志洞察三区联动实测（降噪开关、分面联动、表格展开 JSON 与属性搜索） ----
  {
    const vp = VIEWPORTS[0];
    const seenPayloads = [];
    const { ctx, page, errs } = await newPage(browser, vp, async (route, p) => {
      if (p === '/core/v1/logs/query' && route.request().method() === 'POST') {
        try {
          seenPayloads.push(JSON.parse(route.request().postData() || '{}'));
        } catch {}
      }
      return mockHandler(route);
    });
    try {
      await page.goto(BASE + '/#/logs', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1600);

      const hasAll3Zones =
        (await page.getByTestId('log-facet-rail').count()) > 0 &&
        (await page.getByTestId('log-hits-chart').count()) > 0 &&
        (await page.getByTestId('log-events-table').count()) > 0;

      const initialQueryCount = seenPayloads.length;
      const initialPayload = seenPayloads[0] || {};
      const noiseDefaultOn =
        initialPayload.exclude_static === true && initialPayload.exclude_internal_poll === true;

      // Click a facet value in Zone 1 -> should create active filter chip & trigger re-query with path_exact
      await page.getByTestId('log-facet-rail').getByRole('button', { name: '/api/orders', exact: true }).click();
      await page.waitForTimeout(600);
      const chipVisible = (await page.getByTestId('active-filter-chip').count()) === 1;
      const afterFacet = seenPayloads[seenPayloads.length - 1] || {};
      const facetLinked = afterFacet.path_exact === '/api/orders';

      // Toggle exclude_static chip OFF -> should send exclude_static: false
      await page.getByTestId('chip-exclude-static').click();
      await page.waitForTimeout(600);
      const afterNoiseToggle = seenPayloads[seenPayloads.length - 1] || {};
      const noiseToggled = afterNoiseToggle.exclude_static === false;

      // Switch to stacked bar mode -> first bar must stay inside plot area (>= padL=44)
      await page.getByTestId('log-hits-chart').getByRole('button', { name: '柱状' }).click();
      await page.waitForTimeout(200);
      const firstBarX = Number(
        await page.locator('svg[data-testid="log-hits-svg"] rect').first().getAttribute('x'),
      );
      const barClean = Number.isFinite(firstBarX) && firstBarX >= 44;

      // Brush-to-zoom drag on chart -> must emit custom ISO start/end window
      const beforeBrush = seenPayloads.length;
      const svgBox = await page.getByTestId('log-hits-svg').boundingBox();
      await page.mouse.move(svgBox.x + svgBox.width * 0.25, svgBox.y + svgBox.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(svgBox.x + svgBox.width * 0.65, svgBox.y + svgBox.height * 0.5, { steps: 5 });
      await page.mouse.up();
      await page.waitForTimeout(500);
      const afterBrush = seenPayloads[seenPayloads.length - 1] || {};
      const brushLinked =
        seenPayloads.length > beforeBrush &&
        typeof afterBrush.start === 'string' &&
        afterBrush.start.includes('T') &&
        typeof afterBrush.end === 'string' &&
        afterBrush.end.includes('T');

      // Custom filter popover validation: invalid status rejected, valid status accepted
      await page.getByTestId('add-filter-btn').click();
      await page.waitForTimeout(150);
      const form = page.locator('form').filter({ hasText: '新建结构化筛选' });
      await form.locator('select').nth(0).selectOption('status');
      await form.locator('select').nth(1).selectOption('eq');
      await form.locator('input').fill('abc');
      await form.getByRole('button', { name: '应用' }).click();
      await page.waitForTimeout(150);
      const invalidRejected = (await form.locator('[role="alert"]').count()) === 1;
      await form.locator('input').fill('502');
      await form.getByRole('button', { name: '应用' }).click();
      await page.waitForTimeout(400);
      const afterCustom = seenPayloads[seenPayloads.length - 1] || {};
      const customAccepted = Array.isArray(afterCustom.statuses) && afterCustom.statuses.includes(502);

      // Expand first log row & verify JSON detail + property search
      await page.getByTestId('log-event-row').first().click();
      await page.waitForTimeout(300);
      const detail = page.getByTestId('log-row-detail');
      const detailVisible = (await detail.count()) === 1 && (await detail.getByText('req-e2e-502', { exact: false }).count()) > 0;
      await detail.getByPlaceholder('搜索 JSON 属性名或值...').fill('upstream_addr');
      await page.waitForTimeout(200);
      const propFiltered = (await detail.getByText('10.43.0.21:8080', { exact: false }).count()) > 0;

      record(
        'logs-linkage',
        '日志洞察三区联动、单次首屏请求、柱状图无遮挡、框选缩放、自定义校验与 JSON 检索正常',
        hasAll3Zones &&
          initialQueryCount === 1 &&
          noiseDefaultOn &&
          chipVisible &&
          facetLinked &&
          noiseToggled &&
          barClean &&
          brushLinked &&
          invalidRejected &&
          customAccepted &&
          detailVisible &&
          propFiltered &&
          errs.length === 0,
        `zones=${hasAll3Zones}, initCalls=${initialQueryCount}, noiseDefault=${noiseDefaultOn}, facetLinked=${facetLinked}, noiseOff=${noiseToggled}, barX=${firstBarX}, brush=${brushLinked}, valReject=${invalidRejected}, custom502=${customAccepted}, detail=${detailVisible}, propFilter=${propFiltered}, errs=${errs.length}`,
      );
    } catch (e) {
      record('logs-linkage', '日志洞察三区联动、双降噪开关与行内 JSON 展开检索正常', false, e.message);
    } finally {
      await ctx.close();
    }
  }

  await browser.close();

  // ---- 403 部分失败黄色降级条（独立上下文，避免 403 网络错误污染其它页面 console 检查） ----
  {
    const b2 = await chromium.launch(launchOptions());
    const vp = VIEWPORTS[0];
    const { ctx, page } = await newPage(b2, vp, (route, p) => {
      if (p === '/headlamp/clusters/main/apis/apps/v1/statefulsets') return route.fulfill({ status: 403, contentType: 'text/plain', body: 'Forbidden' });
      return mockHandler(route);
    });
    try {
      await page.goto(BASE + '/#/cluster', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2600);
      const degrade = (await page.getByText('部分资源拉取失败', { exact: false }).count()) > 0;
      const tabs = (await page.locator('button.whitespace-nowrap').count()) === 10;
      record('degrade', '403 部分失败黄色降级条', degrade && tabs, `banner=${degrade}, tabs=${tabs}`);
    } catch (e) {
      record('degrade', '403 部分失败黄色降级条', false, e.message);
    } finally { await ctx.close(); await b2.close(); }
  }

  const passed = RESULTS.filter((r) => r.pass).length;
  const failed = RESULTS.length - passed;
  console.log(`\n=== SUMMARY: ${passed}/${RESULTS.length} passed, ${failed} failed ===`);
  if (failed > 0) {
    console.log('FAILED:');
    for (const r of RESULTS.filter((x) => !x.pass)) console.log(`  - [${r.group}] ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
    console.log(`screenshots: ${SHOT_DIR}`);
    process.exit(1);
  }
  console.log(`\nALL GREEN ✔  (screenshots: ${SHOT_DIR})`);
}

run().catch((e) => { console.error('E2E FATAL', e); process.exit(1); });
