// KubeSight 多渠道告警路径新建/编辑弹窗（支持钉钉/企业微信/飞书/邮件SMTP/Telegram/通用Webhook）

import { BellRing, Loader2, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import {
  CHANNEL_TYPE_META,
  type AlertChannelInput,
  type AlertChannelItem,
  type AlertSeverity,
  type AlertTemplateItem,
  type ChannelType,
} from '@/lib/alertsApi';

interface AlertChannelModalProps {
  open: boolean;
  editing: AlertChannelItem | null;
  templates: AlertTemplateItem[];
  onClose: () => void;
  onSave: (input: AlertChannelInput, existingId?: string) => Promise<string | null>;
}

const CHANNEL_TYPES: ChannelType[] = ['dingtalk', 'wecom', 'feishu', 'email', 'telegram', 'webhook'];

const SEVERITY_OPTIONS: Array<{ id: AlertSeverity; label: string }> = [
  { id: 'critical', label: '严重 (Critical)' },
  { id: 'warning', label: '警告 (Warning)' },
  { id: 'info', label: '提示 (Info)' },
];

function defaultTemplateIdFor(type: ChannelType): string {
  switch (type) {
    case 'dingtalk':
      return 'tpl-dingtalk-card';
    case 'wecom':
      return 'tpl-wecom-md';
    case 'feishu':
      return 'tpl-feishu-card';
    case 'email':
      return 'tpl-email-html';
    default:
      return 'tpl-generic-card';
  }
}

interface InnerFormProps {
  editing: AlertChannelItem | null;
  templates: AlertTemplateItem[];
  onClose: () => void;
  onSave: (input: AlertChannelInput, existingId?: string) => Promise<string | null>;
}

function ChannelFormBody({ editing, templates, onClose, onSave }: InnerFormProps) {
  const [type, setType] = useState<ChannelType>(editing?.type ?? 'dingtalk');
  const [name, setName] = useState(editing?.name ?? '');
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const [severities, setSeverities] = useState<AlertSeverity[]>(
    editing?.severities?.length ? editing.severities : ['critical', 'warning'],
  );
  const [clusterFilter, setClusterFilter] = useState(editing?.clusterFilter ?? '');
  const [namespaceFilter, setNamespaceFilter] = useState(editing?.namespaceFilter ?? '');
  const [notifyResolved, setNotifyResolved] = useState(editing?.notifyResolved ?? true);
  const [templateId, setTemplateId] = useState(
    editing?.templateId || defaultTemplateIdFor(editing?.type ?? 'dingtalk'),
  );

  // Per-type config fields
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [headerName, setHeaderName] = useState(editing?.config.headerName ?? '');

  const [smtpHost, setSmtpHost] = useState(editing?.config.smtpHost ?? '');
  const [smtpPort, setSmtpPort] = useState(String(editing?.config.smtpPort ?? 465));
  const [useTls, setUseTls] = useState(editing?.config.useTls ?? true);
  const [smtpUser, setSmtpUser] = useState(editing?.config.username ?? '');
  const [smtpPass, setSmtpPass] = useState('');
  const [fromAddr, setFromAddr] = useState(editing?.config.fromAddr ?? '');
  const [toAddrs, setToAddrs] = useState((editing?.config.toAddrs ?? []).join(', '));

  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState(editing?.config.chatId ?? '');
  const [tgProxyUrl, setTgProxyUrl] = useState(editing?.config.proxyUrl ?? '');
  const [tgApiBase, setTgApiBase] = useState(editing?.config.apiBase ?? '');

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelectType = (nextType: ChannelType) => {
    setType(nextType);
    if (!editing) {
      setTemplateId(defaultTemplateIdFor(nextType));
    }
    setError(null);
  };

  const toggleSeverity = (sev: AlertSeverity) => {
    setSeverities((prev) => {
      if (prev.includes(sev)) {
        return prev.length > 1 ? prev.filter((s) => s !== sev) : prev;
      }
      return [...prev, sev];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('请填写渠道名称');
      return;
    }

    const config: Record<string, unknown> = {};
    if (type === 'dingtalk' || type === 'wecom' || type === 'feishu' || type === 'webhook') {
      if (webhookUrl.trim()) config.webhookUrl = webhookUrl.trim();
      else if (!editing?.config.hasWebhookUrl) {
        setError('请填写 Webhook 地址');
        return;
      }
      if ((type === 'dingtalk' || type === 'feishu') && secret.trim()) {
        config.secret = secret.trim();
      }
      if (type === 'webhook') {
        if (authToken.trim()) config.authToken = authToken.trim();
        config.headerName = headerName.trim();
      }
    } else if (type === 'email') {
      if (!smtpHost.trim() || !toAddrs.trim()) {
        setError('请填写 SMTP 服务器地址与至少一个收件人邮箱');
        return;
      }
      config.smtpHost = smtpHost.trim();
      config.smtpPort = Number(smtpPort) || 465;
      config.useTls = useTls;
      config.username = smtpUser.trim();
      if (smtpPass) config.password = smtpPass;
      config.fromAddr = fromAddr.trim() || smtpUser.trim();
      config.toAddrs = toAddrs
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (type === 'telegram') {
      if (!tgChatId.trim()) {
        setError('请填写 Telegram Chat ID');
        return;
      }
      if (tgBotToken.trim()) config.botToken = tgBotToken.trim();
      else if (!editing?.config.hasBotToken) {
        setError('请填写 Telegram Bot Token');
        return;
      }
      config.chatId = tgChatId.trim();
      config.proxyUrl = tgProxyUrl.trim();
      config.apiBase = tgApiBase.trim();
    }

    setSaving(true);
    const errMsg = await onSave(
      {
        name: name.trim(),
        type,
        enabled,
        severities,
        clusterFilter: clusterFilter.trim(),
        namespaceFilter: namespaceFilter.trim(),
        notifyResolved,
        templateId,
        config,
      },
      editing?.id,
    );
    setSaving(false);
    if (errMsg) {
      setError(errMsg);
    } else {
      onClose();
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex max-h-[88vh] flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-line-subtle px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-info-line bg-info-soft text-info-ink">
            <BellRing className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-[15px] font-semibold text-ink">
              {editing ? `编辑告警路径 · ${editing.name}` : '新建多渠道告警路径'}
            </h3>
            <p className="text-xs text-muted">
              支持钉钉、企业微信、飞书、邮件 SMTP、Telegram 与通用 Webhook，凭据后端加密脱敏保存
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ks-tap rounded-lg p-1.5 text-muted hover:bg-chip hover:text-ink"
          aria-label="关闭弹窗"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {error && (
          <div className="rounded-xl border border-err-line bg-err-soft px-3.5 py-2.5 text-[13px] text-err-ink">
            {error}
          </div>
        )}

        {/* Channel Type Picker */}
        <div>
          <label className="mb-2 block text-[13px] font-medium text-ink">通知路径类型</label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {CHANNEL_TYPES.map((t) => {
              const meta = CHANNEL_TYPE_META[t];
              const active = type === t;
              return (
                <button
                  key={t}
                  type="button"
                  disabled={Boolean(editing)}
                  onClick={() => handleSelectType(t)}
                  className={`ks-tap rounded-xl border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-info-line bg-info-soft text-info-ink'
                      : 'border-line-subtle bg-surface text-ink-2 hover:border-line-strong'
                  } disabled:cursor-not-allowed disabled:opacity-65`}
                >
                  <div className="text-[13px] font-semibold">{meta.shortLabel}</div>
                  <div className="mt-0.5 truncate text-xs opacity-80">{meta.label}</div>
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-xs text-muted">{CHANNEL_TYPE_META[type].hint}</p>
        </div>

        {/* Basic Info */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-[13px] font-medium text-ink">渠道名称 *</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={`例如：生产值班 · ${CHANNEL_TYPE_META[type].shortLabel}`}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[13px] font-medium text-ink">绑定消息模板</label>
            <select
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-line-strong focus:outline-none"
            >
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name} ({tpl.format})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Type-specific credentials */}
        <div className="space-y-3 rounded-xl border border-line-subtle bg-well/60 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-ink">
              {CHANNEL_TYPE_META[type].label} 连接参数
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-muted">
              <ShieldCheck className="h-3.5 w-3.5 text-ok" />
              服务端 0600 落盘且脱敏回显
            </span>
          </div>

          {(type === 'dingtalk' || type === 'wecom' || type === 'feishu' || type === 'webhook') && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">
                  Webhook URL {editing?.config.hasWebhookUrl ? '（留空则保留现有地址）' : '*'}
                </label>
                <input
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder={
                    editing?.config.webhookUrlPreview ||
                    (type === 'dingtalk'
                      ? 'https://oapi.dingtalk.com/robot/send?access_token=...'
                      : type === 'wecom'
                        ? 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
                        : type === 'feishu'
                          ? 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                          : 'https://hooks.example.com/alerts')
                  }
                  className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              {(type === 'dingtalk' || type === 'feishu') && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-2">
                    加签密钥 Secret（可选{editing?.config.hasSecret ? ' · 已配置，留空保持不变' : ''}）
                  </label>
                  <input
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder={editing?.config.hasSecret ? '已配置，留空保持不变' : 'SEC...（若机器人启用了加签校验请填写）'}
                    className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                  />
                </div>
              )}
              {type === 'webhook' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-ink-2">
                      自定义鉴权 Header（可选）
                    </label>
                    <input
                      type="text"
                      value={headerName}
                      onChange={(e) => setHeaderName(e.target.value)}
                      placeholder="留空默认 Authorization: Bearer ..."
                      className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-ink-2">
                      Token / 密钥（可选{editing?.config.hasAuthToken ? ' · 已配置' : ''}）
                    </label>
                    <input
                      type="password"
                      value={authToken}
                      onChange={(e) => setAuthToken(e.target.value)}
                      placeholder={editing?.config.hasAuthToken ? '留空保持不变' : '可选鉴权 Token'}
                      className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {type === 'email' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">SMTP 服务器 *</label>
                <input
                  type="text"
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="smtp.qq.com / smtp.exmail.qq.com"
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <label className="mb-1 block text-xs font-medium text-ink-2">端口 *</label>
                  <input
                    type="number"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    placeholder="465"
                    className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] tabular-nums text-ink focus:border-line-strong focus:outline-none"
                  />
                </div>
                <label className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-xs text-ink-2">
                  <input
                    type="checkbox"
                    checked={useTls}
                    onChange={(e) => setUseTls(e.target.checked)}
                    className="rounded"
                  />
                  启用 TLS/SSL
                </label>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">登录账号</label>
                <input
                  type="text"
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder="alerts@company.com"
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">
                  授权码 / 密码{editing?.config.hasPassword ? '（已配置，留空保持）' : ''}
                </label>
                <input
                  type="password"
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder={editing?.config.hasPassword ? '留空保持不变' : 'SMTP 授权码'}
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">发件人地址</label>
                <input
                  type="email"
                  value={fromAddr}
                  onChange={(e) => setFromAddr(e.target.value)}
                  placeholder="留空默认与登录账号一致"
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">
                  收件人邮箱列表（逗号分隔）*
                </label>
                <input
                  type="text"
                  value={toAddrs}
                  onChange={(e) => setToAddrs(e.target.value)}
                  placeholder="sre@company.com, ops@company.com"
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
            </div>
          )}

          {type === 'telegram' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">
                  Bot Token{editing?.config.hasBotToken ? '（已配置，留空保持）' : ' *'}
                </label>
                <input
                  type="password"
                  value={tgBotToken}
                  onChange={(e) => setTgBotToken(e.target.value)}
                  placeholder={editing?.config.hasBotToken ? '留空保持不变' : '123456:ABC-DEF...'}
                  className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">Chat ID *</label>
                <input
                  type="text"
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                  placeholder="-1001234567890"
                  className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">
                  HTTP 代理地址（可选，国内环境推荐）
                </label>
                <input
                  type="url"
                  value={tgProxyUrl}
                  onChange={(e) => setTgProxyUrl(e.target.value)}
                  placeholder="http://宿主机IP:7897（需开启局域网连接）"
                  className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-2">
                  自定义 API 反代地址（可选）
                </label>
                <input
                  type="url"
                  value={tgApiBase}
                  onChange={(e) => setTgApiBase(e.target.value)}
                  placeholder="默认 https://api.telegram.org"
                  className="ks-code w-full rounded-lg border border-line bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>

        {/* Routing Rules */}
        <div className="space-y-3">
          <div className="text-[13px] font-semibold text-ink">路由匹配策略</div>
          <div>
            <div className="mb-1.5 text-xs text-muted">接收告警级别</div>
            <div className="flex flex-wrap gap-2">
              {SEVERITY_OPTIONS.map((opt) => {
                const active = severities.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => toggleSeverity(opt.id)}
                    className={`ks-tap rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-info-line bg-info-soft text-info-ink'
                        : 'border-line-subtle bg-surface text-muted hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-2">
                按集群过滤（留空匹配全部）
              </label>
              <input
                type="text"
                value={clusterFilter}
                onChange={(e) => setClusterFilter(e.target.value)}
                placeholder="例如：main, prod-shop"
                className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-ink-2">
                按命名空间过滤（留空匹配全部）
              </label>
              <input
                type="text"
                value={namespaceFilter}
                onChange={(e) => setNamespaceFilter(e.target.value)}
                placeholder="例如：boutique-prod, biz-test"
                className="w-full rounded-lg border border-line bg-surface px-3 py-1.5 text-[13px] text-ink placeholder:text-muted focus:border-line-strong focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 pt-1">
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded"
              />
              立即启用该通知路径
            </label>
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <input
                type="checkbox"
                checked={notifyResolved}
                onChange={(e) => setNotifyResolved(e.target.checked)}
                className="rounded"
              />
              告警恢复时自动发送恢复通知
            </label>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-end gap-2.5 border-t border-line-subtle px-5 py-3.5">
        <button
          type="button"
          onClick={onClose}
          className="ks-tap rounded-lg border border-line bg-surface px-4 py-2 text-sm text-ink-2 hover:bg-chip hover:text-ink"
        >
          取消
        </button>
        <button
          type="submit"
          disabled={saving}
          className="ks-tap inline-flex items-center gap-2 rounded-lg bg-cta px-4 py-2 text-sm font-medium text-cta-fg hover:bg-cta-hover disabled:opacity-60"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {editing ? '保存修改' : '保存并启用'}
        </button>
      </div>
    </form>
  );
}

export function AlertChannelModal(props: AlertChannelModalProps) {
  if (!props.open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={props.onClose}
    >
      <div
        className="ks-pop w-full max-w-2xl overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <ChannelFormBody
          key={props.editing?.id ?? 'new'}
          editing={props.editing}
          templates={props.templates}
          onClose={props.onClose}
          onSave={props.onSave}
        />
      </div>
    </div>
  );
}
