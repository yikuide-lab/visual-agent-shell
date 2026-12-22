import { useMemo, useState, memo } from "react";
import { useStore } from "../store";
import type { ToolCallState } from "../../shared/protocol";
import { diffLines, type DiffRow } from "../diff";
import {
  Brain,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderInput,
  Globe,
  Pencil,
  Search,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "../i18n";
import { extractFileRefs, isBinaryPath, type FileRef } from "../file-refs";

const KIND_ICON: Record<ToolCallState["kind"], LucideIcon> = {
  read: FileText,
  edit: Pencil,
  delete: Trash2,
  move: FolderInput,
  search: Search,
  execute: Terminal,
  think: Brain,
  fetch: Globe,
  other: Wrench,
};

export const ToolCard = memo(function ToolCard({
  tool,
  railSec,
  railTurn,
  flash,
  pinned,
}: {
  tool: ToolCallState;
  /** 钢琴轨跳转锚点 */
  railSec?: string;
  railTurn?: number;
  flash?: boolean;
  pinned?: boolean;
}) {
  const t = useTranslation();
  const autoExpand = useStore((s) => s.settings?.ui.autoExpandTools ?? false);
  const openFileAt = useStore((s) => s.openFileAt);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const bridge = useStore((s) => s.bridge);
  const cwd = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.meta.cwd : undefined));
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? (autoExpand || tool.status === "failed");
  const Icon = KIND_ICON[tool.kind];
  const diffs = useMemo(
    () => (tool.content ?? []).filter((c) => c.type === "diff") as { type: "diff"; path: string; oldText?: string; newText?: string }[],
    [tool.content],
  );
  const diffRowsByIdx = useMemo(
    () => diffs.map((d) => diffLines(d.oldText ?? "", d.newText ?? "")),
    [diffs],
  );
  const diffStats = useMemo(() => {
    if (diffRowsByIdx.length === 0) return null;
    let added = 0;
    let deleted = 0;
    for (const rows of diffRowsByIdx) {
      for (const r of rows) {
        if (r.type === "add") added += 1;
        else if (r.type === "del") deleted += 1;
      }
    }
    return added > 0 || deleted > 0 ? { added, deleted } : null;
  }, [diffRowsByIdx]);
  const texts = useMemo(
    () => (tool.content ?? []).filter((c) => c.type === "text") as { type: "text"; text: string }[],
    [tool.content],
  );
  // 输出文本中的文件引用（shell 产物等）；已在 locations 中的不重复
  const fileRefs = useMemo(() => {
    if (!cwd) return [];
    const text = texts.map((c) => c.text).join("\n") || tool.rawOutput || "";
    if (!text) return [];
    const located = new Set((tool.locations ?? []).map((l) => l.path));
    return extractFileRefs(text, cwd).filter((f) => !located.has(f.rel ?? f.abs) && !located.has(f.abs));
  }, [texts, tool.rawOutput, tool.locations, cwd]);

  // 双击打开：cwd 内文本文件 → 内部文件面板；二进制 / cwd 外 → 系统默认应用
  const openFileRef = (f: FileRef): void => {
    if (f.rel && !isBinaryPath(f.abs) && activeSessionId) {
      openFileAt(activeSessionId, f.rel);
      return;
    }
    void bridge?.shellOpenFile({ path: f.abs });
  };

  // diff 块标题路径（多为 cwd 相对路径）：与文件引用同样的打开规则
  const openDiffPath = (p: string): void => {
    const base = cwd?.replace(/\/$/, "");
    const abs = p.startsWith("/") ? p : base ? `${base}/${p}` : p;
    const rel = p.startsWith("/") ? (base && abs.startsWith(`${base}/`) ? abs.slice(base.length + 1) : null) : p;
    openFileRef({ abs, rel });
  };

  return (
    <div
      className={`tool-card status-${tool.status}`}
      id={`tool-${tool.id}`}
      data-rail-sec={railSec}
      data-rail-turn={railTurn}
      data-rail-flash={flash ? "1" : undefined}
      data-rail-pin={pinned ? "1" : undefined}
    >
      <button className="tool-head" onClick={() => setUserOpen(!open)}>
        <span className="tool-icon">
          <Icon size={14} />
        </span>
        <span className="tool-title">{tool.title}</span>
        {diffStats && (
          <span className="tool-diff-stat" data-testid="tool-diff-stat">
            {diffStats.added > 0 && <span className="tool-diff-add">+{diffStats.added}</span>}
            {diffStats.deleted > 0 && <span className="tool-diff-del">−{diffStats.deleted}</span>}
          </span>
        )}
        <span className={`tool-status s-${tool.status}`}>
          {tool.status === "completed"
            ? `✓ ${t("完成")}`
            : tool.status === "in_progress"
              ? `◌ ${t("执行中")}`
              : tool.status === "failed"
                ? `✕ ${t("失败")}`
                : `⋯ ${t("等待")}`}
        </span>
        <span className="chev">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
      </button>
      {open && (
        <div className="tool-body">
          {tool.locations && tool.locations.length > 0 && (
            <div className="tool-locations">
              {tool.locations.map((l, i) => (
                <code
                  key={i}
                  className="location-chip"
                  title={t("在文件面板中打开")}
                  onClick={() => {
                    if (activeSessionId) openFileAt(activeSessionId, l.path);
                  }}
                >
                  {l.path}
                  {l.line !== undefined ? `:${l.line}` : ""}
                </code>
              ))}
            </div>
          )}
          {diffs.map((d, i) =>
            d.type === "diff" ? (
              <DiffBlock key={i} path={d.path} rows={diffRowsByIdx[i] ?? []} onOpenPath={openDiffPath} />
            ) : null,
          )}
          {(texts.length > 0 || tool.rawOutput) && (
            <pre className="tool-output">
              {texts.map((t) => (t.type === "text" ? t.text : "")).join("\n") ||
                tool.rawOutput ||
                ""}
            </pre>
          )}
          {fileRefs.length > 0 && (
            <div className="tool-file-refs">
              {fileRefs.map((f) => (
                <code
                  key={f.abs}
                  className="location-chip"
                  title={t("双击打开文件")}
                  onDoubleClick={() => openFileRef(f)}
                >
                  {f.rel ?? f.abs}
                </code>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const DiffBlock = memo(function DiffBlock({
  path,
  rows,
  onOpenPath,
}: {
  path: string;
  rows: DiffRow[];
  onOpenPath?: (path: string) => void;
}) {
  const t = useTranslation();
  return (
    <div className="diff-block">
      <div
        className="diff-path"
        title={onOpenPath ? t("双击打开文件") : undefined}
        onDoubleClick={onOpenPath ? () => onOpenPath(path) : undefined}
      >
        {path}
      </div>
      <div className="diff-body">
        {rows.map((row, i) => (
          <DiffRowView key={i} row={row} />
        ))}
      </div>
    </div>
  );
});

function DiffRowView({ row }: { row: DiffRow }) {
  if (row.type === "gap") {
    return <div className="diff-row diff-gap">⋯</div>;
  }
  const mark = row.type === "add" ? "+" : row.type === "del" ? "−" : " ";
  return (
    <div className={`diff-row diff-${row.type}`}>
      <span className="diff-no">{row.oldNo ?? ""}</span>
      <span className="diff-no">{row.newNo ?? ""}</span>
      <span className="diff-mark">{mark}</span>
      <span className="diff-text">{row.text === "" ? " " : row.text}</span>
    </div>
  );
}
