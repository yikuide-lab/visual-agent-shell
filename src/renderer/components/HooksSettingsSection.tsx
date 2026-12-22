import { useState } from "react";
import { Plus, ScrollText, Trash2, Zap } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { HOOK_EVENTS, HOOK_PROGRAMS, isHookEvent, isHookProgram } from "../../shared/hooks-meta";
import type { HookConfig, HookEvent } from "../../shared/settings";

/** 一键预设：写入合法 sanitize 配置，便于开箱试用。 */
const HOOK_PRESETS: { id: string; labelKey: string; hook: HookConfig }[] = [
  {
    id: "notify-turn",
    labelKey: "预设：回合完成桌面通知",
    hook: {
      event: "turn.completed",
      program: "notify-send",
      args: ["VAS", "回合已完成"],
      enabled: true,
    },
  },
  {
    id: "log-session",
    labelKey: "预设：会话创建写系统日志",
    hook: {
      event: "session.created",
      program: "logger",
      args: ["-t", "vas-hook", "session.created"],
      enabled: true,
    },
  },
  {
    id: "echo-turn",
    labelKey: "预设：回合完成回显（调试）",
    hook: {
      event: "turn.completed",
      program: "echo",
      args: ["VAS_HOOK turn.completed kernel=$KERNEL"],
      enabled: true,
    },
  },
];

/**
 * 用户 Hooks 编辑（settings.hooks）：事件 + 白名单程序 + 参数。
 * managed / plugin hooks 不在此编辑；合并序见 docs/plugin-spec.md。
 */
export function HooksSettingsSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const hooks = settings?.hooks ?? [];

  const [event, setEvent] = useState<HookEvent>("turn.completed");
  const [program, setProgram] = useState("echo");
  const [argsText, setArgsText] = useState("");
  const [kernelFilter, setKernelFilter] = useState("");
  const [onError, setOnError] = useState<"default" | "fail-open" | "fail-closed">("default");
  const [error, setError] = useState("");

  if (!settings) return null;

  const save = (next: HookConfig[]): void => {
    void updateSettings({ hooks: next });
  };

  const sameHook = (a: HookConfig, b: HookConfig): boolean =>
    a.event === b.event &&
    a.program === b.program &&
    a.args.join("\0") === b.args.join("\0") &&
    (a.kernelFilter ?? "") === (b.kernelFilter ?? "");

  const addHook = (hook: HookConfig): void => {
    if (hooks.some((h) => sameHook(h, hook))) {
      setError(t("相同 Hook 已存在"));
      return;
    }
    if (hooks.length >= 32) {
      setError(t("Hooks 已达上限（32）"));
      return;
    }
    setError("");
    save([...hooks, hook]);
  };

  const add = (): void => {
    if (!isHookEvent(event) || !isHookProgram(program)) {
      setError(t("请选择合法事件与白名单程序"));
      return;
    }
    const args = argsText
      .split(/\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 16);
    const hook: HookConfig = {
      event,
      program,
      args,
      enabled: true,
    };
    if (kernelFilter.trim()) hook.kernelFilter = kernelFilter.trim().slice(0, 40);
    if (onError !== "default") hook.onError = onError;
    addHook(hook);
    setArgsText("");
    setKernelFilter("");
    setOnError("default");
  };

  const patchAt = (index: number, patch: Partial<HookConfig>): void => {
    const next = hooks.map((h, i) => (i === index ? { ...h, ...patch } : h));
    save(next);
  };

  const removeAt = (index: number): void => {
    save(hooks.filter((_, i) => i !== index));
  };

  return (
    <>
      <h3 className="settings-group-title">
        <ScrollText size={14} />
        {t("生命周期 Hooks")}
      </h3>
      <p className="settings-hint">
        {t("在回合/工具/会话等事件上运行白名单命令。决策型事件（tool.check / prompt.submit）可拦截；失败策略默认可按事件类别，也可显式指定。")}
      </p>
      <div className="setting-card hooks-editor" data-testid="hooks-settings">
        {hooks.length === 0 ? (
          <p className="muted" data-testid="hooks-empty">
            {t("尚未配置用户 Hooks")}
          </p>
        ) : (
          <ul className="hooks-list">
            {hooks.map((h, i) => (
              <li key={`${h.event}-${h.program}-${i}`} className="hooks-item" data-testid={`hook-row-${i}`}>
                <label className="hooks-enable">
                  <input
                    type="checkbox"
                    checked={h.enabled !== false}
                    onChange={(e) => patchAt(i, { enabled: e.target.checked })}
                    data-testid={`hook-enabled-${i}`}
                  />
                </label>
                <div className="hooks-item-main">
                  <code className="hooks-event">{h.event}</code>
                  <span className="muted">
                    {h.program}
                    {h.args.length > 0 ? ` ${h.args.join(" ")}` : ""}
                  </span>
                  {h.kernelFilter && (
                    <span className="muted">
                      · {t("内核")} {h.kernelFilter}
                    </span>
                  )}
                  {h.onError && (
                    <span className="muted">
                      · {h.onError === "fail-closed" ? t("失败即拒") : t("失败放行")}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  title={t("删除")}
                  data-testid={`hook-delete-${i}`}
                  onClick={() => removeAt(i)}
                >
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="hooks-presets" data-testid="hooks-presets">
          <div className="settings-hint" style={{ marginBottom: 4 }}>
            {t("快速添加")}
          </div>
          <div className="hooks-preset-row">
            {HOOK_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid={`hook-preset-${p.id}`}
                onClick={() => addHook(p.hook)}
              >
                <Zap size={12} /> {t(p.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <div className="hooks-add">
          <div className="hooks-add-row">
            <select
              className="select"
              value={event}
              data-testid="hook-draft-event"
              onChange={(e) => setEvent(e.target.value as HookEvent)}
            >
              {HOOK_EVENTS.map((ev) => (
                <option key={ev} value={ev}>
                  {ev}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={program}
              data-testid="hook-draft-program"
              onChange={(e) => setProgram(e.target.value)}
            >
              {HOOK_PROGRAMS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={onError}
              data-testid="hook-draft-onerror"
              onChange={(e) => setOnError(e.target.value as typeof onError)}
              title={t("失败策略")}
            >
              <option value="default">{t("失败策略·默认")}</option>
              <option value="fail-open">{t("失败放行")}</option>
              <option value="fail-closed">{t("失败即拒")}</option>
            </select>
          </div>
          <input
            className="input"
            placeholder={t("内核过滤（可选，如 claude）")}
            value={kernelFilter}
            data-testid="hook-draft-kernel"
            onChange={(e) => setKernelFilter(e.target.value)}
          />
          <textarea
            className="input"
            rows={2}
            placeholder={t("参数（每行一条，可选）")}
            value={argsText}
            data-testid="hook-draft-args"
            onChange={(e) => setArgsText(e.target.value)}
          />
          <button type="button" className="btn btn-ghost" data-testid="hook-add" onClick={add}>
            <Plus size={12} /> {t("添加 Hook")}
          </button>
          {error ? (
            <p className="error" data-testid="hook-error">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}
