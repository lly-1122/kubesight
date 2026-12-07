export interface ClusterInfo {
  id: string;
  label: string;
  source?: string;
  server?: string;
}

export const DEFAULT_CLUSTER_ID = 'main';
export const CLUSTER_STORAGE_KEY = 'ks-active-cluster';

const KNOWN_BARE_METRIC_RE =
  /^(?:node_|kube_|container_|process_|go_|prometheus_|alertmanager_|coredns_|apiserver_|traefik_|up$)/;

const PROM_RESERVED_BEFORE_BRACE = new Set(['on', 'ignoring', 'by', 'without', 'group_left', 'group_right']);

export function loadSavedClusterId(): string {
  if (typeof window === 'undefined') return DEFAULT_CLUSTER_ID;
  try {
    const saved = window.localStorage.getItem(CLUSTER_STORAGE_KEY)?.trim();
    return saved || DEFAULT_CLUSTER_ID;
  } catch {
    return DEFAULT_CLUSTER_ID;
  }
}

export function saveClusterId(clusterId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CLUSTER_STORAGE_KEY, clusterId || DEFAULT_CLUSTER_ID);
  } catch {
    // ignore storage errors
  }
}

function escapePromExact(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Returns the PromQL label matcher isolating a single cluster:
 * - `'main'` -> `cluster=""` (matches locally scraped host k3s series without a cluster label)
 * - `'prod-shop'` -> `cluster="prod-shop"` (matches remote_write series tagged with external_labels)
 */
export function buildClusterLabelMatcher(clusterId: string = DEFAULT_CLUSTER_ID): string {
  const id = (clusterId || DEFAULT_CLUSTER_ID).trim();
  if (!id || id === DEFAULT_CLUSTER_ID) {
    return 'cluster=""';
  }
  return `cluster="${escapePromExact(id)}"`;
}

/**
 * Injects the cluster label matcher (`cluster=""` for `main`, `cluster="<id>"` for remote clusters)
 * into PromQL metric selectors without altering quoted strings, label lists, or queries that already
 * specify a `cluster` matcher.
 */
export function scopePromqlToCluster(
  rawQuery: string,
  clusterId: string = DEFAULT_CLUSTER_ID,
): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) return '';

  const id = (clusterId || DEFAULT_CLUSTER_ID).trim() || DEFAULT_CLUSTER_ID;
  const clusterVal = id === DEFAULT_CLUSTER_ID ? '' : escapePromExact(id);

  // Explicit placeholder form: $cluster or {{cluster}}
  if (/\{\{\s*cluster\s*\}\}|\$cluster\b/.test(trimmed)) {
    return trimmed.replace(/\{\{\s*cluster\s*\}\}|\$cluster\b/g, clusterVal);
  }

  const matcher = buildClusterLabelMatcher(id);
  const len = trimmed.length;
  let i = 0;
  let out = '';

  const isIdentStart = (ch: string) => /[A-Za-z_:]/.test(ch);
  const isIdentChar = (ch: string) => /[A-Za-z0-9_:]/.test(ch);

  const readQuoted = (quote: string): string => {
    let buf = quote;
    i += 1;
    while (i < len) {
      const c = trimmed[i];
      buf += c;
      i += 1;
      if (c === '\\' && quote !== '`' && i < len) {
        buf += trimmed[i];
        i += 1;
        continue;
      }
      if (c === quote) break;
    }
    return buf;
  };

  const readBraceBlock = (): string => {
    // Assumes trimmed[i] === '{'
    let buf = '{';
    i += 1;
    while (i < len) {
      const c = trimmed[i];
      if (c === '"' || c === "'" || c === '`') {
        buf += readQuoted(c);
        continue;
      }
      buf += c;
      i += 1;
      if (c === '}') break;
    }
    return buf;
  };

  const hasClusterLabel = (braceContent: string): boolean => {
    // Strip quoted values before checking label keys inside {...}
    const stripped = braceContent.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g, '""');
    return /\bcluster\s*(?:=|!=|=~|!~)/.test(stripped);
  };

  while (i < len) {
    const ch = trimmed[i];

    // Preserve string literals untouched
    if (ch === '"' || ch === "'" || ch === '`') {
      out += readQuoted(ch);
      continue;
    }

    // Preserve comments untouched
    if (ch === '#') {
      const nl = trimmed.indexOf('\n', i);
      if (nl === -1) {
        out += trimmed.slice(i);
        break;
      }
      out += trimmed.slice(i, nl + 1);
      i = nl + 1;
      continue;
    }

    // Standalone `{...}` selector (e.g. `{__name__="up"}`)
    if (ch === '{') {
      const block = readBraceBlock();
      const inner = block.slice(1, -1).trim();
      if (!hasClusterLabel(inner)) {
        out += inner ? `{${matcher},${inner}}` : `{${matcher}}`;
      } else {
        out += block;
      }
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentChar(trimmed[i])) i += 1;
      const ident = trimmed.slice(start, i);

      // Look ahead past spaces
      let j = i;
      while (j < len && (trimmed[j] === ' ' || trimmed[j] === '\t')) j += 1;
      const nextCh = j < len ? trimmed[j] : '';

      if (nextCh === '{' && !PROM_RESERVED_BEFORE_BRACE.has(ident.toLowerCase())) {
        const ws = trimmed.slice(i, j);
        i = j;
        const block = readBraceBlock();
        const inner = block.slice(1, -1).trim();
        if (!hasClusterLabel(inner)) {
          out += `${ident}${ws}${inner ? `{${matcher},${inner}}` : `{${matcher}}`}`;
        } else {
          out += `${ident}${ws}${block}`;
        }
        continue;
      }

      // Bare metric name (not a function call, not a label key, and matches known K8s/Prom metric prefix)
      if (
        nextCh !== '(' &&
        nextCh !== '=' &&
        nextCh !== '!' &&
        KNOWN_BARE_METRIC_RE.test(ident)
      ) {
        out += `${ident}{${matcher}}`;
        continue;
      }

      out += ident;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

interface HeadlampConfigCluster {
  name?: string;
  server?: string;
  meta_data?: {
    source?: string;
    originalName?: string;
  };
}

/**
 * Discovers registered Kubernetes clusters from Headlamp's `/headlamp/config` endpoint.
 * Always guarantees `main` is present and placed first.
 */
export async function fetchAvailableClusters(): Promise<ClusterInfo[]> {
  try {
    const res = await fetch('/headlamp/config', {
      signal: AbortSignal.timeout(4500),
      cache: 'no-store',
    });
    if (!res.ok) {
      return [{ id: DEFAULT_CLUSTER_ID, label: DEFAULT_CLUSTER_ID, source: 'incluster' }];
    }
    const json = (await res.json()) as { clusters?: HeadlampConfigCluster[] };
    const raw = Array.isArray(json?.clusters) ? json.clusters : [];
    const seen = new Set<string>();
    const list: ClusterInfo[] = [];

    for (const c of raw) {
      const id = String(c?.name || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push({
        id,
        label: id,
        source: c?.meta_data?.source,
        server: c?.server,
      });
    }

    if (!seen.has(DEFAULT_CLUSTER_ID)) {
      list.unshift({ id: DEFAULT_CLUSTER_ID, label: DEFAULT_CLUSTER_ID, source: 'incluster' });
    } else {
      list.sort((a, b) => {
        if (a.id === DEFAULT_CLUSTER_ID) return -1;
        if (b.id === DEFAULT_CLUSTER_ID) return 1;
        return a.id.localeCompare(b.id);
      });
    }
    return list;
  } catch {
    return [{ id: DEFAULT_CLUSTER_ID, label: DEFAULT_CLUSTER_ID, source: 'incluster' }];
  }
}
