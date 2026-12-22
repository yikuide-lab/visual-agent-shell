/**
 * 壳层「打开/预览绝对路径」敏感目录闸（防 XSS 放大读盘）。
 * 会话 cwd jail 仍由 fs-guard 负责；本模块挡 ~/.ssh 等与会话无关的高敏路径。
 */
import os from "node:os";
import path from "node:path";

/** 相对 $HOME 的敏感目录（整树拒绝）。 */
const SENSITIVE_HOME_DIRS = [".ssh", ".gnupg", ".aws", ".azure", ".kube"] as const;

/** 相对 $HOME 的敏感文件。 */
const SENSITIVE_HOME_FILES = [
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".docker/config.json",
  ".config/gcloud/application_default_credentials.json",
] as const;

function isUnder(root: string, candidate: string): boolean {
  const r = path.resolve(root);
  const c = path.resolve(candidate);
  return c === r || c.startsWith(r + path.sep);
}

/**
 * @returns 拒绝原因；`null` 表示允许继续（调用方仍须做绝对路径/类型校验）。
 */
export function denyReasonForShellPath(
  absPath: string,
  home = os.homedir(),
): string | null {
  if (typeof absPath !== "string" || !absPath.trim()) return "无效的路径";
  let resolved: string;
  try {
    resolved = path.resolve(absPath);
  } catch {
    return "无效的路径";
  }
  if (!path.isAbsolute(resolved)) return "无效的路径";

  const homeRoot = path.resolve(home);
  for (const seg of SENSITIVE_HOME_DIRS) {
    if (isUnder(path.join(homeRoot, seg), resolved)) {
      return "敏感路径不可通过壳打开或预览";
    }
  }
  for (const rel of SENSITIVE_HOME_FILES) {
    if (path.resolve(path.join(homeRoot, rel)) === resolved) {
      return "敏感路径不可通过壳打开或预览";
    }
  }

  const base = path.basename(resolved);
  if (
    base === "id_rsa" ||
    base === "id_ed25519" ||
    base === "id_ecdsa" ||
    base === "id_dsa" ||
    /\.pem$/i.test(base)
  ) {
    return "敏感路径不可通过壳打开或预览";
  }

  return null;
}

export function assertShellAccessiblePath(
  absPath: string,
  home = os.homedir(),
): { ok: true; path: string } | { ok: false; error: string } {
  const reason = denyReasonForShellPath(absPath, home);
  if (reason) return { ok: false, error: reason };
  return { ok: true, path: path.resolve(absPath) };
}
