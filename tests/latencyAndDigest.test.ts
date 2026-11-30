import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildReplyDigest } from '../src/lib/replyDigest.ts';
import {
  extractUuidV7TimestampMs,
  formatDurationMs,
  parseSessionTasks,
} from '../src/lib/taskParser.ts';
import type { A2ATask } from '../src/types/kagent.ts';

function makeUuidV7At(ms: number): string {
  const hex = Math.floor(ms).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7123-89ab-000000000001`;
}

describe('UUIDv7 latency extraction & human-wait exclusion', () => {
  it('computes active model + tool duration while excluding multi-hour human approval wait', () => {
    const t0 = 1_795_627_000_000;
    const tCall = t0 + 1_500;
    const tResp = tCall + 180; // 180ms MCP tool call
    const tConfirm = t0 + 6_200; // Phase 1 = 6,200ms
    const tUserApprove = t0 + 3_600_000; // User approves 1 hour later!
    const tDone = tUserApprove + 4_300; // Phase 2 = 4,300ms -> Total active = 10,500ms

    const task: A2ATask = {
      id: makeUuidV7At(t0),
      status: {
        state: 'completed',
        timestamp: new Date(tDone).toISOString(),
      },
      history: [
        {
          role: 'user',
          messageId: 'dm-user-1',
          parts: [{ kind: 'text', text: '排查 biz-test' }],
        },
        {
          role: 'agent',
          messageId: makeUuidV7At(tCall),
          parts: [
            {
              kind: 'data',
              data: { id: 'c1', name: 'k8s_get_events', args: { namespace: 'biz-test' } },
              metadata: { adk_type: 'function_call' },
            },
          ],
        },
        {
          role: 'agent',
          messageId: makeUuidV7At(tResp),
          parts: [
            {
              kind: 'data',
              data: { id: 'c1', response: { output: 'ImagePullBackOff' } },
              metadata: { adk_type: 'function_response' },
            },
          ],
        },
        {
          role: 'agent',
          messageId: makeUuidV7At(tConfirm),
          parts: [
            {
              kind: 'data',
              data: {
                id: 'conf-1',
                name: 'adk_request_confirmation',
                args: {
                  originalFunctionCall: {
                    id: 'c2',
                    name: 'k8s_patch_resource',
                    args: { namespace: 'biz-test', resource_name: 'demo-biz' },
                  },
                },
              },
              metadata: { adk_type: 'function_call' },
            },
          ],
        },
        {
          role: 'user',
          messageId: 'u-decision',
          metadata: { timestamp: tUserApprove },
          parts: [{ kind: 'data', data: { decision_type: 'approve' } }],
        },
        {
          role: 'agent',
          messageId: makeUuidV7At(tDone),
          parts: [{ kind: 'text', text: '> **状态**：🟢 已恢复｜**结论**：demo-biz 已恢复 1/1 Running' }],
        },
      ],
    };

    assert.equal(extractUuidV7TimestampMs(task.id), t0);

    const parsed = parseSessionTasks([task]);
    const turn = parsed.turns[0];
    assert.equal(turn.durationMs, 10_500);
    assert.equal(turn.toolDurationMs, 180);
    assert.equal(parsed.allToolCalls[0].durationMs, 180);
    assert.equal(formatDurationMs(turn.durationMs), '10.5s');
    assert.equal(formatDurationMs(turn.toolDurationMs), '180ms');
  });
});

describe('buildReplyDigest anti-wall-of-text summarizer', () => {
  it('keeps concise replies inline without folding', () => {
    const shortMd = '> **状态**：🟢 正常｜**结论**：全部 27 个 Pod 健康运行\n- **核心发现**：无异常事件';
    const d = buildReplyDigest(shortMd);
    assert.equal(d.isVerbose, false);
    assert.equal(d.tone, 'ok');
  });

  it('condenses verbose multi-section + table walls of text into a 4-bullet triage digest', () => {
    const noisyMd = [
      '# 诊断报告（biz-test / deployment demo-biz）',
      '## 一、异常摘要',
      '- 新版本 Pod `demo-biz-6db7757d4f-s6cvx` 处于 ImagePullBackOff，0/1 Ready。',
      '## 二、证据链',
      '| 来源 | 内容 |',
      '| --- | --- |',
      '| Deployment | image = nginx:broken-tag-999 |',
      '| Event | Failed to pull image nginx:broken-tag-999: not found |',
      '| Node | 节点网络正常 |',
      '## 三、根因结论',
      '- 直接根因是镜像标签不存在，属于无效占位 tag。',
      '## 四、后续修复方案',
      '- 建议经人工审批后通过 strategic merge patch 回退镜像至 nginx:1.27-alpine。',
      '- 后续在 CI 流水线增加镜像 tag 存在性校验，避免再次发布无效镜像标签导致滚动更新阻塞。',
    ].join('\n');

    const d = buildReplyDigest(noisyMd);
    assert.equal(d.isVerbose, true);
    assert.equal(d.tone, 'err');
    assert.ok(d.headline.includes('ImagePullBackOff'));
    assert.ok(d.bullets.length >= 2 && d.bullets.length <= 4);
  });
});
