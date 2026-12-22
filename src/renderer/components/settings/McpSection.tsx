import { useEffect, useState } from "react";
import { Check, Globe, Monitor, X } from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import type { McpServer } from "../../../shared/settings";
import type { BuiltinMcpInfo } from "../../../shared/ipc";
import { InfoEndpointsPanel } from "../InfoEndpointsPanel";

export function McpSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const bridge = useStore((s) => s.bridge);
  const mcpSources = useStore((s) => s.mcpSources);
  const mcpCatalog = useStore((s) => s.mcpCatalog);
  const mcpProbeResults = useStore((s) => s.mcpProbeResults);
  const mcpBusy = useStore((s) => s.mcpBusy);
  const refreshMcpSources = useStore((s) => s.refreshMcpSources);
  const refreshMcpCatalog = useStore((s) => s.refreshMcpCatalog);
  const importMcpServers = useStore((s) => s.importMcpServers);
  const upsertMcpServer = useStore((s) => s.upsertMcpServer);
  const removeMcpServer = useStore((s) => s.removeMcpServer);
  const toggleMcpServer = useStore((s) => s.toggleMcpServer);
  const probeMcpServer = useStore((s) => s.probeMcpServer);
  const injectMcp = useStore((s) => s.injectMcp);

  const [builtinMcp, setBuiltinMcp] = useState<BuiltinMcpInfo[]>([]);
  useEffect(() => {
    if (typeof bridge?.builtinMcp !== "function") return;
    bridge.builtinMcp().then((r) => setBuiltinMcp(r.entries)).catch(() => {});
  }, [bridge]);
  useEffect(() => {
    void refreshMcpCatalog();
  }, [refreshMcpCatalog]);

  const [showImport, setShowImport] = useState(false);
  const [importSel, setImportSel] = useState<Record<string, boolean>>({});
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<"stdio" | "remote">("stdio");
  const [newCommand, setNewCommand] = useState("");
  const [newArgs, setNewArgs] = useState("[]");
  const [newEnv, setNewEnv] = useState("{}");
  const [newUrl, setNewUrl] = useState("");
  const [newTransport, setNewTransport] = useState<"v2" | "compat">("v2");
  const [newTimeoutSec, setNewTimeoutSec] = useState("");
  const [addError, setAddError] = useState("");

  if (!settings) return null;
  const servers = settings.mcpServers;
  // 内置 MCP（vas-browser / vas-computer）启用后会写入 settings.mcpServers；
  // 它们已在上方「内置能力」区块呈现，普通列表按名排除，避免同一条目显示两次
  const builtinNames = new Set(builtinMcp.map((b) => b.name));
  const entries = Object.entries(servers).filter(([name]) => !builtinNames.has(name));
  const pluginOnly = mcpCatalog.filter(
    (i) => i.origin === "plugin" && !builtinNames.has(i.name) && !servers[i.name],
  );

  const doImport = () => {
    const picked: Record<string, McpServer> = {};
    for (const src of mcpSources ?? []) {
      for (const [name, server] of Object.entries(src.servers)) {
        if (importSel[`${src.id}:${name}`] ?? true) picked[name] = server;
      }
    }
    void importMcpServers(picked);
    setShowImport(false);
  };

  const doAdd = () => {
    setAddError("");
    const name = newName.trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
      setAddError(t("名称只允许字母数字 . _ -（1-64 位）"));
      return;
    }
    if (servers[name]) {
      setAddError(t("同名服务器已存在"));
      return;
    }
    const timeoutSec = newTimeoutSec.trim() ? Number(newTimeoutSec) : undefined;
    if (timeoutSec !== undefined && (!Number.isFinite(timeoutSec) || timeoutSec <= 0 || timeoutSec > 600)) {
      setAddError(t("超时需为 1–600 秒"));
      return;
    }
    const timeoutMs = timeoutSec !== undefined ? Math.round(timeoutSec * 1000) : undefined;
    try {
      if (newType === "stdio") {
        const cmd = newCommand.trim();
        if (!cmd) throw new Error(t("缺少命令"));
        const args: unknown = JSON.parse(newArgs || "[]");
        const env: unknown = JSON.parse(newEnv || "{}");
        if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
          throw new Error(t("args 必须是字符串数组"));
        }
        if (typeof env !== "object" || env === null || Array.isArray(env)) {
          throw new Error(t("env 必须是对象"));
        }
        upsertMcpServer(name, {
          type: "stdio",
          enabled: true,
          command: cmd,
          args: args as string[],
          env: env as Record<string, string>,
          ...(timeoutMs ? { timeoutMs } : {}),
          source: "user",
        });
      } else {
        const url = newUrl.trim();
        const u = new URL(url);
        if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(t("仅允许 http/https"));
        upsertMcpServer(name, {
          type: "remote",
          enabled: true,
          url,
          transport: newTransport,
          ...(timeoutMs ? { timeoutMs } : {}),
          source: "user",
        });
      }
      setShowAdd(false);
      setNewName("");
      setNewTimeoutSec("");
      setNewTransport("v2");
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="settings-section">
      <InfoEndpointsPanel />
      <div className="section-toolbar">
        <span className="section-count">{entries.length} {t("个服务器")}</span>
        <div className="toolbar-actions">
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setShowImport(!showImport);
              if (!mcpSources) void refreshMcpSources();
            }}
          >
            {t("导入…")}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setShowAdd(!showAdd)}>
            {t("+ 添加")}
          </button>
          <button className="btn btn-primary btn-sm" disabled={mcpBusy} onClick={() => void injectMcp()}>
            {mcpBusy ? t("注入中…") : t("注入到内核")}
          </button>
        </div>
      </div>
      <p className="settings-hint">
        {t("注入目标：opencode ")}
        <code>opencode.json</code>
        {t(" · kimi ")}
        <code>mcp.json</code>
        {t(" · dsh ")}
        <code>cordis.patch.yml</code>
        {t("；创建会话时自动注入。stdio 探测会短暂启动子进程。")}
      </p>

      {builtinMcp.length > 0 && (
        <div className="mcp-builtin">
          <p className="settings-hint">{t("内置能力（随应用分发）")}</p>
          {builtinMcp.map((b) => {
            const cur = servers[b.name];
            const on = Boolean(cur?.enabled);
            const Icon = b.id === "computer" || b.id === "computer-linux" ? Monitor : Globe;
            const title =
              b.id === "browser"
                ? t("浏览器控制（轻量 CDP）")
                : b.id === "browser-playwright"
                  ? t("浏览器控制（Playwright MCP）")
                  : b.id === "computer-linux"
                    ? t("电脑控制（AT-SPI / computer-use-linux）")
                    : t("电脑控制（computer use · Linux）");
            const desc =
              b.id === "browser"
                ? t("零依赖 CDP：导航、a11y 快照、按 ref/CSS 点击、输入、截图；可 browser_connect 附着已登录 Chrome。适合无 Playwright 环境。")
                : b.id === "browser-playwright"
                  ? t("业界推荐：官方 @playwright/mcp（无障碍树驱动，更稳）。首次启用经 npx 拉取；网页任务请优先开此项，勿用桌面坐标点网页。")
                  : b.id === "computer-linux"
                    ? t("业界 AT-SPI/Wayland 后端（@agent-sh/computer-use-linux）。默认关闭；需本机安装或经 npx 拉取。优先于纯截图像素点击。")
                    : t("控制 Linux 桌面：截图、AT-SPI 快照/ref 点击、键鼠、窗口。支持 Anthropic 别名与 VAS_COMPUTER_REQUIRE_CONFIRM 安全门禁。网页任务请用浏览器 MCP。");
            return (
              <div key={b.id} className={`mcp-row ${on ? "" : "disabled"}`}>
                <input
                  type="checkbox"
                  className="switch"
                  checked={on}
                  title={on ? t("已启用（点击禁用）") : t("已禁用（点击启用）")}
                  onChange={() => {
                    if (cur) toggleMcpServer(b.name);
                    else upsertMcpServer(b.name, { ...b.server, enabled: true });
                  }}
                />
                <div className="mcp-row-main">
                  <div className="mcp-row-title">
                    <Icon size={13} />
                    {title}
                    <span className="badge badge-soft">{b.name}</span>
                    {b.id === "browser-playwright" && (
                      <span className="badge badge-soft">{t("推荐")}</span>
                    )}
                  </div>
                  <div className="setting-desc">{desc}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showImport && (
        <div className="mcp-import-panel">
          <p className="settings-hint">{t("从已安装的 Agent 配置导入（勾选要导入的服务器）：")}</p>
          {(mcpSources ?? []).length === 0 && <div className="empty-note">{t("未发现可导入来源")}</div>}
          {(mcpSources ?? []).map((src) => (
            <div key={src.id} className="mcp-import-source">
              <div className="mcp-import-label">
                {src.label} <code className="muted">{src.file}</code>
              </div>
              {Object.entries(src.servers).map(([name, server]) => {
                const key = `${src.id}:${name}`;
                return (
                  <label key={key} className="check-row">
                    <input
                      type="checkbox"
                      checked={importSel[key] ?? true}
                      onChange={(e) => setImportSel({ ...importSel, [key]: e.target.checked })}
                    />
                    <code>{name}</code>
                    <span className="badge badge-soft">
                      {server.type === "stdio" ? server.command : server.url}
                    </span>
                  </label>
                );
              })}
            </div>
          ))}
          <div className="toolbar-actions">
            <button className="btn btn-primary btn-sm" onClick={doImport}>
              {t("导入选中")}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowImport(false)}>
              {t("取消")}
            </button>
          </div>
        </div>
      )}

      {showAdd && (
        <div className="mcp-import-panel">
          <label className="form-row">
            <span>{t("名称")}</span>
            <input
              className="input"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="github"
            />
          </label>
          <label className="form-row">
            <span>{t("类型")}</span>
            <select
              className="select"
              value={newType}
              onChange={(e) => setNewType(e.target.value as "stdio" | "remote")}
            >
              <option value="stdio">{t("stdio（本地命令）")}</option>
              <option value="remote">{t("remote（HTTP URL）")}</option>
            </select>
          </label>
          {newType === "stdio" ? (
            <>
              <label className="form-row">
                <span>{t("命令")}</span>
                <input
                  className="input"
                  value={newCommand}
                  onChange={(e) => setNewCommand(e.target.value)}
                  placeholder="npx"
                />
              </label>
              <label className="form-row">
                <span>args (JSON)</span>
                <input className="input" value={newArgs} onChange={(e) => setNewArgs(e.target.value)} />
              </label>
              <label className="form-row">
                <span>env (JSON)</span>
                <input className="input" value={newEnv} onChange={(e) => setNewEnv(e.target.value)} />
              </label>
            </>
          ) : (
            <>
              <label className="form-row">
                <span>URL</span>
                <input
                  className="input"
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  placeholder="https://…/mcp"
                />
              </label>
              <label className="form-row">
                <span>{t("协议")}</span>
                <select
                  className="select"
                  value={newTransport}
                  onChange={(e) => setNewTransport(e.target.value as "v2" | "compat")}
                >
                  <option value="v2">{t("v2（streamable HTTP）")}</option>
                  <option value="compat">{t("兼容（SSE 旧协议）")}</option>
                </select>
              </label>
            </>
          )}
          <label className="form-row">
            <span>{t("超时（秒）")}</span>
            <input
              className="input"
              type="number"
              min={1}
              max={600}
              value={newTimeoutSec}
              onChange={(e) => setNewTimeoutSec(e.target.value)}
              placeholder={t("默认")}
            />
          </label>
          {addError && <div className="args-error">{addError}</div>}
          <div className="toolbar-actions">
            <button className="btn btn-primary btn-sm" onClick={doAdd}>
              {t("添加")}
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setShowAdd(false)}>
              {t("取消")}
            </button>
          </div>
        </div>
      )}

      {entries.length === 0 && pluginOnly.length === 0 && (
        <div className="empty-note">{t("暂无 MCP 服务器")}</div>
      )}
      <div className="mcp-list">
        {entries.map(([name, s]) => {
          const probe = mcpProbeResults[name];
          const originLabel =
            s.source?.startsWith("plugin:")
              ? s.source
              : s.source && s.source !== "user"
                ? s.source
                : null;
          return (
            <div key={name} className={`mcp-row ${s.enabled ? "" : "disabled"}`}>
              <input
                type="checkbox"
                className="switch"
                checked={s.enabled}
                onChange={() => toggleMcpServer(name)}
                title={s.enabled ? t("已启用（点击禁用）") : t("已禁用（点击启用）")}
              />
              <div className="mcp-row-main">
                <div className="mcp-row-title">
                  <code>{name}</code>
                  <span className="badge badge-soft">{s.type}</span>
                  {originLabel && <span className="badge">{originLabel}</span>}
                </div>
                <div className="mcp-row-sub muted">
                  {s.type === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : s.url}
                </div>
                <div className="mcp-row-tuning">
                  {s.type === "remote" && (
                    <select
                      className="select select-sm"
                      value={s.transport ?? "v2"}
                      title={t("协议")}
                      onChange={(e) =>
                        upsertMcpServer(name, { ...s, transport: e.target.value as "v2" | "compat" })
                      }
                    >
                      <option value="v2">{t("v2（streamable HTTP）")}</option>
                      <option value="compat">{t("兼容（SSE 旧协议）")}</option>
                    </select>
                  )}
                  <label className="mcp-timeout">
                    {t("超时（秒）")}
                    <input
                      className="input input-sm"
                      type="number"
                      min={1}
                      max={600}
                      value={s.timeoutMs ? Math.round(s.timeoutMs / 1000) : ""}
                      placeholder={t("默认")}
                      onChange={(e) => {
                        const sec = e.target.value.trim() ? Number(e.target.value) : undefined;
                        if (sec !== undefined && (!Number.isFinite(sec) || sec <= 0 || sec > 600)) return;
                        const next = { ...s };
                        if (sec === undefined) delete next.timeoutMs;
                        else next.timeoutMs = Math.round(sec * 1000);
                        upsertMcpServer(name, next);
                      }}
                    />
                  </label>
                </div>
              </div>
              <div className="mcp-row-actions">
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => void probeMcpServer(name)}
                  title={t("连通性探测")}
                >
                  {t("探测")}
                </button>
                {probe && (
                  <span className={`probe-result ${probe.ok ? "ok" : "fail"}`}>
                    {probe.ok ? <Check size={12} /> : <X size={12} />} {probe.detail} · {probe.ms}ms
                  </span>
                )}
                <button
                  className="btn btn-ghost btn-sm danger"
                  onClick={() => removeMcpServer(name)}
                  title={t("删除")}
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          );
        })}
        {pluginOnly.length > 0 && (
          <>
            <p className="settings-hint">
              {t("来自启用插件的 MCP（只读；用户同名条目优先）。来源标记为 ")}
              <code>plugin:&lt;name&gt;</code>
              {t("。")}
            </p>
            {pluginOnly.map((item) => {
              const s = item.server;
              const label = item.pluginSource ?? s.source ?? "plugin";
              return (
                <div key={`plugin:${item.name}`} className={`mcp-row ${s.enabled ? "" : "disabled"}`}>
                  <input type="checkbox" className="switch" checked={s.enabled} disabled title={t("由插件提供")} />
                  <div className="mcp-row-main">
                    <div className="mcp-row-title">
                      <code>{item.name}</code>
                      <span className="badge badge-soft">{s.type}</span>
                      <span className="badge">{label}</span>
                    </div>
                    <div className="mcp-row-sub muted">
                      {s.type === "stdio" ? [s.command, ...(s.args ?? [])].join(" ") : s.url}
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </section>
  );
}

/* ================= 插件 ================= */

/** 从 textarea 解析信任根：PEM 块优先，其余非空行为单行密钥。 */

