import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import {
  buildLocalSkillDraft,
  collectSessionResults,
  extractSkillDraft,
  slugifySkillName,
} from "../results";
import { BookMarked, Copy, ExternalLink, Eye, FolderOpen, Globe, PackageCheck, Sparkles, X } from "lucide-react";
import { useTranslation } from "../i18n";
import { PanelResizer, useResizableWidth } from "./Resizable";

/** 与主进程 createSkill 同款的名称白名单（仅用于按钮置灰提示）。 */
const SKILL_NAME_RE = /^[\w][\w.-]{0,63}$/;

/** 相对路径 → 所在目录绝对路径（openInFileManager 仅接受目录）。 */
function dirOf(cwd: string, relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx > 0 ? `${cwd}/${relPath.slice(0, idx)}` : cwd;
}

/** 相对路径 → file:// 绝对地址（HTML 产物浏览器预览）。 */
function fileUrl(cwd: string, relPath: string): string {
  return `file://${cwd}/${relPath}`;
}

/**
 * 会话结果面板：聚合产出文件（含 HTML 浏览器预览）、预览地址，
 * 以及「总结会话为 Skill」蒸馏（AI 生成 / 本地兜底 → 编辑 → 保存到项目级或全局级）。
 */
export function SessionResultPanel() {
  const t = useTranslation();
  const [panelWidth, setPanelWidth] = useResizableWidth("resultPanel", 340, 260, 820);
  const open = useStore((s) => s.resultPanelOpen);
  const toggle = useStore((s) => s.toggleResultPanel);
  const session = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId] : undefined));
  const skillDraft = useStore((s) => s.skillDraft);
  const setSkillDraft = useStore((s) => s.setSkillDraft);
  const requestSkillDraft = useStore((s) => s.requestSkillDraft);
  const saveSkill = useStore((s) => s.saveSkill);
  const enqueueLessonDistill = useStore((s) => s.enqueueLessonDistill);
  const openUrl = useStore((s) => s.openUrl);
  const openFileAt = useStore((s) => s.openFileAt);
  const openInFileManager = useStore((s) => s.openInFileManager);

  const [name, setName] = useState("");
  const [scope, setScope] = useState<"project" | "global">("project");
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [lessonBusy, setLessonBusy] = useState(false);
  const [lessonMsg, setLessonMsg] = useState<string | null>(null);
  const pendingRef = useRef<{ name: string; itemsAt: number } | null>(null);
  const sessionId = session?.meta.sessionId;

  // 会话切换：重置表单与待提取标记，名称按新标题 slug 化
  useEffect(() => {
    setName(session ? slugifySkillName(session.meta.title) : "");
    setSavedPath(null);
    pendingRef.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // AI 蒸馏回合结束后：从末条 assistant 消息提取 SKILL.md 草稿（提取失败回落本地模板）
  useEffect(() => {
    const pending = pendingRef.current;
    if (!pending || !session) return;
    if (session.busy || session.items.length <= pending.itemsAt) return;
    const last = session.items[session.items.length - 1];
    if (last.kind !== "assistant" || last.streaming) return;
    pendingRef.current = null;
    const draft = extractSkillDraft(last.text);
    setSkillDraft({ name: pending.name, content: draft ?? buildLocalSkillDraft(session, pending.name) });
  }, [session, setSkillDraft]);

  const results = useMemo(() => (session ? collectSessionResults(session) : null), [session]);

  if (!open) return null;

  const nameValid = SKILL_NAME_RE.test(name.trim());
  const aiAvailable = !!session && !session.closed && !session.busy && !session.meta.archived;

  const onGenerate = async (): Promise<void> => {
    if (!session) return;
    setSavedPath(null);
    setGenerating(true);
    try {
      const r = await requestSkillDraft(name.trim());
      if (r === "sent") {
        pendingRef.current = { name: name.trim() || slugifySkillName(session.meta.title), itemsAt: session.items.length };
      }
    } finally {
      setGenerating(false);
    }
  };

  const onSave = async (): Promise<void> => {
    if (!skillDraft || !nameValid) return;
    const r = await saveSkill(scope, name.trim(), skillDraft.content);
    if (r.ok && r.path) setSavedPath(r.path);
  };

  return (
    <aside className="result-panel" style={{ width: panelWidth }} aria-label={t("会话结果")}>
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={260}
        max={820}
        defaultWidth={340}
        label={`Resize ${t("会话结果")}`}
      />
      <div className="drawer-head">
        <span className="file-panel-title">
          <PackageCheck size={14} /> {t("会话结果")}
        </span>
        <span className="file-panel-actions">
          <button className="btn btn-ghost btn-icon" title={t("关闭面板")} onClick={toggle}>
            <X size={14} />
          </button>
        </span>
      </div>
      {!session || !results ? (
        <div className="file-panel-empty">{t("无活动会话")}</div>
      ) : (
        <div className="result-body">
          <section className="result-sec">
            <div className="result-sec-title">{t("产出文件")}</div>
            {results.files.length === 0 && <div className="result-empty">{t("暂无产出文件")}</div>}
            {results.files.map((f) => (
              <div className="result-row" key={f.path}>
                <span className={`result-badge ${f.kind === "created" ? "created" : ""}`}>
                  {f.kind === "created" ? t("新建") : t("修改")}
                </span>
                <span className="result-path" title={f.path}>
                  {f.path}
                </span>
                <button
                  className="btn btn-ghost btn-icon"
                  title={t("预览")}
                  onClick={() => openFileAt(session.meta.sessionId, f.path)}
                >
                  <Eye size={12} />
                </button>
                <button
                  className="btn btn-ghost btn-icon"
                  title={t("所在目录")}
                  onClick={() => openInFileManager(dirOf(session.meta.cwd, f.path))}
                >
                  <FolderOpen size={12} />
                </button>
                {/\.html?$/i.test(f.path) && (
                  <button
                    className="btn btn-ghost btn-icon"
                    title={t("在浏览器打开")}
                    onClick={() => openUrl(fileUrl(session.meta.cwd, f.path))}
                  >
                    <Globe size={12} />
                  </button>
                )}
              </div>
            ))}
          </section>

          <section className="result-sec">
            <div className="result-sec-title">{t("预览地址")}</div>
            {results.urls.length === 0 && <div className="result-empty">{t("暂无链接")}</div>}
            {results.urls.map((u) => (
              <div className="result-row" key={u.url}>
                {u.local && <span className="result-badge local">{t("本地预览")}</span>}
                <span className="result-path" title={u.url}>
                  {u.url}
                </span>
                <button className="btn btn-ghost btn-icon" title={t("打开")} onClick={() => openUrl(u.url)}>
                  <ExternalLink size={12} />
                </button>
                <button
                  className="btn btn-ghost btn-icon"
                  title={t("复制")}
                  onClick={() => void navigator.clipboard?.writeText(u.url)}
                >
                  <Copy size={12} />
                </button>
              </div>
            ))}
          </section>

          <section className="result-sec">
            <div className="result-sec-title">{t("提炼教训")}</div>
            <p className="result-empty" style={{ marginBottom: 8 }}>
              {t("将本会话要点整理为教训卡，确认后写入知识库（需确认，不会自动落盘）。")}
            </p>
            <div className="result-actions">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={lessonBusy || !!session.busy}
                data-testid="session-distill-lesson"
                onClick={() => {
                  setLessonBusy(true);
                  setLessonMsg(null);
                  void enqueueLessonDistill({
                    title: `${session.meta.title || "会话"} · 教训`,
                  })
                    .then((r) => {
                      setLessonMsg(r.ok ? t("已生成草稿，请在顶栏确认写入知识库") : (r.error ?? t("提炼失败")));
                    })
                    .finally(() => setLessonBusy(false));
                }}
              >
                <BookMarked size={12} /> {t("提炼教训")}
              </button>
            </div>
            {lessonMsg ? <div className="result-saved">{lessonMsg}</div> : null}
          </section>

          <section className="result-sec">
            <div className="result-sec-title">{t("总结为 Skill")}</div>
            <label className="result-field">
              <span className="result-field-k">{t("Skill 名称")}</span>
              <input
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="my-skill"
                spellCheck={false}
              />
            </label>
            <div className="result-scope" role="radiogroup" aria-label={t("保存位置")}>
              <label>
                <input
                  type="radio"
                  name="skill-scope"
                  checked={scope === "project"}
                  onChange={() => setScope("project")}
                />
                {t("项目级（.agents/skills）")}
              </label>
              <label>
                <input
                  type="radio"
                  name="skill-scope"
                  checked={scope === "global"}
                  onChange={() => setScope("global")}
                />
                {t("全局级（~/.agents/skills）")}
              </label>
            </div>
            <div className="result-actions">
              <button
                className="btn btn-ghost"
                disabled={!nameValid || generating || !!session.busy}
                onClick={() => void onGenerate()}
              >
                <Sparkles size={12} /> {aiAvailable ? t("AI 生成草稿") : t("生成本地草稿")}
              </button>
              <button
                className="btn btn-primary"
                disabled={!skillDraft || !nameValid}
                onClick={() => void onSave()}
              >
                {t("保存 Skill")}
              </button>
            </div>
            {skillDraft && (
              <textarea
                className="input skill-draft-textarea"
                aria-label={t("草稿内容（可编辑）")}
                value={skillDraft.content}
                onChange={(e) => setSkillDraft({ ...skillDraft, content: e.target.value })}
                spellCheck={false}
              />
            )}
            {savedPath && (
              <div className="result-saved">
                <span className="result-saved-path" title={savedPath}>
                  {t("已保存到：")}{savedPath}
                </span>
                <button
                  className="btn btn-ghost btn-icon"
                  title={t("打开所在目录")}
                  onClick={() => openInFileManager(savedPath.slice(0, savedPath.lastIndexOf("/")))}
                >
                  <FolderOpen size={12} />
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </aside>
  );
}
