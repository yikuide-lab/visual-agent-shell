import { useEffect, useState } from "react";
import { PROVIDER_TEMPLATES, type ProviderEntry, type ProviderKind } from "../../shared/providers";
import { hasUsableProvider } from "../../shared/default-kernel";
import { PI_INSTALL_CMD } from "../../shared/kernel-install-hint";
import { useStore } from "../store";
import { useTranslation } from "../i18n";

const CUSTOM = "custom";

type PublicEntry = { id?: unknown; title?: unknown; name?: unknown };

function entriesOf(json: unknown): PublicEntry[] {
  if (Array.isArray(json)) return json.filter(isEntry);
  if (typeof json === "object" && json !== null) {
    for (const key of ["items", "templates", "data", "results"]) {
      const v = (json as Record<string, unknown>)[key];
      if (Array.isArray(v)) return v.filter(isEntry);
    }
  }
  return [];
}

function isEntry(v: unknown): v is PublicEntry {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function entryId(e: PublicEntry): string {
  return e.id === undefined || e.id === null ? "" : String(e.id);
}

function entryLabel(e: PublicEntry): string {
  const title = typeof e.title === "string" && e.title.trim() ? e.title : "";
  const name = typeof e.name === "string" && e.name.trim() ? e.name : "";
  return title || name || entryId(e);
}

function modelIdsOf(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，\s]+/)) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id.slice(0, 120));
  }
  return out;
}

function kindFor(templateKind: ProviderKind | undefined, baseURL: string): ProviderKind {
  if (templateKind) return templateKind;
  return /anthropic/i.test(baseURL) ? "anthropic" : "openai-compatible";
}

function isHttpBase(baseURL: string): boolean {
  return /^https?:\/\/.+/i.test(baseURL);
}

function stemOf(file: string | undefined, fallback: string): string {
  if (!file) return fallback;
  const base = file.split(/[\\/]/).pop() ?? fallback;
  return base.replace(/\.ya?ml$/i, "") || fallback;
}

/**
 * 冷启动卡的三条路径：套餐表单、公开模板（注册/登录/导入）、底部 pi 一行。
 * 不代为执行 npm，不在后台生成邮箱或密码。
 */
export function ColdStartCard({
  creating,
  dir,
  onLater,
  onImported,
}: {
  creating: boolean;
  dir: string;
  onLater: () => void;
  onImported: (picked: { scope: "project" | "global"; name: string; cwd?: string }) => void;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const createSession = useStore((s) => s.createSession);
  const toggleMarket = useStore((s) => s.toggleMarket);
  const bumpWorkflowLibrary = useStore((s) => s.bumpWorkflowLibrary);

  const [templateId, setTemplateId] = useState(PROVIDER_TEMPLATES[0]?.templateId ?? CUSTOM);
  const [name, setName] = useState(PROVIDER_TEMPLATES[0]?.name ?? "");
  const [baseURL, setBaseURL] = useState(PROVIDER_TEMPLATES[0]?.baseURL ?? "");
  const [apiKey, setApiKey] = useState("");
  const [modelRaw, setModelRaw] = useState("");
  const [providerError, setProviderError] = useState("");
  const [providerBusy, setProviderBusy] = useState(false);

  const [entries, setEntries] = useState<PublicEntry[]>([]);
  const [listState, setListState] = useState<"loading" | "ready" | "offline">("loading");
  const [offline, setOffline] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [importError, setImportError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  const applyTemplate = (id: string): void => {
    setTemplateId(id);
    if (id === CUSTOM) {
      setName("");
      setBaseURL("");
      return;
    }
    const tp = PROVIDER_TEMPLATES.find((item) => item.templateId === id);
    setName(tp?.name ?? "");
    setBaseURL(tp?.baseURL ?? "");
  };

  useEffect(() => {
    if (!bridge?.awfProxy) {
      setEntries([]);
      setListState("offline");
      setOffline(settings?.awf?.baseUrl ?? "");
      return;
    }
    let cancelled = false;
    setListState("loading");
    void bridge.awfProxy({ path: "/api/templates" }).then((r) => {
      if (cancelled) return;
      if (!r.ok) {
        setEntries([]);
        setListState("offline");
        setOffline(r.error || (settings?.awf?.baseUrl ?? ""));
        return;
      }
      setEntries(entriesOf(r.json));
      setListState("ready");
      setOffline("");
    }).catch(() => {
      if (cancelled) return;
      setEntries([]);
      setListState("offline");
      setOffline(settings?.awf?.baseUrl ?? "");
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, refreshTick, settings?.awf?.baseUrl]);

  const copyPiInstall = (): void => {
    void navigator.clipboard?.writeText(PI_INSTALL_CMD);
  };

  const reprobeKernels = (): void => {
    if (!bridge?.kernelList) return;
    void bridge.kernelList().then((list) => {
      useStore.setState({ kernels: list });
    });
  };

  const submitProvider = async (): Promise<void> => {
    const modelIds = modelIdsOf(modelRaw);
    const trimmedName = name.trim();
    const trimmedBase = baseURL.trim();
    const trimmedKey = apiKey.trim();
    if (!trimmedName || !trimmedBase || !trimmedKey || modelIds.length === 0 || !isHttpBase(trimmedBase)) {
      setProviderError(t("请填完整套餐后再测通"));
      return;
    }
    const tp = templateId === CUSTOM ? undefined : PROVIDER_TEMPLATES.find((item) => item.templateId === templateId);
    const kind = kindFor(tp?.kind, trimmedBase);
    if (!bridge?.providersDiscoverModels) {
      setProviderError(t("请填完整套餐后再测通"));
      return;
    }
    setProviderBusy(true);
    setProviderError("");
    const probed = await bridge.providersDiscoverModels({ kind, baseURL: trimmedBase, apiKey: trimmedKey });
    if (!probed.ok) {
      setProviderBusy(false);
      setProviderError(probed.error || t("请填完整套餐后再测通"));
      return;
    }
    const id = tp ? `builtin:${tp.templateId}` : `custom-${Date.now().toString(36)}`;
    const entry: ProviderEntry = {
      id,
      name: trimmedName.slice(0, 80),
      kind,
      enabled: true,
      source: tp ? "builtin" : "custom",
      ...(tp ? { templateId: tp.templateId, builtinModified: true } : {}),
      options: { baseURL: trimmedBase, apiKey: trimmedKey },
      models: Object.fromEntries(modelIds.map((modelId) => [modelId, {}])),
      defaultModelId: modelIds[0],
    };
    const providers = { ...(settings?.providers ?? {}), [id]: entry };
    await updateSettings({ providers, defaultKernel: "llm" });
    const saved = useStore.getState().settings;
    if (!hasUsableProvider(saved?.providers)) {
      setProviderBusy(false);
      setProviderError(t("请填完整套餐后再测通"));
      return;
    }
    let cwd = dir;
    if (!cwd) {
      const info = bridge.appInfo ? await bridge.appInfo() : null;
      cwd = info?.homeDir ?? "";
    }
    if (!cwd) {
      setProviderBusy(false);
      setProviderError(t("请填完整套餐后再测通"));
      return;
    }
    setProviderBusy(false);
    void createSession({ kernel: "llm", cwd, model: modelIds[0] });
  };

  const submitAuth = async (action: "register" | "login"): Promise<void> => {
    if (!bridge?.awfAuth) return;
    if (password.length < 6) {
      setAuthError(t("密码至少 6 位"));
      return;
    }
    setAuthBusy(true);
    setAuthError("");
    const r = await useStore.getState().submitAwfAuth({
      action,
      email,
      password,
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
    });
    setAuthBusy(false);
    if (!r.ok) {
      setAuthError(r.error || t("无法连接 AWF 平台"));
      return;
    }
    setRefreshTick((n) => n + 1);
  };

  const importSelected = async (): Promise<void> => {
    if (!selectedId) {
      setImportError(t("请先选择一条公开模板"));
      return;
    }
    setAuthBusy(true);
    setImportError("");
    if (dir && bridge?.awfImportTemplate) {
      const r = await bridge.awfImportTemplate({
        kind: "template",
        id: selectedId,
        templateId: selectedId,
        projectCwd: dir,
      });
      setAuthBusy(false);
      if (!r.ok) {
        setImportError(r.error || t("请先选择一条公开模板"));
        return;
      }
      bumpWorkflowLibrary();
      onImported({ scope: "project", name: stemOf(r.file, selectedId) });
      return;
    }
    if (!bridge?.awfImportGlobal) {
      setAuthBusy(false);
      setImportError(t("请先选择一条公开模板"));
      return;
    }
    const r = await bridge.awfImportGlobal({ kind: "template", id: selectedId, templateId: selectedId });
    setAuthBusy(false);
    if (!r.ok || !r.name) {
      setImportError(r.error || t("请先选择一条公开模板"));
      return;
    }
    const info = bridge.appInfo ? await bridge.appInfo() : null;
    bumpWorkflowLibrary();
    onImported({ scope: "global", name: r.name, cwd: dir || info?.homeDir });
  };

  const baseUrl = settings?.awf?.baseUrl ?? "";

  return (
    <div className="welcome-cold-start" data-testid="welcome-cold-start">
      <div className="welcome-cold-start-block" data-testid="welcome-cold-start-provider">
        <p>{t("先配置自己的套餐，用直连模型开始对话")}</p>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("选择套餐模板")}</span>
          <select
            className="select welcome-select"
            data-testid="welcome-cold-start-template"
            value={templateId}
            disabled={creating || providerBusy}
            onChange={(e) => applyTemplate(e.target.value)}
          >
            {PROVIDER_TEMPLATES.map((tp) => (
              <option key={tp.templateId} value={tp.templateId}>
                {tp.name}
              </option>
            ))}
            <option value={CUSTOM}>{t("不用模板，完全自填")}</option>
          </select>
        </label>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("名称")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-name"
            value={name}
            disabled={creating || providerBusy}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("冷启动 Base URL")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-base"
            value={baseURL}
            disabled={creating || providerBusy}
            onChange={(e) => setBaseURL(e.target.value)}
          />
        </label>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("冷启动 API Key")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            disabled={creating || providerBusy}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </label>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("模型 id")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-model"
            placeholder={t("多个模型 id 用逗号分隔")}
            value={modelRaw}
            disabled={creating || providerBusy}
            onChange={(e) => setModelRaw(e.target.value)}
          />
        </label>
        <p className="welcome-field-note">{t("API Key 只保存在本机")}</p>
        {providerError ? (
          <p className="welcome-cold-start-error" data-testid="welcome-cold-start-provider-error">
            {providerError}
          </p>
        ) : null}
        <button
          type="button"
          className="btn btn-primary"
          data-testid="welcome-cold-start-configure"
          disabled={creating || providerBusy}
          onClick={() => void submitProvider()}
        >
          {t("测通并开始")}
        </button>
      </div>

      <div className="welcome-cold-start-block" data-testid="welcome-cold-start-market">
        <p>{t("公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿")}</p>
        {listState === "offline" ? (
          <p className="welcome-cold-start-error" data-testid="welcome-cold-start-awf-offline">
            {t("无法连接 AWF 平台")}
            {baseUrl || offline ? ` ${baseUrl || offline}` : ""}
          </p>
        ) : listState === "loading" ? (
          <p className="welcome-field-note">{t("正在读取公开模板…")}</p>
        ) : entries.length === 0 ? (
          <p className="welcome-field-note">{t("冷启动暂无公开模板")}</p>
        ) : (
          <ul className="welcome-cold-start-templates" data-testid="welcome-cold-start-templates">
            {entries.map((e) => {
              const id = entryId(e);
              if (!id) return null;
              return (
                <li key={id}>
                  <label>
                    <input
                      type="radio"
                      name="cold-start-template"
                      checked={selectedId === id}
                      onChange={() => setSelectedId(id)}
                    />
                    {entryLabel(e)}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <label className="welcome-field">
          <span className="welcome-field-k">{t("邮箱")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-email"
            value={email}
            disabled={creating || authBusy}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("密码")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-password"
            type="password"
            autoComplete="new-password"
            placeholder={t("至少 6 位")}
            value={password}
            disabled={creating || authBusy}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <label className="welcome-field">
          <span className="welcome-field-k">{t("昵称")}</span>
          <input
            className="input welcome-prompt-input"
            data-testid="welcome-cold-start-display"
            value={displayName}
            disabled={creating || authBusy}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
        {authError ? (
          <p className="welcome-cold-start-error" data-testid="welcome-cold-start-auth-error">
            {authError}
          </p>
        ) : null}
        {importError ? (
          <p className="welcome-cold-start-error" data-testid="welcome-cold-start-import-error">
            {importError}
          </p>
        ) : null}
        <div className="welcome-cold-start-actions">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="welcome-cold-start-register"
            disabled={creating || authBusy}
            onClick={() => void submitAuth("register")}
          >
            {t("注册并获取")}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="welcome-cold-start-login"
            disabled={creating || authBusy}
            onClick={() => void submitAuth("login")}
          >
            {t("已有账户登录")}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="welcome-cold-start-import"
            disabled={creating || authBusy || listState !== "ready"}
            onClick={() => void importSelected()}
          >
            {t("导入所选模板")}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="welcome-cold-start-market-open"
            disabled={creating}
            onClick={() => toggleMarket()}
          >
            {t("打开完整市场")}
          </button>
        </div>
      </div>

      <div className="welcome-cold-start-pi" data-testid="welcome-cold-start-pi">
        <code>{PI_INSTALL_CMD}</code>
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="welcome-cold-start-copy-pi"
          disabled={creating}
          onClick={copyPiInstall}
        >
          {t("复制命令")}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="welcome-cold-start-reprobe"
          disabled={creating}
          onClick={reprobeKernels}
        >
          {t("我已安装，重新检测")}
        </button>
      </div>
      <button
        type="button"
        className="btn btn-ghost"
        data-testid="welcome-cold-start-later"
        disabled={creating}
        onClick={onLater}
      >
        {t("稍后再说")}
      </button>
    </div>
  );
}
