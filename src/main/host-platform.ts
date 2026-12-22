/**
 * HostPlatform — 抽象 Electron 与 Headless Node (vas-daemon) 的宿主能力差异。
 *
 * 目标：让 `SessionManager`、`SettingsStore`、`WorkspaceManager`、12+ 内核适配器、
 * 归档、Git 等核心主进程模块在无 Electron 环境下以完全相同的语义运行。
 */
import os from "node:os";
import path from "node:path";
import type { SecretBoxCrypto } from "./secret-box";

export interface HostPlatform {
  readonly kind: "electron" | "node-headless";
  readonly userDataDir: string;
  readonly appRoot: string;
  readonly resourcesPath: string;
  readonly isPackaged: boolean;
  readonly locale: string;
  readonly crypto: SecretBoxCrypto;
}

/**
 * 解析与 Electron `app.getPath("userData")` 一致的默认数据目录。
 * 允许通过 `VAS_USER_DATA` 环境变量覆盖（测试 / 多实例隔离用）。
 */
export function resolveDefaultUserDataDir(
  appName = "visual-agent-shell",
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const override = env.VAS_USER_DATA?.trim();
  if (override) return path.resolve(override);
  const home = os.homedir();
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", appName);
  }
  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.join(home, "AppData", "Roaming");
    return path.join(appData, appName);
  }
  const xdgConfig = env.XDG_CONFIG_HOME?.trim() || path.join(home, ".config");
  return path.join(xdgConfig, appName);
}

/**
 * Headless Node 环境的默认凭据加密兜底：
 * 当未注入 OS Keyring 代理时显式上报不可用，沿用 `SettingsStore` 的安全约定
 * （拒绝将 API Key / Token 明文落盘）。
 */
export function createUnavailableSecretCrypto(): SecretBoxCrypto {
  return {
    isAvailable: () => false,
    encryptString: () => {
      throw new Error("headless safeStorage unavailable");
    },
    decryptString: () => {
      throw new Error("headless safeStorage unavailable");
    },
  };
}

export function createNodeHostPlatform(opts?: {
  userDataDir?: string;
  appRoot?: string;
  resourcesPath?: string;
  isPackaged?: boolean;
  locale?: string;
  crypto?: SecretBoxCrypto;
}): HostPlatform {
  const appRoot = opts?.appRoot ? path.resolve(opts.appRoot) : path.resolve(__dirname, "..", "..");
  const isPackaged = opts?.isPackaged === true;
  const resourcesPath = opts?.resourcesPath
    ? path.resolve(opts.resourcesPath)
    : path.join(appRoot, "resources");
  const userDataDir = opts?.userDataDir
    ? path.resolve(opts.userDataDir)
    : resolveDefaultUserDataDir();
  const locale =
    opts?.locale ||
    process.env.LC_ALL ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale ||
    "zh-CN";

  return {
    kind: "node-headless",
    userDataDir,
    appRoot,
    resourcesPath,
    isPackaged,
    locale,
    crypto: opts?.crypto ?? createUnavailableSecretCrypto(),
  };
}
