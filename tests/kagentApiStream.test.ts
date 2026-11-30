import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listAgents, streamA2AMessage } from '../src/lib/kagentApi.ts';

const neverStream = (init?: RequestInit): Response => {
  // 永不入队、永不关闭的流，模拟半开连接 / 网络黑洞；并把 abort 中继到流，令 reader.read() 真正 reject
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener('abort', () => {
        try {
          controller.error(new DOMException('aborted', 'AbortError'));
        } catch {
          /* already errored */
        }
      });
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
};

describe('kagentApi hardening', () => {
  it('apiJson merges caller signal with a default 8s timeout (still emits an AbortSignal)', async () => {
    const orig = globalThis.fetch;
    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal as AbortSignal | undefined;
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    try {
      const agents = await listAgents();
      assert.deepEqual(agents, []);
      assert.ok(capturedSignal instanceof AbortSignal, 'apiJson 应附加合并后的超时 AbortSignal');
      assert.equal(capturedSignal?.aborted, false);
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('aborts an idle A2A stream with a friendly timeout error instead of hanging forever', async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      neverStream(init)) as typeof fetch;
    try {
      const consume = (async () => {
        // 显式传一个极短 idle（40ms）来快速验证看门狗；默认值为 150s
        for await (const _ev of streamA2AMessage('ns', 'agent', { role: 'user', parts: [] }, undefined, 40, 5000)) {
          void _ev;
        }
      })();
      await assert.rejects(consume, /空闲超时/);
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('propagates caller AbortSignal as AbortError (user “停止”即时生效，不卡在流式)', async () => {
    const orig = globalThis.fetch;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      neverStream(init)) as typeof fetch;
    const ctrl = new AbortController();
    try {
      const consume = (async () => {
        for await (const _ev of streamA2AMessage('ns', 'agent', { role: 'user', parts: [] }, ctrl.signal)) {
          void _ev;
        }
      })();
      setTimeout(() => ctrl.abort(), 30);
      await assert.rejects(consume, (e: unknown) => e instanceof Error && e.name === 'AbortError');
    } finally {
      globalThis.fetch = orig;
    }
  });

  it('completes normally on a short stream under the default 150s idle window', async () => {
    const orig = globalThis.fetch;
    const enc = new TextEncoder();
    globalThis.fetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode('data: {"foo":"bar"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      const events: Array<Record<string, unknown>> = [];
      for await (const ev of streamA2AMessage('ns', 'agent', { role: 'user', parts: [] })) {
        events.push(ev);
      }
      assert.equal(events.length, 1);
      assert.equal(events[0].foo, 'bar');
    } finally {
      globalThis.fetch = orig;
    }
  });
});
