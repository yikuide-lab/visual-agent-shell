import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import {
  Eraser,
  ExternalLink,
  Square,
  SquareTerminal,
  X,
} from "lucide-react";
import type { TerminalLine } from "../store";
import { useTranslation } from "../i18n";
import { formatShortcut } from "../shortcuts";

/**
 * 内置终端面板：会话工作目录的流式命令控制台。
 * 每会话一个控制台（无活动会话时落到最近项目 cwd）；cd/pwd 在主进程本地处理，
 * 其余命令经 execFile + 参数数组执行，输出/退出码流式回显。
 * 外部终端按钮在同目录打开系统终端。
 */
export function TerminalPanel() {
  const t = useTranslation();
  const open = useStore((s) => s.terminalOpen);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const terminals = useStore((s) => s.terminals);
  const settings = useStore((s) => s.settings);
  const termExec = useStore((s) => s.termExec);
  const termKill = useStore((s) => s.termKill);
  const clearTerminal = useStore((s) => s.clearTerminal);
  const openExternal = useStore((s) => s.openExternalTerminal);
  const toggle = useStore((s) => s.toggleTerminal);

  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const consoleId = activeSessionId ?? "default";
  const term = terminals[consoleId];
  const cwd =
    term?.cwd ??
    (activeSessionId ? sessions[activeSessionId]?.meta.cwd : undefined) ??
    settings?.recentProjects[0]?.path ??
    "";
  const cwdName = cwd.split("/").pop() || cwd;

  // 打开终端时把焦点放到命令输入（下一帧，避免布局未就绪）
  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  // 新行自动贴底（用户上翻时不打扰：仅当已在底部附近）
  const lineCount = term?.lines.length ?? 0;
  const lastLineText = term?.lines[lineCount - 1]?.text;
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [lineCount, lastLineText]);

  const submit = (): void => {
    const cmd = input.trim();
    if (!cmd || term?.running) return;
    setHistory((h) => [...h.slice(-49), cmd]);
    setHistIdx(-1);
    setInput("");
    termExec(cmd);
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      const next = histIdx < 0 ? history.length - 1 : Math.max(0, histIdx - 1);
      setHistIdx(next);
      setInput(history[next] ?? "");
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (histIdx < 0) return;
      const next = histIdx + 1;
      if (next >= history.length) {
        setHistIdx(-1);
        setInput("");
      } else {
        setHistIdx(next);
        setInput(history[next] ?? "");
      }
    }
  };

  if (!open) return null;

  return (
    <section className="terminal-panel" aria-label={t("内置终端")}>
      <div className="terminal-head">
        <span className="terminal-title">
          <SquareTerminal size={13} /> {t("终端")}
          <code className="terminal-cwd" title={cwd}>{cwdName}</code>
        </span>
        <span className="terminal-actions">
          <button
            className="btn btn-ghost btn-icon"
            title={`${t("在外部终端打开")} ${cwd}`}
            disabled={!cwd}
            onClick={() => openExternal()}
          >
            <ExternalLink size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("清屏")} onClick={clearTerminal} disabled={!term || term.lines.length === 0}>
            <Eraser size={13} />
          </button>
          <button
            className="btn btn-ghost btn-icon danger"
            title={t("终止运行中的命令")}
            onClick={termKill}
            disabled={!term?.running}
          >
            <Square size={13} />
          </button>
          <button type="button" className="btn btn-ghost btn-icon" title={`${t("关闭终端")} (${formatShortcut("mod+`")})`} onClick={toggle}>
            <X size={14} />
          </button>
        </span>
      </div>
      <div className="terminal-body" ref={bodyRef}>
        {(!term || term.lines.length === 0) && (
          <div className="terminal-empty">
            {t("在 ")}<code>{cwdName || t("项目目录")}</code>{t(" 执行命令——cd/pwd 本地处理，其余经登录 shell 运行；交互式应答与非交互执行请配合外部终端使用。")}
          </div>
        )}
        {term?.lines.map((line, i) => (
          <TerminalRow key={`${line.ts}-${i}`} line={line} />
        ))}
      </div>
      <div className="terminal-input-row">
        <span className="terminal-prompt">$</span>
        <input
          ref={inputRef}
          className="terminal-input"
          value={input}
          placeholder={term?.running ? t("命令运行中…（可终止）") : t("输入命令，Enter 执行 · ↑↓ 历史")}
          disabled={!cwd}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKey}
          spellCheck={false}
          autoComplete="off"
          data-testid="terminal-command-input"
        />
      </div>
    </section>
  );
}

function TerminalRow({ line }: { line: TerminalLine }) {
  if (line.kind === "cmd") return <div className="term-line term-cmd"><span className="term-prompt">$</span>{line.text}</div>;
  if (line.kind === "cwd") return <div className="term-line term-cwd-line">→ {line.text}</div>;
  if (line.kind === "exit") return <div className={`term-line term-exit ${line.text.includes("退出码 0") ? "ok" : "bad"}`}>〔{line.text}〕</div>;
  if (line.kind === "error") return <div className="term-line term-error">{line.text}</div>;
  return <div className={`term-line ${line.kind === "stderr" ? "term-stderr" : ""}`}>{line.text}</div>;
}
