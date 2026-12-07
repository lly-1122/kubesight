export interface AuthStatusResponse {
  authenticated: boolean;
  configured: boolean;
  username?: string;
  totpRequired: boolean;
  expiresAt?: number;
  idleTimeoutSeconds: number;
}

export interface LoginResult {
  ok: boolean;
  status: number;
  username?: string;
  expiresAt?: number;
  error?: string;
  retryAfter?: number;
  remainingAttempts?: number;
}

const PROTECTED_PREFIXES = [
  '/api/',
  '/prom/',
  '/dispatcher/',
  '/guard/',
  '/headlamp/',
  '/aegis/',
  '/cluster-mgr/',
  '/core/',
];

export function isProtectedApiUrl(input: string): boolean {
  if (!input) return false;
  let path = input;
  if (/^https?:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      if (typeof window !== 'undefined' && parsed.origin !== window.location.origin) {
        return false;
      }
      path = parsed.pathname;
    } catch {
      return false;
    }
  }
  return PROTECTED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function formatRetryCountdown(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  if (safe >= 60) {
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
  }
  return `${safe} 秒`;
}

export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  const res = await fetch('/auth/status', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`鉴权服务状态异常 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Partial<AuthStatusResponse>;
  return {
    authenticated: Boolean(data.authenticated),
    configured: data.configured !== false,
    username: typeof data.username === 'string' ? data.username : undefined,
    totpRequired: Boolean(data.totpRequired),
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : undefined,
    idleTimeoutSeconds:
      typeof data.idleTimeoutSeconds === 'number' ? data.idleTimeoutSeconds : 14400,
  };
}

export async function loginWithPassword(
  username: string,
  password: string,
  totpCode = '',
): Promise<LoginResult> {
  const res = await fetch('/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-KubeSight-Auth': '1',
    },
    body: JSON.stringify({
      username: username.trim(),
      password,
      totpCode: totpCode.trim(),
    }),
    signal: AbortSignal.timeout(10000),
  });

  const retryHeader = Number(res.headers.get('Retry-After'));
  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }

  const retryAfter =
    typeof payload.retryAfter === 'number'
      ? payload.retryAfter
      : Number.isFinite(retryHeader) && retryHeader > 0
        ? retryHeader
        : res.status === 429
          ? 60
          : undefined;

  if (res.ok && payload.ok === true) {
    return {
      ok: true,
      status: res.status,
      username: typeof payload.username === 'string' ? payload.username : username.trim(),
      expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : undefined,
    };
  }

  const fallbackMsg =
    res.status === 429
      ? '请求过于频繁，请稍后再试'
      : res.status === 503
        ? '鉴权服务尚未初始化密钥，请联系管理员配置 kubesight-auth-secret'
        : '用户名或密码错误';

  return {
    ok: false,
    status: res.status,
    error: typeof payload.error === 'string' && payload.error ? payload.error : fallbackMsg,
    retryAfter,
    remainingAttempts:
      typeof payload.remainingAttempts === 'number' ? payload.remainingAttempts : undefined,
  };
}

export async function logoutSession(allDevices = false): Promise<void> {
  const endpoint = allDevices ? '/auth/logout-all' : '/auth/logout';
  try {
    await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'X-KubeSight-Auth': '1',
      },
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    // Best-effort server logout; client still resets local view immediately
  }
}

export function installAuth401Interceptor(onUnauthorized: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return () => {};
  }
  const originalFetch = window.fetch.bind(window);
  let fired = false;

  const wrappedFetch: typeof window.fetch = async (input, init) => {
    const response = await originalFetch(input, init);
    if (response.status === 401 && !fired) {
      const reqUrl =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (isProtectedApiUrl(reqUrl)) {
        fired = true;
        onUnauthorized();
      }
    }
    return response;
  };

  window.fetch = wrappedFetch;
  return () => {
    if (window.fetch === wrappedFetch) {
      window.fetch = originalFetch;
    }
  };
}
