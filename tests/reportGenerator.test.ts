import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listSessions, REPORT_TMP_SESSION_NAME } from '../src/lib/kagentApi.ts';
import {
  buildFallbackIncidentBrief,
  buildSessionDigestForReport,
  redactSensitiveText,
  streamIncidentReport,
} from '../src/lib/reportGenerator.ts';
import { parseSessionTasks } from '../src/lib/taskParser.ts';
import type { A2ATask } from '../src/types/kagent.ts';

describe('redactSensitiveText', () => {
  it('redacts Bearer tokens, API keys, passwords, and Telegram bot tokens', () => {
    const raw = [
      'Authorization: Bearer sk-live-1234567890abcdef',
      'OPENAI_API_KEY="secret-abc-999"',
      'password: mySuperSecretPassword123',
      'https://admin:pass123@10.0.0.10/api',
      'https://api.telegram.org/bot987654321:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/sendMessage',
    ].join('\n');

    const cleaned = redactSensitiveText(raw);
    assert.ok(!cleaned.includes('sk-live-1234567890abcdef'));
    assert.ok(!cleaned.includes('secret-abc-999'));
    assert.ok(!cleaned.includes('mySuperSecretPassword123'));
    assert.ok(!cleaned.includes('pass123'));
    assert.ok(!cleaned.includes('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'));
    assert.ok(cleaned.includes('[REDACTED]'));
  });
});

describe('buildSessionDigestForReport & buildFallbackIncidentBrief', () => {
  const sampleTasks: A2ATask[] = [
    {
      id: 'task-1',
      contextId: 'sess-1',
      status: { state: 'completed' },
      history: [
        {
          role: 'user',
          messageId: 'u-1',
          parts: [{ kind: 'text', text: '排查 biz-test 下 demo-biz ImagePullBackOff，token=abc123secret' }],
        },
        {
          role: 'agent',
          messageId: 'a-1',
          parts: [
            {
              kind: 'data',
              data: {
                id: 'call-1',
                name: 'k8s_patch_resource',
                args: {
                  namespace: 'biz-test',
                  resource_type: 'deployment',
                  resource_name: 'demo-biz',
                  patch: '{"image":"nginx:1.27-alpine"}',
                },
              },
              metadata: { adk_type: 'function_call' },
            },
          ],
        },
        {
          role: 'agent',
          messageId: 'a-confirm',
          parts: [
            {
              kind: 'data',
              data: {
                id: 'confirm-1',
                name: 'adk_request_confirmation',
                args: {
                  originalFunctionCall: {
                    id: 'call-1',
                    name: 'k8s_patch_resource',
                    args: {
                      namespace: 'biz-test',
                      resource_type: 'deployment',
                      resource_name: 'demo-biz',
                    },
                  },
                },
              },
              metadata: { adk_type: 'function_call' },
            },
          ],
        },
        {
          role: 'user',
          messageId: 'u-approve',
          parts: [
            { kind: 'data', data: { decision_type: 'approve' } },
            { kind: 'text', text: 'Approved' },
          ],
        },
        {
          role: 'agent',
          messageId: 'a-final',
          parts: [{ kind: 'text', text: '镜像已恢复为 nginx:1.27-alpine，Pod 1/1 Running。' }],
        },
      ],
    },
  ];

  it('builds a redacted digest including tool calls and approval receipts', () => {
    const parsed = parseSessionTasks(sampleTasks);
    const digest = buildSessionDigestForReport({
      sessionTitle: '告警 · BusinessPodCrashLooping (biz-test/demo-biz)',
      agentDisplayName: '自动排障与自愈',
      parsed,
    });

    assert.ok(!digest.includes('abc123secret'));
    assert.ok(digest.includes('[REDACTED]'));
    assert.ok(digest.includes('k8s_patch_resource'));
    assert.ok(digest.includes('决定=approve'));
    assert.ok(digest.includes('biz-test / deployment/demo-biz'));
  });

  it('produces a structured 5-bullet fallback brief when offline', () => {
    const parsed = parseSessionTasks(sampleTasks);
    const brief = buildFallbackIncidentBrief({
      sessionTitle: '告警 · demo-biz',
      parsed,
    });

    assert.ok(brief.includes('- **故障对象**：biz-test / deployment/demo-biz'));
    assert.ok(brief.includes('- **异常与根因**：'));
    assert.ok(brief.includes('- **处置与审批**：k8s_patch_resource（人工已批准执行）'));
    assert.ok(brief.includes('- **当前状态**：'));
    assert.ok(brief.includes('- **后续建议**：'));
  });
});

describe('streamIncidentReport & ephemeral session isolation', () => {
  it('streams via kagent A2A, redacts output, hides tmp session from listSessions, and deletes tmp session', async () => {
    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push({ url, method });

      if (url.startsWith('/api/sessions?') && method === 'GET') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'real-1',
                name: '排查 demo-biz',
                user_id: 'admin@kagent.dev',
                agent_id: 'kagent__NS__sre-orchestrator',
                created_at: '2026-11-26T00:00:00Z',
                updated_at: '2026-11-26T00:01:00Z',
              },
              {
                id: 'tmp-999',
                name: REPORT_TMP_SESSION_NAME,
                user_id: 'admin@kagent.dev',
                agent_id: 'kagent__NS__sre-orchestrator',
                created_at: '2026-11-26T00:00:00Z',
                updated_at: '2026-11-26T00:01:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.startsWith('/api/sessions?') && method === 'POST') {
        return new Response(
          JSON.stringify({
            data: {
              id: 'tmp-999',
              name: REPORT_TMP_SESSION_NAME,
              user_id: 'admin@kagent.dev',
              agent_id: 'kagent__NS__sre-orchestrator',
              created_at: '2026-11-26T00:00:00Z',
              updated_at: '2026-11-26T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.startsWith('/api/a2a/kagent/sre-orchestrator/') && method === 'POST') {
        const sse = [
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: '1',
            result: {
              kind: 'artifact-update',
              taskId: 't-report-1',
              contextId: 'tmp-999',
              append: false,
              artifact: {
                artifactId: 'art-1',
                parts: [{ kind: 'text', text: '- **故障对象**：biz-test / demo-biz\n' }],
              },
            },
          })}\n\n`,
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: '1',
            result: {
              kind: 'artifact-update',
              taskId: 't-report-1',
              contextId: 'tmp-999',
              append: true,
              artifact: {
                artifactId: 'art-1',
                parts: [{ kind: 'text', text: '- **异常与根因**：token=leak123456 已拦截' }],
              },
            },
          })}\n\n`,
        ].join('');
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }

      if (url.startsWith('/api/sessions/tmp-999') && method === 'DELETE') {
        return new Response(JSON.stringify({ data: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    try {
      const visible = await listSessions();
      assert.equal(visible.length, 1);
      assert.equal(visible[0].id, 'real-1');

      const updates: string[] = [];
      const finalMd = await streamIncidentReport({
        digest: '测试摘要',
        onUpdate: (partial) => updates.push(partial),
      });

      assert.ok(updates.length >= 2);
      assert.ok(finalMd.includes('- **故障对象**：biz-test / demo-biz'));
      assert.ok(!finalMd.includes('leak123456'));
      assert.ok(finalMd.includes('[REDACTED]'));
      assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('/api/sessions/tmp-999')));
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
