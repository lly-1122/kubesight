import {
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { getAgentProfile } from '@/config/brand';
import {
  bindAgentModelConfig,
  buildModelConfigSpec,
  createModelConfig,
  extractModelBaseUrl,
  listModelConfigs,
  PROVIDER_PRESETS,
  splitModelRef,
  updateModelConfig,
  type ModelConfigItem,
  type ModelProviderType,
  type ProviderPreset,
} from '@/lib/modelConfigApi';
import { extractAgentRef } from '@/lib/taskParser';
import type { AgentResponse } from '@/types/kagent';

interface ModelConfigModalProps {
  open: boolean;
  onClose: () => void;
  agents: AgentResponse[];
  onSaved: () => void;
}

export function ModelConfigModal({
  open,
  onClose,
  agents,
  onSaved,
}: ModelConfigModalProps) {
  const [configs, setConfigs] = useState<ModelConfigItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<'edit' | 'create'>('edit');

  const [selectedRef, setSelectedRef] = useState('kagent/default-model-config');
  const [newName, setNewName] = useState('');
  const [provider, setProvider] = useState<ModelProviderType | string>('OpenAI');
  const [baseUrl, setBaseUrl] = useState('');
  const [modelName, setModelName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [applyToAllAgents, setApplyToAllAgents] = useState(false);

  const [suggestedModels, setSuggestedModels] = useState<string[]>([]);
  const [statusMsg, setStatusMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const populateFromConfig = useCallback((item: ModelConfigItem) => {
    setSelectedRef(item.ref);
    setProvider(item.spec.provider || 'OpenAI');
    setModelName(item.spec.model || '');
    setBaseUrl(extractModelBaseUrl(item.spec));
    setApiKey('');
    setShowKey(false);

    const matchedPreset = PROVIDER_PRESETS.find(
      (p) =>
        p.provider === item.spec.provider &&
        (p.baseUrl
          ? extractModelBaseUrl(item.spec).startsWith(p.baseUrl.replace(/\/v1$/, ''))
          : true),
    );
    setSuggestedModels(matchedPreset?.suggestedModels ?? []);
  }, []);

  const applyFetchedConfigs = useCallback(
    (list: ModelConfigItem[]) => {
      setConfigs(list);
      const preferred =
        list.find((c) => c.ref === 'kagent/default-model-config') || list[0];
      if (preferred) {
        setMode('edit');
        populateFromConfig(preferred);
      } else {
        setMode('create');
        setNewName('default-model-config');
      }
    },
    [populateFromConfig],
  );

  const loadConfigs = useCallback(async () => {
    setLoading(true);
    setStatusMsg(null);
    try {
      const list = await listModelConfigs();
      applyFetchedConfigs(list);
    } catch (err) {
      setStatusMsg({
        tone: 'err',
        text: err instanceof Error ? err.message : '读取模型配置列表失败',
      });
    } finally {
      setLoading(false);
    }
  }, [applyFetchedConfigs]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void listModelConfigs()
      .then((list) => {
        if (!active) return;
        applyFetchedConfigs(list);
      })
      .catch((err) => {
        if (!active) return;
        setStatusMsg({
          tone: 'err',
          text: err instanceof Error ? err.message : '读取模型配置列表失败',
        });
      });
    return () => {
      active = false;
    };
  }, [open, applyFetchedConfigs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const currentItem = configs.find((c) => c.ref === selectedRef);
  const acceptedCond = currentItem?.status?.conditions?.find((c) => c.type === 'Accepted');
  const isAccepted = acceptedCond?.status === 'True';

  const handleApplyPreset = (preset: ProviderPreset) => {
    setProvider(preset.provider);
    setBaseUrl(preset.baseUrl);
    setModelName(preset.defaultModel);
    setSuggestedModels(preset.suggestedModels);
    setStatusMsg(null);
  };

  const handleSelectExisting = (ref: string) => {
    setMode('edit');
    setStatusMsg(null);
    const found = configs.find((c) => c.ref === ref);
    if (found) populateFromConfig(found);
  };

  const handleSwitchCreate = () => {
    setMode('create');
    setStatusMsg(null);
    setNewName('custom-llm-config');
    setApiKey('');
    setApplyToAllAgents(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelName.trim()) {
      setStatusMsg({ tone: 'err', text: '请填写模型名称（例如 deepseek-chat 或 gpt-4o）' });
      return;
    }

    setSaving(true);
    setStatusMsg(null);
    try {
      let targetConfigName = splitModelRef(selectedRef).name;

      if (mode === 'edit') {
        const spec = buildModelConfigSpec({
          provider,
          model: modelName,
          baseUrl,
          existingSpec: currentItem?.spec,
        });
        await updateModelConfig(selectedRef, {
          apiKey: apiKey.trim() ? apiKey.trim() : null,
          spec,
        });
      } else {
        const cleanName = newName.trim().toLowerCase();
        if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(cleanName)) {
          throw new Error('配置名称需符合 K8s 规范（仅限小写字母、数字和连字符 -）');
        }
        if (provider !== 'Ollama' && !apiKey.trim()) {
          throw new Error('新建模型配置时请填写对应的 API Key');
        }
        const spec = buildModelConfigSpec({
          provider,
          model: modelName,
          baseUrl,
        });
        const created = await createModelConfig({
          namespace: 'kagent',
          name: cleanName,
          apiKey: apiKey.trim() || undefined,
          spec,
        });
        targetConfigName = splitModelRef(created.ref || `kagent/${cleanName}`).name;
      }

      if (applyToAllAgents && agents.length > 0) {
        await Promise.allSettled(
          agents.map((ag) => bindAgentModelConfig(ag, targetConfigName)),
        );
      }

      setApiKey('');
      const refreshed = await listModelConfigs();
      setConfigs(refreshed);
      const updated =
        refreshed.find((c) => splitModelRef(c.ref).name === targetConfigName) || refreshed[0];
      if (updated) {
        setMode('edit');
        populateFromConfig(updated);
      }

      onSaved();
      setStatusMsg({
        tone: 'ok',
        text: '已同步写入 Kubernetes Secret 与 ModelConfig，智能体对话已即时生效。',
      });
    } catch (err) {
      setStatusMsg({
        tone: 'err',
        text: err instanceof Error ? err.message : '保存模型配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ks-modal-panel flex max-h-[90vh] w-full max-w-[660px] flex-col overflow-hidden rounded-xl border border-line bg-elevated">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-line-subtle px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-info-line bg-info-soft text-info-ink">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-[14.5px] font-semibold text-ink">
                快捷设置模型与 API Key
              </h2>
              <p className="text-[11.5px] text-muted">
                直连 kagent ModelConfig 与 Kubernetes Secret，修改后所有排障会话立即生效
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="ks-tap rounded-md p-1.5 text-muted hover:bg-chip-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Config Selector Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-subtle bg-well/70 p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {configs.map((cfg) => {
                const { name } = splitModelRef(cfg.ref);
                const active = mode === 'edit' && selectedRef === cfg.ref;
                return (
                  <button
                    key={cfg.ref}
                    type="button"
                    onClick={() => handleSelectExisting(cfg.ref)}
                    className={`ks-tap inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-[11.5px] font-medium ${
                      active
                        ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Server className="h-3 w-3" />
                    <span>{name}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={handleSwitchCreate}
                className={`ks-tap inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium ${
                  mode === 'create'
                    ? 'bg-surface text-ink shadow-2xs ring-1 ring-inset ring-line'
                    : 'text-info-ink hover:bg-info-soft'
                }`}
              >
                <Plus className="h-3 w-3" />
                <span>新建配置</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadConfigs()}
              disabled={loading}
              title="重新读取集群配置"
              className="ks-tap inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted hover:text-ink"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>

          {/* Current K8s Secret Status Pill (Edit Mode) */}
          {mode === 'edit' && currentItem && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line-subtle bg-surface px-3 py-2 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    isAccepted
                      ? 'bg-ok-soft text-ok-ink'
                      : 'bg-warn-soft text-warn-ink'
                  }`}
                >
                  <CheckCircle2 className="h-3 w-3" />
                  {isAccepted ? '集群已就绪 (Accepted)' : '等待协调'}
                </span>
                {currentItem.spec.apiKeySecret && (
                  <span className="font-mono text-[11px] text-muted">
                    凭证 Secret: <strong className="text-ink-2">{currentItem.spec.apiKeySecret}</strong>
                    {currentItem.spec.apiKeySecretKey
                      ? ` (${currentItem.spec.apiKeySecretKey})`
                      : ''}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-muted">
                当前绑定 {agents.filter((a) => (a.modelConfigRef || '').endsWith(splitModelRef(currentItem.ref).name)).length}/{agents.length} 个智能体
              </span>
            </div>
          )}

          {/* One-Click Provider Presets */}
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label className="text-[12px] font-medium text-ink">
                1. 一键填充主流厂商预设（可选）
              </label>
              <span className="text-[11px] text-muted">点击自动填入协议与接口地址</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {PROVIDER_PRESETS.map((preset) => {
                const isMatched =
                  provider === preset.provider &&
                  (preset.baseUrl ? baseUrl === preset.baseUrl : !baseUrl);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className={`ks-tap flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      isMatched
                        ? 'border-chart-1 bg-info-soft/50 text-ink'
                        : 'border-line-subtle bg-surface text-ink-2 hover:border-line-strong hover:text-ink'
                    }`}
                  >
                    <span className="text-[12px] font-semibold leading-tight">{preset.label}</span>
                    <span className="mt-0.5 text-[10px] text-muted">{preset.badge}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Create Mode Name Input */}
          {mode === 'create' && (
            <div>
              <label className="mb-1 block text-[12px] font-medium text-ink">
                配置资源名称 (ModelConfig Name)
              </label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如 deepseek-prod"
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink focus:border-line-strong focus:outline-none"
              />
            </div>
          )}

          {/* Provider & Base URL */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <label className="mb-1 block text-[12px] font-medium text-ink">协议类型</label>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-[12.5px] text-ink focus:border-line-strong focus:outline-none"
              >
                <option value="OpenAI">OpenAI 兼容协议</option>
                <option value="Anthropic">Anthropic</option>
                <option value="Gemini">Google Gemini</option>
                <option value="Ollama">Ollama 本地</option>
                <option value="AzureOpenAI">Azure OpenAI</option>
              </select>
            </div>

            <div className="sm:col-span-8">
              <label className="mb-1 block text-[12px] font-medium text-ink">
                API Base URL {provider === 'Ollama' ? '(Ollama Host)' : '（官方默认可留空）'}
              </label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={
                  provider === 'Ollama'
                    ? 'http://<node-ip>:11434'
                    : 'https://api.deepseek.com/v1 或自定义网关地址'
                }
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink focus:border-line-strong focus:outline-none"
              />
            </div>
          </div>

          {/* Model ID + Quick Chips */}
          <div>
            <label className="mb-1 block text-[12px] font-medium text-ink">
              2. 模型名称 (Model ID)
            </label>
            <input
              type="text"
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              placeholder="例如 deepseek-chat / gpt-4o / workbuddy/deepseek-v4.1-flash"
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-ink focus:border-line-strong focus:outline-none"
            />
            {suggestedModels.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-muted">常用推荐：</span>
                {suggestedModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModelName(m)}
                    className="ks-tap rounded border border-line-subtle bg-chip px-2 py-0.5 font-mono text-[10.5px] text-ink-2 hover:border-line-strong hover:text-ink"
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* API Key Input */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-[12px] font-medium text-ink">
                3. API Key 密钥
              </label>
              <span className="text-[11px] text-muted">
                {mode === 'edit'
                  ? '留空则保留当前集群 Secret 中的原有密钥'
                  : '将以加密 Secret 形式存储在 kagent 命名空间'}
              </span>
            </div>

            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                disabled={provider === 'Ollama'}
                autoComplete="new-password"
                placeholder={
                  provider === 'Ollama'
                    ? 'Ollama 本地模型无需 API Key'
                    : mode === 'edit'
                      ? '输入新 API Key 即可轮换覆盖（留空保持不变）...'
                      : 'sk-...'
                }
                className="w-full rounded-lg border border-line bg-surface py-2 pl-3 pr-10 font-mono text-[12.5px] text-ink focus:border-line-strong focus:outline-none disabled:opacity-50"
              />
              {provider !== 'Ollama' && (
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  title={showKey ? '隐藏密钥' : '显示密钥'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-ink"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              )}
            </div>
          </div>

          {/* Bind All Agents Checkbox */}
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line-subtle bg-well/60 px-3 py-2 text-[12px] text-ink-2">
            <input
              type="checkbox"
              checked={applyToAllAgents}
              onChange={(e) => setApplyToAllAgents(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--ks-chart-1)]"
            />
            <span>
              同时将集群全部 {agents.length} 个 SRE 智能体（
              {agents.map((a) => getAgentProfile(extractAgentRef(a).name).displayName).join(' / ')}
              ）切换至此配置
            </span>
          </label>

          {/* Feedback Banner */}
          {statusMsg && (
            <div
              className={`rounded-lg border px-3 py-2 text-[12px] ${
                statusMsg.tone === 'ok'
                  ? 'border-ok-line bg-ok-soft text-ok-ink'
                  : 'border-err-line bg-err-soft text-err-ink'
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
            <button
              type="button"
              onClick={onClose}
              className="ks-tap rounded-lg border border-line bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-ink-2 hover:text-ink"
            >
              关闭
            </button>
            <button
              type="submit"
              disabled={saving || loading}
              className="ks-tap inline-flex items-center gap-1.5 rounded-lg bg-cta px-4 py-1.5 text-[12.5px] font-semibold text-cta-fg hover:bg-cta-hover disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>正在同步至集群...</span>
                </>
              ) : (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>{mode === 'edit' ? '保存并应用密钥配置' : '创建并启用模型配置'}</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Bottom Subtle Tip */}
        <div className="flex items-center gap-1.5 border-t border-line-subtle bg-well/40 px-5 py-2 text-[11px] text-muted">
          <Sparkles className="h-3 w-3 shrink-0 text-info" />
          <span>
            密钥仅写入集群内 Kubernetes Secret，浏览器端不会在本地存储或日志中留存明文。
          </span>
        </div>
      </div>
    </div>
  );
}
