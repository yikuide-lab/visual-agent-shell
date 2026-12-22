import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { workspaceIdFromCwd } from "../../shared/shell";
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  Folder,
  FolderTree,
  GitBranch,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { PanelResizer, useResizableWidth } from "./Resizable";
import { requestConfirm } from "./ui/ConfirmHost";

interface Entry {
  name: string;
  type: "file" | "dir";
}

/**
 * 文件面板：浏览活动会话的项目目录并只读预览文件。
 * 安全边界：root 由主进程按 sessionId 派生，渲染端只发相对路径。
 */
export function FilePanel() {
  const t = useTranslation();
  const locale = useLocale();
  const [panelWidth, setPanelWidth] = useResizableWidth("filePanel", 300, 220, 720);
  const open = useStore((s) => s.filePanelOpen);
  const target = useStore((s) => s.fileTarget);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const toggle = useStore((s) => s.toggleFilePanel);
  const bridge = useStore((s) => s.bridge);

  const session = activeSessionId ? sessions[activeSessionId] : undefined;
  const sessionId = session?.meta.sessionId;
  const workspaceId = session ? (session.meta.workspaceId ?? workspaceIdFromCwd(session.meta.cwd)) : "";
  const fileTab = useStore((s) => (workspaceId ? (s.workspaceUi[workspaceId]?.fileTab ?? "files") : "files"));
  const setWorkspaceFileTab = useStore((s) => s.setWorkspaceFileTab);
  const gitSnap = useStore((s) => (session ? s.gitByCwd[session.meta.cwd] : undefined));
  const refreshGit = useStore((s) => s.refreshGit);
  const [diffText, setDiffText] = useState<string | null>(null);
  const [acceptedPaths, setAcceptedPaths] = useState<Set<string>>(new Set());
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 切换会话/面板开关时重置
  useEffect(() => {
    setExpanded(new Set());
    setChildren({});
    setSelected(null);
    setContent(null);
    setError(null);
    setDiffText(null);
    setAcceptedPaths(new Set());
    setReviewNotice(null);
  }, [sessionId, open, workspaceId]);

  useEffect(() => {
    if (open && sessionId && fileTab === "changes") void refreshGit(sessionId);
  }, [open, sessionId, fileTab, refreshGit]);

  const loadChildren = useMemo(() => {
    return async (path: string): Promise<Entry[]> => {
      if (!bridge || !sessionId) return [];
      const res = await bridge.fsList({ sessionId, path });
      return res.entries;
    };
  }, [bridge, sessionId]);

  const loadFile = useMemo(() => {
    return async (path: string): Promise<string> => {
      if (!bridge || !sessionId) throw new Error(t("无活动会话"));
      const res = await bridge.fsReadFile({ sessionId, path });
      return res.content;
    };
  }, [bridge, sessionId, t]);

  const refreshRoot = async (): Promise<void> => {
    if (!sessionId) return;
    try {
      const entries = await loadChildren("");
      setChildren((c) => ({ ...c, "": entries }));
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };

  // 面板打开且有会话时加载根目录
  useEffect(() => {
    if (open && sessionId && children[""] === undefined) {
      void refreshRoot();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId]);

  // 工具卡路径点击 → 展开并预览
  useEffect(() => {
    if (!open || !target || target.sessionId !== sessionId) return;
    const path = target.path;
    setSelected(path);
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const text = await loadFile(path);
        setContent(text);
      } catch (err) {
        setContent(null);
        setError(String(err));
      } finally {
        setLoading(false);
      }
    })();
    // 展开祖先目录
    const parts = path.split("/");
    setExpanded((prev) => {
      const next = new Set(prev);
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        next.add(acc);
      }
      return next;
    });
    // 逐级加载祖先目录的子项
    void (async () => {
      let acc = "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        if (children[acc] === undefined) {
          try {
            const entries = await loadChildren(acc);
            setChildren((c) => ({ ...c, [acc]: entries }));
          } catch {
            break;
          }
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, open]);

  const toggleDir = async (path: string): Promise<void> => {
    if (expanded.has(path)) {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
      return;
    }
    setExpanded((prev) => new Set(prev).add(path));
    if (children[path] === undefined) {
      try {
        const entries = await loadChildren(path);
        setChildren((c) => ({ ...c, [path]: entries }));
      } catch (err) {
        setError(String(err));
      }
    }
  };

  const openFile = async (path: string): Promise<void> => {
    setSelected(path);
    setLoading(true);
    setError(null);
    try {
      const text = await loadFile(path);
      setContent(text);
    } catch (err) {
      setContent(null);
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  const renderEntries = (path: string, depth: number): JSX.Element | null => {
    const entries = children[path];
    if (!entries) return null;
    return (
      <>
        {entries.map((e) => {
          const childPath = path ? `${path}/${e.name}` : e.name;
          if (e.type === "dir") {
            const isOpen = expanded.has(childPath);
            return (
              <div key={childPath}>
                <button
                  className="tree-row"
                  style={{ paddingLeft: 8 + depth * 14 }}
                  onClick={() => void toggleDir(childPath)}
                >
                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <Folder size={13} className="tree-dir-icon" />
                  <span className="tree-name">{e.name}</span>
                </button>
                {isOpen && renderEntries(childPath, depth + 1)}
              </div>
            );
          }
          return (
            <button
              key={childPath}
              className={`tree-row ${selected === childPath ? "selected" : ""}`}
              style={{ paddingLeft: 8 + depth * 14 + 17 }}
              onClick={() => void openFile(childPath)}
              title={childPath}
            >
              <FileIcon size={13} />
              <span className="tree-name">{e.name}</span>
            </button>
          );
        })}
      </>
    );
  };

  return (
    <aside className="file-panel" style={{ width: panelWidth }} aria-label={t("文件面板")}>
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={220}
        max={720}
        defaultWidth={300}
        label={`Resize ${t("文件面板")}`}
      />
      <div className="drawer-head">
        <span className="file-panel-title">
          <FolderTree size={14} /> {t("文件")}
        </span>
        <span className="file-panel-actions">
          <button
            className={`btn btn-ghost btn-icon${fileTab === "files" ? " on" : ""}`}
            title={t("文件")}
            aria-label={t("文件")}
            aria-pressed={fileTab === "files"}
            onClick={() => workspaceId && setWorkspaceFileTab(workspaceId, "files")}
          >
            <FolderTree size={13} />
          </button>
          <button
            className={`btn btn-ghost btn-icon${fileTab === "changes" ? " on" : ""}`}
            title={t("变更")}
            aria-label={t("变更")}
            aria-pressed={fileTab === "changes"}
            onClick={() => {
              if (workspaceId) setWorkspaceFileTab(workspaceId, "changes");
              if (sessionId) void refreshGit(sessionId);
            }}
          >
            <GitBranch size={13} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            title={t("刷新")}
            disabled={!sessionId}
            onClick={() => {
              setChildren({});
              setSelected(null);
              setContent(null);
              setDiffText(null);
              if (fileTab === "changes" && sessionId) void refreshGit(sessionId);
              else void refreshRoot();
            }}
          >
            <RefreshCw size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("关闭面板")} onClick={toggle}>
            <X size={14} />
          </button>
        </span>
      </div>
      {!sessionId ? (
        <div className="file-panel-empty">{t("无活动会话")}</div>
      ) : (
        <div className="file-panel-body">
          {fileTab === "changes" ? (
            <div className="file-tree git-changes" data-testid="file-changes-review">
              {!gitSnap || gitSnap.error ? (
                <div className="file-panel-empty">{gitSnap?.error ?? t("加载中…")}</div>
              ) : gitSnap.files.length === 0 ? (
                <div className="file-panel-empty">{t("工作区干净")}</div>
              ) : (
                <>
                  <div className="git-review-summary" data-testid="git-review-summary">
                    <span className="git-review-counts">
                      {t("{n} 个变更文件").replace("{n}", String(gitSnap.files.length))}
                      {" · "}
                      <span className="git-ins">+{gitSnap.insertions}</span>
                      {" / "}
                      <span className="git-del">−{gitSnap.deletions}</span>
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid="git-accept-all"
                      title={t("将当前列表中的变更全部标记为已接受")}
                      onClick={() => {
                        setAcceptedPaths(new Set(gitSnap.files.map((f) => f.path)));
                        setReviewNotice(null);
                      }}
                    >
                      <CheckCheck size={12} aria-hidden /> {t("全部接受")}
                    </button>
                  </div>
                  {reviewNotice && (
                    <div className="file-preview-msg error" role="status">
                      {reviewNotice}
                    </div>
                  )}
                  <div className="git-changes-list">
                    {gitSnap.files.map((f) => {
                      const isAccepted = acceptedPaths.has(f.path);
                      const isReverting = revertingPath === f.path;
                      return (
                        <div
                          key={f.path}
                          className={`git-change-row${selected === f.path ? " selected" : ""}${isAccepted ? " accepted" : ""}`}
                          data-testid="git-change-row"
                        >
                          <button
                            type="button"
                            className="tree-row git-change-main"
                            title={f.path}
                            onClick={() => {
                              setSelected(f.path);
                              setDiffText(null);
                              setReviewNotice(null);
                              void (async () => {
                                try {
                                  const r = await bridge?.gitDiff({ sessionId: sessionId!, path: f.path });
                                  setDiffText(r?.diff || r?.error || "");
                                } catch (err) {
                                  setDiffText(String(err));
                                }
                              })();
                            }}
                          >
                            <span className="git-xy">{f.status}</span>
                            <span className="tree-name">{f.path}</span>
                            {(f.insertions || f.deletions) ? (
                              <span className="git-stat">+{f.insertions ?? 0}/−{f.deletions ?? 0}</span>
                            ) : null}
                          </button>
                          <span className="git-change-actions">
                            <button
                              type="button"
                              className={`btn btn-ghost btn-icon${isAccepted ? " on" : ""}`}
                              title={isAccepted ? t("已接受（点击取消标记）") : t("接受此文件变更")}
                              aria-label={isAccepted ? t("已接受（点击取消标记）") : t("接受此文件变更")}
                              aria-pressed={isAccepted}
                              data-testid={`git-accept-${f.path}`}
                              onClick={() => {
                                setAcceptedPaths((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(f.path)) next.delete(f.path);
                                  else next.add(f.path);
                                  return next;
                                });
                              }}
                            >
                              <Check size={12} aria-hidden />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              title={t("拒绝并恢复此文件")}
                              aria-label={t("拒绝并恢复此文件")}
                              disabled={isReverting || !bridge?.gitRevertFile}
                              data-testid={`git-reject-${f.path}`}
                              onClick={() => {
                                void (async () => {
                                  if (!bridge?.gitRevertFile || !sessionId) return;
                                  const ok = await requestConfirm({
                                    message: t("确定拒绝并恢复「{0}」？工作区中该文件的未提交改动将被还原（新建未跟踪文件将被删除）。").replace(
                                      "{0}",
                                      f.path,
                                    ),
                                    danger: true,
                                  });
                                  if (!ok) return;
                                  setRevertingPath(f.path);
                                  setReviewNotice(null);
                                  try {
                                    const r = await bridge.gitRevertFile({ sessionId, path: f.path });
                                    if (!r.ok) {
                                      setReviewNotice(r.error ?? t("恢复文件失败"));
                                      return;
                                    }
                                    setAcceptedPaths((prev) => {
                                      const next = new Set(prev);
                                      next.delete(f.path);
                                      return next;
                                    });
                                    if (selected === f.path) {
                                      setSelected(null);
                                      setDiffText(null);
                                    }
                                    await refreshGit(sessionId);
                                  } catch (err) {
                                    setReviewNotice(String(err));
                                  } finally {
                                    setRevertingPath(null);
                                  }
                                })();
                              }}
                            >
                              <Undo2 size={12} aria-hidden />
                            </button>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
              {selected && diffText !== null && (
                <div className="git-diff-box" data-testid="git-diff-preview">
                  <div className="file-preview-head">
                    <code title={selected}>{selected}</code>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      title={t("关闭预览")}
                      aria-label={t("关闭预览")}
                      onClick={() => {
                        setSelected(null);
                        setDiffText(null);
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="file-preview-body git-diff">
                    {diffText ? (
                      diffText.split("\n").map((line, i) => {
                        const cls =
                          line.startsWith("+") && !line.startsWith("+++")
                            ? "git-diff-line add"
                            : line.startsWith("-") && !line.startsWith("---")
                              ? "git-diff-line del"
                              : line.startsWith("@@")
                                ? "git-diff-line hunk"
                                : "git-diff-line";
                        return (
                          <div key={i} className={cls}>
                            {line || " "}
                          </div>
                        );
                      })
                    ) : (
                      <div className="file-panel-empty">{t("无 diff")}</div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
          <div className="file-tree">{renderEntries("", 0)}</div>
          {selected && (
            <div className="file-preview">
              <div className="file-preview-head">
                <code title={selected}>{selected}</code>
                <button
                  className="btn btn-ghost btn-icon"
                  title={t("关闭预览")}
                  onClick={() => {
                    setSelected(null);
                    setContent(null);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
              {loading && <div className="file-preview-msg">{t("加载中…")}</div>}
              {error && (
                <div className="file-preview-msg error">
                  {translateNotice(locale, error)}
                  {session?.meta.cwd && (
                    <button
                      className="btn btn-ghost file-open-system"
                      title={t("内部面板无法预览此文件时，交给系统默认应用")}
                      onClick={() =>
                        void bridge?.shellOpenFile({
                          path: `${session.meta.cwd.replace(/\/$/, "")}/${selected}`,
                        })
                      }
                    >
                      {t("用系统默认应用打开")}
                    </button>
                  )}
                </div>
              )}
              {!loading && !error && content !== null && (
                <pre className="file-preview-body">{content}</pre>
              )}
            </div>
          )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
