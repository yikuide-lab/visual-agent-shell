import { ipcMain, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { IPC } from "../shared/ipc";
import { assertShellAccessiblePath } from "../shared/shell-path-policy";
import { openExternalTerminal } from "./shell-entry";

/** 与主窗 will-navigate / openExternal 对齐：禁止 file: 绕过导航策略。 */
const SAFE_SHELL_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function registerShellIpc(
  registrar = ipcMain,
  systemShell = shell,
  openTerminal = openExternalTerminal,
): void {
  registrar.handle(IPC.shellOpenExternal, (_e, args: { cwd?: unknown }) => {
    if (typeof args?.cwd !== "string" || !args.cwd.trim()) {
      return { ok: false, error: "无效的请求" };
    }
    return openTerminal(args.cwd);
  });

  registrar.handle(IPC.shellOpenUrl, (_e, args: { url?: unknown }) => {
    if (typeof args?.url !== "string" || !args.url) return { ok: false, error: "无效的请求" };
    let protocol: string;
    try {
      protocol = new URL(args.url).protocol;
    } catch {
      return { ok: false, error: "无效的 URL" };
    }
    if (!SAFE_SHELL_URL_PROTOCOLS.has(protocol)) {
      return { ok: false, error: "不允许的协议" };
    }
    return systemShell.openExternal(args.url).then(
      () => ({ ok: true }),
      (err: unknown) => ({ ok: false, error: String((err as Error)?.message ?? err) }),
    );
  });

  registrar.handle(IPC.shellOpenPath, (_e, args: { path?: unknown }) => {
    if (typeof args?.path !== "string" || !path.isAbsolute(args.path)) {
      return { ok: false, error: "无效的路径" };
    }
    const gate = assertShellAccessiblePath(args.path);
    if (!gate.ok) return gate;
    try {
      if (!fs.statSync(gate.path).isDirectory()) return { ok: false, error: "不是目录" };
    } catch {
      return { ok: false, error: "目录不存在" };
    }
    return systemShell.openPath(gate.path).then((errorMessage) =>
      errorMessage ? { ok: false, error: errorMessage } : { ok: true },
    );
  });

  registrar.handle(IPC.shellOpenFile, (_e, args: { path?: unknown }) => {
    if (typeof args?.path !== "string" || !path.isAbsolute(args.path)) {
      return { ok: false, error: "无效的路径" };
    }
    const gate = assertShellAccessiblePath(args.path);
    if (!gate.ok) return gate;
    try {
      if (!fs.statSync(gate.path).isFile()) return { ok: false, error: "不是文件" };
    } catch {
      return { ok: false, error: "文件不存在" };
    }
    return systemShell.openPath(gate.path).then((errorMessage) =>
      errorMessage ? { ok: false, error: errorMessage } : { ok: true },
    );
  });
}
