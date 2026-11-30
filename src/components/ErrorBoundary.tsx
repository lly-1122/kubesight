import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * 顶层错误边界：任何子组件在渲染期抛错时，展示可恢复的降级界面，
 * 而不是让整页变成白屏（原先仅有 MetricWidgetCard 内部 widget 级边界）。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // 保留到控制台，便于排查；不打断用户操作
    console.error('[ErrorBoundary] 页面渲染异常:', error, info?.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') window.location.reload();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-full flex-col items-center justify-center gap-3 bg-canvas px-4 text-ink">
          <div className="w-full max-w-[420px] rounded-2xl border border-line bg-surface p-6 text-center shadow-lg">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-err-line bg-err-soft text-err-ink text-[20px]">
              !
            </div>
            <h1 className="text-[16px] font-semibold text-ink">页面渲染遇到异常</h1>
            <p className="mt-1.5 break-words text-[12.5px] text-muted">
              {this.state.message || '组件在渲染时发生错误，但不会影响集群侧任何资源。'}
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={this.handleRetry}
                className="ks-tap rounded-xl bg-ink px-4 py-2 text-[12.5px] font-semibold text-canvas hover:opacity-90"
              >
                重试渲染
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className="ks-tap rounded-xl border border-line px-4 py-2 text-[12.5px] font-medium text-ink-2 hover:border-line-strong hover:text-ink"
              >
                刷新页面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
