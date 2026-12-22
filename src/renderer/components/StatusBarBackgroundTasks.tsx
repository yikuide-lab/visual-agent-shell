import { useEffect, useMemo, useRef, useState } from "react";
import { ListTodo } from "lucide-react";
import { useStore, collectBackgroundTasks, type BackgroundTaskItem } from "../store";
import { useTranslation } from "../i18n";

const STATUS_LABEL: Record<string, string> = {
  running: "运行中",
  pending: "待运行",
  awaiting_gate: "等待审批",
  awaiting_input: "等待输入",
};

/**
 * 状态栏后台任务提示：有进行中任务时显示计数；点击弹出列表，选中后 reveal 详情。
 */
export function StatusBarBackgroundTasks() {
  const t = useTranslation();
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const revealBackgroundTask = useStore((s) => s.revealBackgroundTask);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const tasks = useMemo(
    () => collectBackgroundTasks(sessions, activeSessionId),
    [sessions, activeSessionId],
  );
  const count = tasks.length;

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (count === 0 && open) setOpen(false);
  }, [count, open]);

  if (count === 0) return null;

  const pick = (task: BackgroundTaskItem) => {
    setOpen(false);
    revealBackgroundTask(task);
  };

  return (
    <div className="statusbar-bg-tasks" ref={rootRef} data-testid="statusbar-bg-tasks">
      <button
        type="button"
        className={`status-item status-bg-tasks${open ? " is-on" : ""}`}
        data-testid="statusbar-bg-tasks-btn"
        title={t("正在执行的后台任务")}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((v) => !v)}
      >
        <ListTodo size={12} aria-hidden />
        <span>{t("后台任务 ×{0}").replace("{0}", String(count))}</span>
        <span className="dot busy" aria-hidden />
      </button>
      {open ? (
        <div
          className="statusbar-bg-tasks-pop"
          role="listbox"
          aria-label={t("正在执行的后台任务")}
          data-testid="statusbar-bg-tasks-list"
        >
          <div className="statusbar-bg-tasks-head">{t("正在执行的后台任务")}</div>
          <ul className="statusbar-bg-tasks-ul">
            {tasks.map((task) => (
              <li key={task.id}>
                <button
                  type="button"
                  role="option"
                  className={`statusbar-bg-tasks-item${task.isActiveSession ? " is-active-session" : ""}`}
                  data-testid={`statusbar-bg-task-${task.id}`}
                  title={t("查看任务详情")}
                  onClick={() => pick(task)}
                >
                  <span className="statusbar-bg-tasks-label">{task.label}</span>
                  <span className="statusbar-bg-tasks-meta">
                    {task.status
                      ? t(STATUS_LABEL[task.status] ?? task.status)
                      : task.kind === "permission"
                        ? t("待授权")
                        : task.kind === "gate"
                          ? t("待审批")
                          : t("运行中")}
                    {task.isActiveSession ? ` · ${t("当前会话")}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
