import assert from 'node:assert/strict';
import test from 'node:test';
import { isProtectedApiUrl } from '../src/lib/authApi.ts';
import { validateClusterNameClient } from '../src/lib/clusterMgrApi.ts';
import {
  buildClusterLabelMatcher,
  scopePromqlToCluster,
} from '../src/lib/clusterRegistry.ts';
import { getK8sProxyBase } from '../src/lib/k8sProxyApi.ts';
import { extractResourceTarget } from '../src/lib/taskParser.ts';

test('buildClusterLabelMatcher isolates main vs remote clusters', () => {
  assert.equal(buildClusterLabelMatcher('main'), 'cluster=""');
  assert.equal(buildClusterLabelMatcher(''), 'cluster=""');
  assert.equal(buildClusterLabelMatcher('prod-shop'), 'cluster="prod-shop"');
});

test('scopePromqlToCluster injects cluster matcher into bare metrics and selector blocks', () => {
  assert.equal(scopePromqlToCluster('kube_node_info', 'main'), 'kube_node_info{cluster=""}');
  assert.equal(
    scopePromqlToCluster('kube_node_info', 'prod-shop'),
    'kube_node_info{cluster="prod-shop"}',
  );

  assert.equal(
    scopePromqlToCluster(
      '100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[2m])) * 100)',
      'prod-shop',
    ),
    '100 - (avg by (instance) (rate(node_cpu_seconds_total{cluster="prod-shop",mode="idle"}[2m])) * 100)',
  );

  assert.equal(
    scopePromqlToCluster(
      'count(kube_pod_status_phase{phase="Running"} == 1 and on(namespace,pod) kube_pod_status_ready{condition="false"} == 1)',
      'prod-shop',
    ),
    'count(kube_pod_status_phase{cluster="prod-shop",phase="Running"} == 1 and on(namespace,pod) kube_pod_status_ready{cluster="prod-shop",condition="false"} == 1)',
  );

  assert.equal(
    scopePromqlToCluster(
      '(1 - (sum(node_memory_MemAvailable_bytes) / sum(node_memory_MemTotal_bytes))) * 100',
      'main',
    ),
    '(1 - (sum(node_memory_MemAvailable_bytes{cluster=""}) / sum(node_memory_MemTotal_bytes{cluster=""}))) * 100',
  );
});

test('scopePromqlToCluster respects existing cluster labels, quoted strings, and $cluster placeholders', () => {
  const alreadyScoped = 'sum(kube_pod_info{cluster="staging",namespace="kube-system"})';
  assert.equal(scopePromqlToCluster(alreadyScoped, 'prod-shop'), alreadyScoped);

  assert.equal(
    scopePromqlToCluster('count(kube_node_info{cluster="$cluster"})', 'prod-shop'),
    'count(kube_node_info{cluster="prod-shop"})',
  );
  assert.equal(
    scopePromqlToCluster('count(kube_node_info{cluster="$cluster"})', 'main'),
    'count(kube_node_info{cluster=""})',
  );

  // Quoted string containing a metric-like name must never be mutated
  assert.equal(
    scopePromqlToCluster('kube_pod_info{namespace="kube_test"}', 'prod-shop'),
    'kube_pod_info{cluster="prod-shop",namespace="kube_test"}',
  );
});

test('getK8sProxyBase builds safe per-cluster proxy path', () => {
  assert.equal(getK8sProxyBase(), '/headlamp/clusters/main');
  assert.equal(getK8sProxyBase('prod-shop'), '/headlamp/clusters/prod-shop');
});

test('extractResourceTarget renders friendly summaries for prometheus_query_tool', () => {
  assert.equal(
    extractResourceTarget('prometheus_query_tool', {
      query: 'topk(5, sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="boutique-prod",container!=""}[5m])))',
    }),
    'boutique-prod · Pod CPU 用量',
  );
  assert.equal(
    extractResourceTarget('prometheus_query_tool', {
      query: 'topk(5, sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{cluster="prod-shop",namespace="boutique-prod"}[5m])))',
    }),
    'prod-shop/boutique-prod · CPU 限流率',
  );
});

test('validateClusterNameClient and /cluster-mgr/ auth protection', () => {
  assert.equal(validateClusterNameClient('staging-east'), null);
  assert.notEqual(validateClusterNameClient('main'), null);
  assert.notEqual(validateClusterNameClient('a'), null);
  assert.notEqual(validateClusterNameClient('bad_name'), null);
  assert.equal(isProtectedApiUrl('/cluster-mgr/clusters'), true);
});
