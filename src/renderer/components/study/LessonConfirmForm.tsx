import { useEffect, useState } from "react";
import { Check, Clock, Save } from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import { learningConfirmDialogTitle } from "../../../shared/learning";

type Props = {
  /** compact：嵌入右栏；modal：保持原顶栏弹窗卡片内样式由外层包 */
  variant?: "compact" | "modal";
  onDismiss?: () => void;
};

/**
 * 读后卡 / 教训等 awaiting_confirm 共用表单（顶栏弹窗与研读右栏）。
 */
export function LessonConfirmForm({ variant = "compact", onDismiss }: Props) {
  const t = useTranslation();
  const lessonConfirm = useStore((s) => s.lessonConfirm);
  const setLessonConfirm = useStore((s) => s.setLessonConfirm);
  const confirmLesson = useStore((s) => s.confirmLessonDraft);
  const [draft, setDraft] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [beadsHint, setBeadsHint] = useState<string | null>(null);

  useEffect(() => {
    if (lessonConfirm) {
      setDraft(lessonConfirm.draft);
      setTitle(lessonConfirm.title);
      setBeadsHint(null);
    }
  }, [lessonConfirm]);

  if (!lessonConfirm && !beadsHint) return null;

  const dialogTitle = learningConfirmDialogTitle(lessonConfirm?.kind ?? "distill-lesson");
  const showBeadsToggle =
    lessonConfirm?.kind === "distill-hypothesis" || lessonConfirm?.kind === "distill-experiment";

  const dismiss = (): void => {
    setLessonConfirm(null);
    setBeadsHint(null);
    onDismiss?.();
  };

  if (beadsHint && !lessonConfirm) {
    return (
      <div className={variant === "compact" ? "study-rail-confirm" : undefined} data-testid="learning-beads-hint-wrap">
        <p className="result-empty">
          {t("已写入知识库。可在项目目录手动执行以下命令创建 beads 任务（主进程不代为 spawn bd create）：")}
        </p>
        <pre className="learning-beads-hint" data-testid="learning-beads-hint">
          {beadsHint}
        </pre>
        <div className="learning-lesson-actions">
          <button type="button" className="btn btn-primary" onClick={dismiss}>
            <Check size={13} aria-hidden />
            {t("知道了")}
          </button>
        </div>
      </div>
    );
  }

  if (!lessonConfirm) return null;

  return (
    <div
      className={variant === "compact" ? "study-rail-confirm" : undefined}
      data-testid="learning-lesson-confirm-form"
    >
      {variant === "compact" ? (
        <div className="study-rail-section-title">{t(dialogTitle)}</div>
      ) : null}
      <label className="wf-inspector-row">
        <span>{t("标题")}</span>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          data-testid="learning-lesson-title"
        />
      </label>
      <textarea
        className="input"
        rows={variant === "compact" ? 10 : 12}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        data-testid="learning-lesson-draft"
      />
      <div className="learning-lesson-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={dismiss}>
          <Clock size={13} aria-hidden />
          {t("稍后")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !draft.trim()}
          data-testid="learning-lesson-save"
          onClick={() => {
            setBusy(true);
            void confirmLesson({
              jobId: lessonConfirm.jobId,
              draft,
              title: title.trim() || lessonConfirm.title,
              createBeadsIssue: showBeadsToggle,
            })
              .then((r) => {
                if (r.beadsCreateHint) setBeadsHint(r.beadsCreateHint);
              })
              .finally(() => setBusy(false));
          }}
        >
          <Save size={13} aria-hidden />
          {t("写入知识库")}
        </button>
      </div>
    </div>
  );
}
