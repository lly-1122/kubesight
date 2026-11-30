import type { ApprovalCallItem } from '../types/kagent.ts';
import { parseSimpleYamlObject, toYaml } from './yamlSerializer.ts';

export type ApprovalMutationKind = 'patch' | 'apply' | 'delete';

export interface JsonPatchOp {
  op: 'add' | 'replace' | 'remove';
  path: string;
  value?: unknown;
}

export interface ApprovalDiffTarget {
  mutationKind: ApprovalMutationKind;
  resourceType: string;
  resourceName: string;
  namespace?: string;
  apiPath: string;
  patchObj?: Record<string, unknown>;
  jsonPatchOps?: JsonPatchOp[];
  manifestRaw?: string;
  manifestObj?: Record<string, unknown>;
}

export interface FieldChangeItem {
  path: string;
  before: string;
  after: string;
  changeType: 'modified' | 'added' | 'removed';
}

export interface UnifiedDiffLine {
  kind: 'context' | 'removed' | 'added';
  text: string;
}

export interface ComputedApprovalDiff {
  status: 'changed' | 'no_change' | 'create' | 'delete' | 'unparsed';
  fieldChanges: FieldChangeItem[];
  diffLines: UnifiedDiffLine[];
  beforeYaml: string;
  afterYaml: string;
  summary: string;
}

interface ResourceRouteSpec {
  groupPrefix: string;
  plural: string;
  namespaced: boolean;
}

const RESOURCE_ROUTES: Record<string, ResourceRouteSpec> = {
  pod: { groupPrefix: '/api/v1', plural: 'pods', namespaced: true },
  pods: { groupPrefix: '/api/v1', plural: 'pods', namespaced: true },
  po: { groupPrefix: '/api/v1', plural: 'pods', namespaced: true },
  deployment: { groupPrefix: '/apis/apps/v1', plural: 'deployments', namespaced: true },
  deployments: { groupPrefix: '/apis/apps/v1', plural: 'deployments', namespaced: true },
  deploy: { groupPrefix: '/apis/apps/v1', plural: 'deployments', namespaced: true },
  statefulset: { groupPrefix: '/apis/apps/v1', plural: 'statefulsets', namespaced: true },
  statefulsets: { groupPrefix: '/apis/apps/v1', plural: 'statefulsets', namespaced: true },
  sts: { groupPrefix: '/apis/apps/v1', plural: 'statefulsets', namespaced: true },
  daemonset: { groupPrefix: '/apis/apps/v1', plural: 'daemonsets', namespaced: true },
  daemonsets: { groupPrefix: '/apis/apps/v1', plural: 'daemonsets', namespaced: true },
  ds: { groupPrefix: '/apis/apps/v1', plural: 'daemonsets', namespaced: true },
  replicaset: { groupPrefix: '/apis/apps/v1', plural: 'replicasets', namespaced: true },
  replicasets: { groupPrefix: '/apis/apps/v1', plural: 'replicasets', namespaced: true },
  rs: { groupPrefix: '/apis/apps/v1', plural: 'replicasets', namespaced: true },
  service: { groupPrefix: '/api/v1', plural: 'services', namespaced: true },
  services: { groupPrefix: '/api/v1', plural: 'services', namespaced: true },
  svc: { groupPrefix: '/api/v1', plural: 'services', namespaced: true },
  configmap: { groupPrefix: '/api/v1', plural: 'configmaps', namespaced: true },
  configmaps: { groupPrefix: '/api/v1', plural: 'configmaps', namespaced: true },
  cm: { groupPrefix: '/api/v1', plural: 'configmaps', namespaced: true },
  persistentvolumeclaim: {
    groupPrefix: '/api/v1',
    plural: 'persistentvolumeclaims',
    namespaced: true,
  },
  persistentvolumeclaims: {
    groupPrefix: '/api/v1',
    plural: 'persistentvolumeclaims',
    namespaced: true,
  },
  pvc: { groupPrefix: '/api/v1', plural: 'persistentvolumeclaims', namespaced: true },
  cronjob: { groupPrefix: '/apis/batch/v1', plural: 'cronjobs', namespaced: true },
  cronjobs: { groupPrefix: '/apis/batch/v1', plural: 'cronjobs', namespaced: true },
  cj: { groupPrefix: '/apis/batch/v1', plural: 'cronjobs', namespaced: true },
  job: { groupPrefix: '/apis/batch/v1', plural: 'jobs', namespaced: true },
  jobs: { groupPrefix: '/apis/batch/v1', plural: 'jobs', namespaced: true },
  ingress: { groupPrefix: '/apis/networking.k8s.io/v1', plural: 'ingresses', namespaced: true },
  ingresses: { groupPrefix: '/apis/networking.k8s.io/v1', plural: 'ingresses', namespaced: true },
  ing: { groupPrefix: '/apis/networking.k8s.io/v1', plural: 'ingresses', namespaced: true },
  node: { groupPrefix: '/api/v1', plural: 'nodes', namespaced: false },
  nodes: { groupPrefix: '/api/v1', plural: 'nodes', namespaced: false },
  namespace: { groupPrefix: '/api/v1', plural: 'namespaces', namespaced: false },
  namespaces: { groupPrefix: '/api/v1', plural: 'namespaces', namespaced: false },
  ns: { groupPrefix: '/api/v1', plural: 'namespaces', namespaced: false },
};

export function buildK8sResourceApiPath(
  resourceType: string,
  resourceName: string,
  namespace?: string,
): string | null {
  const key = resourceType.trim().toLowerCase().split('.')[0];
  const spec = RESOURCE_ROUTES[key];
  const cleanName = resourceName.trim();
  if (!spec || !cleanName) return null;
  if (spec.namespaced) {
    const ns = (namespace || 'default').trim();
    return `${spec.groupPrefix}/namespaces/${encodeURIComponent(ns)}/${spec.plural}/${encodeURIComponent(cleanName)}`;
  }
  return `${spec.groupPrefix}/${spec.plural}/${encodeURIComponent(cleanName)}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function parsePatchPayload(input: unknown): {
  patchObj?: Record<string, unknown>;
  jsonPatchOps?: JsonPatchOp[];
} {
  if (isPlainObject(input)) return { patchObj: input };
  if (Array.isArray(input)) {
    const ops = input.filter(
      (it): it is JsonPatchOp =>
        isPlainObject(it) &&
        (it.op === 'add' || it.op === 'replace' || it.op === 'remove') &&
        typeof it.path === 'string',
    );
    return ops.length > 0 ? { jsonPatchOps: ops } : {};
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return parsePatchPayload(parsed);
      } catch {
        // fall through to YAML parser
      }
    }
    const yamlObj = parseSimpleYamlObject(trimmed);
    if (yamlObj) return { patchObj: yamlObj };
  }
  return {};
}

function stripInlineCommentValue(raw: string): string {
  return raw.replace(/\s+#.*$/, '').trim().replace(/^['"]|['"]$/g, '');
}

/**
 * Extracts kind, metadata.name, and metadata.namespace from a YAML or JSON K8s manifest.
 */
export function extractManifestMeta(manifest: string): {
  kind?: string;
  name?: string;
  namespace?: string;
  parsedObj?: Record<string, unknown>;
} {
  const trimmed = manifest.trim();
  if (!trimmed) return {};
  const parsedObj = parseSimpleYamlObject(trimmed);
  if (parsedObj) {
    const meta = isPlainObject(parsedObj.metadata) ? parsedObj.metadata : {};
    const kind = typeof parsedObj.kind === 'string' ? parsedObj.kind : undefined;
    const name = typeof meta.name === 'string' ? meta.name : undefined;
    const namespace = typeof meta.namespace === 'string' ? meta.namespace : undefined;
    if (kind || name) {
      return { kind, name, namespace, parsedObj };
    }
  }

  const lines = trimmed.split(/\r?\n/);
  let kind: string | undefined;
  let name: string | undefined;
  let namespace: string | undefined;
  let inMeta = false;
  let metaIndent = -1;
  let sawContent = false;

  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    if (t === '---') {
      if (sawContent) break;
      continue;
    }
    sawContent = true;
    const indent = line.search(/\S/);
    if (indent === 0) {
      inMeta = false;
      const kMatch = line.match(/^kind:\s*(.+)$/);
      if (kMatch) {
        kind = stripInlineCommentValue(kMatch[1]);
        continue;
      }
      if (/^metadata:\s*(?:#.*)?$/.test(line)) {
        inMeta = true;
        metaIndent = -1;
        continue;
      }
    } else if (inMeta) {
      if (metaIndent === -1) metaIndent = indent;
      if (indent === metaIndent) {
        const nMatch = t.match(/^name:\s*(.+)$/);
        if (nMatch) name = stripInlineCommentValue(nMatch[1]);
        const nsMatch = t.match(/^namespace:\s*(.+)$/);
        if (nsMatch) namespace = stripInlineCommentValue(nsMatch[1]);
      }
    }
  }

  return { kind, name, namespace, parsedObj };
}

export function extractApprovalDiffTarget(call: ApprovalCallItem): ApprovalDiffTarget | null {
  const tool = call.name;
  const args = call.args || {};

  if (tool === 'k8s_patch_resource') {
    const resourceType = typeof args.resource_type === 'string' ? args.resource_type : '';
    const resourceName = typeof args.resource_name === 'string' ? args.resource_name : '';
    const namespace = typeof args.namespace === 'string' ? args.namespace : undefined;
    const apiPath = buildK8sResourceApiPath(resourceType, resourceName, namespace);
    if (!apiPath) return null;
    const { patchObj, jsonPatchOps } = parsePatchPayload(args.patch);
    return {
      mutationKind: 'patch',
      resourceType,
      resourceName,
      namespace,
      apiPath,
      patchObj,
      jsonPatchOps,
    };
  }

  if (tool === 'k8s_apply_manifest' || tool === 'k8s_create_resource') {
    const manifestRaw =
      typeof args.manifest === 'string'
        ? args.manifest
        : typeof args.yaml === 'string'
          ? args.yaml
          : '';
    if (!manifestRaw.trim()) return null;
    const meta = extractManifestMeta(manifestRaw);
    const ns =
      (typeof args.namespace === 'string' && args.namespace.trim()) || meta.namespace || 'default';
    if (!meta.kind || !meta.name) return null;
    const apiPath = buildK8sResourceApiPath(meta.kind, meta.name, ns);
    if (!apiPath) return null;
    return {
      mutationKind: 'apply',
      resourceType: meta.kind,
      resourceName: meta.name,
      namespace: ns,
      apiPath,
      manifestRaw,
      manifestObj: meta.parsedObj,
    };
  }

  if (tool === 'k8s_scale_deployment') {
    const resourceName =
      (typeof args.deployment_name === 'string' && args.deployment_name) ||
      (typeof args.resource_name === 'string' && args.resource_name) ||
      (typeof args.name === 'string' && args.name) ||
      '';
    const namespace = typeof args.namespace === 'string' ? args.namespace : undefined;
    const replicas = Number(args.replicas);
    const apiPath = buildK8sResourceApiPath('deployment', resourceName, namespace);
    if (!apiPath || !Number.isFinite(replicas)) return null;
    return {
      mutationKind: 'patch',
      resourceType: 'deployment',
      resourceName,
      namespace,
      apiPath,
      patchObj: { spec: { replicas } },
    };
  }

  if (tool === 'k8s_rollout_restart') {
    const resourceType =
      (typeof args.resource_type === 'string' && args.resource_type) || 'deployment';
    const resourceName =
      (typeof args.resource_name === 'string' && args.resource_name) ||
      (typeof args.name === 'string' && args.name) ||
      '';
    const namespace = typeof args.namespace === 'string' ? args.namespace : undefined;
    const apiPath = buildK8sResourceApiPath(resourceType, resourceName, namespace);
    if (!apiPath) return null;
    return {
      mutationKind: 'patch',
      resourceType,
      resourceName,
      namespace,
      apiPath,
      patchObj: {
        spec: {
          template: {
            metadata: {
              annotations: {
                'kubectl.kubernetes.io/restartedAt': '(rolling-restart)',
              },
            },
          },
        },
      },
    };
  }

  if (tool === 'k8s_delete_resource') {
    const resourceType = typeof args.resource_type === 'string' ? args.resource_type : '';
    const resourceName = typeof args.resource_name === 'string' ? args.resource_name : '';
    const namespace = typeof args.namespace === 'string' ? args.namespace : undefined;
    const apiPath = buildK8sResourceApiPath(resourceType, resourceName, namespace);
    if (!apiPath) return null;
    return {
      mutationKind: 'delete',
      resourceType,
      resourceName,
      namespace,
      apiPath,
    };
  }

  return null;
}

/**
 * Applies a Kubernetes Strategic Merge Patch style overlay onto a cloned resource object.
 * - `null` values delete keys
 * - Arrays of named objects (`name` field) merge matching items by `name`
 */
export function applyStrategicMergePatch(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result = deepClone(current);
  mergeInto(result, patch);
  return result;
}

function mergeInto(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [key, patchVal] of Object.entries(patch)) {
    if (patchVal === null) {
      delete target[key];
      continue;
    }
    const curVal = target[key];
    if (isPlainObject(patchVal) && isPlainObject(curVal)) {
      mergeInto(curVal, patchVal);
      continue;
    }
    if (Array.isArray(patchVal) && Array.isArray(curVal)) {
      const canMergeByName =
        patchVal.length > 0 &&
        patchVal.every((it) => isPlainObject(it) && typeof it.name === 'string') &&
        curVal.every((it) => isPlainObject(it) && typeof it.name === 'string');

      if (canMergeByName) {
        const mergedArr = deepClone(curVal) as Array<Record<string, unknown>>;
        for (const pItem of patchVal as Array<Record<string, unknown>>) {
          const idx = mergedArr.findIndex((c) => c.name === pItem.name);
          if (idx >= 0) {
            mergeInto(mergedArr[idx], pItem);
          } else {
            mergedArr.push(deepClone(pItem));
          }
        }
        target[key] = mergedArr;
        continue;
      }
    }
    target[key] = deepClone(patchVal);
  }
}

/**
 * Projects a full K8s object down to only the subtrees touched by a patch
 * so the YAML diff stays concise and focused on the real change.
 */
function projectByPatchShape(
  source: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, patchVal] of Object.entries(patch)) {
    const srcVal = source[key];
    if (srcVal === undefined) continue;
    if (isPlainObject(patchVal) && isPlainObject(srcVal)) {
      out[key] = projectByPatchShape(srcVal, patchVal);
    } else if (
      Array.isArray(patchVal) &&
      Array.isArray(srcVal) &&
      patchVal.every((it) => isPlainObject(it) && typeof it.name === 'string')
    ) {
      const targetNames = new Set(
        (patchVal as Array<Record<string, unknown>>).map((it) => String(it.name)),
      );
      out[key] = (srcVal as Array<Record<string, unknown>>)
        .filter((it) => isPlainObject(it) && targetNames.has(String(it.name)))
        .map((it) => {
          const matchedPatch = (patchVal as Array<Record<string, unknown>>).find(
            (p) => p.name === it.name,
          );
          if (!matchedPatch) return it;
          const projected = projectByPatchShape(it, matchedPatch);
          return { name: it.name, ...projected };
        });
    } else {
      out[key] = deepClone(srcVal);
    }
  }
  return out;
}

function formatCompactValue(v: unknown): string {
  if (v === undefined) return '(未设置)';
  if (v === null) return '(已移除)';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const str = JSON.stringify(v);
  return str.length > 96 ? `${str.slice(0, 93)}…` : str;
}

function collectFieldChanges(
  before: unknown,
  after: unknown,
  path: string,
  out: FieldChangeItem[],
): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const k of keys) {
      const nextPath = path ? `${path}.${k}` : k;
      collectFieldChanges(before[k], after[k], nextPath, out);
    }
    return;
  }

  if (
    Array.isArray(before) &&
    Array.isArray(after) &&
    before.every((it) => isPlainObject(it) && typeof it.name === 'string') &&
    after.every((it) => isPlainObject(it) && typeof it.name === 'string')
  ) {
    const bMap = new Map(
      (before as Array<Record<string, unknown>>).map((it) => [String(it.name), it]),
    );
    const aMap = new Map(
      (after as Array<Record<string, unknown>>).map((it) => [String(it.name), it]),
    );
    const names = new Set([...bMap.keys(), ...aMap.keys()]);
    for (const name of names) {
      const nextPath = `${path}[name=${name}]`;
      collectFieldChanges(bMap.get(name), aMap.get(name), nextPath, out);
    }
    return;
  }

  const changeType: FieldChangeItem['changeType'] =
    before === undefined ? 'added' : after === undefined ? 'removed' : 'modified';

  out.push({
    path: path || '(root)',
    before: formatCompactValue(before),
    after: formatCompactValue(after),
    changeType,
  });
}

/**
 * Simple LCS-based line diff for concise YAML blocks.
 */
export function computeUnifiedLineDiff(beforeText: string, afterText: string): UnifiedDiffLine[] {
  const a = beforeText ? beforeText.split('\n') : [];
  const b = afterText ? afterText.split('\n') : [];

  // Guard against extremely large manifests (>260 lines): fall back to block diff
  if (a.length * b.length > 70_000) {
    return [
      ...a.map((text): UnifiedDiffLine => ({ kind: 'removed', text })),
      ...b.map((text): UnifiedDiffLine => ({ kind: 'added', text })),
    ];
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const lines: UnifiedDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'context', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: 'removed', text: a[i] });
      i++;
    } else {
      lines.push({ kind: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) {
    lines.push({ kind: 'removed', text: a[i++] });
  }
  while (j < n) {
    lines.push({ kind: 'added', text: b[j++] });
  }

  return lines;
}

function cleanLiveResourceForDiff(raw: Record<string, unknown>): Record<string, unknown> {
  const copy = deepClone(raw);
  delete copy.status;
  if (isPlainObject(copy.metadata)) {
    delete copy.metadata.managedFields;
    delete copy.metadata.resourceVersion;
    delete copy.metadata.uid;
    delete copy.metadata.generation;
    delete copy.metadata.creationTimestamp;
    delete copy.metadata.selfLink;
    if (isPlainObject(copy.metadata.annotations)) {
      delete copy.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'];
      if (Object.keys(copy.metadata.annotations).length === 0) {
        delete copy.metadata.annotations;
      }
    }
  }
  return copy;
}

function decodeJsonPointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

function applyJsonPatchOps(
  current: Record<string, unknown>,
  ops: JsonPatchOp[],
): { after: Record<string, unknown>; fieldChanges: FieldChangeItem[]; beforeYaml: string; afterYaml: string } {
  const after = deepClone(current);
  const fieldChanges: FieldChangeItem[] = [];
  const beforeMap: Record<string, unknown> = {};
  const afterMap: Record<string, unknown> = {};

  for (const op of ops) {
    const segs = op.path.split('/').slice(1).map(decodeJsonPointerToken);
    if (segs.length === 0) continue;
    const displayPath = segs.join('.');

    // Read before value
    let curBefore: unknown = current;
    for (const s of segs) {
      if (Array.isArray(curBefore)) {
        const idx = Number(s);
        curBefore = Number.isInteger(idx) ? curBefore[idx] : undefined;
      } else if (isPlainObject(curBefore)) {
        curBefore = curBefore[s];
      } else {
        curBefore = undefined;
        break;
      }
    }

    // Mutate after object
    let parent: unknown = after;
    for (let i = 0; i < segs.length - 1; i++) {
      const s = segs[i];
      if (Array.isArray(parent)) {
        const idx = Number(s);
        if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) {
          parent = undefined;
          break;
        }
        parent = parent[idx];
      } else if (isPlainObject(parent)) {
        if (parent[s] === undefined || parent[s] === null) {
          parent[s] = {};
        }
        parent = parent[s];
      } else {
        parent = undefined;
        break;
      }
    }

    const leaf = segs[segs.length - 1];
    let curAfter: unknown = op.op === 'remove' ? undefined : op.value;

    if (Array.isArray(parent)) {
      if (leaf === '-' && op.op === 'add') {
        parent.push(deepClone(op.value));
      } else {
        const idx = Number(leaf);
        if (Number.isInteger(idx) && idx >= 0) {
          if (op.op === 'remove') {
            parent.splice(idx, 1);
          } else if (op.op === 'add') {
            parent.splice(idx, 0, deepClone(op.value));
          } else {
            parent[idx] = deepClone(op.value);
          }
        }
      }
    } else if (isPlainObject(parent)) {
      if (op.op === 'remove') {
        delete parent[leaf];
      } else {
        parent[leaf] = deepClone(op.value);
      }
    }

    if (curBefore !== undefined) beforeMap[displayPath] = curBefore;
    if (curAfter !== undefined) afterMap[displayPath] = curAfter;

    if (JSON.stringify(curBefore) !== JSON.stringify(curAfter)) {
      fieldChanges.push({
        path: displayPath,
        before: formatCompactValue(curBefore),
        after: formatCompactValue(curAfter),
        changeType:
          curBefore === undefined ? 'added' : curAfter === undefined ? 'removed' : 'modified',
      });
    }
  }

  return {
    after,
    fieldChanges,
    beforeYaml: Object.keys(beforeMap).length > 0 ? toYaml(beforeMap) : '',
    afterYaml: Object.keys(afterMap).length > 0 ? toYaml(afterMap) : '',
  };
}

export function computeApprovalDiff(
  target: ApprovalDiffTarget,
  liveResource: Record<string, unknown> | null,
  notFound: boolean,
): ComputedApprovalDiff {
  if (target.mutationKind === 'delete') {
    if (!liveResource || notFound) {
      return {
        status: 'no_change',
        fieldChanges: [],
        diffLines: [],
        beforeYaml: '',
        afterYaml: '',
        summary: '目标资源当前在集群中不存在或已被删除',
      };
    }
    const cleaned = cleanLiveResourceForDiff(liveResource);
    const meta = isPlainObject(cleaned.metadata) ? cleaned.metadata : {};
    const spec = isPlainObject(cleaned.spec) ? cleaned.spec : {};
    const focused = {
      kind: cleaned.kind || target.resourceType,
      metadata: {
        name: meta.name || target.resourceName,
        ...(meta.namespace ? { namespace: meta.namespace } : {}),
      },
      ...(Object.keys(spec).length > 0 ? { spec } : {}),
    };
    const beforeYaml = toYaml(focused);
    const diffLines = beforeYaml
      .split('\n')
      .slice(0, 60)
      .map((text): UnifiedDiffLine => ({ kind: 'removed', text }));
    return {
      status: 'delete',
      fieldChanges: [
        {
          path: `${target.resourceType}/${target.resourceName}`,
          before: '运行中 / 存在',
          after: '将被删除',
          changeType: 'removed',
        },
      ],
      diffLines,
      beforeYaml,
      afterYaml: '',
      summary: `将永久删除 ${target.namespace ? `${target.namespace}/` : ''}${target.resourceName}`,
    };
  }

  if (target.mutationKind === 'patch') {
    if (!target.patchObj && (!target.jsonPatchOps || target.jsonPatchOps.length === 0)) {
      return {
        status: 'unparsed',
        fieldChanges: [],
        diffLines: [],
        beforeYaml: '',
        afterYaml: '',
        summary: 'Patch 内容非标准 JSON/YAML，无法自动合成 Diff',
      };
    }
    if (!liveResource) {
      return {
        status: 'unparsed',
        fieldChanges: [],
        diffLines: [],
        beforeYaml: '',
        afterYaml: target.patchObj ? toYaml(target.patchObj) : toYaml(target.jsonPatchOps),
        summary: '未获取到线上基准状态',
      };
    }

    if (target.jsonPatchOps && target.jsonPatchOps.length > 0) {
      const { fieldChanges, beforeYaml, afterYaml } = applyJsonPatchOps(
        liveResource,
        target.jsonPatchOps,
      );
      const diffLines = computeUnifiedLineDiff(beforeYaml, afterYaml);
      if (fieldChanges.length === 0) {
        return {
          status: 'no_change',
          fieldChanges: [],
          diffLines,
          beforeYaml,
          afterYaml,
          summary: '线上资源当前状态与目标 Patch 一致（无实质变更）',
        };
      }
      return {
        status: 'changed',
        fieldChanges,
        diffLines,
        beforeYaml,
        afterYaml,
        summary: `共 ${fieldChanges.length} 处字段变更`,
      };
    }

    const patchObj = target.patchObj!;
    const afterFull = applyStrategicMergePatch(liveResource, patchObj);
    const beforeFocused = projectByPatchShape(liveResource, patchObj);
    const afterFocused = projectByPatchShape(afterFull, patchObj);

    const fieldChanges: FieldChangeItem[] = [];
    collectFieldChanges(beforeFocused, afterFocused, '', fieldChanges);

    const beforeYaml = Object.keys(beforeFocused).length > 0 ? toYaml(beforeFocused) : '';
    const afterYaml = Object.keys(afterFocused).length > 0 ? toYaml(afterFocused) : '';
    const diffLines = computeUnifiedLineDiff(beforeYaml, afterYaml);

    if (fieldChanges.length === 0) {
      return {
        status: 'no_change',
        fieldChanges: [],
        diffLines,
        beforeYaml,
        afterYaml,
        summary: '线上资源当前状态与目标 Patch 一致（无实质变更）',
      };
    }

    return {
      status: 'changed',
      fieldChanges,
      diffLines,
      beforeYaml,
      afterYaml,
      summary: `共 ${fieldChanges.length} 处字段变更`,
    };
  }

  // k8s_apply_manifest
  const afterRaw = target.manifestObj ? toYaml(target.manifestObj) : (target.manifestRaw || '').trim();
  if (notFound || !liveResource) {
    const diffLines = afterRaw
      .split('\n')
      .map((text): UnifiedDiffLine => ({ kind: 'added', text }));
    return {
      status: 'create',
      fieldChanges: [
        {
          path: `${target.resourceType}/${target.resourceName}`,
          before: '(不存在)',
          after: '新建资源',
          changeType: 'added',
        },
      ],
      diffLines,
      beforeYaml: '',
      afterYaml: afterRaw,
      summary: `将在 ${target.namespace || 'default'} 新建 ${target.resourceType}/${target.resourceName}`,
    };
  }

  const cleanedLive = cleanLiveResourceForDiff(liveResource);
  if (target.manifestObj) {
    const mergedAfter = applyStrategicMergePatch(cleanedLive, target.manifestObj);
    const beforeFocused = projectByPatchShape(cleanedLive, target.manifestObj);
    const afterFocused = projectByPatchShape(mergedAfter, target.manifestObj);
    const fieldChanges: FieldChangeItem[] = [];
    collectFieldChanges(beforeFocused, afterFocused, '', fieldChanges);
    const beforeYaml = toYaml(beforeFocused);
    const afterYaml = toYaml(afterFocused);
    const diffLines = computeUnifiedLineDiff(beforeYaml, afterYaml);
    return {
      status: fieldChanges.length > 0 ? 'changed' : 'no_change',
      fieldChanges,
      diffLines,
      beforeYaml,
      afterYaml,
      summary:
        fieldChanges.length > 0
          ? `共 ${fieldChanges.length} 处字段变更`
          : '线上资源与目标 Manifest 一致',
    };
  }

  const beforeYaml = toYaml(cleanedLive);
  const diffLines = computeUnifiedLineDiff(beforeYaml, afterRaw);
  const hasChanges = diffLines.some((l) => l.kind !== 'context');
  return {
    status: hasChanges ? 'changed' : 'no_change',
    fieldChanges: [],
    diffLines,
    beforeYaml,
    afterYaml: afterRaw,
    summary: hasChanges ? 'Manifest 与线上当前配置存在差异' : 'Manifest 与线上配置一致',
  };
}
