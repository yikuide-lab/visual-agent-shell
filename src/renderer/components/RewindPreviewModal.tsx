import { useEffect, useRef, useState } from "react";
import { useStore, type SessionState } from "../store";
import type { CheckpointTurnInfo } from "../../shared/ipc";
import { diffLines, type DiffRow } from "../diff";
import { Undo2 } from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../i18n";

/**
 * 回滚 diff 预览模态框：回滚前展示每个受影响文件的
 * 当前内容 vs 快照恢复后内容的行级 diff，确认后才执行回滚。
 */

interface RewindPreviewProps {
  session: SessionState;
  checkpoint: CheckpointTurnInfo;
  onConfirm: (turnNo: number) => Promise<void>;
  onClose: () => void;
}

interface FileDiff {
  path: string;
  kind: string;
  current: string;
  snapshot: string | null;
  rows: DiffRow[];
}

export function RewindPreviewModal({ session, checkpoint, onConfirm, onClose }: RewindPreviewProps) {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const [diffs, setDiffs] = useState<FileDiff[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  // 加载各文件当前内容 + 快照内容 → 计算 diff
  useEffect(() => {
    if (!bridge || !session.meta.sessionId) return;
    const sid = session.meta.sessionId;
    void (async () => {
      try {
        const results: FileDiff[] = [];
        for (const f of checkpoint.files) {
          if (f.kind === "touched") continue;
          let current = "";
          try {
            const res = await bridge.fsReadFile({ sessionId: sid, path: f.path });
            current = res.content;
          } catch {
            current = ""; // 文件不存在（可能已删）
          }
          let snapshot: string | null = null;
          if (f.kind === "snapshot") {
            // 快照内容 = 回滚后将恢复为的内容（读 checkpoint 目录）
            try {
              // 主进程 IPC 读 checkpoint 目录下的文件
              const res = await bridge.fsReadFile({
                sessionId: sid,
                path: `.vca/checkpoints/${sid}/${checkpoint.turnNo}/${f.path}`,
              });
              snapshot = res.content;
            } catch {
              snapshot = null;
            }
          }
          // diff：当前 → 恢复后
          const target = f.kind === "created" ? "" : snapshot ?? "";
          const rows = diffLines(current, target);
          if (rows.some((r) => r.type !== "same")) {
            results.push({ path: f.path, kind: f.kind, current, snapshot, rows });
          }
        }
        setDiffs(results);
      } catch (err) {
        setError(String(err));
      }
    })();
  }, [bridge, session.meta.sessionId, checkpoint]);

  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && !executing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, executing]);

  const restorableCount = checkpoint.files.filter((f) => f.kind !== "touched").length;
  const touchedCount = checkpoint.files.filter((f) => f.kind === "touched").length;

  const handleConfirm = async (): Promise<void> => {
    setExecuting(true);
    await onConfirm(checkpoint.turnNo);
    onClose();
  };

  return (
    <div className="modal-mask">
      <div className="modal rewind-preview-modal" ref={modalRef}>
        <h2>
          <Undo2 size={15} /> {t("回滚预览 · 第 {turn} 回合").replace("{turn}", String(checkpoint.turnNo))}
        </h2>
        <p className="rewind-preview-summary">
          {t("将恢复 {count} 个文件").replace("{count}", String(restorableCount))}
          {touchedCount > 0 && `（${t("另有 {count} 个不经壳写入、无法恢复").replace("{count}", String(touchedCount))}）`}
          {t("。确认后执行回滚并重启会话。")}
        </p>
        {checkpoint.plan && (
          // 计划一并退回——只还原文件等于把用户的决策依据丢掉
          <details className="rewind-preview-plan" open={restorableCount === 0}>
            <summary>
              {t("本回合计划（将一并退回）")}
              {checkpoint.plan.chars > checkpoint.plan.excerpt.length &&
                ` · ${t("已截断至 {n} 字").replace("{n}", String(checkpoint.plan.excerpt.length))}`}
            </summary>
            <pre>{checkpoint.plan.excerpt}</pre>
          </details>
        )}
        {error && <div className="rewind-preview-error">{translateNotice(locale, error)}</div>}
        {diffs === null && <div className="rewind-preview-loading">{t("加载差异中…")}</div>}
        {diffs !== null && diffs.length === 0 && (
          <div className="rewind-preview-empty">{t("当前文件与快照一致（无可视差异）")}</div>
        )}
        {diffs !== null && diffs.length > 0 && (
          <div className="rewind-preview-list">
            {diffs.map((d) => (
              <div key={d.path} className="rewind-preview-file">
                <div className="rewind-preview-file-head">
                  <span className="rewind-preview-path" title={d.path}>{d.path}</span>
                  <span className={`rewind-preview-kind k-${d.kind}`}>
                    {d.kind === "snapshot" ? t("恢复快照") : d.kind === "created" ? t("删除新建") : d.kind}
                  </span>
                </div>
                <div className="diff-body rewind-preview-diff">
                  {d.rows.slice(0, 50).map((row, i) => (
                    <div key={i} className={`diff-row diff-${row.type}`}>
                      <span className="diff-no">{"oldNo" in row ? row.oldNo ?? "" : ""}</span>
                      <span className="diff-no">{"newNo" in row ? row.newNo ?? "" : ""}</span>
                      <span className="diff-mark">
                        {row.type === "add" ? "+" : row.type === "del" ? "−" : " "}
                      </span>
                      <span className="diff-text">{row.text === "" ? " " : row.text}</span>
                    </div>
                  ))}
                  {d.rows.length > 50 && (
                    <div className="diff-row diff-gap">⋯ {t("省略 {count} 行").replace("{count}", String(d.rows.length - 50))}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="permission-actions">
          <button className="btn btn-primary" disabled={executing} onClick={() => void handleConfirm()}>
            <Undo2 size={12} /> {executing ? t("回滚中…") : t("确认回滚")}
          </button>
          <button className="btn btn-ghost" disabled={executing} onClick={onClose}>
            {t("取消")} (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
