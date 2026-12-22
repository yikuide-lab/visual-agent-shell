import { useEffect, useState } from "react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";

export function parseTrustRootsTextarea(text: string): string[] {
  const blocks: string[] = [];
  const pemRe = /-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g;
  let m: RegExpExecArray | null;
  while ((m = pemRe.exec(text)) !== null) {
    blocks.push(m[0].trim());
  }
  const withoutPem = text.replace(pemRe, "\n");
  for (const line of withoutPem.split(/\r?\n/)) {
    const t = line.trim();
    if (t) blocks.push(t);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const b of blocks) {
    if (seen.has(b)) continue;
    seen.add(b);
    out.push(b);
    if (out.length >= 32) break;
  }
  return out;
}

export function catalogSignatureBadgeLabel(
  status: import("../../../shared/plugin-sign").PluginSignatureStatus | undefined,
): string {
  switch (status) {
    case "verified":
      return "已验证签名";
    case "invalid":
      return "签名无效";
    case "unverified":
      return "签名未校验";
    default:
      return "未签名";
  }
}

export function PluginsSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const plugins = useStore((s) => s.plugins);
  const pluginsLoading = useStore((s) => s.pluginsLoading);
  const refreshPlugins = useStore((s) => s.refreshPlugins);
  const togglePlugin = useStore((s) => s.togglePlugin);
  const installPlugin = useStore((s) => s.installPlugin);
  const installPluginFromZip = useStore((s) => s.installPluginFromZip);
  const uninstallPlugin = useStore((s) => s.uninstallPlugin);
  const addPluginSource = useStore((s) => s.addPluginSource);
  const removePluginSource = useStore((s) => s.removePluginSource);
  const pluginCatalog = useStore((s) => s.pluginCatalog);
  const pluginCatalogLoading = useStore((s) => s.pluginCatalogLoading);
  const refreshPluginCatalog = useStore((s) => s.refreshPluginCatalog);
  const installPluginFromCatalog = useStore((s) => s.installPluginFromCatalog);
  const updateSettings = useStore((s) => s.updateSettings);
  const [newSource, setNewSource] = useState("");
  const [catalogUrlDraft, setCatalogUrlDraft] = useState("");
  const [trustRootsDraft, setTrustRootsDraft] = useState("");

  useEffect(() => {
    setCatalogUrlDraft(settings?.plugins.catalogUrl ?? "");
  }, [settings?.plugins.catalogUrl]);

  useEffect(() => {
    setTrustRootsDraft((settings?.plugins.trustRoots ?? []).join("\n\n"));
  }, [settings?.plugins.trustRoots]);

  if (!settings) return null;
  const sources = settings.plugins.sources ?? [];
  const catalogEntries = pluginCatalog?.plugins ?? [];

  const saveTrustRoots = () => {
    const roots = parseTrustRootsTextarea(trustRootsDraft);
    void updateSettings({
      plugins: {
        ...settings.plugins,
        trustRoots: roots.length ? roots : undefined,
      },
    });
  };

  return (
    <section className="settings-section">
      <div className="section-toolbar">
        <span className="section-count">{plugins.length} {t("个插件")}</span>
        <div className="toolbar-actions">
          <button
            className="btn btn-ghost btn-sm"
            disabled={pluginsLoading}
            onClick={() => void refreshPlugins()}
          >
            {pluginsLoading ? t("扫描中…") : t("刷新")}
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => void installPluginFromZip()}>
            {t("从 zip 安装…")}
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => void installPlugin()}>
            {t("从目录安装…")}
          </button>
        </div>
      </div>
      <p className="settings-hint">
        {t("插件是含 ")}
        <code>vca-plugin.json</code>
        {t(" 的静态资源包（skills + mcpServers + commands 元数据），不执行 JS。启用插件的 MCP/Skills 会并入对应中心；创建会话时注入。")}
        {t(" 安装根：")}
        <code>userData/plugins</code>
        {t("。")}
      </p>

      <h3 className="settings-group-title">{t("插件目录（catalog）")}</h3>
      <p className="settings-hint">
        {t("静态 JSON 索引 URL（http/https/file）。浏览后可一键下载 zip 并安装；校验目录条目的 sha256（zip 字节）。可选 Ed25519 签名对照信任根校验；未签名条目默认可装。")}
      </p>
      <div className="toolbar-actions" style={{ marginBottom: 8 }}>
        <input
          className="input input-sm"
          style={{ minWidth: 280, flex: 1 }}
          placeholder="https://example.com/plugins/catalog.json"
          value={catalogUrlDraft}
          onChange={(e) => setCatalogUrlDraft(e.target.value)}
        />
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => {
            void updateSettings({
              plugins: {
                ...settings.plugins,
                catalogUrl: catalogUrlDraft.trim() || undefined,
              },
            });
          }}
        >
          {t("保存 URL")}
        </button>
        <button
          className="btn btn-ghost btn-sm"
          disabled={pluginCatalogLoading}
          onClick={() => void refreshPluginCatalog()}
        >
          {pluginCatalogLoading ? t("扫描中…") : t("浏览目录")}
        </button>
      </div>
      <h3 className="settings-group-title">{t("信任根（Ed25519）")}</h3>
      <p className="settings-hint">
        {t("公钥 PEM 或 base64/hex（每把密钥一段，PEM 可用空行分隔）。用于校验目录条目的分离签名；无信任根时有签名条目显示「签名未校验」。")}
      </p>
      <textarea
        className="input input-sm"
        style={{ width: "100%", minHeight: 72, marginBottom: 8, fontFamily: "var(--mono)" }}
        placeholder={"-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"}
        value={trustRootsDraft}
        onChange={(e) => setTrustRootsDraft(e.target.value)}
      />
      <div className="toolbar-actions" style={{ marginBottom: 8 }}>
        <button className="btn btn-ghost btn-sm" onClick={saveTrustRoots}>
          {t("保存信任根")}
        </button>
        <label className="settings-hint" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <input
            type="checkbox"
            checked={settings.plugins.requireSignedCatalog === true}
            onChange={(e) => {
              void updateSettings({
                plugins: {
                  ...settings.plugins,
                  requireSignedCatalog: e.target.checked ? true : undefined,
                },
              });
            }}
          />
          {t("仅安装已验证签名的目录包")}
        </label>
      </div>
      {catalogEntries.length === 0 ? (
        <div className="empty-note">{t("目录为空（配置 URL 后点浏览）")}</div>
      ) : (
        <div className="plugin-list">
          {catalogEntries.map((e) => (
            <div key={`${e.name}@${e.version}`} className="plugin-row">
              <div className="plugin-row-main">
                <div className="skill-row-title">
                  <span className="skill-name">{e.name}</span>
                  <span className="badge badge-soft">v{e.version}</span>
                  {e.publisher && <span className="badge badge-soft">{e.publisher}</span>}
                  <span className="badge badge-soft">
                    {t(catalogSignatureBadgeLabel(e.signatureStatus))}
                  </span>
                </div>
                {e.description && <div className="plugin-row-sub muted">{e.description}</div>}
                <div className="plugin-row-sub muted">
                  sha256 {e.sha256.slice(0, 12)}… · {e.downloadUrl}
                </div>
              </div>
              <div className="mcp-row-actions">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => void installPluginFromCatalog(e.name, e.version)}
                >
                  {t("安装")}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <h3 className="settings-group-title">{t("额外扫描根（plugins.sources）")}</h3>
      <p className="settings-hint">
        {t("除已安装目录外，额外扫描这些目录下的一级子目录（每个须含 vca-plugin.json）。")}
      </p>
      <div className="skill-roots">
        {sources.map((r) => (
          <span key={r} className="badge badge-soft skill-root">
            {r}
            <button className="root-remove" onClick={() => removePluginSource(r)} title={t("移除根")}>
              ×
            </button>
          </span>
        ))}
        <div className="toolbar-actions">
          <input
            className="input input-sm"
            placeholder="/path/to/plugin-sources"
            value={newSource}
            onChange={(e) => setNewSource(e.target.value)}
          />
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              addPluginSource(newSource);
              setNewSource("");
            }}
          >
            {t("+ 根")}
          </button>
        </div>
      </div>

      {plugins.length === 0 && <div className="empty-note">{t("未安装插件")}</div>}
      <div className="plugin-list">
        {plugins.map((p) => (
          <div key={p.name} className={`plugin-row ${p.enabled ? "" : "disabled"}`}>
            <input
              type="checkbox"
              className="switch"
              checked={p.enabled}
              onChange={() => togglePlugin(p.name)}
              title={p.enabled ? t("已启用（点击禁用）") : t("已禁用（点击启用）")}
            />
            <div className="plugin-row-main">
              <div className="skill-row-title">
                <span className="skill-name">{p.name}</span>
                {p.version && <span className="badge badge-soft">v{p.version}</span>}
                {p.schemaVersion != null && (
                  <span className="badge badge-soft">schema {p.schemaVersion}</span>
                )}
                <span className="badge badge-soft">{Object.keys(p.mcpServers).length} mcp</span>
                <span className="badge badge-soft">{p.skills.length} skills</span>
                {p.commands.length > 0 && (
                  <span className="badge badge-soft">{p.commands.length} cmd</span>
                )}
                {p.hooks.length > 0 && (
                  <span className="badge badge-soft" title={p.hooks.map((h) => h.event).join(", ")}>
                    {p.hooks.length} hooks
                  </span>
                )}
              </div>
              {p.hooks.length > 0 && (
                <div className="plugin-row-sub muted">
                  {t("Hooks 来源：")}
                  {`plugin:${p.name}`}
                  {" · "}
                  {p.hooks.map((h) => h.event).join(t("、"))}
                </div>
              )}
              {p.description && <div className="plugin-row-sub muted">{p.description}</div>}
              {p.author && <div className="plugin-row-sub muted">{t("作者：")}{p.author}</div>}
              {p.commands.length > 0 && (
                <div className="plugin-row-sub muted">
                  {t("命令：")}{p.commands.map((c) => c.title).join(t("、"))}
                </div>
              )}
              <div className="plugin-row-sub muted">{p.dir}</div>
            </div>
            <div className="mcp-row-actions">
              <button
                className="btn btn-ghost btn-sm danger"
                onClick={() => void uninstallPlugin(p.name)}
                title={t("卸载")}
              >
                {t("卸载")}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ================= Skills ================= */

