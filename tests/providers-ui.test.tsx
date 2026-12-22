// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { Settings } from "../src/shared/settings";
import { entryFromTemplate, findProviderTemplate } from "../src/shared/providers";
import { sanitizeSettingsPatch } from "../src/main/settings";

/** Provider 注册表 UI——条目渲染、模板添加、绑定 kind 过滤。 */

function makeSettings(patch: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS_FOR_TEST, ...patch };
}

function seed(bridge: Partial<DesktopBridge>, settings?: Settings): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: settings ?? makeSettings(),
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    settingsOpen: true,
    marketOpen: false,
    creating: false,
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

async function openProvidersRegistry(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "模型与套餐" }));
  fireEvent.click(await screen.findByTestId("providers-subtab-registry"));
}

describe("ProviderRegistry（注册表 UI）", () => {
  it("全部模型：行内改优先级；详配跳转套餐并打开模型分段", async () => {
    const entry = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    entry.options.apiKey = "sk-cc";
    let current = makeSettings({ providers: { [entry.id]: entry } });
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({
        ...current,
        ...clean,
        providers: { ...current.providers, ...clean.providers },
      });
      useStore.setState({ settings: current });
      return current;
    });
    seed({ settingsSet }, current);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "模型与套餐" }));
    // 默认「接入与模型」；切到全部模型再改优先级
    expect(
      (await screen.findByTestId("providers-subtab-registry")).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(await screen.findByTestId("providers-subtab-catalog"));
    expect(await screen.findByTestId("models-catalog")).toBeTruthy();
    const mid = entry.defaultModelId ?? Object.keys(entry.models)[0]!;
    const prio = await screen.findByTestId(`models-catalog-priority-${entry.id}-${mid}`);
    fireEvent.change(prio, { target: { value: "5" } });
    await waitFor(() =>
      expect(
        useStore.getState().settings?.providers?.[entry.id]?.models[mid]?.usagePriority,
      ).toBe(5),
    );
    fireEvent.click(await screen.findByTestId(`models-catalog-detail-${entry.id}-${mid}`));
    expect(
      (await screen.findByTestId("providers-subtab-registry")).getAttribute("aria-selected"),
    ).toBe("true");
    expect(await screen.findByTestId(`provider-entry-${entry.id}`)).toBeTruthy();
    expect(
      (await screen.findByTestId("providers-detail-tab-models")).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("渲染条目（kind 徽标/状态），绑定下拉按 kind+key 过滤", async () => {
    const withKey = entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!);
    withKey.options.apiKey = "sk-glm";
    const noKey = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    const settings = makeSettings({
      providers: { [withKey.id]: withKey, [noKey.id]: noKey },
    });
    seed({}, settings);
    render(<App />);
    await openProvidersRegistry();

    expect(await screen.findByText("套餐（2）")).toBeTruthy();
    expect(screen.getAllByText("Anthropic").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("OpenAI 兼容").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/未配置 Key/)).toBeTruthy();

    fireEvent.click(await screen.findByTestId("providers-subtab-routing"));
    expect(await screen.findByTestId("providers-cost-bias")).toBeTruthy();
    // claude 绑定下拉：只列 anthropic 且有 key 的条目（GLM），不列 opencode-go-chat
    const claudeRow = screen.getByText("claude").closest(".setting-row")!;
    const claudeSelect = claudeRow.querySelector("select")!;
    const optionTexts = [...claudeSelect.querySelectorAll("option")].map((o) => o.textContent);
    expect(optionTexts).toContain("GLM Coding Plan（智谱 z.cn 套餐）");
    expect(optionTexts).not.toContain("OpenCode Go（OpenAI 端点）");
    // codex 绑定下拉：opencode-go-chat 无 key，同样不列
    const codexRow = screen.getByText("codex").closest(".setting-row")!;
    const codexSelect = codexRow.querySelector("select")!;
    expect([...codexSelect.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["不绑定"]);
  });

  it("从模板添加：实例化 builtin 条目并经 settingsSet 保存", async () => {
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => makeSettings(patch as Settings));
    seed({ settingsSet });
    render(<App />);
    await openProvidersRegistry();

    fireEvent.click(await screen.findByRole("button", { name: "+ 从模板添加" }));
    const form = await document.querySelector(".provider-add-form");
    expect(form).toBeTruthy();
    const templateSelect = form!.querySelector("select")!;
    fireEvent.change(templateSelect, { target: { value: "bigmodel-coding-plan" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    await waitFor(() => expect(settingsSet).toHaveBeenCalled());
    const saved = settingsSet.mock.calls[0][0] as Settings;
    const entry = saved.providers?.["builtin:bigmodel-coding-plan"];
    expect(entry).toBeDefined();
    expect(entry?.kind).toBe("anthropic");
    expect(entry?.source).toBe("builtin");
    expect(entry?.options.baseURL).toBe("https://open.bigmodel.cn/api/anthropic");
    expect(entry?.defaultModelId).toBe("glm-5.3");
  });

  it("自定义条目：输入半成品 Base URL 不再丢条目，失焦提交合法值", async () => {
    // settingsSet 走主进程同款 sanitize（半成品 URL 曾被 fail-closed 整条丢弃 → 「输入即闪退」）
    let current = makeSettings();
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({ ...current, ...clean });
      return current;
    });
    seed({ settingsSet });
    render(<App />);
    await openProvidersRegistry();

    fireEvent.click(await screen.findByRole("button", { name: "+ 自定义" }));
    await waitFor(() => expect(settingsSet).toHaveBeenCalled());
    const created = settingsSet.mock.calls[0][0] as Settings;
    const id = Object.keys(created.providers ?? {})[0];
    expect(id).toBeTruthy();
    // 自定义条目已展开，Base URL 输入框存在
    const urlInput = (await screen.findByPlaceholderText("Base URL（https://…）")) as HTMLInputElement;

    // 逐键输入半成品：不触发 settingsSet（无 IPC 闪烁），条目不消失
    settingsSet.mockClear();
    fireEvent.change(urlInput, { target: { value: "h" } });
    fireEvent.change(urlInput, { target: { value: "https://" } });
    expect(settingsSet).not.toHaveBeenCalled();
    expect(urlInput.value).toBe("https://");
    expect(document.querySelector(".provider-entry")).toBeTruthy();

    // 半成品失焦：不提交，提示格式错误
    fireEvent.blur(urlInput);
    expect(settingsSet).not.toHaveBeenCalled();
    expect(screen.getByText(/Base URL 需以 http/)).toBeTruthy();

    // 改成合法值后失焦：提交且 sanitize 后条目仍在
    fireEvent.change(urlInput, { target: { value: "https://api.example.com/v1" } });
    fireEvent.blur(urlInput);
    await waitFor(() => expect(settingsSet).toHaveBeenCalled());
    const saved = settingsSet.mock.calls[0][0] as Settings;
    expect(saved.providers?.[id]?.options.baseURL).toBe("https://api.example.com/v1");
  });

  it("套餐启用开关文案为状态词（启用中/禁用中），不与点击动作混淆", async () => {
    const on = entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!);
    on.enabled = true;
    const off = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    off.enabled = false;
    const settings = makeSettings({
      providers: { [on.id]: on, [off.id]: off },
    });
    let current = settings;
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({ ...current, ...clean, providers: { ...current.providers, ...clean.providers } });
      useStore.setState({ settings: current });
      return current;
    });
    seed({ settingsSet }, settings);
    render(<App />);
    await openProvidersRegistry();
    await screen.findByText("套餐（2）");

    const onLabel = screen.getByTestId(`provider-enabled-${on.id}`);
    const offLabel = screen.getByTestId(`provider-enabled-${off.id}`);
    expect(onLabel.textContent).toContain("启用中");
    expect(onLabel.getAttribute("title")).toBe("启用中（点击禁用）");
    expect(onLabel.getAttribute("aria-label")).toBe("启用中（点击禁用）");
    expect(offLabel.textContent).toContain("禁用中");
    expect(offLabel.getAttribute("title")).toBe("禁用中（点击启用）");
    expect(offLabel.getAttribute("aria-label")).toBe("禁用中（点击启用）");

    fireEvent.click(onLabel.querySelector("input")!);
    await waitFor(() => {
      expect(screen.getByTestId(`provider-enabled-${on.id}`).textContent).toContain("禁用中");
    });
    expect(screen.getByTestId(`provider-enabled-${on.id}`).getAttribute("title")).toBe(
      "禁用中（点击启用）",
    );
  });

  it("套餐配置：「+ 配置套餐」经 sanitize 往返后 plan 保留并渲染编辑区", async () => {
    // 回归：plan 曾在主进程 sanitize 被整条丢弃 → 按钮点击看似无效
    const entry = entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!);
    let current = makeSettings({ providers: { [entry.id]: entry } });
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({ ...current, ...clean });
      return current;
    });
    seed({ settingsSet }, current);
    render(<App />);
    await openProvidersRegistry();

    fireEvent.click(await screen.findByTestId("providers-detail-tab-plan"));
    fireEvent.click(await screen.findByRole("button", { name: "+ 配置套餐（有效期 / 额度规则）" }));

    await waitFor(() => {
      expect(useStore.getState().settings?.providers?.[entry.id]?.plan).toEqual({ quota: [] });
    });
    // 编辑区出现：订阅日期 + 额度规则
    expect(await screen.findByText("订阅开始")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+ 添加额度规则" }));
    await waitFor(() => {
      expect(useStore.getState().settings?.providers?.[entry.id]?.plan?.quota).toEqual([
        { kind: "weekly", limitTokens: 1_000_000 },
      ]);
    });
  });

  it("API Key：未失焦点「保存」落盘并显示已保存；点「检测有效性」先 commit 再用新 Key 探活；眼睛可切换明文", async () => {
    const entry = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    entry.options.apiKey = "sk-old-invalid";
    let current = makeSettings({ providers: { [entry.id]: entry } });
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({
        ...current,
        ...clean,
        providers: { ...current.providers, ...clean.providers },
      });
      useStore.setState({ settings: current });
      return current;
    });
    const providersDiscoverModels = vi.fn(async () => ({
      ok: true as const,
      models: [{ id: "gpt-5.4", name: "gpt-5.4" }],
    }));
    seed({ settingsSet, providersDiscoverModels }, current);
    render(<App />);
    await openProvidersRegistry();

    expect(await screen.findByTestId(`provider-key-save-hint-${entry.id}`)).toBeTruthy();
    const keyId =
      useStore.getState().settings?.providers?.[entry.id]?.options.activeApiKeyId ?? "key-legacy";
    const secret = document.querySelector(
      `[data-testid="provider-key-${keyId}"] .provider-key-secret`,
    ) as HTMLInputElement;
    expect(secret).toBeTruthy();
    expect(secret.type).toBe("password");

    const reveal = screen.getByTestId(`provider-key-reveal-${keyId}`);
    expect(reveal.getAttribute("aria-label")).toBe("显示 API Key");
    fireEvent.click(reveal);
    expect(secret.type).toBe("text");
    expect(secret.value).toBe("sk-old-invalid");
    expect(reveal.getAttribute("aria-label")).toBe("隐藏 API Key");
    fireEvent.click(reveal);
    expect(secret.type).toBe("password");

    settingsSet.mockClear();
    fireEvent.change(secret, { target: { value: "sk-new-valid" } });
    expect(secret.value).toBe("sk-new-valid");
    expect(settingsSet).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId(`provider-key-write-${keyId}`));
    await waitFor(() =>
      expect(useStore.getState().settings?.providers?.[entry.id]?.options.apiKey).toBe(
        "sk-new-valid",
      ),
    );
    expect(await screen.findByTestId(`provider-key-saved-${keyId}`)).toBeTruthy();

    settingsSet.mockClear();
    providersDiscoverModels.mockClear();
    fireEvent.change(secret, { target: { value: "sk-probe-fresh" } });
    expect(settingsSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`provider-key-probe-${keyId}`));
    await waitFor(() => expect(providersDiscoverModels).toHaveBeenCalled());
    expect(providersDiscoverModels.mock.calls[0][0]).toMatchObject({
      apiKey: "sk-probe-fresh",
      baseURL: "https://api.commandcode.ai/provider/v1",
    });
    await waitFor(() =>
      expect(useStore.getState().settings?.providers?.[entry.id]?.options.apiKey).toBe(
        "sk-probe-fresh",
      ),
    );
    expect(await screen.findByTestId(`provider-key-probe-result-${keyId}`)).toBeTruthy();
    expect(screen.getByTestId(`provider-key-probe-${keyId}`).textContent).toMatch(/检测有效性|可用/);
  });

  it("Command Code 套餐显示费用备注与「同步价格」；同步后模型行展示单价", async () => {
    const entry = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    entry.options.apiKey = "sk-cc";
    let current = makeSettings({ providers: { [entry.id]: entry } });
    const settingsSet = vi.fn(async (patch: Partial<Settings>) => {
      const clean = sanitizeSettingsPatch(patch);
      current = makeSettings({
        ...current,
        ...clean,
        providers: { ...current.providers, ...clean.providers },
      });
      useStore.setState({ settings: current });
      return current;
    });
    const providersSyncPricing = vi.fn(async () => ({
      ok: true as const,
      providerId: entry.id,
      updated: ["gpt-5.4"],
      unmatched: [] as string[],
      fetchedAt: Date.now(),
      source: "sync" as const,
      url: "https://commandcode.ai/docs/plans/goat",
      models: {
        ...entry.models,
        "gpt-5.4": {
          ...(entry.models["gpt-5.4"] ?? {}),
          priceTier: "low" as const,
          pricing: { inputPer1M: 0.1, outputPer1M: 0.5, source: "sync" as const, currency: "USD" as const },
        },
      },
    }));
    seed({ settingsSet, providersSyncPricing }, current);
    render(<App />);
    await openProvidersRegistry();
    expect(await screen.findByTestId(`provider-fee-note-${entry.id}`)).toBeTruthy();
    fireEvent.click(await screen.findByTestId("providers-detail-tab-pricing"));
    expect(await screen.findByTestId(`provider-pricing-sync-${entry.id}`)).toBeTruthy();
    expect(await screen.findByTestId(`provider-pricing-url-${entry.id}`)).toBeTruthy();
    fireEvent.click(await screen.findByTestId(`provider-sync-pricing-${entry.id}`));
    await waitFor(() =>
      expect(providersSyncPricing).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: entry.id,
          catalogUrl: expect.stringContaining("commandcode.ai"),
          useLlmAssist: false,
        }),
      ),
    );
    await waitFor(() =>
      expect(
        useStore.getState().settings?.providers?.[entry.id]?.models["gpt-5.4"]?.pricing?.inputPer1M,
      ).toBe(0.1),
    );
    // 单价展示在模型分段行内
    fireEvent.click(await screen.findByTestId("providers-detail-tab-models"));
    expect(await screen.findByTestId(`provider-model-price-${entry.id}-gpt-5.4`)).toBeTruthy();
  });

  it("主从：选中套餐后详情默认密钥分段，可切换到模型", async () => {
    const entry = entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!);
    entry.options.apiKey = "sk-glm";
    seed({}, makeSettings({ providers: { [entry.id]: entry } }));
    render(<App />);
    await openProvidersRegistry();
    expect(await screen.findByTestId("providers-master")).toBeTruthy();
    expect(
      (await screen.findByTestId("providers-detail-tab-keys")).getAttribute("aria-selected"),
    ).toBe("true");
    expect(await screen.findByTestId(`provider-key-pool-${entry.id}`)).toBeTruthy();
    fireEvent.click(await screen.findByTestId("providers-detail-tab-models"));
    expect(
      (await screen.findByTestId("providers-detail-tab-models")).getAttribute("aria-selected"),
    ).toBe("true");
    expect(await screen.findByPlaceholderText("模型 ID（每行一个；第一个为默认）")).toBeTruthy();
  });
});
