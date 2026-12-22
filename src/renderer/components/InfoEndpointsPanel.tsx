import { useEffect, useState } from "react";
import { Globe } from "lucide-react";
import {
  canonicalInfoBaseUrl,
  DEEPSEEK_INFO_BASE_URL,
  ensureBuiltinInfoEndpoints,
  infoEndpointCapabilities,
  newInfoEndpointId,
  type InfoEndpoint,
  type InfoEndpointKind,
} from "../../shared/info-endpoints";
import { useTranslation } from "../i18n";
import { useStore } from "../store";

/**
 * 设置 → 能力 → MCP 区内的信息接口。
 * 不新开导航：与 MCP 同页，因为两者都是「能力」里的外部信息/工具接入。
 */
export function InfoEndpointsPanel() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [kind, setKind] = useState<InfoEndpointKind>("search");
  const [error, setError] = useState("");

  if (!settings) return null;
  const list = ensureBuiltinInfoEndpoints(settings.infoEndpoints ?? []);

  const save = (next: InfoEndpoint[]) => {
    void updateSettings({ infoEndpoints: next });
  };

  const patch = (id: string, partial: Partial<InfoEndpoint>) => {
    save(list.map((e) => (e.id === id ? { ...e, ...partial } : e)));
  };

  const add = () => {
    setError("");
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 80) {
      setError(t("名称须为 1～80 个字符"));
      return;
    }
    const base = canonicalInfoBaseUrl(baseUrl);
    if (!base) {
      setError(t("信息接口地址仅允许 http/https，且不能带用户名、密码或路径跳转"));
      return;
    }
    const id = newInfoEndpointId(trimmed, list.map((e) => e.id));
    if (!id || list.some((e) => e.name === trimmed)) {
      setError(t("同名信息接口已存在"));
      return;
    }
    const key = apiKey.trim();
    save([
      ...list,
      {
        id,
        name: trimmed,
        kind,
        baseUrl: base,
        enabled: true,
        ...(key ? { apiKey: key } : {}),
      },
    ]);
    setName("");
    setBaseUrl("");
    setApiKey("");
    setKind("search");
  };

  return (
    <div className="mcp-builtin" data-testid="info-endpoints">
      <p className="settings-hint">{t("信息接口")}</p>
      <p className="settings-hint">
        {t("网页搜索与抓取由主进程发出。只需填写 API Key。API Key 只保存在本机设置。")}
      </p>
      <p className="settings-hint">
        {t(
          "固定优先级：搜索按 DeepSeek、Brave、Tavily、Firecrawl 使用第一个已启用且已填写 Key 的提供方；抓取按 DeepSeek、Firecrawl、Tavily。不会同时请求多家。",
        )}
      </p>
      <PreferenceSelect
        label={t("首选搜索")}
        value={settings.preferredInfoSearch ?? ""}
        options={list.filter((e) => infoEndpointCapabilities(e).search)}
        onChange={(id) => void updateSettings({ preferredInfoSearch: id })}
      />
      <PreferenceSelect
        label={t("首选抓取")}
        value={settings.preferredInfoFetch ?? ""}
        options={list.filter((e) => infoEndpointCapabilities(e).fetch)}
        onChange={(id) => void updateSettings({ preferredInfoFetch: id })}
      />
      {list.filter((e) => e.builtin).map((e) => (
        <EndpointRow
          key={e.id}
          endpoint={e}
          title={builtinTitle(e, t)}
          desc={builtinDesc(e, t)}
          onChange={(partial) => patch(e.id, partial)}
        />
      ))}

      <p className="settings-hint" style={{ marginTop: 12 }}>{t("自定义同形接口")}</p>
      <p className="settings-hint">
        {t("名称、Base URL、API Key，类型为搜索或抓取。路径固定为 Base URL 下的 /v1/tools/search 或 /v1/tools/fetch。")}
      </p>
      {list.filter((e) => !e.builtin).map((e) => (
        <EndpointRow
          key={e.id}
          endpoint={e}
          title={e.name}
          desc={e.kind === "search" ? t("搜索（search）") : t("抓取（fetch）")}
          onChange={(partial) => patch(e.id, partial)}
          onRemove={() => save(list.filter((x) => x.id !== e.id))}
        />
      ))}

      <div className="mcp-import-panel">
        <label className="form-row">
          <span>{t("名称")}</span>
          <input className="input" value={name} onChange={(ev) => setName(ev.target.value)} placeholder="my-search" />
        </label>
        <label className="form-row">
          <span>{t("类型")}</span>
          <select className="select" value={kind} onChange={(ev) => setKind(ev.target.value as InfoEndpointKind)}>
            <option value="search">{t("搜索（search）")}</option>
            <option value="fetch">{t("抓取（fetch）")}</option>
          </select>
        </label>
        <label className="form-row">
          <span>{t("Base URL（https://…）")}</span>
          <input
            className="input"
            value={baseUrl}
            onChange={(ev) => setBaseUrl(ev.target.value)}
            placeholder={DEEPSEEK_INFO_BASE_URL}
          />
        </label>
        <label className="form-row">
          <span>{t("API Key（明文存本机 settings.json）")}</span>
          <input
            className="input"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(ev) => setApiKey(ev.target.value)}
          />
        </label>
        {error && <p className="settings-hint">{error}</p>}
        <div className="toolbar-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={add}>
            {t("添加信息接口")}
          </button>
        </div>
      </div>
    </div>
  );
}

function builtinTitle(endpoint: InfoEndpoint, t: (source: string) => string): string {
  if (endpoint.provider === "brave") return t("Brave 网页搜索");
  if (endpoint.provider === "firecrawl") return t("Firecrawl 搜索与抓取");
  if (endpoint.provider === "tavily") return t("Tavily 搜索与提取");
  if (endpoint.provider === "deepseek") return t("DeepSeek 搜索与抓取");
  return endpoint.name;
}

function builtinDesc(endpoint: InfoEndpoint, t: (source: string) => string): string {
  if (endpoint.provider === "brave") {
    return t("网页搜索。请求为 GET，鉴权头是 X-Subscription-Token。官方接口不提供单独的网页抓取。只需填写 API Key。");
  }
  if (endpoint.provider === "firecrawl") {
    return t("搜索为 POST /v2/search，抓取为 POST /v2/scrape，鉴权为 Bearer。只需填写 API Key。");
  }
  if (endpoint.provider === "tavily") {
    return t("搜索为 POST /search，提取为 POST /extract，鉴权为 Bearer。只需填写 API Key。");
  }
  return t("搜索为 POST /v1/tools/search，抓取为 POST /v1/tools/fetch，鉴权为 Bearer。只需填写 API Key。");
}

function PreferenceSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: InfoEndpoint[];
  onChange: (id: string) => void;
}) {
  const t = useTranslation();
  return (
    <label className="form-row">
      <span>{label}</span>
      <select className="select" value={value} onChange={(ev) => onChange(ev.target.value)}>
        <option value="">{t("自动（固定优先级）")}</option>
        {options.map((e) => (
          <option key={e.id} value={e.id}>
            {e.builtin ? builtinTitle(e, t) : e.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function EndpointRow({
  endpoint,
  title,
  desc,
  onChange,
  onRemove,
}: {
  endpoint: InfoEndpoint;
  title: string;
  desc: string;
  onChange: (partial: Partial<InfoEndpoint>) => void;
  onRemove?: () => void;
}) {
  const t = useTranslation();
  const hasKey = Boolean(endpoint.apiKey);
  const [baseDraft, setBaseDraft] = useState(endpoint.baseUrl);
  useEffect(() => setBaseDraft(endpoint.baseUrl), [endpoint.baseUrl]);
  return (
    <div className={`mcp-row ${endpoint.enabled ? "" : "disabled"}`} data-testid={`info-endpoint-${endpoint.id}`}>
      <input
        type="checkbox"
        className="switch"
        checked={endpoint.enabled}
        title={endpoint.enabled ? t("已启用（点击禁用）") : t("已禁用（点击启用）")}
        onChange={(ev) => onChange({ enabled: ev.target.checked })}
      />
      <div className="mcp-row-main">
        <div className="mcp-row-title">
          <Globe size={13} />
          {title}
          {infoEndpointCapabilities(endpoint).search && <span className="badge badge-soft">search</span>}
          {infoEndpointCapabilities(endpoint).fetch && <span className="badge badge-soft">fetch</span>}
          <span className="badge badge-soft">{hasKey ? t("Key 已配置") : t("未配置 Key")}</span>
        </div>
        <div className="setting-desc">{desc}</div>
        <div className="mcp-row-tuning">
          <input
            className="input"
            value={baseDraft}
            aria-label={t("Base URL（https://…）")}
            onChange={(ev) => setBaseDraft(ev.target.value)}
            onBlur={() => {
              const base = canonicalInfoBaseUrl(baseDraft, endpoint.provider);
              if (!base) {
                setBaseDraft(endpoint.baseUrl);
                return;
              }
              if (base !== endpoint.baseUrl) onChange({ baseUrl: base });
            }}
          />
          <input
            className="input"
            type="password"
            autoComplete="off"
            value={endpoint.apiKey ?? ""}
            aria-label={t("API Key（明文存本机 settings.json）")}
            placeholder={t("API Key（明文存本机 settings.json）")}
            onChange={(ev) => onChange({ apiKey: ev.target.value })}
          />
          {onRemove && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onRemove}>
              {t("删除此信息接口")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
