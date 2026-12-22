import { useState } from "react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";

export function SkillsSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const skillItems = useStore((s) => s.skillItems);
  const skillsLoading = useStore((s) => s.skillsLoading);
  const refreshSkills = useStore((s) => s.refreshSkills);
  const toggleSkill = useStore((s) => s.toggleSkill);
  const addSkillRoot = useStore((s) => s.addSkillRoot);
  const removeSkillRoot = useStore((s) => s.removeSkillRoot);
  const [query, setQuery] = useState("");
  const [newRoot, setNewRoot] = useState("");

  if (!settings) return null;
  const q = query.trim().toLowerCase();
  const visible = skillItems.filter(
    (s) => !q || s.name.toLowerCase().includes(q) || (s.description ?? "").toLowerCase().includes(q),
  );
  const enabledCount = skillItems.filter((s) => s.enabled).length;

  return (
    <section className="settings-section">
      <div className="section-toolbar">
        <span className="section-count">
          {t("{n}/{m} 启用").replace("{n}", String(enabledCount)).replace("{m}", String(skillItems.length))}
        </span>
        <div className="toolbar-actions">
          <input
            className="input input-sm"
            placeholder={t("搜索…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button
            className="btn btn-ghost btn-sm"
            disabled={skillsLoading}
            onClick={() => void refreshSkills()}
          >
            {skillsLoading ? t("扫描中…") : t("刷新")}
          </button>
        </div>
      </div>
      <p className="settings-hint">
        {t("发现根：")}
        <code>~/.agents/skills</code> · <code>~/.claude/skills</code> · {t("项目")} <code>.agents/skills</code>
        {t(" · 下方自定义根。禁用仅影响 pi / kimi / claude 会话注入。")}
      </p>

      <div className="skill-roots">
        {settings.skills.extraRoots.map((r) => (
          <span key={r} className="badge badge-soft skill-root">
            {r}
            <button className="root-remove" onClick={() => removeSkillRoot(r)} title={t("移除根")}>
              ×
            </button>
          </span>
        ))}
        <div className="toolbar-actions">
          <input
            className="input input-sm"
            placeholder="/path/to/skills-root"
            value={newRoot}
            onChange={(e) => setNewRoot(e.target.value)}
          />
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => {
              addSkillRoot(newRoot);
              setNewRoot("");
              void refreshSkills();
            }}
          >
            {t("+ 根")}
          </button>
        </div>
      </div>

      {visible.length === 0 && <div className="empty-note">{t("未发现 skills")}</div>}
      <div className="skill-list">
        {visible.map((s) => (
          <div key={s.id} className={`skill-row ${s.enabled ? "" : "disabled"}`}>
            <input
              type="checkbox"
              className="switch"
              checked={s.enabled}
              onChange={() => {
                toggleSkill(s.id);
                setTimeout(() => void refreshSkills(), 0);
              }}
              title={s.enabled ? t("已启用（点击禁用）") : t("已禁用（点击启用）")}
            />
            <div className="skill-row-main">
              <div className="skill-row-title">
                <span className="skill-name">{s.name}</span>
                <span className="badge badge-soft">{s.source}</span>
              </div>
              {s.description && <div className="skill-row-desc muted">{s.description}</div>}
              <div className="skill-row-root muted">{s.root}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

