import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { copyToClipboard } from '@/lib/clipboard';
import {
  fetchManagedClusters,
  generateClusterManifest,
  onboardCluster,
  removeManagedCluster,
  testClusterConnection,
  validateClusterNameClient,
  type ClusterProbeResponse,
  type ManagedClusterStatus,
  type OnboardingManifestResponse,
} from '@/lib/clusterMgrApi';

export type ClusterModalTab = 'list' | 'add';

interface ClusterOnboardingModalProps {
  open: boolean;
  initialTab?: ClusterModalTab;
  activeCluster: string;
  onClose: () => void;
  onSelectCluster: (clusterId: string) => void;
  onClustersChanged: (newActiveCluster?: string) => void;
}

export function ClusterOnboardingModal(props: ClusterOnboardingModalProps) {
  if (!props.open) return null;
  return <ClusterOnboardingModalContent {...props} />;
}

function ClusterOnboardingModalContent({
  initialTab = 'add',
  activeCluster,
  onClose,
  onSelectCluster,
  onClustersChanged,
}: ClusterOnboardingModalProps) {
  const [tab, setTab] = useState<ClusterModalTab>(initialTab);
  const [clusters, setClusters] = useState<ManagedClusterStatus[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [defaultRwUrl, setDefaultRwUrl] = useState('http://host.k3d.internal:30909/api/v1/write');
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // Add-cluster wizard state
  const [clusterName, setClusterName] = useState('');
  const [includeMonitoring, setIncludeMonitoring] = useState(true);
  const [remoteWriteUrl, setRemoteWriteUrl] = useState('');
  const [manifest, setManifest] = useState<OnboardingManifestResponse | null>(null);
  const [generatingManifest, setGeneratingManifest] = useState(false);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Step 2 credential input
  const [authMode, setAuthMode] = useState<'kubeconfig' | 'manual'>('kubeconfig');
  const [kubeconfigText, setKubeconfigText] = useState('');
  const [serverOverride, setServerOverride] = useState('');
  const [manualServer, setManualServer] = useState('');
  const [manualToken, setManualToken] = useState('');
  const [manualCaData, setManualCaData] = useState('');
  const [manualInsecure, setManualInsecure] = useState(false);

  const [testing, setTesting] = useState(false);
  const [probeResult, setProbeResult] = useState<ClusterProbeResponse | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const lanRemoteWriteUrl = useMemo(() => {
    if (typeof window === 'undefined' || !window.location.hostname) {
      return 'http://host.k3d.internal:30909/api/v1/write';
    }
    return `http://${window.location.hostname}:30909/api/v1/write`;
  }, []);

  const loadClusters = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await fetchManagedClusters();
      setClusters(res.clusters);
      if (res.defaultRemoteWriteUrl) {
        setDefaultRwUrl(res.defaultRemoteWriteUrl);
        setRemoteWriteUrl((prev) => prev || res.defaultRemoteWriteUrl);
      }
    } catch (err) {
      setListError(err instanceof Error ? err.message : '加载集群状态失败');
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetchManagedClusters()
      .then((res) => {
        if (!active) return;
        setClusters(res.clusters);
        if (res.defaultRemoteWriteUrl) {
          setDefaultRwUrl(res.defaultRemoteWriteUrl);
          setRemoteWriteUrl((prev) => prev || res.defaultRemoteWriteUrl);
        }
        setListError(null);
      })
      .catch((err) => {
        if (!active) return;
        setListError(err instanceof Error ? err.message : '加载集群状态失败');
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [submitting, onClose]);

  const nameValidationError = clusterName.trim() ? validateClusterNameClient(clusterName) : null;
  const effectiveRwUrl = remoteWriteUrl.trim() || defaultRwUrl;

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    }
  };

  const handleDownloadYaml = () => {
    if (!manifest) return;
    const blob = new Blob([manifest.manifestYaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kubesight-onboard-${manifest.clusterName}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleGenerateManifest = async () => {
    const err = validateClusterNameClient(clusterName);
    if (err) {
      setManifestError(err);
      return;
    }
    setGeneratingManifest(true);
    setManifestError(null);
    try {
      const res = await generateClusterManifest({
        clusterName: clusterName.trim().toLowerCase(),
        includeMonitoring,
        remoteWriteUrl: effectiveRwUrl,
      });
      setManifest(res);
    } catch (e) {
      setManifestError(e instanceof Error ? e.message : '生成失败');
    } finally {
      setGeneratingManifest(false);
    }
  };

  const buildPayload = () => {
    const normalizedName = clusterName.trim().toLowerCase();
    if (authMode === 'kubeconfig') {
      return {
        name: normalizedName,
        kubeconfig: kubeconfigText.trim(),
        serverOverride: serverOverride.trim() || undefined,
      };
    }
    return {
      name: normalizedName,
      server: manualServer.trim(),
      token: manualToken.trim(),
      caData: manualCaData.trim() || undefined,
      insecureSkipTlsVerify: manualInsecure,
    };
  };

  const handleTest = async () => {
    const nErr = validateClusterNameClient(clusterName);
    if (nErr) {
      setProbeResult({ ok: false, error: nErr });
      return;
    }
    setTesting(true);
    setProbeResult(null);
    setSubmitError(null);
    try {
      const res = await testClusterConnection(buildPayload());
      setProbeResult(res);
    } catch (e) {
      setProbeResult({ ok: false, error: e instanceof Error ? e.message : '测试请求异常' });
    } finally {
      setTesting(false);
    }
  };

  const handleOnboard = async () => {
    const nErr = validateClusterNameClient(clusterName);
    if (nErr) {
      setSubmitError(nErr);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await onboardCluster(buildPayload());
      if (res.clusters) setClusters(res.clusters);
      const addedId = res.clusterId || clusterName.trim().toLowerCase();
      onClustersChanged(addedId);
      setClusterName('');
      setKubeconfigText('');
      setServerOverride('');
      setManualServer('');
      setManualToken('');
      setManualCaData('');
      setManifest(null);
      setProbeResult(null);
      onClose();
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : '接入失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemove = async (id: string) => {
    setRemovingId(id);
    setListError(null);
    try {
      const res = await removeManagedCluster(id);
      if (res.clusters) setClusters(res.clusters);
      setConfirmRemoveId(null);
      onClustersChanged(activeCluster === id ? 'main' : undefined);
    } catch (e) {
      setListError(e instanceof Error ? e.message : '移除集群失败');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 backdrop-blur-[2px] sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="多集群接入与管理"
        className="ks-modal-panel flex max-h-[90vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-line bg-elevated shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line-subtle bg-surface px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-well text-chart-1">
              <Server className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-[14.5px] font-semibold text-ink">多集群接入与管理</h2>
              <p className="truncate text-[12px] text-muted">
                1 条命令通过 DaemonSet 自动铺开全节点监控，安全接入只读集群视图
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="关闭多集群管理弹窗"
            className="ks-tap rounded-lg p-1.5 text-muted transition-colors hover:bg-chip hover:text-ink disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center justify-between gap-2 border-b border-line-subtle bg-surface/60 px-5 py-2">
          <div className="inline-flex rounded-lg border border-line-subtle bg-well p-0.5 text-[12.5px]">
            <button
              type="button"
              onClick={() => setTab('add')}
              className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'add' ? 'bg-surface text-ink shadow-2xs' : 'text-muted hover:text-ink'
              }`}
            >
              <Plus className="h-3.5 w-3.5 text-chart-1" />
              <span>接入新集群</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('list')}
              className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors ${
                tab === 'list' ? 'bg-surface text-ink shadow-2xs' : 'text-muted hover:text-ink'
              }`}
            >
              <Server className="h-3.5 w-3.5" />
              <span>已接入集群</span>
              <span className="rounded bg-chip px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-ink-2">
                {clusters.length}
              </span>
            </button>
          </div>

          {tab === 'list' && (
            <button
              type="button"
              onClick={() => void loadClusters()}
              disabled={loadingList}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2 hover:border-line-strong hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              <span>刷新状态</span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === 'list' ? (
            <div className="space-y-3">
              {listError && (
                <div className="flex items-start gap-2 rounded-xl border border-err-line bg-err-soft px-3.5 py-2.5 text-[12.5px] text-err-ink">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{listError}</span>
                </div>
              )}

              {loadingList && clusters.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-muted">
                  <Loader2 className="h-4 w-4 animate-spin text-chart-1" />
                  <span>正在探测各集群 API 与 Prometheus 汇聚状态…</span>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {clusters.map((c) => {
                    const isCurrent = c.id === activeCluster;
                    const isConfirming = confirmRemoveId === c.id;
                    const isRemoving = removingId === c.id;
                    return (
                      <div
                        key={c.id}
                        className={`rounded-xl border p-3.5 transition-colors ${
                          isCurrent
                            ? 'border-chart-1/60 bg-info-soft/40'
                            : 'border-line-subtle bg-surface'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                                c.reachable ? 'bg-ok' : 'bg-err'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-[13.5px] font-semibold text-ink">
                                  {c.name}
                                </span>
                                {isCurrent && (
                                  <span className="rounded bg-info-soft px-1.5 py-0.5 text-[11px] font-medium text-info-ink">
                                    当前查看
                                  </span>
                                )}
                                {!c.removable && (
                                  <span className="rounded bg-chip px-1.5 py-0.5 text-[11px] text-muted">
                                    内置主控
                                  </span>
                                )}
                                {c.metricsActive ? (
                                  <span className="inline-flex items-center gap-1 rounded bg-ok-soft px-1.5 py-0.5 text-[11px] text-ok-ink">
                                    <Activity className="h-3 w-3" />
                                    指标已汇聚
                                  </span>
                                ) : (
                                  <span className="rounded bg-chip px-1.5 py-0.5 text-[11px] text-muted">
                                    仅资源代理
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11.5px] text-muted">
                                <span>{c.server}</span>
                                {c.k8sVersion && <span>{c.k8sVersion}</span>}
                                {c.nodeCount !== null && (
                                  <span className="tabular-nums">{c.nodeCount} 节点</span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {!isCurrent && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectCluster(c.id);
                                  onClose();
                                }}
                                className="ks-tap rounded-lg border border-line bg-well px-2.5 py-1 text-[12px] font-medium text-ink hover:border-line-strong hover:bg-surface"
                              >
                                切换至此集群
                              </button>
                            )}
                            {c.removable &&
                              (isConfirming ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={isRemoving}
                                    onClick={() => void handleRemove(c.id)}
                                    className="ks-tap inline-flex items-center gap-1 rounded-lg bg-err px-2.5 py-1 text-[12px] font-medium text-white disabled:opacity-60"
                                  >
                                    {isRemoving && <Loader2 className="h-3 w-3 animate-spin" />}
                                    <span>确认移除</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isRemoving}
                                    onClick={() => setConfirmRemoveId(null)}
                                    className="ks-tap rounded-lg border border-line px-2 py-1 text-[12px] text-muted hover:text-ink"
                                  >
                                    取消
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveId(c.id)}
                                  title={`移除集群 ${c.name}`}
                                  aria-label={`移除集群 ${c.name}`}
                                  className="ks-tap rounded-lg border border-line-subtle p-1.5 text-muted hover:border-err-line hover:bg-err-soft hover:text-err-ink"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setTab('add')}
                  className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-dashed border-line-strong bg-well/60 px-3.5 py-2 text-[12.5px] font-medium text-ink-2 hover:border-chart-1 hover:bg-surface hover:text-ink"
                >
                  <Plus className="h-3.5 w-3.5 text-chart-1" />
                  <span>接入新的 Kubernetes 集群</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Step 1: Cluster Name + Optional One-Click Onboarding Kit */}
              <div className="rounded-xl border border-line-subtle bg-surface p-4">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-info-soft font-mono text-[11.5px] font-bold text-info-ink">
                    1
                  </span>
                  <span>命名集群并生成一键初始化清单（目标集群仅需执行 1 次）</span>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="ks-onboard-name"
                      className="mb-1 block text-[12px] font-medium text-ink-2"
                    >
                      集群标识名称 <span className="text-err">*</span>
                    </label>
                    <input
                      id="ks-onboard-name"
                      type="text"
                      value={clusterName}
                      onChange={(e) => {
                        setClusterName(e.target.value);
                        setManifestError(null);
                        setSubmitError(null);
                      }}
                      placeholder="例如：staging-east / edge-lab"
                      className="h-9 w-full rounded-lg border border-line bg-well px-3 font-mono text-[12.5px] text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none"
                    />
                    {nameValidationError && (
                      <p className="mt-1 text-[11.5px] text-err-ink">{nameValidationError}</p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="ks-onboard-rw"
                      className="mb-1 block text-[12px] font-medium text-ink-2"
                    >
                      中心 Prometheus Remote Write 地址
                    </label>
                    <input
                      id="ks-onboard-rw"
                      type="text"
                      disabled={!includeMonitoring}
                      value={remoteWriteUrl}
                      onChange={(e) => setRemoteWriteUrl(e.target.value)}
                      placeholder={defaultRwUrl}
                      className="h-9 w-full rounded-lg border border-line bg-well px-3 font-mono text-[12px] text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none disabled:opacity-50"
                    />
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                      <span>快捷填充：</span>
                      <button
                        type="button"
                        onClick={() => setRemoteWriteUrl('http://host.k3d.internal:30909/api/v1/write')}
                        className="rounded bg-chip px-1.5 py-0.5 font-mono text-ink-2 hover:bg-chip-hover"
                      >
                        本机 k3d
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemoteWriteUrl(lanRemoteWriteUrl)}
                        className="rounded bg-chip px-1.5 py-0.5 font-mono text-ink-2 hover:bg-chip-hover"
                      >
                        局域网 IP
                      </button>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink-2">
                    <input
                      type="checkbox"
                      checked={includeMonitoring}
                      onChange={(e) => setIncludeMonitoring(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-line accent-chart-1"
                    />
                    <span>同时包含全节点监控 Agent（DaemonSet 自动覆盖全部节点 + 汇聚指标）</span>
                  </label>

                  <button
                    type="button"
                    disabled={generatingManifest || !clusterName.trim() || Boolean(nameValidationError)}
                    onClick={() => void handleGenerateManifest()}
                    className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-well px-3 text-[12px] font-medium text-ink hover:bg-chip disabled:opacity-50"
                  >
                    {generatingManifest ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-chart-1" />
                    ) : (
                      <Terminal className="h-3.5 w-3.5 text-chart-1" />
                    )}
                    <span>生成接入命令</span>
                  </button>
                </div>

                {manifestError && (
                  <p className="mt-2 text-[12px] text-err-ink">{manifestError}</p>
                )}

                {manifest && (
                  <div className="mt-3 space-y-2.5 rounded-xl border border-line-subtle bg-well/80 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-ink">
                        ① 在目标集群执行初始化（创建只读 SA
                        {manifest.includeMonitoring ? ' + 部署轻量监控 Agent' : ''}）：
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleDownloadYaml}
                          className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11.5px] text-ink-2 hover:text-ink"
                        >
                          <Download className="h-3 w-3" />
                          <span>下载 YAML</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopy('apply', manifest.applyCommand)}
                          className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11.5px] text-ink-2 hover:text-ink"
                        >
                          {copiedKey === 'apply' ? (
                            <Check className="h-3 w-3 text-ok" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          <span>{copiedKey === 'apply' ? '已复制命令' : '复制一键命令'}</span>
                        </button>
                      </div>
                    </div>
                    <pre className="max-h-28 overflow-auto rounded-lg border border-line-subtle bg-canvas p-2.5 font-mono text-[11px] leading-relaxed text-ink-2">
                      {manifest.applyCommand}
                    </pre>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[12px] font-medium text-ink">
                        ② 提取目标集群的最小权限只读 kubeconfig（复制输出粘贴到下方步骤 2）：
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopy('extract', manifest.extractKubeconfigCommand)}
                        className="ks-tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11.5px] text-ink-2 hover:text-ink"
                      >
                        {copiedKey === 'extract' ? (
                          <Check className="h-3 w-3 text-ok" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === 'extract' ? '已复制' : '复制提取命令'}</span>
                      </button>
                    </div>
                    <pre className="max-h-20 overflow-auto rounded-lg border border-line-subtle bg-canvas p-2.5 font-mono text-[11px] leading-relaxed text-ink-2">
                      {manifest.extractKubeconfigCommand}
                    </pre>
                  </div>
                )}
              </div>

              {/* Step 2: Credentials & Live Test */}
              <div className="rounded-xl border border-line-subtle bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-info-soft font-mono text-[11.5px] font-bold text-info-ink">
                      2
                    </span>
                    <span>填入目标集群只读凭据并验证连通</span>
                  </div>

                  <div className="inline-flex rounded-lg border border-line-subtle bg-well p-0.5 text-[11.5px]">
                    <button
                      type="button"
                      onClick={() => setAuthMode('kubeconfig')}
                      className={`rounded-md px-2.5 py-0.5 font-medium ${
                        authMode === 'kubeconfig' ? 'bg-surface text-ink shadow-2xs' : 'text-muted'
                      }`}
                    >
                      粘贴 kubeconfig
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthMode('manual')}
                      className={`rounded-md px-2.5 py-0.5 font-medium ${
                        authMode === 'manual' ? 'bg-surface text-ink shadow-2xs' : 'text-muted'
                      }`}
                    >
                      手动填写 Token
                    </button>
                  </div>
                </div>

                {authMode === 'kubeconfig' ? (
                  <div className="mt-3 space-y-2.5">
                    <textarea
                      rows={6}
                      value={kubeconfigText}
                      onChange={(e) => {
                        setKubeconfigText(e.target.value);
                        setProbeResult(null);
                        setSubmitError(null);
                      }}
                      placeholder="粘贴目标集群的 kubeconfig YAML（支持步骤 1 提取的只读 Token kubeconfig 或 k3d kubeconfig get 输出）"
                      className="w-full rounded-lg border border-line bg-well p-2.5 font-mono text-[11.5px] leading-relaxed text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none"
                    />
                    <div>
                      <label
                        htmlFor="ks-server-override"
                        className="mb-1 block text-[11.5px] text-muted"
                      >
                        API Server 地址覆盖（可选；若粘贴的 k3d kubeconfig 中为 0.0.0.0 或 127.0.0.1，请在此填入宿主机局域网 IP，如 https://宿主机IP:26443）
                      </label>
                      <input
                        id="ks-server-override"
                        type="text"
                        value={serverOverride}
                        onChange={(e) => setServerOverride(e.target.value)}
                        placeholder="留空则使用 kubeconfig 中的 server 字段"
                        className="h-8 w-full rounded-lg border border-line bg-well px-3 font-mono text-[12px] text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    <div>
                      <label className="mb-1 block text-[12px] text-ink-2">
                        API Server 地址 (HTTPS) <span className="text-err">*</span>
                      </label>
                      <input
                        type="text"
                        value={manualServer}
                        onChange={(e) => setManualServer(e.target.value)}
                        placeholder="https://192.168.x.x:6443"
                        className="h-9 w-full rounded-lg border border-line bg-well px-3 font-mono text-[12px] text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[12px] text-ink-2">
                        Bearer Token (只读 ServiceAccount) <span className="text-err">*</span>
                      </label>
                      <input
                        type="password"
                        value={manualToken}
                        onChange={(e) => setManualToken(e.target.value)}
                        placeholder="eyJhbGciOiJSUzI1NiIs..."
                        className="h-9 w-full rounded-lg border border-line bg-well px-3 font-mono text-[12px] text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[12px] text-ink-2">
                        CA 证书 Base64（certificate-authority-data，可选）
                      </label>
                      <textarea
                        rows={2}
                        value={manualCaData}
                        onChange={(e) => setManualCaData(e.target.value)}
                        placeholder="LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t..."
                        className="w-full rounded-lg border border-line bg-well p-2 font-mono text-[11.5px] text-ink placeholder:text-muted focus:border-chart-1 focus:outline-none"
                      />
                    </div>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-muted">
                      <input
                        type="checkbox"
                        checked={manualInsecure}
                        onChange={(e) => setManualInsecure(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-line accent-chart-1"
                      />
                      <span>未提供 CA 时跳过 TLS 证书校验（仅限受控内网测试环境）</span>
                    </label>
                  </div>
                )}

                {/* Probe & Error Feedback */}
                {probeResult && (
                  <div
                    className={`mt-3 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px] ${
                      probeResult.ok
                        ? 'border-ok-line bg-ok-soft text-ok-ink'
                        : 'border-err-line bg-err-soft text-err-ink'
                    }`}
                  >
                    {probeResult.ok ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    )}
                    <span>
                      {probeResult.ok
                        ? `连通成功 · Kubernetes ${probeResult.k8sVersion ?? ''}${
                            probeResult.nodeCount !== null && probeResult.nodeCount !== undefined
                              ? ` · 检测到 ${probeResult.nodeCount} 个节点`
                              : ''
                          }${probeResult.latencyMs !== undefined ? ` · 耗时 ${probeResult.latencyMs}ms` : ''}`
                        : probeResult.error}
                    </span>
                  </div>
                )}

                {submitError && (
                  <div className="mt-3 flex items-start gap-2 rounded-xl border border-err-line bg-err-soft px-3.5 py-2.5 text-[12.5px] text-err-ink">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{submitError}</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-subtle bg-surface px-5 py-3">
          <div className="flex items-center gap-1.5 text-[12px] text-muted">
            <ShieldCheck className="h-3.5 w-3.5 text-ok" />
            <span>凭据仅持久化于受控 Secret，浏览器永不回显明文 Token</span>
          </div>

          {tab === 'add' ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={testing || submitting || !clusterName.trim()}
                onClick={() => void handleTest()}
                className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-well px-3 text-[12.5px] font-medium text-ink hover:bg-chip disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-chart-1" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5 text-chart-1" />
                )}
                <span>测试连通性</span>
              </button>
              <button
                type="button"
                disabled={submitting || !clusterName.trim() || Boolean(nameValidationError)}
                onClick={() => void handleOnboard()}
                className="ks-tap inline-flex h-8 items-center gap-1.5 rounded-lg bg-cta px-3.5 text-[12.5px] font-medium text-cta-fg hover:opacity-95 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                <span>{submitting ? '接入并重载网关中…' : '确认接入集群'}</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="ks-tap rounded-lg border border-line bg-well px-3.5 py-1.5 text-[12.5px] font-medium text-ink hover:bg-chip"
            >
              完成
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
