import { ArrowRight, Bell, ShieldAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { LiveToastItem } from '@/lib/liveNotifications';

interface LiveToastStackProps {
  toasts: LiveToastItem[];
  onDismiss: (id: string) => void;
  onGoToApprovals: () => void;
  onGoToOverview?: () => void;
  onOpenSession?: (sessionId: string) => void;
}

const AUTO_DISMISS_MS = 10_000;

function ToastCard({
  toast,
  onDismiss,
  onGoToApprovals,
  onGoToOverview,
  onOpenSession,
}: {
  toast: LiveToastItem;
  onDismiss: (id: string) => void;
  onGoToApprovals: () => void;
  onGoToOverview?: () => void;
  onOpenSession?: (sessionId: string) => void;
}) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id, onDismiss]);

  const isApproval = toast.tone === 'approval';

  return (
    <div
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="ks-modal-panel pointer-events-auto w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-line bg-elevated/95 backdrop-blur-md"
    >
      <div
        className={`h-[2px] w-full ${
          isApproval
            ? 'bg-gradient-to-r from-warn via-warn/60 to-transparent'
            : 'bg-gradient-to-r from-err via-err/60 to-transparent'
        }`}
      />
      <div className="flex items-start gap-2.5 p-3">
        <span
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
            isApproval
              ? 'border-warn-line bg-warn-soft text-warn-ink'
              : 'border-err-line bg-err-soft text-err-ink'
          }`}
        >
          {isApproval ? <ShieldAlert className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[12.5px] font-semibold text-ink">{toast.title}</span>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="关闭提醒"
              className="rounded p-0.5 text-muted hover:bg-chip hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-ink-2">
            {toast.body}
          </p>
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onGoToApprovals();
                onDismiss(toast.id);
              }}
              className={`ks-tap inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                isApproval
                  ? 'bg-warn-soft text-warn-ink ring-1 ring-warn-line hover:opacity-90'
                  : 'bg-cta text-cta-fg hover:bg-cta-hover'
              }`}
            >
              <span>前往审批中心</span>
              <ArrowRight className="h-3 w-3" />
            </button>

            {toast.sessionId && onOpenSession ? (
              <button
                type="button"
                onClick={() => {
                  onOpenSession(toast.sessionId!);
                  onDismiss(toast.id);
                }}
                className="ks-tap rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
              >
                打开对话
              </button>
            ) : !isApproval && onGoToOverview ? (
              <button
                type="button"
                onClick={() => {
                  onGoToOverview();
                  onDismiss(toast.id);
                }}
                className="ks-tap rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
              >
                查看告警总览
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export function LiveToastStack({
  toasts,
  onDismiss,
  onGoToApprovals,
  onGoToOverview,
  onOpenSession,
}: LiveToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[60] flex flex-col gap-2.5">
      {toasts.slice(-3).map((toast) => (
        <ToastCard
          key={toast.id}
          toast={toast}
          onDismiss={onDismiss}
          onGoToApprovals={onGoToApprovals}
          onGoToOverview={onGoToOverview}
          onOpenSession={onOpenSession}
        />
      ))}
    </div>
  );
}
