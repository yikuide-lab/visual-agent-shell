/**
 * 通知器设置卡（节点配置页）：邮件 / IM Webhook。
 *
 * 目标地址与鉴权头只在本机 settings；步骤 YAML 只引用 id 与正文。
 * 先保存再测试 —— 测试走主进程真实发送路径，避免「UI 看着通、跑起来不通」。
 */
import { useEffect, useState } from "react";
import { Bell, Plus, Trash2 } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { isSafeNotifierUrl } from "../../shared/settings";
import type {
  NotifierEntry,
  NotifierPayloadPreset,
  NotifierSettings,
} from "../../shared/settings";

const PRESETS: NotifierPayloadPreset[] = ["generic", "slack", "feishu", "dingtalk"];

function clone(settings: NotifierSettings | undefined): NotifierSettings {
  return {
    entries: (settings?.entries ?? []).map((e) => ({
      ...e,
      ...(e.headers ? { headers: { ...e.headers } } : {}),
    })),
  };
}

function nextId(entries: readonly NotifierEntry[]): string {
  const taken = new Set(entries.map((e) => e.id));
  for (let i = 1; i < 100; i += 1) {
    const id = `notifier-${i}`;
    if (!taken.has(id)) return id;
  }
  return `notifier-${Date.now().toString(36)}`;
}

function HeadersEditor({
  value,
  onChange,
}: {
  value?: Record<string, string>;
  onChange: (next: Record<string, string> | undefined) => void;
}) {
  const t = useTranslation();
  const json = JSON.stringify(value ?? {}, null, 2);
  const [draft, setDraft] = useState(json);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(json);
    setError(null);
  }, [json]);
  return (
    <div className="notifier-headers">
      <textarea
        className="input input-mono"
        rows={3}
        value={draft}
        spellCheck={false}
        aria-label={t("高级 Headers（JSON）")}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          try {
            const parsed = JSON.parse(draft.trim() || "{}") as unknown;
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              throw new Error("not-object");
            }
            const out: Record<string, string> = {};
            for (const [key, val] of Object.entries(parsed)) {
              if (typeof val === "string") out[key] = val;
            }
            onChange(Object.keys(out).length > 0 ? out : undefined);
            setError(null);
          } catch {
            setError(t("Headers 需为 JSON 对象"));
          }
        }}
      />
      {error ? (
        <span className="wf-inspector-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function NotifierSettingsCard() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const bridge = useStore((s) => s.bridge);
  const [draft, setDraft] = useState<NotifierSettings>(() => clone(settings?.notifiers));
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(clone(settings?.notifiers));
  }, [settings?.notifiers]);

  const patchEntry = (index: number, patch: Partial<NotifierEntry>) => {
    setDraft((prev) => ({
      entries: prev.entries.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)),
    }));
  };

  const addEntry = () => {
    setDraft((prev) => ({
      entries: [
        ...prev.entries,
        {
          id: nextId(prev.entries),
          kind: "im",
          label: t("新通知器"),
          enabled: false,
          url: "",
          provider: "generic",
        },
      ],
    }));
  };

  const removeEntry = (index: number) => {
    setDraft((prev) => ({ entries: prev.entries.filter((_, i) => i !== index) }));
  };

  const save = async (): Promise<boolean> => {
    const seen = new Set<string>();
    for (const [index, entry] of draft.entries.entries()) {
      const id = entry.id.trim();
      if (!/^[a-z][a-z0-9._-]{0,63}$/i.test(id) || seen.has(id)) {
        setMessage(`${index + 1}. ${t("通知器 id")}`);
        return false;
      }
      seen.add(id);
      if (entry.url.trim() ? !isSafeNotifierUrl(entry.url) : entry.enabled) {
        setMessage(`${index + 1}. ${t("需配置")}：${t("Webhook 地址")}`);
        return false;
      }
    }
    setSaving(true);
    setMessage("");
    try {
      await updateSettings({ notifiers: draft });
      setMessage(t("通知器已保存"));
      return true;
    } catch (err) {
      setMessage(t("保存失败：{0}").replace("{0}", String((err as Error)?.message ?? err)));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const test = async (entry: NotifierEntry) => {
    if (!bridge?.notifierTest) {
      setMessage(t("当前版本不支持通知器测试"));
      return;
    }
    // 先落盘再测试：主进程测试读的是 settingsStore，不是 UI draft。
    if (!(await save())) return;
    setMessage(t("测试发送中…"));
    const r = await bridge.notifierTest({ id: entry.id });
    setMessage(r.ok ? t("测试消息已发送") : t("测试失败：{0}").replace("{0}", r.error ?? ""));
  };

  return (
    <div className="setting-block" data-testid="notifier-settings">
      <div className="setting-block-head">
        <Bell size={13} />
        <strong>{t("通知器")}</strong>
      </div>
      <p className="setting-desc">
        {t("邮件 / 即时消息统一走 HTTP(S) Webhook；地址与鉴权头只存本机，步骤 YAML 只引用 id。")}
      </p>
      {draft.entries.length === 0 ? (
        <p className="setting-desc">{t("尚未配置通知器；配置后可在设计器拖出「通知」节点。")}</p>
      ) : null}
      <div className="notifier-list">
        {draft.entries.map((entry, index) => (
          <div key={`${entry.id}-${index}`} className="notifier-row" data-testid={`notifier-row-${entry.id}`}>
            <label className="notifier-toggle" title={t("启用")}>
              <input
                type="checkbox"
                checked={entry.enabled}
                onChange={(e) => patchEntry(index, { enabled: e.target.checked })}
              />
            </label>
            <input
              className="input input-mono"
              value={entry.id}
              placeholder="notifier-1"
              aria-label={t("通知器 id")}
              onChange={(e) => patchEntry(index, { id: e.target.value })}
            />
            <select
              className="select"
              value={entry.kind}
              aria-label={t("类型")}
              onChange={(e) =>
                patchEntry(index, { kind: e.target.value === "email" ? "email" : "im" })
              }
            >
              <option value="im">{t("即时消息")}</option>
              <option value="email">{t("邮件")}</option>
            </select>
            <input
              className="input"
              value={entry.label}
              placeholder={t("显示名")}
              aria-label={t("显示名")}
              onChange={(e) => patchEntry(index, { label: e.target.value })}
            />
            <input
              className="input input-mono"
              value={entry.url}
              placeholder="https://hooks.example.com/…"
              aria-label={t("Webhook 地址")}
              onChange={(e) => patchEntry(index, { url: e.target.value })}
            />
            {entry.kind === "email" ? (
              <input
                className="input"
                value={entry.to ?? ""}
                placeholder="ops@example.com"
                aria-label={t("默认收件人")}
                onChange={(e) => patchEntry(index, { to: e.target.value })}
              />
            ) : null}
            <select
              className="select"
              value={entry.provider ?? "generic"}
              aria-label={t("Payload 预设")}
              onChange={(e) =>
                patchEntry(index, {
                  provider: PRESETS.includes(e.target.value as NotifierPayloadPreset)
                    ? (e.target.value as NotifierPayloadPreset)
                    : "generic",
                })
              }
            >
              {PRESETS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void test(entry)}>
              {t("测试")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("删除")}
              aria-label={`${t("删除")} ${entry.id}`}
              onClick={() => removeEntry(index)}
            >
              <Trash2 size={12} />
            </button>
            <details className="notifier-advanced">
              <summary>{t("高级 Headers（JSON）")}</summary>
              <HeadersEditor
                value={entry.headers}
                onChange={(headers) => patchEntry(index, { headers })}
              />
            </details>
          </div>
        ))}
      </div>
      <div className="section-toolbar">
        <button type="button" className="btn btn-ghost btn-sm" onClick={addEntry}>
          <Plus size={12} /> {t("添加通知器")}
        </button>
        <button type="button" className="btn" disabled={saving} onClick={() => void save()}>
          {saving ? t("保存中…") : t("保存通知器")}
        </button>
      </div>
      {message ? (
        <p className="setting-desc" role="status" data-testid="notifier-message">
          {message}
        </p>
      ) : null}
    </div>
  );
}
