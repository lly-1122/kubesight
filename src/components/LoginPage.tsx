import {
  AlertTriangle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
  User,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { BRAND } from '@/config/brand';
import { formatRetryCountdown, loginWithPassword } from '@/lib/authApi';
import type { ThemeMode } from '@/lib/theme';

interface LoginPageProps {
  theme: ThemeMode;
  onToggleTheme: (next?: ThemeMode) => void;
  configured: boolean;
  totpRequired: boolean;
  notice?: string | null;
  onAuthenticated: (username: string, expiresAt?: number) => void;
}

export function LoginPage({
  theme,
  onToggleTheme,
  configured,
  totpRequired,
  notice,
  onAuthenticated,
}: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockoutUntilMs, setLockoutUntilMs] = useState<number>(0);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const lockoutRemainingSec =
    lockoutUntilMs > nowMs ? Math.ceil((lockoutUntilMs - nowMs) / 1000) : 0;

  useEffect(() => {
    if (lockoutUntilMs <= Date.now()) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= lockoutUntilMs) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutUntilMs]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || lockoutRemainingSec > 0) return;

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setErrorMsg('请输入管理员用户名与密码');
      return;
    }
    if (totpRequired && !/^\d{6}$/.test(totpCode.trim())) {
      setErrorMsg('请输入 6 位手机动态验证码（TOTP）');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await loginWithPassword(trimmedUser, password, totpCode);
      if (res.ok) {
        setPassword('');
        setTotpCode('');
        onAuthenticated(res.username || trimmedUser, res.expiresAt);
        return;
      }
      if (res.retryAfter && res.retryAfter > 0) {
        const until = Date.now() + res.retryAfter * 1000;
        setNowMs(Date.now());
        setLockoutUntilMs(until);
      }
      setErrorMsg(res.error || '登录验证失败，请重试');
      setPassword('');
      if (totpRequired) setTotpCode('');
    } catch {
      setErrorMsg('无法连接鉴权网关，请检查集群网络或 kubesight-auth 服务状态');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-canvas px-4 py-8 text-ink">
      {/* Layer 1: Zero-cost static atmospheric aurora gradients */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage: [
            'radial-gradient(ellipse 68% 48% at 50% -8%, color-mix(in srgb, var(--ks-chart-1) 22%, transparent), transparent 72%)',
            'radial-gradient(circle 460px at 14% 86%, color-mix(in srgb, var(--ks-chart-2) 14%, transparent), transparent 72%)',
            'radial-gradient(circle 420px at 88% 78%, color-mix(in srgb, var(--ks-chart-3) 13%, transparent), transparent 72%)',
          ].join(', '),
        }}
      />

      {/* Layer 2: Masked subtle architectural grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0"
        style={{
          backgroundImage:
            'linear-gradient(to right, var(--ks-border-subtle) 1px, transparent 1px), linear-gradient(to bottom, var(--ks-border-subtle) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
          maskImage: 'radial-gradient(ellipse 76% 72% at 50% 44%, #000 28%, transparent 82%)',
          WebkitMaskImage:
            'radial-gradient(ellipse 76% 72% at 50% 44%, #000 28%, transparent 82%)',
        }}
      />

      {/* Layer 3: Ultra-lightweight static cloud-native topology rings */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1200 800"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none fixed inset-0 h-full w-full opacity-[0.38]"
        fill="none"
      >
        <circle
          cx="600"
          cy="390"
          r="250"
          stroke="var(--ks-border-subtle)"
          strokeWidth="1"
          strokeDasharray="4 6"
        />
        <circle cx="600" cy="390" r="390" stroke="var(--ks-border-subtle)" strokeWidth="1" />
        <path
          d="M600 95 L855 242 V538 L600 685 L345 538 V242 Z"
          stroke="var(--ks-border-subtle)"
          strokeWidth="1"
          opacity="0.7"
        />
        <circle cx="855" cy="242" r="3.5" fill="var(--ks-chart-1)" opacity="0.55" />
        <circle cx="345" cy="538" r="3.5" fill="var(--ks-chart-2)" opacity="0.55" />
        <circle cx="855" cy="538" r="3" fill="var(--ks-chart-3)" opacity="0.5" />
        <circle cx="345" cy="242" r="3" fill="var(--ks-chart-1)" opacity="0.4" />
      </svg>

      {/* Top-Right Theme Toggle */}
      <div className="fixed right-4 top-4 z-20 flex items-center gap-2">
        <button
          type="button"
          onClick={() => onToggleTheme()}
          title={theme === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
          className="ks-tap inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface/90 px-2.5 py-1.5 text-[12px] font-medium text-ink-2 backdrop-blur-sm transition-colors hover:border-line-strong hover:text-ink"
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span>{theme === 'dark' ? '浅色' : '深色'}</span>
        </button>
      </div>

      {/* Main Centered Login Card */}
      <main className="relative z-10 w-full max-w-[404px]">
        <div className="relative overflow-hidden rounded-2xl border border-line bg-surface/92 p-6 shadow-2xl backdrop-blur-md sm:p-7">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-chart-1/60 to-transparent"
          />
          {/* Brand Header */}
          <div className="mb-6 flex flex-col items-center text-center">
            <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-xl border border-line bg-well shadow-xs">
              <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none">
                <path
                  d="M12 3.5L19.5 7.8V16.2L12 20.5L4.5 16.2V7.8L12 3.5Z"
                  className="stroke-ink"
                  strokeWidth="1.65"
                  strokeLinejoin="round"
                />
                <path
                  d="M12 8L15.8 10.2V14.8L12 17L8.2 14.8V10.2L12 8Z"
                  className="fill-chip stroke-muted"
                  strokeWidth="1.2"
                  strokeLinejoin="round"
                />
                <circle cx="12" cy="12.5" r="1.5" className="fill-chart-1" />
              </svg>
            </div>
            <div className="flex items-center gap-2">
              <h1 className="text-[20px] font-semibold tracking-tight text-ink">{BRAND.name}</h1>
              <span className="rounded-md border border-line-subtle bg-well px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-muted">
                {BRAND.version}
              </span>
            </div>
            <p className="mt-1 text-[12.5px] text-muted">{BRAND.subtitle} · 安全访问控制</p>
          </div>

          {/* Unconfigured Warning */}
          {!configured && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-warn-line bg-warn-soft px-3 py-2.5 text-[12px] text-warn-ink"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">鉴权密钥尚未初始化</div>
                <div className="mt-0.5 text-[11px] opacity-90">
                  请先在集群节点执行{' '}
                  <code className="font-mono">deploy/set-auth-credentials.sh</code> 初始化{' '}
                  <code className="font-mono">kubesight-auth-secret</code>。
                </div>
              </div>
            </div>
          )}

          {/* Session Expired / Logout Notice */}
          {notice && !errorMsg && (
            <div className="mb-4 flex items-center gap-2 rounded-xl border border-info-line bg-info-soft px-3 py-2 text-[12px] text-info-ink">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {/* Error / Lockout Banner */}
          {errorMsg && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-err-line bg-err-soft px-3 py-2.5 text-[12px] text-err-ink"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <div>{errorMsg}</div>
                {lockoutRemainingSec > 0 && (
                  <div className="mt-1 font-mono text-[11px] font-semibold">
                    剩余冷却时间：{formatRetryCountdown(lockoutRemainingSec)}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Credentials Form */}
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="ks-login-username"
                className="mb-1.5 block text-[12px] font-medium text-ink-2"
              >
                管理员账号
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <input
                  id="ks-login-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                  disabled={submitting || !configured}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="admin"
                  className="h-10 w-full rounded-xl border border-line bg-well/60 pl-9 pr-3 text-[13.5px] text-ink placeholder:text-muted/60 transition-colors focus:border-chart-1 focus:bg-surface focus:outline-none disabled:opacity-60"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="ks-login-password"
                className="mb-1.5 block text-[12px] font-medium text-ink-2"
              >
                登录密码
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <input
                  id="ks-login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  disabled={submitting || !configured}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入高强度密码"
                  className="h-10 w-full rounded-xl border border-line bg-well/60 pl-9 pr-10 text-[13.5px] text-ink placeholder:text-muted/60 transition-colors focus:border-chart-1 focus:bg-surface focus:outline-none disabled:opacity-60"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted transition-colors hover:bg-chip hover:text-ink"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {totpRequired && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="ks-login-totp"
                    className="text-[12px] font-medium text-ink-2"
                  >
                    手机动态验证码（2FA）
                  </label>
                  <span className="font-mono text-[10.5px] text-ok-ink">TOTP 已启用</span>
                </div>
                <div className="relative">
                  <Smartphone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                  <input
                    id="ks-login-totp"
                    name="totpCode"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    disabled={submitting || !configured}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="h-10 w-full rounded-xl border border-line bg-well/60 pl-9 pr-3 font-mono text-[15px] tracking-[0.28em] text-ink placeholder:tracking-normal placeholder:text-muted/60 transition-colors focus:border-chart-1 focus:bg-surface focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !configured || lockoutRemainingSec > 0}
              className="ks-tap mt-1 flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-ink text-[13.5px] font-semibold text-canvas shadow-xs transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在验证身份…</span>
                </>
              ) : lockoutRemainingSec > 0 ? (
                <>
                  <Lock className="h-4 w-4" />
                  <span>已临时锁定 ({formatRetryCountdown(lockoutRemainingSec)})</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" />
                  <span>安全登录控制台</span>
                </>
              )}
            </button>
          </form>

          {/* Security Footer Badges */}
          <div className="mt-5 border-t border-line-subtle pt-4">
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-muted">
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="h-3 w-3 text-ok" />
                Nginx 网关全路由鉴权
              </span>
              <span>·</span>
              <span>HttpOnly 会话</span>
              <span>·</span>
              <span>防爆破锁定</span>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
