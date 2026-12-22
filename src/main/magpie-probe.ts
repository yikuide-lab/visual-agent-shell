/**
 * 探测本机 Magpie 网关：读配置 port + GET /api/hello。
 * 只读；失败时回落默认 3425 仍可尝试 hello。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isMagpieHello,
  magpieEndpoints,
  MAGPIE_DEFAULT_PORT,
  MAGPIE_VAS_API_KEY,
  parseMagpieSettingsPort,
  type MagpieGatewayEndpoints,
} from "../shared/magpie-gateway";

export type MagpieProbeResult =
  | {
      ok: true;
      version?: string;
      endpoints: MagpieGatewayEndpoints;
      suggestedApiKey: string;
      settingsPath?: string;
      source: "hello" | "settings-fallback";
    }
  | {
      ok: false;
      error: string;
      endpoints: MagpieGatewayEndpoints;
      suggestedApiKey: string;
      settingsPath?: string;
    };

/** 候选 settings.json 路径（只读；不创建）。 */
export function magpieSettingsCandidates(home = os.homedir()): string[] {
  const out: string[] = [];
  const isDefaultHome = home === os.homedir();
  const xdg = isDefaultHome ? process.env.XDG_CONFIG_HOME?.trim() : undefined;
  if (xdg) out.push(path.join(xdg, "magpie", "settings.json"));
  out.push(path.join(home, ".config", "magpie", "settings.json"));
  // Windows 常见：%APPDATA%\magpie\settings.json
  if (process.platform === "win32") {
    const appData = process.env.APPDATA?.trim();
    if (appData) out.push(path.join(appData, "magpie", "settings.json"));
  }
  // macOS 应用支持目录（若存在）
  if (process.platform === "darwin") {
    out.push(path.join(home, "Library", "Application Support", "magpie", "settings.json"));
  }
  return [...new Set(out)];
}

export function readMagpiePortFromDisk(home = os.homedir()): {
  port: number;
  settingsPath?: string;
} {
  for (const file of magpieSettingsCandidates(home)) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      const port = parseMagpieSettingsPort(raw);
      if (port !== undefined) return { port, settingsPath: file };
      return { port: MAGPIE_DEFAULT_PORT, settingsPath: file };
    } catch {
      // 下一候选
    }
  }
  return { port: MAGPIE_DEFAULT_PORT };
}

async function fetchHello(
  root: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; version?: string } | { ok: false; error: string }> {
  const url = `${root.replace(/\/+$/, "")}/api/hello`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) return { ok: false, error: `Magpie hello HTTP ${res.status}` };
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return { ok: false, error: "Magpie hello 响应不是 JSON" };
    }
    if (!isMagpieHello(json)) {
      return { ok: false, error: "不是 Magpie 网关（/api/hello name≠magpie）" };
    }
    const version =
      typeof (json as { version?: unknown }).version === "string"
        ? (json as { version: string }).version
        : undefined;
    return { ok: true, ...(version ? { version } : {}) };
  } catch (err) {
    const name = (err as Error)?.name;
    return {
      ok: false,
      error:
        name === "AbortError"
          ? "Magpie 探测超时（请确认 magpie 已启动）"
          : "无法连接 Magpie 网关（请确认 magpie 已启动）",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeMagpieGateway(opts?: {
  home?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 测试注入端口，跳过读盘 */
  port?: number;
}): Promise<MagpieProbeResult> {
  const suggestedApiKey = MAGPIE_VAS_API_KEY;
  const disk =
    opts?.port !== undefined
      ? { port: opts.port, settingsPath: undefined as string | undefined }
      : readMagpiePortFromDisk(opts?.home);
  const endpoints = magpieEndpoints(undefined, disk.port);
  const hello = await fetchHello(
    endpoints.root,
    opts?.fetchImpl ?? fetch,
    opts?.timeoutMs ?? 3_000,
  );
  if (hello.ok) {
    return {
      ok: true,
      ...(hello.version ? { version: hello.version } : {}),
      endpoints,
      suggestedApiKey,
      ...(disk.settingsPath ? { settingsPath: disk.settingsPath } : {}),
      source: "hello",
    };
  }
  return {
    ok: false,
    error: hello.error,
    endpoints,
    suggestedApiKey,
    ...(disk.settingsPath ? { settingsPath: disk.settingsPath } : {}),
  };
}
