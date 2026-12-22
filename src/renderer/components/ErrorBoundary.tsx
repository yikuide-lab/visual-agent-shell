import React from "react";
import { TriangleAlert } from "lucide-react";
import { useTranslation } from "../i18n";

/**
 * 渲染错误边界：子树渲染期抛错时以兜底卡替换该区域，而不是让整窗空白。
 * 在 App 主内容区按「活动会话/视图」key 挂载——切换会话或视图即重挂载、自动复位；
 * 根级（main.tsx）再包一层兜底，只提供重新加载。
 */
interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** 恢复动作（如清空活动会话）；执行后边界复位重渲染子树 */
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <ErrorFallback
        error={error}
        onReset={
          this.props.onReset
            ? () => {
                this.props.onReset!();
                this.setState({ error: null });
              }
            : undefined
        }
      />
    );
  }
}

function ErrorFallback({ error, onReset }: { error: Error; onReset?: () => void }) {
  const t = useTranslation();
  return (
    <div className="error-boundary">
      <div className="error-boundary-card">
        <TriangleAlert size={32} strokeWidth={1.6} />
        <h2>{t("界面渲染出错")}</h2>
        <p>{t("该区域暂时无法显示，其他功能不受影响。")}</p>
        <pre className="error-boundary-detail">{error.message}</pre>
        <div className="error-boundary-actions">
          {onReset && (
            <button className="btn btn-primary" onClick={onReset}>
              {t("返回会话列表")}
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => window.location.reload()}>
            {t("重新加载界面")}
          </button>
        </div>
      </div>
    </div>
  );
}
