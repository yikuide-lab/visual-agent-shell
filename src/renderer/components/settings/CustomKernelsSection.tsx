import { useState } from "react";
import { SquareTerminal } from "lucide-react";
import { useStore } from "../../store";
import { translateNotice, useLocale, useTranslation } from "../../i18n";
import type { CustomKernelEntry } from "../../../shared/settings";
import { ALLOWED_PROGRAMS, type AllowedProgram } from "../../../shared/protocol";
import { SettingRow } from "./shared";

export function CustomKernelsSection() {
  const t = useTranslation();
  const locale = useLocale();
  const settings = useStore((s) => s.settings);
  const kernels = useStore((s) => s.kernels);
  const updateSettings = useStore((s) => s.updateSettings);
  const [slug, setSlug] = useState("");
  const [label, setLabel] = useState("");
  const [program, setProgram] = useState<AllowedProgram>("kimi");
  const [argsText, setArgsText] = useState('["acp"]');
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");

  if (!settings) return null;
  const customs = settings.customKernels ?? [];

  const save = (next: CustomKernelEntry[]) => {
    void updateSettings({ customKernels: next });
  };

  const add = () => {
    setError("");
    const s = slug.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(s)) {
      setError(t("slug 只允许字母数字 . _ -（1-63 位）"));
      return;
    }
    const id = `custom:${s}` as const;
    if (customs.some((c) => c.id === id)) {
      setError(t("同名自定义内核已存在"));
      return;
    }
    if (!label.trim()) {
      setError(t("需要显示名称"));
      return;
    }
    let defaultArgs: string[];
    try {
      const parsed: unknown = JSON.parse(argsText || "[]");
      if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== "string")) {
        throw new Error(t("args 必须是字符串数组"));
      }
      defaultArgs = parsed as string[];
    } catch (err) {
      setError(err instanceof Error ? err.message : t("args JSON 无效"));
      return;
    }
    const entry: CustomKernelEntry = {
      id,
      label: label.trim(),
      protocol: "acp",
      program,
      defaultArgs,
      enabled: true,
      hint: hint.trim() || undefined,
    };
    save([...customs, entry]);
    setSlug("");
    setLabel("");
    setHint("");
    setArgsText('["acp"]');
  };

  return (
    <div>
      <h3 className="settings-group-title"><SquareTerminal size={14} />{t("自定义 ACP 内核")}</h3>
      <p className="settings-hint">
        {t("登记类似 kimi / opencode 的 ACP 别名。")}
        {t("程序名必须从白名单选择（")}
        {ALLOWED_PROGRAMS.join(" / ")}
        {t("），不能填任意路径。")}
      </p>
      {customs.length > 0 && (
        <div className="setting-card" style={{ marginBottom: 14 }}>
          {customs.map((c) => {
            const avail = kernels.find((k) => k.kernel === c.id)?.available;
            return (
              <SettingRow
                key={c.id}
                wide
                icon={SquareTerminal}
                name={
                  <>
                    <span className={`dot ${avail ? "ok" : "off"}`} />
                    <code className="setting-code">{c.id}</code>
                    <span className="muted setting-row-sub">{c.label}</span>
                  </>
                }
                desc={`${c.program} ${c.defaultArgs.join(" ")}`}
                control={
                  <div className="toolbar-actions">
                    <label className="check-row" style={{ margin: 0 }}>
                      <input
                        type="checkbox"
                        className="switch"
                        checked={c.enabled}
                        onChange={(e) =>
                          save(customs.map((x) => (x.id === c.id ? { ...x, enabled: e.target.checked } : x)))
                        }
                      />
                    </label>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => save(customs.filter((x) => x.id !== c.id))}
                    >
                      {t("删除")}
                    </button>
                  </div>
                }
              />
            );
          })}
        </div>
      )}
      <div className="custom-kernel-form setting-card">
        <div className="custom-kernel-grid">
          <label className="form-row">
            <span>Slug</span>
            <input className="input input-mono" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="my-kimi" />
          </label>
          <label className="form-row">
            <span>{t("显示名")}</span>
            <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My Kimi" />
          </label>
          <label className="form-row">
            <span>{t("程序")}</span>
            <select className="select" value={program} onChange={(e) => setProgram(e.target.value as AllowedProgram)}>
              {ALLOWED_PROGRAMS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="form-row">
            <span>{t("启动参数")}</span>
            <input className="input input-mono" value={argsText} onChange={(e) => setArgsText(e.target.value)} />
          </label>
          <label className="form-row form-row-full">
            <span>{t("提示（可选）")}</span>
            <input className="input" value={hint} onChange={(e) => setHint(e.target.value)} placeholder={t("安装/用法提示")} />
          </label>
        </div>
        {error && <p className="settings-hint" style={{ color: "var(--red)" }}>{translateNotice(locale, error)}</p>}
        <div className="modal-actions">
          <button className="btn btn-primary" onClick={add}>
            {t("添加自定义内核")}
          </button>
        </div>
      </div>
    </div>
  );
}

