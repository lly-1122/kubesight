export const HEADLAMP_BASE_URL = '/headlamp';
export const HEADLAMP_CLUSTER_PREFIX = '/c/main';

export interface HeadlampQuickNavItem {
  id: string;
  label: string;
  path: string;
}

export const HEADLAMP_QUICK_NAV: HeadlampQuickNavItem[] = [
  { id: 'overview', label: '集群全貌', path: '/c/main' },
  { id: 'workloads', label: '工作负载', path: '/c/main/workloads' },
  { id: 'pods', label: 'Pod 列表', path: '/c/main/pods' },
  { id: 'deployments', label: 'Deployments', path: '/c/main/deployments' },
  { id: 'nodes', label: '节点 Nodes', path: '/c/main/nodes' },
  { id: 'namespaces', label: '命名空间', path: '/c/main/namespaces' },
  { id: 'services', label: '服务与网络', path: '/c/main/services' },
  { id: 'events', label: '集群事件', path: '/c/main/events' },
];

export function buildHeadlampUrl(routePath = '/c/main'): string {
  const clean = routePath.startsWith('/') ? routePath : `/${routePath}`;
  if (clean.startsWith(`${HEADLAMP_BASE_URL}/`) || clean === HEADLAMP_BASE_URL) {
    return clean;
  }
  return `${HEADLAMP_BASE_URL}${clean}`;
}

const KIND_TO_HEADLAMP_PLURAL: Record<string, string> = {
  pod: 'pods',
  pods: 'pods',
  po: 'pods',
  deployment: 'deployments',
  deployments: 'deployments',
  deploy: 'deployments',
  daemonset: 'daemonsets',
  daemonsets: 'daemonsets',
  ds: 'daemonsets',
  statefulset: 'statefulsets',
  statefulsets: 'statefulsets',
  sts: 'statefulsets',
  replicaset: 'replicasets',
  replicasets: 'replicasets',
  rs: 'replicasets',
  job: 'jobs',
  jobs: 'jobs',
  cronjob: 'cronjobs',
  cronjobs: 'cronjobs',
  service: 'services',
  services: 'services',
  svc: 'services',
  ingress: 'ingresses',
  ingresses: 'ingresses',
  configmap: 'configmaps',
  configmaps: 'configmaps',
  cm: 'configmaps',
  pvc: 'persistentvolumeclaims',
  persistentvolumeclaim: 'persistentvolumeclaims',
  persistentvolumeclaims: 'persistentvolumeclaims',
  node: 'nodes',
  nodes: 'nodes',
  namespace: 'namespaces',
  namespaces: 'namespaces',
  ns: 'namespaces',
};

/**
 * Converts KubeSight's extracted tool target (e.g. "biz-test / deployment/demo-biz" or "node/k3s-1")
 * into a Headlamp BrowserRouter route path (e.g. "/c/main/deployments/biz-test/demo-biz").
 */
export function resourceTargetToHeadlampPath(target?: string | null): string | null {
  if (!target) return null;
  const trimmed = target.trim();
  if (!trimmed || trimmed.startsWith('子智能体')) return null;

  // Case 1: "<namespace> / <kind>/<name>" or "<namespace> / <kind>"
  if (trimmed.includes(' / ')) {
    const [nsRaw, restRaw] = trimmed.split(' / ', 2);
    const ns = nsRaw.trim();
    const rest = (restRaw || '').trim();
    if (!ns || !rest) return null;

    if (rest.includes('/')) {
      const [kindRaw, nameRaw] = rest.split('/', 2);
      const plural = KIND_TO_HEADLAMP_PLURAL[kindRaw.trim().toLowerCase()];
      const name = nameRaw.trim();
      if (plural && name) {
        return `${HEADLAMP_CLUSTER_PREFIX}/${plural}/${encodeURIComponent(ns)}/${encodeURIComponent(name)}`;
      }
    }

    const listPlural = KIND_TO_HEADLAMP_PLURAL[rest.toLowerCase()];
    if (listPlural) {
      return `${HEADLAMP_CLUSTER_PREFIX}/${listPlural}?namespaces=${encodeURIComponent(ns)}`;
    }
    return `${HEADLAMP_CLUSTER_PREFIX}/namespaces/${encodeURIComponent(ns)}`;
  }

  // Case 2: Cluster-scoped "<kind>/<name>" (e.g. "node/my-node" or "namespace/biz-test")
  if (trimmed.includes('/')) {
    const [kindRaw, nameRaw] = trimmed.split('/', 2);
    const plural = KIND_TO_HEADLAMP_PLURAL[kindRaw.trim().toLowerCase()];
    const name = nameRaw.trim();
    if (plural === 'nodes' && name) {
      return `${HEADLAMP_CLUSTER_PREFIX}/nodes/${encodeURIComponent(name)}`;
    }
    if (plural === 'namespaces' && name) {
      return `${HEADLAMP_CLUSTER_PREFIX}/namespaces/${encodeURIComponent(name)}`;
    }
    if (plural) {
      return `${HEADLAMP_CLUSTER_PREFIX}/${plural}`;
    }
  }

  // Case 3: Bare plural kind (e.g. "nodes", "pods")
  const barePlural = KIND_TO_HEADLAMP_PLURAL[trimmed.toLowerCase()];
  if (barePlural) {
    return `${HEADLAMP_CLUSTER_PREFIX}/${barePlural}`;
  }

  return null;
}

export interface ParsedHeadlampContext {
  breadcrumb: string;
  sessionTitle: string;
  prompt: string;
}

/**
 * Parses Headlamp's current location (e.g. "/headlamp/c/main/pods/biz-test/demo-biz-xxx")
 * so KubeSight can one-click launch an AI troubleshooting session scoped to what the user is viewing.
 */
export function parseHeadlampLocation(
  pathname: string,
  search = '',
): ParsedHeadlampContext {
  const rel = pathname
    .replace(/^\/headlamp\/?/, '/')
    .replace(/^\/c\/[^/]+\/?/, '')
    .replace(/\/+$/, '');

  const segments = rel
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

  let nsQuery = '';
  if (search) {
    try {
      const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
      nsQuery = params.get('namespaces') || '';
    } catch {
      nsQuery = '';
    }
  }

  if (segments.length >= 3) {
    const [kind, ns, name] = segments;
    return {
      breadcrumb: `${kind} / ${ns} / ${name}`,
      sessionTitle: `排查 · ${ns}/${name}`,
      prompt: `请排查命名空间 ${ns} 下的 ${kind} 资源 ${name}：检查当前运行状态、Describe 详情、关联 Events 事件与近期日志，确认是否存在异常风险并给出建议。`,
    };
  }

  if (segments.length === 2) {
    const [kind, name] = segments;
    if (kind === 'namespaces') {
      return {
        breadcrumb: `namespace / ${name}`,
        sessionTitle: `巡检命名空间 · ${name}`,
        prompt: `请全面巡检命名空间 ${name} 下的工作负载、Pod、Service 与最近事件，确认业务运行是否健康。`,
      };
    }
    if (kind === 'nodes') {
      return {
        breadcrumb: `node / ${name}`,
        sessionTitle: `节点诊断 · ${name}`,
        prompt: `请检查集群节点 ${name} 的 Ready 条件、CPU/内存资源水位、系统组件与近期节点事件。`,
      };
    }
    return {
      breadcrumb: `${kind} / ${name}`,
      sessionTitle: `诊断 · ${kind}/${name}`,
      prompt: `请检查集群资源 ${kind}/${name} 的当前状态、配置与相关事件。`,
    };
  }

  if (segments.length === 1) {
    const [section] = segments;
    const nsSuffix = nsQuery ? `（命名空间: ${nsQuery}）` : '';
    return {
      breadcrumb: nsQuery ? `${section} (${nsQuery})` : section,
      sessionTitle: nsQuery ? `巡检 · ${nsQuery} ${section}` : `巡检 · 集群 ${section}`,
      prompt: nsQuery
        ? `请检查命名空间 ${nsQuery} 下所有 ${section} 资源的健康状况与近期异常事件。`
        : `请检查当前集群 ${section} 资源的整体健康状态${nsSuffix}，列出任何非健康项或近期告警事件。`,
    };
  }

  return {
    breadcrumb: 'main / 集群全貌',
    sessionTitle: '集群全面健康巡检',
    prompt: '请帮我做一次集群全面巡检：核查节点水位、核心组件以及各命名空间中是否存在异常 Pod 或近期 Warning 事件。',
  };
}
