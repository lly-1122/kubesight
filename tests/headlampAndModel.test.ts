import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildHeadlampUrl,
  parseHeadlampLocation,
  resourceTargetToHeadlampPath,
} from '../src/lib/headlampLink.ts';
import {
  buildModelConfigSpec,
  extractModelBaseUrl,
  splitModelRef,
} from '../src/lib/modelConfigApi.ts';

describe('headlampLink utilities', () => {
  it('maps KubeSight tool resource targets to Headlamp BrowserRouter paths', () => {
    assert.equal(
      resourceTargetToHeadlampPath('biz-test / deployment/demo-biz'),
      '/c/main/deployments/biz-test/demo-biz',
    );
    assert.equal(
      resourceTargetToHeadlampPath('kagent / pod/sre-orchestrator-84dbbfc6dc-wpldx'),
      '/c/main/pods/kagent/sre-orchestrator-84dbbfc6dc-wpldx',
    );
    assert.equal(
      resourceTargetToHeadlampPath('node/k3s-master'),
      '/c/main/nodes/k3s-master',
    );
    assert.equal(
      resourceTargetToHeadlampPath('biz-test / pods'),
      '/c/main/pods?namespaces=biz-test',
    );
    assert.equal(resourceTargetToHeadlampPath('子智能体 · auto-ops-agent'), null);
  });

  it('builds /headlamp prefixed URLs and parses live Headlamp locations into AI prompts', () => {
    assert.equal(buildHeadlampUrl('/c/main/pods'), '/headlamp/c/main/pods');
    assert.equal(buildHeadlampUrl('/headlamp/c/main/nodes'), '/headlamp/c/main/nodes');

    const podCtx = parseHeadlampLocation('/headlamp/c/main/pods/biz-test/demo-biz-5f5ff6d6cf');
    assert.equal(podCtx.breadcrumb, 'pods / biz-test / demo-biz-5f5ff6d6cf');
    assert.ok(podCtx.prompt.includes('biz-test'));
    assert.ok(podCtx.prompt.includes('demo-biz-5f5ff6d6cf'));

    const nsListCtx = parseHeadlampLocation('/headlamp/c/main/pods', '?namespaces=monitoring');
    assert.equal(nsListCtx.breadcrumb, 'pods (monitoring)');
    assert.ok(nsListCtx.prompt.includes('monitoring'));
  });
});

describe('modelConfigApi builders', () => {
  it('preserves existing apiKeySecret fields and builds OpenAI/Ollama specs cleanly', () => {
    assert.deepEqual(splitModelRef('kagent/default-model-config'), {
      namespace: 'kagent',
      name: 'default-model-config',
    });

    const spec = buildModelConfigSpec({
      provider: 'OpenAI',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      existingSpec: {
        model: 'old',
        provider: 'OpenAI',
        apiKeySecret: 'kagent-magpie',
        apiKeySecretKey: 'OPENAI_API_KEY',
      },
    });

    assert.equal(spec.apiKeySecret, 'kagent-magpie');
    assert.equal(spec.apiKeySecretKey, 'OPENAI_API_KEY');
    assert.equal(spec.model, 'deepseek-chat');
    assert.equal(extractModelBaseUrl(spec), 'https://api.deepseek.com/v1');
    assert.equal(spec.openAI?.apiFormat, 'chatCompletions');
  });
});
