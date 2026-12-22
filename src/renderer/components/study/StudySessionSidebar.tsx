import { useState } from "react";
import { ArrowLeft, BookMarked, FileText, LogOut, MessageSquare, Pencil, Plus, RotateCcw } from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import { studySourceBasename } from "../../../shared/study-reader";
import {
  lastUnansweredQuestion,
  nextStudyAssistTitle,
  pickStudyAssistKernel,
} from "../../../shared/study-assist-sessions";

/**
 * 研读会话形态专属左侧栏：
 * 替代常规编码项目侧栏，展示当前研读文献与关联的研读助读会话，
 * 支持一键「返回研读」切回研读主形态，或「退出研读」回到常规工作区。
 */
export function StudySessionSidebar() {
  const t = useTranslation();
  const studyReader = useStore((s) => s.studyReader);
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const returnToStudyReader = useStore((s) => s.returnToStudyReader);
  const leaveStudyToRegular = useStore((s) => s.leaveStudyToRegular);
  const setStudyReader = useStore((s) => s.setStudyReader);
  const setActive = useStore((s) => s.setActive);
  const closeStudyReader = useStore((s) => s.closeStudyReader);
  const createSession = useStore((s) => s.createSession);
  const renameSession = useStore((s) => s.renameSession);
  const sendMessage = useStore((s) => s.sendMessage);
  const settings = useStore((s) => s.settings);
  const kernels = useStore((s) => s.kernels);
  const notify = useStore((s) => s.notify);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");

  const newAssistSession = async (): Promise<void> => {
    const cwd = settings?.activeProjectPath?.trim();
    if (!cwd) {
      notify("warning", t("请先选择项目目录"));
      return;
    }
    const docTitle =
      (studyReader.activePath && studySourceBasename(studyReader.activePath)) ||
      studyReader.identifier ||
      "";
    const existing = (studyReader.assistSessionIds ?? [])
      .map((id) => sessions[id]?.meta.title)
      .filter((x): x is string => Boolean(x));
    try {
      await createSession({
        kernel: pickStudyAssistKernel(settings?.defaultKernel, kernels) as import("../../../shared/protocol").KernelId,
        cwd,
        studyAssist: true,
        title: nextStudyAssistTitle(docTitle, existing),
      });
    } catch (err) {
      notify("warning", String((err as Error)?.message ?? err));
    }
  };

  const commitRename = (): void => {
    if (renamingId && renameText.trim()) renameSession(renamingId, renameText);
    setRenamingId(null);
  };

  /** 重启后在途请求不会自动重发：用户点「重试」才切到该会话并重新发送最后一问 */
  const retryUnanswered = async (sessionId: string, question: string): Promise<void> => {
    setActive(sessionId);
    await sendMessage(question);
  };

  const assistSessions = (studyReader.assistSessionIds ?? [])
    .map((id) => sessions[id])
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  const docItems =
    studyReader.paths.length > 0
      ? studyReader.paths
      : studyReader.activePath
        ? [studyReader.activePath]
        : [];

  return (
    <aside
      className="sidebar study-session-sidebar"
      data-testid="study-session-sidebar"
      aria-label={t("研读会话")}
    >
      <div className="study-session-sidebar-head">
        <button
          type="button"
          className="btn btn-primary btn-sm study-return-btn"
          data-testid="study-session-return-reader"
          onClick={() => returnToStudyReader()}
        >
          <ArrowLeft size={14} aria-hidden />
          {t("返回研读")}
        </button>
      </div>

      <div className="study-session-sidebar-body">
        <section className="study-session-section">
          <div className="study-rail-section-title">
            <BookMarked size={12} aria-hidden /> {t("研读文献")}
          </div>
          {docItems.length > 0 ? (
            <ul className="study-toc-list">
              {docItems.map((p) => (
                <li key={p}>
                  <button
                    type="button"
                    className={`study-toc-item${p === studyReader.activePath ? " active" : ""}`}
                    onClick={() => {
                      setStudyReader({ activePath: p });
                      returnToStudyReader();
                    }}
                    title={p}
                  >
                    <FileText size={13} aria-hidden />
                    <span className="study-toc-label">{studySourceBasename(p)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : studyReader.identifier ? (
            <button
              type="button"
              className="study-toc-item active"
              onClick={() => returnToStudyReader()}
            >
              <FileText size={13} aria-hidden />
              <span className="study-toc-label">{studyReader.identifier}</span>
            </button>
          ) : null}
        </section>

        <section className="study-session-section">
          <div className="study-rail-section-title">
            <MessageSquare size={12} aria-hidden /> {t("研读会话")} ({assistSessions.length})
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              data-testid="study-assist-new"
              title={t("新建助读会话")}
              aria-label={t("新建助读会话")}
              onClick={() => void newAssistSession()}
            >
              <Plus size={12} aria-hidden />
            </button>
          </div>
          <ul className="study-toc-list" data-testid="study-assist-session-list">
            {assistSessions.map((s) => {
              const id = s.meta.sessionId;
              const unanswered = lastUnansweredQuestion(s);
              return (
                <li key={id} className="study-assist-session-row" data-testid="study-assist-session">
                  {renamingId === id ? (
                    <input
                      className="input study-nav-edit"
                      autoFocus
                      value={renameText}
                      data-testid="study-assist-rename-input"
                      aria-label={t("重命名")}
                      onChange={(e) => setRenameText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.dataset.done = "1";
                          commitRename();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.currentTarget.dataset.done = "1";
                          setRenamingId(null);
                        }
                      }}
                      onBlur={(e) => {
                        if (e.currentTarget.dataset.done === "1") return;
                        commitRename();
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className={`study-toc-item${id === activeSessionId ? " active" : ""}`}
                      onClick={() => setActive(id)}
                    >
                      <span className="study-toc-label">{s.meta.title}</span>
                      {s.busy ? (
                        <span className="muted small" data-testid="study-assist-running">
                          {t("运行中")}
                        </span>
                      ) : unanswered ? (
                        <span className="muted small" data-testid="study-assist-unanswered">
                          {t("未完成")}
                        </span>
                      ) : null}
                    </button>
                  )}
                  {renamingId !== id ? (
                    <>
                      {unanswered ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-sm"
                          data-testid="study-assist-retry"
                          title={t("重试未完成的提问（不会自动重发）")}
                          aria-label={t("重试未完成的提问（不会自动重发）")}
                          onClick={() => void retryUnanswered(id, unanswered)}
                        >
                          <RotateCcw size={11} aria-hidden />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        data-testid="study-assist-rename"
                        title={t("重命名")}
                        aria-label={t("重命名")}
                        onClick={() => {
                          setRenamingId(id);
                          setRenameText(s.meta.title);
                        }}
                      >
                        <Pencil size={11} aria-hidden />
                      </button>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      <div className="study-session-sidebar-foot">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="study-session-to-regular"
          onClick={() => leaveStudyToRegular()}
        >
          <MessageSquare size={13} aria-hidden />
          {t("切到常规会话")}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="study-session-exit"
          onClick={() => closeStudyReader()}
        >
          <LogOut size={13} aria-hidden />
          {t("退出研读")}
        </button>
      </div>
    </aside>
  );
}
