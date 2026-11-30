import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyStreamEvent,
  deriveSessionTitle,
  makeCleanSessionTitle,
  parseSessionTasks,
  stringifyToolResponse,
} from '../src/lib/taskParser.ts';
import type { A2ATask } from '../src/types/kagent.ts';

describe('stringifyToolResponse', () => {
  it('unwraps kagent nested output.output without false-positive error on pod event logs', () => {
    const resp = {
      output: {
        output:
          'NAMESPACE   NAME\nbiz-test    demo-biz\nWarning  Failed  Error: ErrImagePull\nError: ImagePullBackOff',
      },
    };
    const res = stringifyToolResponse(resp);
    assert.equal(res.isError, false);
    assert.ok(res.text.startsWith('NAMESPACE   NAME'));
    assert.ok(!res.text.includes('"output"'));
  });

  it('flags explicit error objects as errors', () => {
    const resp = {
      error: 'Tool execution failed. Details: [Kubernetes] get node -o wide failed: exit status 1',
    };
    const res = stringifyToolResponse(resp);
    assert.equal(res.isError, true);
    assert.match(res.text, /get node -o wide failed/);
  });

  it('does not falsely flag plain pod logs containing the word error', () => {
    const res = stringifyToolResponse('2026-11-25 INFO starting nginx\nlevel=error msg=upstream reset');
    assert.equal(res.isError, false);
  });

  it('flags genuine kubectl error strings', () => {
    const res = stringifyToolResponse('Error from server (Forbidden): nodes is forbidden');
    assert.equal(res.isError, true);
  });

  it('handles null and undefined safely', () => {
    assert.deepEqual(stringifyToolResponse(null), { text: '', isError: false });
    assert.deepEqual(stringifyToolResponse(undefined), { text: '', isError: false });
  });
});

describe('deriveSessionTitle', () => {
  it('replaces UTF-8 corrupted Prometheus alert title with alertname and scope', () => {
    const prompt = [
      '收到 Prometheus 告警，请立即自动取证与根因分析，需要修改集群时发起审批：',
      '- 告警: BusinessPodCrashLooping',
      '- 级别: critical',
      '- 命名空间: biz-test',
      '- Pod: demo-biz-5f5ff6d6cf-xshm5',
    ].join('\n');
    const title = deriveSessionTitle('收到 Prometheus \uFFFD\uFFFD...', prompt);
    assert.ok(title.startsWith('告警 · BusinessPodCrashLooping (biz-test/'));
    assert.ok(!title.includes('\uFFFD'));
  });

  it('replaces truncated Chinese session title with clean first line', () => {
    const title = deriveSessionTitle(
      '列出 biz-test 命\uFFFD...',
      '列出 biz-test 命名空间下所有 Pod 和 Deployment 状态',
    );
    assert.equal(title, '列出 biz-test 命名空间下所有 Pod 和 Deployment 状态');
  });

  it('preserves user-renamed titles verbatim', () => {
    const title = deriveSessionTitle('生产故障复盘 - demo-biz', '收到 Prometheus 告警\n- 告警: Foo');
    assert.equal(title, '生产故障复盘 - demo-biz');
  });

  it('falls back gracefully on empty inputs', () => {
    assert.equal(deriveSessionTitle('', ''), '未命名会话');
    assert.equal(deriveSessionTitle(undefined, undefined), '未命名会话');
  });

  it('extracts alert title from OverviewPage AI diagnose prompt using 告警名称', () => {
    const prompt = [
      '请分析以下 Prometheus 实时告警，结合集群当前状态做只读取证与根因定位；如需变更请发起人工审批：',
      '- 告警名称: BusinessPodCrashLooping',
      '- 状态: firing',
      '- 级别: critical',
      '- 命名空间: biz-test',
      '- Pod: demo-biz-abc123',
    ].join('\n');
    const title = deriveSessionTitle('请分析以下 Prometheus 实时告警，结合集群当前状态做只读取证与根因定位；如需变更请发起人工审', prompt);
    assert.equal(title, '告警 · BusinessPodCrashLooping (biz-test/demo-biz-abc123)');
    assert.equal(makeCleanSessionTitle(prompt), '告警 · BusinessPodCrashLooping (biz-test/demo-biz-abc123)');
  });

  it('omits placeholder namespace/pod values (-, None, null, cluster) from alert session titles', () => {
    const clusterPrompt = [
      '收到 Prometheus 告警，请立即自动取证与根因分析，需要修改集群时发起审批：',
      '- 告警: NodeHighCPU',
      '- 级别: warning',
      '- 命名空间: -',
      '- Pod: -',
    ].join('\n');
    assert.equal(makeCleanSessionTitle(clusterPrompt), '告警 · NodeHighCPU');

    const podOnlyPrompt = [
      '收到 Prometheus 告警：',
      '- 告警: DiskPressure',
      '- 命名空间: None',
      '- Pod: worker-node-0',
    ].join('\n');
    assert.equal(makeCleanSessionTitle(podOnlyPrompt), '告警 · DiskPressure (worker-node-0)');
  });
});

describe('parseSessionTasks', () => {
  it('parses subagent HITL confirmation payload, links subagentSessionId, and extracts fallback RCA', () => {
    const task: A2ATask = {
      id: 'task-orch-1',
      contextId: 'sess-orch-1',
      status: {
        state: 'input-required',
        message: {
          role: 'agent',
          contextId: 'sess-orch-1',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_call', adk_is_long_running: true },
              data: {
                id: 'adk-confirm-parent',
                name: 'adk_request_confirmation',
                args: {
                  originalFunctionCall: {
                    id: 'call-sub-1',
                    name: 'kagent__NS__auto_ops_agent',
                    args: {
                      request: '【问题工单】biz-test/demo-biz 持续 ImagePullBackOff，建议回滚到 nginx:1.27-alpine',
                    },
                  },
                  toolConfirmation: {
                    confirmed: false,
                    hint: "Remote agent 'kagent__NS__auto_ops_agent' requires approval",
                    payload: {
                      context_id: 'sess-sub-99',
                      subagent_name: 'kagent__NS__auto_ops_agent',
                      hitl_parts: [
                        {
                          id: 'adk-sub-confirm',
                          name: 'adk_request_confirmation',
                          originalFunctionCall: {
                            id: 'call-patch-1',
                            name: 'k8s_patch_resource',
                            args: {
                              namespace: 'biz-test',
                              resource_type: 'deployment',
                              resource_name: 'demo-biz',
                              patch: '{"spec":{"template":{"spec":{"containers":[{"name":"nginx","image":"nginx:1.27-alpine"}]}}}}',
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          ],
        },
      },
      history: [
        {
          role: 'user',
          messageId: 'u1',
          parts: [{ kind: 'text', text: 'biz-test 的 deployment demo-biz 异常请修复' }],
        },
        {
          role: 'agent',
          messageId: 'a1',
          parts: [
            { kind: 'text', text: '已确认根因，转交子智能体处理。' },
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: { id: 'call-sub-1', name: 'kagent__NS__auto_ops_agent', args: {} },
            },
          ],
        },
        {
          role: 'agent',
          messageId: 'a2',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_response' },
              data: {
                id: 'call-sub-1',
                name: 'kagent__NS__auto_ops_agent',
                response: {
                  status: 'pending',
                  subagent_session_id: 'sess-sub-99',
                },
              },
            },
          ],
        },
      ],
    };

    const parsed = parseSessionTasks([task]);
    assert.ok(parsed.pendingApproval);
    assert.equal(parsed.pendingApproval.calls.length, 1);
    assert.equal(parsed.pendingApproval.calls[0].name, 'k8s_patch_resource');
    assert.equal(parsed.pendingApproval.subagentSessionId, 'sess-sub-99');
    assert.deepEqual(parsed.subagentSessionIds, ['sess-sub-99']);
    assert.match(parsed.rcaSummary, /ImagePullBackOff/);
  });

  it('classifies batch rejection-with-reason as reject (not approve or mixed batch)', () => {
    const task: A2ATask = {
      id: 'task-rej-1',
      contextId: 'sess-1',
      status: { state: 'completed' },
      history: [
        { role: 'user', messageId: 'u1', parts: [{ kind: 'text', text: '修复 demo-biz' }] },
        {
          role: 'agent',
          messageId: 'a1',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: { id: 'c1', name: 'k8s_patch_resource', args: { namespace: 'biz-test' } },
            },
          ],
        },
        {
          role: 'agent',
          messageId: 'a2',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: {
                id: 'conf-1',
                name: 'adk_request_confirmation',
                args: {
                  originalFunctionCall: { id: 'c1', name: 'k8s_patch_resource', args: { namespace: 'biz-test' } },
                  toolConfirmation: { confirmed: false },
                },
              },
            },
          ],
        },
        {
          role: 'user',
          messageId: 'u-dec',
          parts: [
            {
              kind: 'data',
              data: {
                decision_type: 'batch',
                decisions: { c1: 'reject' },
                rejection_reasons: { c1: '请改用 1.27.2 版本' },
              },
            },
            { kind: 'text', text: 'Rejected: 请改用 1.27.2 版本' },
          ],
        },
      ],
    };

    const parsed = parseSessionTasks([task]);
    assert.equal(parsed.pendingApproval, null);
    assert.equal(parsed.turns[0].approvalReceipts.length, 1);
    const rec = parsed.turns[0].approvalReceipts[0];
    assert.equal(rec.decision, 'reject');
    assert.equal(rec.rejectionReasons?.c1, '请改用 1.27.2 版本');
    assert.equal(parsed.allToolCalls[0].status, 'rejected');
  });

  it('distinguishes mixed batch decisions and sequential confirmations in the same task', () => {
    const task: A2ATask = {
      id: 'task-multi',
      contextId: 'sess-m',
      status: { state: 'completed' },
      history: [
        { role: 'user', messageId: 'u1', parts: [{ kind: 'text', text: '批量变更' }] },
        {
          role: 'agent',
          messageId: 'a1',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: { id: 'c1', name: 'k8s_patch_resource', args: {} },
            },
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: { id: 'c2', name: 'k8s_delete_resource', args: {} },
            },
          ],
        },
        {
          role: 'agent',
          messageId: 'a2',
          parts: [
            {
              kind: 'data',
              data: {
                id: 'conf-batch',
                name: 'adk_request_confirmation',
                args: {
                  toolConfirmation: {
                    payload: {
                      hitl_parts: [
                        { originalFunctionCall: { id: 'c1', name: 'k8s_patch_resource', args: {} } },
                        { originalFunctionCall: { id: 'c2', name: 'k8s_delete_resource', args: {} } },
                      ],
                    },
                  },
                },
              },
            },
          ],
        },
        {
          role: 'user',
          messageId: 'u-dec-1',
          parts: [
            {
              kind: 'data',
              data: {
                decision_type: 'batch',
                decisions: { c1: 'approve', c2: 'reject' },
              },
            },
          ],
        },
        {
          role: 'agent',
          messageId: 'a3',
          parts: [
            {
              kind: 'data',
              data: {
                id: 'conf-second',
                name: 'adk_request_confirmation',
                args: {
                  originalFunctionCall: { id: 'c3', name: 'k8s_apply_manifest', args: {} },
                  toolConfirmation: {},
                },
              },
            },
          ],
        },
        {
          role: 'user',
          messageId: 'u-dec-2',
          parts: [{ kind: 'data', data: { decision_type: 'approve' } }],
        },
      ],
    };

    const parsed = parseSessionTasks([task]);
    assert.equal(parsed.turns[0].approvalReceipts.length, 2);
    assert.equal(parsed.turns[0].approvalReceipts[0].decision, 'batch');
    assert.equal(parsed.turns[0].approvalReceipts[0].approvedCount, 1);
    assert.equal(parsed.turns[0].approvalReceipts[0].rejectedCount, 1);
    assert.equal(parsed.turns[0].approvalReceipts[1].decision, 'approve');
    assert.equal(parsed.allToolCalls[0].status, 'approved');
    assert.equal(parsed.allToolCalls[1].status, 'rejected');
  });

  it('extracts failed task error message and aggregates token counts', () => {
    const task: A2ATask = {
      id: 'task-fail',
      contextId: 'sess-f',
      status: {
        state: 'failed',
        message: { role: 'agent', parts: [{ kind: 'text', text: 'connect: connection refused' }] },
      },
      history: [
        { role: 'user', messageId: 'u1', parts: [{ kind: 'text', text: '检查节点' }] },
        {
          role: 'agent',
          messageId: 'a1',
          metadata: {
            adk_usage_metadata: { promptTokenCount: 120, candidatesTokenCount: 45, totalTokenCount: 165 },
          },
          parts: [{ kind: 'text', text: '尝试查询...' }],
        },
      ],
    };

    const parsed = parseSessionTasks([task]);
    assert.equal(parsed.turns[0].errorMessage, 'connect: connection refused');
    assert.deepEqual(parsed.tokenTotals, { prompt: 120, completion: 45, total: 165 });
  });

  it('derives total token count from prompt + completion when totalTokenCount is omitted (kagent Go runtime)', () => {
    const task: A2ATask = {
      id: 'task-go-usage',
      contextId: 'sess-go',
      status: { state: 'completed' },
      history: [
        { role: 'user', messageId: 'u1', parts: [{ kind: 'text', text: '巡检' }] },
        {
          role: 'agent',
          messageId: 'a1',
          metadata: {
            adk_usage_metadata: { promptTokenCount: 1952, candidatesTokenCount: 276 },
          },
          parts: [{ kind: 'text', text: '集群状态正常。' }],
        },
        {
          role: 'agent',
          messageId: 'a2',
          metadata: {
            adk_usage_metadata: { promptTokenCount: 9371, candidatesTokenCount: 456, totalTokenCount: 0 },
          },
          parts: [{ kind: 'text', text: '巡检完毕。' }],
        },
      ],
    };

    const parsed = parseSessionTasks([task]);
    assert.deepEqual(parsed.tokenTotals, { prompt: 11323, completion: 732, total: 12055 });
    assert.deepEqual(parsed.turns[0].tokenStats, { prompt: 11323, completion: 732, total: 12055 });
  });

  it('preserves rejected tool status when a post-rejection function_response returns an error, and preserves co-located confirmation text', () => {
    const task: A2ATask = {
      id: 'task-rej-resp',
      contextId: 'sess-rr',
      status: { state: 'completed' },
      history: [
        { role: 'user', messageId: 'u1', parts: [{ kind: 'text', text: '回滚 demo-biz' }] },
        {
          role: 'agent',
          messageId: 'a1',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: { id: 'c-rej', name: 'k8s_patch_resource', args: { namespace: 'biz-test' } },
            },
          ],
        },
        {
          role: 'agent',
          messageId: 'a2',
          parts: [
            { kind: 'text', text: '## 【异常摘要】\n镜像拉取失败，准备回滚。\n```yaml\nimage: nginx:1.27\n```' },
            {
              kind: 'data',
              metadata: { adk_type: 'function_call' },
              data: {
                id: 'conf-rr',
                name: 'adk_request_confirmation',
                args: {
                  originalFunctionCall: { id: 'c-rej', name: 'k8s_patch_resource', args: { namespace: 'biz-test' } },
                  toolConfirmation: { confirmed: false },
                },
              },
            },
          ],
        },
        {
          role: 'user',
          messageId: 'u-dec',
          parts: [
            { kind: 'data', data: { decision_type: 'reject' } },
            { kind: 'text', text: 'Rejected' },
          ],
        },
        {
          role: 'agent',
          messageId: 'a3',
          parts: [
            {
              kind: 'data',
              metadata: { adk_type: 'function_response' },
              data: {
                id: 'c-rej',
                name: 'k8s_patch_resource',
                response: { error: 'Tool call rejected by user' },
              },
            },
          ],
        },
      ],
    };

    const parsed = parseSessionTasks([task]);
    assert.equal(parsed.allToolCalls[0].status, 'rejected');
    assert.equal(parsed.allToolCalls[0].responseText, 'Tool call rejected by user');
    assert.equal(parsed.turns[0].intermediateReports.length, 1);
    assert.match(parsed.turns[0].intermediateReports[0], /异常摘要/);
  });
});

describe('applyStreamEvent', () => {
  it('handles status-update deduplication and artifact-update append', () => {
    let tasks: A2ATask[] = [];
    tasks = applyStreamEvent(tasks, {
      kind: 'status-update',
      taskId: 't1',
      contextId: 'ctx1',
      status: {
        state: 'working',
        message: { role: 'agent', messageId: 'm1', parts: [{ kind: 'text', text: '取证中' }] },
      },
    });
    tasks = applyStreamEvent(tasks, {
      kind: 'status-update',
      taskId: 't1',
      contextId: 'ctx1',
      status: {
        state: 'working',
        message: { role: 'agent', messageId: 'm1', parts: [{ kind: 'text', text: '取证完成' }] },
      },
    });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].history?.length, 1);
    assert.equal(
      tasks[0].history?.[0].parts[0].kind === 'text' ? tasks[0].history[0].parts[0].text : '',
      '取证完成',
    );

    tasks = applyStreamEvent(tasks, {
      kind: 'artifact-update',
      taskId: 't1',
      append: false,
      artifact: { artifactId: 'art1', parts: [{ kind: 'text', text: 'Hello ' }] },
    });
    tasks = applyStreamEvent(tasks, {
      kind: 'artifact-update',
      taskId: 't1',
      append: true,
      artifact: { artifactId: 'art1', parts: [{ kind: 'text', text: 'World' }] },
    });
    assert.equal(
      tasks[0].artifacts?.[0].parts?.[0].kind === 'text' ? tasks[0].artifacts[0].parts[0].text : '',
      'Hello World',
    );
  });
});
