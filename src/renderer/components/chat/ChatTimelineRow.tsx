import { memo } from "react";
import { Brain, Copy, GitBranch, Pencil, RefreshCw, ThumbsDown, ThumbsUp, Undo2 } from "lucide-react";
import type { CheckpointTurnInfo } from "../../../shared/ipc";
import type { buildTimeline } from "../../timeline";
import { useTranslation } from "../../i18n";
import { ToolCard } from "../ToolCard";
import { WorkflowRunCard } from "../WorkflowRunSection";
import { MarkdownBubble } from "./MarkdownBubble";

export type TimelineEntry = ReturnType<typeof buildTimeline>[number];

export interface ChatTimelineRowProps {
  entry: TimelineEntry;
  sessionId: string;
  sessionTitle: string;
  sessionCwd: string;
  busy: boolean;
  archived: boolean;
  closed: boolean;
  isWorkflowSession: boolean;
  isStudyAssist: boolean;
  itemIdx: number;
  turnNo: number;
  checkpoint?: CheckpointTurnInfo;
  feedback?: "up" | "down";
  railSec?: string;
  railTurn?: number;
  railPin?: string;
  railFlash?: string;
  onPreviewRewind: (cp: CheckpointTurnInfo) => void;
  prefillComposer: (text: string) => void;
  prepareWorkflowReask: (args: { sessionId: string; prompt: string }) => Promise<unknown> | void;
  setMessageFeedback: (sessionId: string, idx: number, fb: "up" | "down") => void;
  enqueueLessonDistill: (args: { title: string; excerpt: string }) => Promise<unknown> | void;
  forkFromReply: (sessionId: string, idx: number) => Promise<void> | void;
}

/**
 * 记忆化时间线单行：
 * 流式期间仅最后一条 assistant 消息的 entry.item 变化，历史行全部命中 React.memo 短路跳过。
 */
export const ChatTimelineRow = memo(function ChatTimelineRow({
  entry,
  sessionId,
  sessionTitle,
  sessionCwd,
  busy,
  archived,
  closed,
  isWorkflowSession,
  isStudyAssist,
  itemIdx,
  turnNo,
  checkpoint,
  feedback,
  railSec,
  railTurn,
  railPin,
  railFlash,
  onPreviewRewind,
  prefillComposer,
  prepareWorkflowReask,
  setMessageFeedback,
  enqueueLessonDistill,
  forkFromReply,
}: ChatTimelineRowProps) {
  const t = useTranslation();

  if (entry.type === "item") {
    if (entry.item.kind === "user") {
      return (
        <div
          className="msg-row user"
          data-rail-idx={turnNo}
          data-rail-sec={railSec}
          data-rail-turn={railTurn}
          data-rail-pin={railPin}
          data-rail-flash={railFlash}
        >
          <CheckpointBadge
            busy={busy}
            turnNo={turnNo}
            checkpoint={checkpoint}
            onPreview={onPreviewRewind}
          />
          <div className="msg-main">
            <div className="bubble user-bubble">{entry.item.text}</div>
            <div className="msg-actions" role="toolbar" aria-label={t("消息操作")}>
              <button
                type="button"
                className="msg-action-btn"
                title={t("复制")}
                aria-label={t("复制")}
                onClick={() => void navigator.clipboard?.writeText(entry.item.text)}
              >
                <Copy size={12} />
              </button>
              {isWorkflowSession ? (
                <button
                  type="button"
                  className="msg-action-btn"
                  title={t("再次提问：回填并选用原工作流，提交将产生新运行")}
                  aria-label={t("再次提问")}
                  data-testid="wf-reask-user"
                  onClick={() =>
                    void prepareWorkflowReask({
                      sessionId,
                      prompt: entry.item.text,
                    })
                  }
                >
                  <RefreshCw size={12} />
                </button>
              ) : (
                !archived && (
                  <button
                    type="button"
                    className="msg-action-btn"
                    title={t("编辑重发：回填到输入框")}
                    aria-label={t("编辑重发")}
                    onClick={() => prefillComposer(entry.item.text)}
                  >
                    <Pencil size={12} />
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      );
    }
    if (entry.item.kind === "thought") {
      return (
        <details
          className="thought-block"
          open={entry.item.streaming}
          data-rail-sec={railSec}
          data-rail-turn={railTurn}
          data-rail-pin={railPin}
          data-rail-flash={railFlash}
        >
          <summary>
            <Brain size={12} />  {t("思考过程")}{entry.item.streaming ? t(" (进行中)") : ""}
          </summary>
          <div className="thought-text">{entry.item.text}</div>
        </details>
      );
    }
    if (entry.item.text.trim() === "") {
      return entry.item.streaming ? (
        <div
          className="msg-row assistant"
          data-rail-sec={railSec}
          data-rail-turn={railTurn}
          data-rail-pin={railPin}
          data-rail-flash={railFlash}
        >
          <span className="typing-dots" role="status" aria-label={t("加载中…")}>
            <i />
            <i />
            <i />
          </span>
        </div>
      ) : null;
    }
    return (
      <div
        className="msg-row assistant"
        data-rail-sec={railSec}
        data-rail-turn={railTurn}
        data-rail-pin={railPin}
        data-rail-flash={railFlash}
      >
        <div className="msg-main">
          <div className="msg-body">
            <MarkdownBubble text={entry.item.text} streaming={entry.item.streaming} studyCitations={isStudyAssist} />
            {entry.item.streaming && <span className="cursor">▋</span>}
          </div>
          {!entry.item.streaming && (
            <div className="msg-actions" role="toolbar" aria-label={t("回复操作")}>
              <button
                type="button"
                className={`msg-action-btn${feedback === "up" ? " on" : ""}`}
                title={feedback === "up" ? t("取消有用") : t("有用")}
                aria-label={feedback === "up" ? t("取消有用") : t("有用")}
                aria-pressed={feedback === "up"}
                data-testid={itemIdx >= 0 ? `msg-feedback-up-${itemIdx}` : undefined}
                onClick={() => {
                  if (itemIdx >= 0) setMessageFeedback(sessionId, itemIdx, "up");
                }}
              >
                <ThumbsUp size={12} />
              </button>
              <button
                type="button"
                className={`msg-action-btn${feedback === "down" ? " on bad" : ""}`}
                title={feedback === "down" ? t("取消无用") : t("无用")}
                aria-label={feedback === "down" ? t("取消无用") : t("无用")}
                aria-pressed={feedback === "down"}
                data-testid={itemIdx >= 0 ? `msg-feedback-down-${itemIdx}` : undefined}
                onClick={() => {
                  if (itemIdx < 0) return;
                  setMessageFeedback(sessionId, itemIdx, "down");
                  void enqueueLessonDistill({
                    title: `${sessionTitle || "会话"} · 教训`,
                    excerpt: entry.item.text.slice(0, 4000),
                  });
                }}
              >
                <ThumbsDown size={12} />
              </button>
              <button
                type="button"
                className="msg-action-btn"
                title={t("复制")}
                aria-label={t("复制")}
                onClick={() => void navigator.clipboard?.writeText(entry.item.text)}
              >
                <Copy size={12} />
              </button>
              {!archived && (
                <button
                  type="button"
                  className="msg-action-btn"
                  title={t("从此回复分支：新建会话并携带截至此处的上下文")}
                  aria-label={t("分支")}
                  onClick={() => {
                    if (itemIdx >= 0) void forkFromReply(sessionId, itemIdx);
                  }}
                >
                  <GitBranch size={12} />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (entry.type === "workflow-run") {
    return (
      <div
        className="wf-inline-run"
        data-rail-sec={railSec}
        data-rail-turn={railTurn}
        data-rail-pin={railPin}
        data-rail-flash={railFlash}
        data-testid={`wf-inline-run-${entry.run.runId}`}
      >
        <WorkflowRunCard
          run={entry.run}
          sessionId={sessionId}
          cwd={sessionCwd}
          readonly={Boolean(archived || closed)}
        />
      </div>
    );
  }

  return (
    <ToolCard
      tool={entry.tool}
      railSec={railSec}
      railTurn={railTurn}
      flash={railFlash === "1"}
      pinned={railPin === "1"}
    />
  );
});

/** user 气泡旁的回滚入口：该回合有文件检查点时显示（点击打开 diff 预览）。 */
function CheckpointBadge({
  busy,
  turnNo,
  checkpoint,
  onPreview,
}: {
  busy: boolean;
  turnNo: number;
  checkpoint?: CheckpointTurnInfo;
  onPreview: (cp: CheckpointTurnInfo) => void;
}) {
  const t = useTranslation();
  const cp = checkpoint;
  if (!cp || turnNo < 1) return null;
  const restorable = cp.files.filter((f) => f.kind !== "touched");
  const title =
    t("回滚到第 {0} 回合发送前：恢复/删除 {1} 个文件（点击预览差异）")
      .replace("{0}", String(turnNo))
      .replace("{1}", String(restorable.length)) +
    (cp.files.some((f) => f.kind === "touched") ? t("（部分文件不经壳写入，无法恢复）") : "");
  return (
    <button
      className="rewind-btn"
      title={title}
      disabled={busy}
      aria-label={title}
      onClick={() => onPreview(cp)}
    >
      <Undo2 size={12} />
    </button>
  );
}
