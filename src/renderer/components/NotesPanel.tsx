import { useEffect, useState } from "react";
import { useStore } from "../store";
import { NotebookPen, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { formatShortcutsInText } from "../shortcuts";
import { PanelResizer, useResizableWidth } from "./Resizable";

/**
 * 项目笔记面板：<cwd>/.vca/notes/*.md，跨会话/跨内核共享。
 * 读写经主进程 notes IPC（文件名校验 + notes 目录 jail，见 src/main/notes.ts）。
 */
export function NotesPanel() {
  const t = useTranslation();
  const locale = useLocale();
  const [panelWidth, setPanelWidth] = useResizableWidth("notesPanel", 320, 240, 760);
  const open = useStore((s) => s.notesOpen);
  const notes = useStore((s) => s.notesItems);
  const toggle = useStore((s) => s.toggleNotes);
  const refresh = useStore((s) => s.refreshNotes);
  const readNote = useStore((s) => s.readNote);
  const saveNote = useStore((s) => s.saveNote);
  const removeNote = useStore((s) => s.removeNote);
  const hasSession = useStore((s) => s.activeSessionId !== null);

  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  // 面板关闭时丢弃未保存草稿
  useEffect(() => {
    if (!open) {
      setName("");
      setText("");
      setDirty(false);
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const openExisting = async (n: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const content = await readNote(n);
      setName(n);
      setText(content);
      setDirty(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const createDraft = (): void => {
    setName("note.md");
    setText("");
    setDirty(true);
    setError(null);
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await saveNote(name, text);
      if (!result.ok) {
        setError(result.error ?? t("保存失败"));
      } else {
        setDirty(false);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    if (!name || dirty) return; // 仅允许删除已保存笔记
    setBusy(true);
    try {
      await removeNote(name);
      setName("");
      setText("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="notes-panel" style={{ width: panelWidth }} aria-label={t("项目笔记面板")}>
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={240}
        max={760}
        defaultWidth={320}
        label={`Resize ${t("项目笔记面板")}`}
      />
      <div className="drawer-head">
        <span className="file-panel-title">
          <NotebookPen size={14} /> {t("笔记")}
        </span>
        <span className="file-panel-actions">
          <button className="btn btn-ghost btn-icon" title={t("新建笔记")} aria-label={t("新建笔记")} disabled={!hasSession} onClick={createDraft}>
            <Plus size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("刷新")} disabled={!hasSession} onClick={() => void refresh()}>
            <RefreshCw size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("关闭面板")} onClick={toggle}>
            <X size={14} />
          </button>
        </span>
      </div>
      {!hasSession ? (
        <div className="file-panel-empty">{t("无活动会话")}</div>
      ) : (
        <div className="notes-body">
          <div className="notes-list">
            {notes.length === 0 && <div className="notes-empty">{t("暂无笔记；点 ＋ 新建")}</div>}
            {notes.map((n) => (
              <button
                key={n.name}
                className={`notes-item ${name === n.name && !dirty ? "selected" : ""}`}
                onClick={() => void openExisting(n.name)}
                title={`${n.name} · ${new Date(n.mtime).toLocaleString(locale)}`}
              >
                <span className="notes-item-name">{n.name}</span>
                <span className="notes-item-size">{n.size}B</span>
              </button>
            ))}
          </div>
          <div className="notes-editor">
            <div className="notes-editor-head">
              <input
                className="input input-mono notes-name"
                value={name}
                placeholder="note.md"
                onChange={(e) => {
                  setName(e.target.value);
                  setDirty(true);
                }}
              />
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title={formatShortcutsInText(t("保存（⌘S）"))}
                disabled={!name || busy}
                onClick={() => void save()}
              >
                <Save size={13} />
              </button>
              <button
                className="btn btn-ghost btn-icon"
                title={t("删除已保存笔记")}
                disabled={!name || dirty || busy}
                onClick={() => void remove()}
              >
                <Trash2 size={13} />
              </button>
            </div>
            {error && <div className="file-preview-msg error">{translateNotice(locale, error)}</div>}
            <textarea
              className="notes-textarea"
              value={text}
              placeholder={t("Markdown 笔记；同一项目目录下所有会话与内核共享")}
              onChange={(e) => {
                setText(e.target.value);
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                  e.preventDefault();
                  if (name && !busy) void save();
                }
              }}
            />
            <div className="notes-status">{dirty ? formatShortcutsInText(t("未保存（⌘S）")) : busy ? t("处理中…") : t("已同步")}</div>
          </div>
        </div>
      )}
    </aside>
  );
}
