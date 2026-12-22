/** 页签批量关闭动作（右键菜单）。 */
export type WorkspaceTabCloseAction = "close" | "others" | "right" | "all";

/**
 * 按当前页签顺序计算待关闭的 sessionId。
 * 「右侧」以派生 tabs 数组下标为准（与 sessionOrder 过滤结果一致）。
 */
export function workspaceTabCloseTargets(
  tabIds: string[],
  anchorId: string,
  action: WorkspaceTabCloseAction,
): string[] {
  const idx = tabIds.indexOf(anchorId);
  if (idx < 0) return [];
  switch (action) {
    case "close":
      return [anchorId];
    case "others":
      return tabIds.filter((id) => id !== anchorId);
    case "right":
      return tabIds.slice(idx + 1);
    case "all":
      return [...tabIds];
  }
}

/**
 * 批量关闭时优先关子代理，再关父会话，避免父会话 closeSession 再弹「子代理仍在运行」。
 */
export function orderWorkspaceTabCloseIds(
  ids: string[],
  parentById: ReadonlyMap<string, string | undefined>,
): string[] {
  const set = new Set(ids);
  return [...ids].sort((a, b) => {
    const aParent = parentById.get(a);
    const bParent = parentById.get(b);
    if (aParent && set.has(aParent) && aParent === b) return -1;
    if (bParent && set.has(bParent) && bParent === a) return 1;
    const aDepth = aParent && set.has(aParent) ? 1 : 0;
    const bDepth = bParent && set.has(bParent) ? 1 : 0;
    return bDepth - aDepth;
  });
}
