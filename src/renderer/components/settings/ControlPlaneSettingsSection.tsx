import { useCallback, useEffect, useState } from "react";
import { Bot, KeyRound, Link2, Radar, RotateCcw, Server } from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import { SettingRow } from "./shared";

type CpSnapshot = {
  ok?: boolean;
  config?: {
    api?: { enabled?: boolean; port?: number; token?: string };
    mcp?: { enabled?: boolean };
    agent?: { enabled?: boolean };
    autoRestart?: { enabled?: boolean; intervalMs?: number };
  };
  surfaces?: Array<{
    kind: string;
    enabled: boolean;
    running: boolean;
    detail?: string;
    endpoint?: string;
  }>;
  http?: {
    listening?: boolean;
    baseUrl?: string | null;
    port?: number;
    lastError?: string | null;
    autoRestart?: boolean;
    failStreak?: number;
  } | null;
};

export function ControlPlaneSettingsSection() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const upsertMcpServer = useStore((s) => s.upsertMcpServer);
  const notify = useStore((s) => s.notify);
  const [snap, setSnap] = useState<CpSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [portDraft, setPortDraft] = useState("3920");
  const [showToken, setShowToken] = useState(false);

  const refresh = useCallback(async () => {
    if (!bridge?.controlPlane) return;
    const r = (await bridge.controlPlane({ action: "status" })) as CpSnapshot;
    setSnap(r);
    if (r.config?.api?.port) setPortDraft(String(r.config.api.port));
  }, [bridge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const syncVasShellEnv = async (
    status: CpSnapshot,
    opts?: { mcpEnabled?: boolean },
  ) => {
    if (!settings || !bridge?.builtinMcp) return;
    const token = status.config?.api?.token;
    const base =
      status.http?.baseUrl ||
      (status.config?.api?.port ? `http://127.0.0.1:${status.config.api.port}` : null);
    if (!token || !base) return;
    const name = "vas-shell";
    const cur = settings.mcpServers[name];
    const env = {
      ...(cur?.env ?? {}),
      VAS_CP_URL: base.replace(/\/$/, ""),
      VAS_CP_TOKEN: token,
    };
    if (cur) {
      upsertMcpServer(name, {
        ...cur,
        env,
        ...(opts?.mcpEnabled != null ? { enabled: opts.mcpEnabled } : {}),
      });
      return;
    }
    // 尚未添加内置条目时：从 builtin 列表拉取 vas-shell 模板并写入（MCP 形态启停可自动落库）
    if (opts?.mcpEnabled !== true) return;
    try {
      const { entries } = await bridge.builtinMcp();
      const shell = entries.find((e) => e.id === "shell" || e.name === name);
      if (!shell) return;
      upsertMcpServer(name, {
        ...shell.server,
        enabled: true,
        env: { ...(shell.server.env ?? {}), ...env },
      });
    } catch {
      /* ignore */
    }
  };

  const setSurface = async (kind: "api" | "mcp" | "agent", enabled: boolean) => {
    if (!bridge?.controlPlane) return;
    setBusy(true);
    try {
      const action = enabled ? "startSurface" : "stopSurface";
      const r = (await bridge.controlPlane({ action, kind })) as CpSnapshot;
      setSnap(r);
      if (kind === "mcp") await syncVasShellEnv(r, { mcpEnabled: enabled });
      else if (enabled) await syncVasShellEnv(r);
      notify("info", enabled ? t("已启用形态") + `: ${kind}` : t("已停用形态") + `: ${kind}`);
    } finally {
      setBusy(false);
    }
  };

  const applyPort = async () => {
    if (!bridge?.controlPlane) return;
    const port = Number(portDraft);
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      notify("warning", t("端口须为 1–65535"));
      return;
    }
    setBusy(true);
    try {
      const r = (await bridge.controlPlane({
        action: "applyConfig",
        config: { api: { port } },
      })) as CpSnapshot;
      if (r.config?.api?.enabled) {
        await bridge.controlPlane({ action: "ensureApi" });
      }
      await refresh();
      const next = (await bridge.controlPlane({ action: "status" })) as CpSnapshot;
      await syncVasShellEnv(next);
      notify("info", t("已更新 API 端口"));
    } finally {
      setBusy(false);
    }
  };

  const ensureToken = async () => {
    if (!bridge?.controlPlane) return;
    setBusy(true);
    try {
      await bridge.controlPlane({ action: "ensureApi" });
      await refresh();
      const next = (await bridge.controlPlane({ action: "status" })) as CpSnapshot;
      await syncVasShellEnv(next);
      setShowToken(true);
      notify("info", t("已确保 API token，并同步 vas-shell MCP env"));
    } finally {
      setBusy(false);
    }
  };

  if (!bridge?.controlPlane) {
    return (
      <section className="settings-section">
        <p className="settings-hint">{t("当前版本未暴露能力形态接口。")}</p>
      </section>
    );
  }

  const cfg = snap?.config;
  const surfaces = snap?.surfaces ?? [];
  const token = cfg?.api?.token ?? "";
  const masked = token ? `${token.slice(0, 6)}…${token.slice(-4)}` : t("（未生成）");

  return (
    <section className="settings-section" data-testid="controlplane-settings">
      <p className="settings-hint">
        {t("API 为 loopback HTTP；MCP（vas-shell）与 Agent 经 API 调用同源服务（非托管进程）。启用 MCP 形态时会自动添加/启用 vas-shell，并写入 VAS_CP_URL / VAS_CP_TOKEN。")}
      </p>
      <div className="setting-card">
        <SettingRow
          icon={Server}
          name={t("API 形态")}
          desc={
            surfaces.find((s) => s.kind === "api")?.detail ??
            t("loopback HTTP（默认 127.0.0.1:3920）")
          }
          control={
            <input
              type="checkbox"
              className="switch"
              disabled={busy}
              checked={Boolean(cfg?.api?.enabled)}
              onChange={(e) => void setSurface("api", e.target.checked)}
              data-testid="cp-toggle-api"
            />
          }
        />
        <SettingRow
          icon={Radar}
          name={t("MCP 形态")}
          desc={
            surfaces.find((s) => s.kind === "mcp")?.detail ??
            t("vas-shell（内置 id=shell，显示名 vas-shell）")
          }
          control={
            <input
              type="checkbox"
              className="switch"
              disabled={busy}
              checked={Boolean(cfg?.mcp?.enabled)}
              onChange={(e) => void setSurface("mcp", e.target.checked)}
              data-testid="cp-toggle-mcp"
            />
          }
        />
        <SettingRow
          icon={Bot}
          name={t("Agent 形态")}
          desc={surfaces.find((s) => s.kind === "agent")?.detail ?? t("stdio/HTTP agent（经 API，非托管进程）")}
          control={
            <input
              type="checkbox"
              className="switch"
              disabled={busy}
              checked={Boolean(cfg?.agent?.enabled)}
              onChange={(e) => void setSurface("agent", e.target.checked)}
              data-testid="cp-toggle-agent"
            />
          }
        />
        <SettingRow
          icon={KeyRound}
          name={t("API Token")}
          desc={showToken && token ? token : masked}
          control={
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setShowToken((v) => !v)}>
                {showToken ? t("隐藏") : t("显示")}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void ensureToken()}>
                {t("确保 / 同步")}
              </button>
            </div>
          }
        />
        <SettingRow
          icon={Link2}
          name={t("API 端口")}
          desc={
            snap?.http?.baseUrl
              ? `${t("监听")} ${snap.http.baseUrl}`
              : snap?.http?.lastError
                ? String(snap.http.lastError)
                : t("未监听")
          }
          control={
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input
                className="input input-mono"
                style={{ width: 88 }}
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value)}
                data-testid="cp-port"
              />
              <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void applyPort()}>
                {t("应用")}
              </button>
            </div>
          }
        />
        <SettingRow
          icon={RotateCcw}
          name={t("形态自动重启")}
          desc={
            snap?.http?.failStreak
              ? t("失败连续 {0} 次后退避重试").replace("{0}", String(snap.http.failStreak))
              : t("API 异常退出时按间隔自动拉起（MCP/Agent 依赖 API）")
          }
          control={
            <input
              type="checkbox"
              className="switch"
              disabled={busy}
              checked={cfg?.autoRestart?.enabled !== false}
              data-testid="cp-toggle-autorestart"
              onChange={(e) => {
                void (async () => {
                  if (!bridge?.controlPlane) return;
                  setBusy(true);
                  try {
                    const r = (await bridge.controlPlane({
                      action: "applyConfig",
                      config: { autoRestart: { enabled: e.target.checked } },
                    })) as CpSnapshot;
                    setSnap(r);
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            />
          }
        />
      </div>
      <div className="section-toolbar" style={{ marginTop: 12 }}>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>
          {t("刷新状态")}
        </button>
        <span className="section-count" data-testid="cp-surface-status">
          {surfaces
            .map((s) => `${s.kind}:${s.running ? "run" : s.enabled ? "on" : "off"}`)
            .join(" · ") || t("无状态")}
        </span>
      </div>
    </section>
  );
}

/* ================= MCP ================= */

