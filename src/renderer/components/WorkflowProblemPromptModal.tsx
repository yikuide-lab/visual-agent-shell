import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n";
import { useStore } from "../store";
import {
  attachmentParamsFromSlots,
  type WorkflowAttachmentFile,
  type WorkflowDocSlot,
} from "../../shared/workflow-attachments";

/**
 * 工作流含 $PROBLEM / $PROMPT / $QUESTION，或 llm/task/script 引用文档参数时，运行前收集输入。
 * 不用 window.prompt（Electron 渲染进程不可用）。
 */
export function WorkflowProblemPromptModal({
  workflowName,
  needsProblem = true,
  slots = [],
  onConfirm,
  onCancel,
}: {
  workflowName: string;
  needsProblem?: boolean;
  slots?: WorkflowDocSlot[];
  onConfirm: (problem: string, params?: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const sessionId = useStore((s) => s.activeSessionId);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<WorkflowAttachmentFile[]>([]);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseDir, setBrowseDir] = useState("");
  const [browseEntries, setBrowseEntries] = useState<{ name: string; type: "file" | "dir" }[] | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const id = window.setTimeout(() => ref.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [needsProblem]);

  const loadBrowse = async (dir: string): Promise<void> => {
    if (!bridge || !sessionId) return;
    try {
      const { entries } = await bridge.fsList({ sessionId, path: dir });
      setBrowseDir(dir);
      setBrowseEntries(entries);
    } catch (err) {
      setError(String(err));
    }
  };

  const addFile = async (path: string): Promise<void> => {
    if (!bridge || !sessionId) return;
    if (files.length >= 5) {
      setError(t("附件上限 {0} 个").replace("{0}", "5"));
      return;
    }
    try {
      const { content } = await bridge.fsReadFile({ sessionId, path });
      if (content.length > 64 * 1024) {
        setError(t("文件超过 64KB，未附加：{0}").replace("{0}", path));
        return;
      }
      setFiles((prev) => (prev.some((file) => file.path === path) ? prev : [...prev, { path, content }]));
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };

  const submit = (): void => {
    const problem = draft.trim();
    if (needsProblem && !problem) {
      setError(t("请先输入要解决的问题，再运行工作流"));
      return;
    }
    const params = attachmentParamsFromSlots(slots, files);
    onConfirm(problem, Object.keys(params).length > 0 ? params : undefined);
  };

  return (
    <div
      className="modal-mask"
      role="presentation"
      data-testid="wf-problem-prompt"
      onClick={onCancel}
    >
      <div
        className="modal wf-bind-modal wf-run-init-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-problem-prompt-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="wf-problem-prompt-title">{t("输入运行问题")}</h3>
        <div className="wf-run-init-body">
        <p className="setting-desc">
          {needsProblem
            ? t("工作流「{0}」使用了 $PROBLEM / $PROMPT 等占位，需先填写问题再启动。").replace(
                "{0}",
                workflowName,
              )
            : workflowName}
        </p>
        {needsProblem && (
          <textarea
            ref={ref}
            className="input input-mono"
            data-testid="wf-problem-prompt-input"
            rows={4}
            placeholder={t("例如：为仓库补齐单元测试并修复失败用例")}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
              }
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
        )}
        {slots.length > 0 && (
          <div data-testid="wf-problem-attachments">
            <p className="setting-desc">
              {t("将随运行传入：{0}").replace(
                "{0}",
                slots.map((slot) => `${slot.stepId} (${slot.params.join(", ")})`).join(" · "),
              )}
            </p>
            {files.map((file) => (
              <div key={file.path} className="wf-attach-chip">
                <span>{file.path.split("/").pop()}</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setFiles((prev) => prev.filter((item) => item.path !== file.path))}
                >
                  {t("移除附件")}
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!sessionId}
              onClick={() => {
                const next = !browseOpen;
                setBrowseOpen(next);
                if (next) void loadBrowse("");
              }}
            >
              {browseOpen ? t("收起文件列表") : t("添加附件文档")}
            </button>
            {browseOpen && (
              <div className="wf-attach-list">
                {browseEntries === null && <div className="composer-empty">{t("加载中…")}</div>}
                {browseEntries?.map((entry) => (
                  <button
                    key={entry.name}
                    type="button"
                    className="composer-file-row"
                    onClick={() => {
                      const rel = browseDir ? `${browseDir}/${entry.name}` : entry.name;
                      if (entry.type === "dir") void loadBrowse(rel);
                      else void addFile(rel);
                    }}
                  >
                    {entry.type === "dir" ? "📁" : "📄"} {entry.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {error && (
          <p className="wf-inspector-error" role="alert" data-testid="wf-problem-prompt-error">
            {error}
          </p>
        )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="wf-problem-prompt-confirm"
            onClick={submit}
          >
            {needsProblem ? t("输入问题并运行") : t("启动工作流")}
          </button>
        </div>
      </div>
    </div>
  );
}
