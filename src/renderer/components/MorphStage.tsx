import type { ReactNode } from "react";

/**
 * 主列形态舞台：focus/视图变化时用 key 触发进入动效（crossfade + 轻位移）。
 * prefers-reduced-motion 时 CSS 取消动画。
 */
export function MorphStage({
  viewKey,
  children,
}: {
  viewKey: string;
  children: ReactNode;
}) {
  return (
    <div className="morph-stage" data-testid="morph-stage" data-morph-view={viewKey}>
      <div key={viewKey} className="morph-stage-view">
        {children}
      </div>
    </div>
  );
}
