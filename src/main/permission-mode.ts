/**
 * 会话级权限模式（Composer 权限 chip）。
 *
 * 三档（内存态，不落盘）：
 * - default：现状——内核权限请求弹窗、壳层文件写入直接执行；
 * - auto-accept：渲染端自动应答 allow_once（壳层写入仍直接执行）；
 * - readonly：渲染端自动应答 reject_once + **壳层 fs.write 拦截**
 *   （acp/adapter 的 fs.write_text_file 分支查本模块，应答错误让内核优雅回退）。
 */

export type SessionPermissionMode = "default" | "auto-accept" | "readonly";

const modes = new Map<string, SessionPermissionMode>();

export function setPermissionMode(sessionId: string, mode: SessionPermissionMode): void {
  if (mode === "default") {
    modes.delete(sessionId); // 默认态不占内存
  } else {
    modes.set(sessionId, mode);
  }
}

export function getPermissionMode(sessionId: string): SessionPermissionMode {
  return modes.get(sessionId) ?? "default";
}

export function clearPermissionMode(sessionId: string): void {
  modes.delete(sessionId);
}

/** 测试用：清空全部。 */
export function resetPermissionModesForTest(): void {
  modes.clear();
}
