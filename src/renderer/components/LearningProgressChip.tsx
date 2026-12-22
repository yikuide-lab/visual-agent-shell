import { useEffect, useMemo, useState } from "react";
import { AlertCircle, BookOpen, Check, Loader2, RotateCcw, X } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import {
  learningConfirmDialogTitle,
  learningPhaseLabel,
  pickPrimaryLearningJob,
} from "../../shared/learning";
import { LessonConfirmForm } from "./study/LessonConfirmForm";

/**
 * 渐进披露：一次只显示当前主学习 Job；完成后短暂显示再淡出。
 * 待确认草稿弹出对话框（表单与研读右栏共用 LessonConfirmForm）。
 * 研读阅读器已打开时，study-paper 确认改由右栏承载，避免双弹层。
 */
export function LearningProgressChip() {
  const t = useTranslation();
  const jobs = useStore((s) => s.learningJobs);
  const subscribe = useStore((s) => s.subscribeLearningJobs);
  const retry = useStore((s) => s.retryLearningJob);
  const cancel = useStore((s) => s.cancelLearningJob);
  const lessonConfirm = useStore((s) => s.lessonConfirm);
  const setLessonConfirm = useStore((s) => s.setLessonConfirm);
  const studyHomeOpen = useStore((s) => s.studyHomeOpen);
  const [fadeComplete, setFadeComplete] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => subscribe(), [subscribe]);

  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [jobs]);

  const primary = useMemo(() => pickPrimaryLearningJob(jobs), [jobs]);
  const justDone = useMemo(
    () =>
      nowMs === 0
        ? null
        : (jobs.find(
            (j) =>
              j.status === "complete" &&
              nowMs - Date.parse(j.updatedAt) < 4000 &&
              j.id !== fadeComplete,
          ) ?? null),
    [jobs, fadeComplete, nowMs],
  );

  useEffect(() => {
    if (!justDone) return;
    const timer = setTimeout(() => setFadeComplete(justDone.id), 3200);
    return () => clearTimeout(timer);
  }, [justDone]);

  const shown = primary ?? (justDone && justDone.id !== fadeComplete ? justDone : null);
  const hideStudyConfirmModal =
    studyHomeOpen && lessonConfirm?.kind === "study-paper";
  const showModal = Boolean(lessonConfirm) && !hideStudyConfirmModal;

  if (!shown && !showModal) return null;

  const pct =
    shown && shown.unitsTotal > 0
      ? Math.min(100, Math.round((shown.unitsDone / shown.unitsTotal) * 100))
      : shown?.status === "complete"
        ? 100
        : 0;

  const dialogTitle = learningConfirmDialogTitle(lessonConfirm?.kind ?? "distill-lesson");

  return (
    <>
      {shown ? (
        <div
          className={`learning-progress-chip status-${shown.status}`}
          data-testid="learning-progress-chip"
          title={shown.error ?? shown.message ?? learningPhaseLabel(shown.phase)}
        >
          <span className="learning-progress-chip-icon" aria-hidden>
            {shown.status === "failed" ? (
              <AlertCircle size={12} />
            ) : shown.status === "complete" ? (
              <Check size={12} />
            ) : shown.status === "running" || shown.status === "queued" ? (
              <Loader2 size={12} className="spin" />
            ) : (
              <BookOpen size={12} />
            )}
          </span>
          <span className="learning-progress-chip-label">
            {t(learningPhaseLabel(shown.phase))}
            {shown.unitsTotal > 0 ? ` ${shown.unitsDone}/${shown.unitsTotal}` : ""}
            {pct > 0 && shown.status !== "failed" ? ` · ${pct}%` : ""}
          </span>
          {shown.status === "failed" ? (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("重试")}
              data-testid="learning-retry"
              onClick={() => void retry(shown.id)}
            >
              <RotateCcw size={12} />
            </button>
          ) : null}
          {shown.status !== "complete" ? (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("取消")}
              data-testid="learning-cancel"
              onClick={() => void cancel(shown.id)}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
      ) : null}

      {showModal ? (
        <div
          className="learning-lesson-modal"
          role="dialog"
          aria-label={t(dialogTitle)}
          data-testid="learning-lesson-confirm"
        >
          <div className="learning-lesson-modal-card">
            <div className="drawer-head">
              <span className="file-panel-title">{t(dialogTitle)}</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setLessonConfirm(null)}
                title={t("关闭")}
              >
                <X size={14} />
              </button>
            </div>
            <LessonConfirmForm variant="modal" />
          </div>
        </div>
      ) : null}
    </>
  );
}
