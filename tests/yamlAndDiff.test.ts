import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyStrategicMergePatch,
  buildK8sResourceApiPath,
  computeApprovalDiff,
  extractApprovalDiffTarget,
  extractManifestMeta,
} from '../src/lib/approvalDiff.ts';
import { parseSimpleYamlObject, tokenizeCodeLines, toYaml } from '../src/lib/yamlSerializer.ts';

describe('yamlSerializer & syntax highlighter', () => {
  it('serializes Kubernetes objects with nested arrays, multiline strings, and YAML-safe quoting', () => {
    const obj = {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name: 'app-cfg',
        labels: { enabled: 'true', version: '1.0', empty: '', commentLike: 'val #not-comment' },
      },
      data: {
        'nginx.conf': 'server {\n  listen 80;\n}\n',
      },
      items: [{ name: 'a', count: 2, active: true, note: null }],
    };
    const yaml = toYaml(obj);
    assert.ok(yaml.includes('apiVersion: v1'));
    assert.ok(yaml.includes('enabled: "true"'));
    assert.ok(yaml.includes('empty: ""'));
    assert.ok(yaml.includes('commentLike: "val #not-comment"'));
    assert.ok(yaml.includes('nginx.conf: |\n'));
    assert.ok(yaml.includes('- name: a'));

    const yamlTokens = tokenizeCodeLines(yaml, 'yaml');
    assert.ok(yamlTokens.length > 5);
    assert.equal(yamlTokens[0][0].kind, 'key');

    // List values & multiline strings containing ':' without trailing space must NOT be tokenized as keys
    const listUrlTokens = tokenizeCodeLines('  - nginx:1.27-alpine\n  - http://localhost:8080\n    proxy_pass http://svc:80;', 'yaml');
    assert.ok(!listUrlTokens[0].some((t) => t.kind === 'key'));
    assert.ok(!listUrlTokens[1].some((t) => t.kind === 'key'));
    assert.ok(!listUrlTokens[2].some((t) => t.kind === 'key'));

    const jsonTokens = tokenizeCodeLines('{"replicas": 3, "ok": true, "cmd": null}', 'json');
    assert.ok(jsonTokens[0].some((t) => t.kind === 'key' && t.text === '"replicas"'));
    assert.ok(jsonTokens[0].some((t) => t.kind === 'number' && t.text === '3'));
    assert.ok(jsonTokens[0].some((t) => t.kind === 'boolean' && t.text === 'true'));
    assert.ok(jsonTokens[0].some((t) => t.kind === 'null' && t.text === 'null'));
  });

  it('parses standard Kubernetes YAML manifests cleanly (including first doc of multi-doc YAML)', () => {
    const yaml = [
      'apiVersion: apps/v1',
      'kind: Deployment # comment',
      'metadata:',
      '  name: demo-biz',
      '  namespace: biz-test',
      'spec:',
      '  replicas: 3',
      '  template:',
      '    spec:',
      '      containers:',
      '        - name: nginx',
      '          image: nginx:1.27-alpine',
      '---',
      'kind: Service',
      'metadata:',
      '  name: ignored-second-doc',
    ].join('\n');
    const parsed = parseSimpleYamlObject(yaml);
    assert.ok(parsed);
    assert.equal(parsed.kind, 'Deployment');
    assert.equal((parsed.metadata as Record<string, unknown>).name, 'demo-biz');
    assert.equal((parsed.spec as Record<string, unknown>).replicas, 3);
  });
});

describe('approvalDiff Before vs After computation', () => {
  it('builds valid Headlamp K8s API paths for namespaced and cluster-scoped resources', () => {
    assert.equal(
      buildK8sResourceApiPath('deployment', 'cache', 'demo-business'),
      '/apis/apps/v1/namespaces/demo-business/deployments/cache',
    );
    assert.equal(
      buildK8sResourceApiPath('sts', 'db', 'prod'),
      '/apis/apps/v1/namespaces/prod/statefulsets/db',
    );
    assert.equal(buildK8sResourceApiPath('node', 'k3s-1'), '/api/v1/nodes/k3s-1');
    assert.equal(buildK8sResourceApiPath('unknown_kind', 'x', 'default'), null);
  });

  it('computes focused Before -> After field & line diff for k8s_patch_resource image rollback and command removal', () => {
    const target = extractApprovalDiffTarget({
      id: 'call-1',
      name: 'k8s_patch_resource',
      args: {
        namespace: 'demo-business',
        resource_type: 'deployment',
        resource_name: 'cache',
        patch: JSON.stringify({
          spec: {
            template: {
              spec: {
                containers: [{ name: 'redis', image: 'redis:7-alpine', command: null }],
              },
            },
          },
        }),
      },
    });
    assert.ok(target);
    assert.equal(target.mutationKind, 'patch');

    const liveDeployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'cache', namespace: 'demo-business', resourceVersion: '12345' },
      spec: {
        replicas: 1,
        template: {
          spec: {
            containers: [
              {
                name: 'redis',
                image: 'redis:broken-tag-999',
                command: ['/bin/sh', '-c', 'exit 1'],
                ports: [{ containerPort: 6379 }],
              },
            ],
          },
        },
      },
    };

    const merged = applyStrategicMergePatch(liveDeployment, target.patchObj!);
    const containers = (
      ((merged.spec as Record<string, unknown>).template as Record<string, unknown>)
        .spec as Record<string, unknown>
    ).containers as Array<Record<string, unknown>>;
    assert.equal(containers[0].image, 'redis:7-alpine');
    assert.equal(containers[0].command, undefined);
    // Untouched sibling fields on the same container are preserved
    assert.ok(Array.isArray(containers[0].ports));

    const diff = computeApprovalDiff(target, liveDeployment, false);
    assert.equal(diff.status, 'changed');
    assert.equal(diff.fieldChanges.length, 2);
    const imgChange = diff.fieldChanges.find((c) => c.path.endsWith('.image'));
    assert.ok(imgChange);
    assert.equal(imgChange.before, 'redis:broken-tag-999');
    assert.equal(imgChange.after, 'redis:7-alpine');
    assert.ok(diff.diffLines.some((l) => l.kind === 'removed' && l.text.includes('broken-tag-999')));
    assert.ok(diff.diffLines.some((l) => l.kind === 'added' && l.text.includes('redis:7-alpine')));
  });

  it('handles k8s_apply_manifest (new resource 404) and k8s_delete_resource', () => {
    const manifestYaml = [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata:',
      '  name: demo-cm',
      '  namespace: biz-test',
      'data:',
      '  MODE: strict',
    ].join('\n');

    const meta = extractManifestMeta(manifestYaml);
    assert.equal(meta.kind, 'ConfigMap');
    assert.equal(meta.name, 'demo-cm');
    assert.equal(meta.namespace, 'biz-test');

    const applyTarget = extractApprovalDiffTarget({
      id: 'call-2',
      name: 'k8s_apply_manifest',
      args: { manifest: manifestYaml },
    });
    assert.ok(applyTarget);
    const createDiff = computeApprovalDiff(applyTarget, null, true);
    assert.equal(createDiff.status, 'create');
    assert.ok(createDiff.diffLines.every((l) => l.kind === 'added'));

    const delTarget = extractApprovalDiffTarget({
      id: 'call-3',
      name: 'k8s_delete_resource',
      args: { resource_type: 'pod', resource_name: 'stuck-pod', namespace: 'biz-test' },
    });
    assert.ok(delTarget);
    const delDiff = computeApprovalDiff(
      delTarget,
      { kind: 'Pod', metadata: { name: 'stuck-pod', namespace: 'biz-test' }, spec: { nodeName: 'n1' } },
      false,
    );
    assert.equal(delDiff.status, 'delete');
    assert.ok(delDiff.diffLines.every((l) => l.kind === 'removed'));
  });

  it('produces clean focused fieldChanges for YAML k8s_apply_manifest against an existing Deployment', () => {
    const yamlManifest = [
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata:',
      '  name: demo-biz',
      '  namespace: biz-test',
      'spec:',
      '  replicas: 2',
      '  template:',
      '    spec:',
      '      containers:',
      '        - name: nginx',
      '          image: nginx:1.27-alpine',
    ].join('\n');

    const target = extractApprovalDiffTarget({
      id: 'call-apply-yaml',
      name: 'k8s_apply_manifest',
      args: { manifest: yamlManifest },
    });
    assert.ok(target);
    assert.ok(target.manifestObj);

    const liveDeployment = {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: {
        name: 'demo-biz',
        namespace: 'biz-test',
        resourceVersion: '999',
        annotations: {
          'kubectl.kubernetes.io/last-applied-configuration': '{"huge":"noise"}',
        },
      },
      spec: {
        replicas: 1,
        progressDeadlineSeconds: 600,
        revisionHistoryLimit: 10,
        template: {
          spec: {
            dnsPolicy: 'ClusterFirst',
            terminationGracePeriodSeconds: 30,
            containers: [
              {
                name: 'nginx',
                image: 'nginx:broken-999',
                imagePullPolicy: 'IfNotPresent',
              },
            ],
          },
        },
      },
    };

    const diff = computeApprovalDiff(target, liveDeployment, false);
    assert.equal(diff.status, 'changed');
    assert.equal(diff.fieldChanges.length, 2);
    assert.ok(diff.fieldChanges.some((c) => c.path === 'spec.replicas' && c.before === '1' && c.after === '2'));
    assert.ok(diff.fieldChanges.some((c) => c.path.endsWith('.image') && c.before === 'nginx:broken-999' && c.after === 'nginx:1.27-alpine'));
    // Must not leak server defaults like progressDeadlineSeconds or last-applied-configuration into diff
    assert.ok(!diff.beforeYaml.includes('progressDeadlineSeconds'));
    assert.ok(!diff.beforeYaml.includes('last-applied-configuration'));
  });

  it('supports RFC 6902 JSON Patch arrays and k8s_scale_deployment', () => {
    const jsonPatchTarget = extractApprovalDiffTarget({
      id: 'call-json-patch',
      name: 'k8s_patch_resource',
      args: {
        namespace: 'biz-test',
        resource_type: 'deployment',
        resource_name: 'demo-biz',
        patch_type: 'json',
        patch: JSON.stringify([{ op: 'replace', path: '/spec/replicas', value: 3 }]),
      },
    });
    assert.ok(jsonPatchTarget);
    const diff = computeApprovalDiff(
      jsonPatchTarget,
      { kind: 'Deployment', metadata: { name: 'demo-biz' }, spec: { replicas: 1 } },
      false,
    );
    assert.equal(diff.status, 'changed');
    assert.equal(diff.fieldChanges.length, 1);
    assert.equal(diff.fieldChanges[0].path, 'spec.replicas');
    assert.equal(diff.fieldChanges[0].before, '1');
    assert.equal(diff.fieldChanges[0].after, '3');

    const scaleTarget = extractApprovalDiffTarget({
      id: 'call-scale',
      name: 'k8s_scale_deployment',
      args: { namespace: 'biz-test', deployment_name: 'demo-biz', replicas: 4 },
    });
    assert.ok(scaleTarget);
    const scaleDiff = computeApprovalDiff(
      scaleTarget,
      { kind: 'Deployment', metadata: { name: 'demo-biz' }, spec: { replicas: 1 } },
      false,
    );
    assert.equal(scaleDiff.status, 'changed');
    assert.equal(scaleDiff.fieldChanges[0].after, '4');
  });
});
