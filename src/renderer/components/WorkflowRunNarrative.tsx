import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, Copy } from "lucide-react";
import { useTranslation } from "../i18n";
import { copyText } from "../clipboard";
import {
  buildNarrative,
  formatNarrativeAsDiagnostic,
  formatNarrativeEntryText,
  formatNarrativePlainText,
  lastEntryIndexForStep,
  scrollTopToReveal,
  STEP_TYPE_COLORS,
  type NarrativeEntry,
  type NarrativeRun,
  type NarrativeTranscriptEvent,
} from "../../shared/workflow-run-narrative";
import type { WorkflowGateRequest } from "../../shared/protocol";
import {
  collectNarrativeModelOptions,
  collectNarrativeStepOptions,
  filterNarrativeEntries,
  narrativeModelKey,
} from "../workflow-narrative-filter";

function scrollHostOf(el: HTMLElement | null): HTMLElement | null {
  if (!el) return null;
  const chat = el.closest(".chat-scroll");
  if (chat instanceof HTMLElement) return chat;
  let n: HTMLElement | null = el;
  while (n) {
    if (n.scrollHeight - n.clientHeight > 8) {
      const oy = getComputedStyle(n).overflowY;
      if (oy === "auto" || oy === "scroll") return n;
    }
    n = n.parentElement;
  }
  return el;
}

function revealInHost(host: HTMLElement, node: HTMLElement): void {
  const containerRect = host.getBoundingClientRect();
  const targetRect = node.getBoundingClientRect();
  host.scrollTop = scrollTopToReveal({
    targetTopInView: targetRect.top - containerRect.top,
    targetHeight: targetRect.height,
    viewportHeight: host.clientHeight,
    currentScrollTop: host.scrollTop,
    scrollHeight: host.scrollHeight,
  });
}

function hasTextSelection(): boolean {
  const sel = window.getSelection();
  return !!sel && sel.toString().trim().length > 0;
}

export function WorkflowRunNarrative({
  run,
  transcript,
  gates,
  stepTypeById,
  selectedStepId,
  onSelectStep,
  onUseAsDiagnostic,
}: {
  run: NarrativeRun;
  transcript?: readonly NarrativeTranscriptEvent[];
  gates?: readonly WorkflowGateRequest[];
  stepTypeById: Readonly<Record<string, string>>;
  selectedStepId: string | null;
  onSelectStep: (stepId: string | null) => void;
  onUseAsDiagnostic?: (markdown: string) => void;
}) {
  const t = useTranslation();
  const listRef = useRef<HTMLDivElement | null>(null);
  const [followTail, setFollowTail] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [stepFilterRaw, setStepFilter] = useState("");
  const [modelFilterRaw, setModelFilter] = useState("");

  const allEntries = useMemo(
    () => buildNarrative({ run, transcript, gates }),
    [run, transcript, gates],
  );
  const stepOptions = useMemo(() => collectNarrativeStepOptions(allEntries), [allEntries]);
  const modelOptions = useMemo(() => collectNarrativeModelOptions(allEntries), [allEntries]);
  // transcript 轮询刷新后选项可能消失；失效的过滤值回退为「全部」
  const stepFilter = stepOptions.includes(stepFilterRaw) ? stepFilterRaw : "";
  const modelFilter = modelOptions.includes(modelFilterRaw) ? modelFilterRaw : "";
  const entries = useMemo(
    () => filterNarrativeEntries(allEntries, { stepId: stepFilter || null, model: modelFilter || null }),
    [allEntries, stepFilter, modelFilter],
  );

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    const host = scrollHostOf(list);
    if (!list || !host) return;
    const last = list.lastElementChild as HTMLElement | null;
    if (!last) {
      setFollowTail(true);
      return;
    }
    const hr = host.getBoundingClientRect();
    const lr = last.getBoundingClientRect();
    setFollowTail(lr.bottom <= hr.bottom + 36);
  }, []);

  useEffect(() => {
    const list = listRef.current;
    const host = scrollHostOf(list);
    if (!host) return;
    host.addEventListener("scroll", handleScroll, { passive: true });
    return () => host.removeEventListener("scroll", handleScroll);
  }, [handleScroll]);

  useEffect(() => {
    const list = listRef.current;
    const host = scrollHostOf(list);
    if (!list || !host || !followTail) return;
    const last = list.lastElementChild as HTMLElement | null;
    if (last) revealInHost(host, last);
    else host.scrollTop = host.scrollHeight;
  }, [entries.length, followTail]);

  const lastSelectedStep = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedStepId) {
      lastSelectedStep.current = null;
      return;
    }
    if (selectedStepId === lastSelectedStep.current) return;
    lastSelectedStep.current = selectedStepId;
    const index = lastEntryIndexForStep(entries, selectedStepId);
    const list = listRef.current;
    const host = scrollHostOf(list);
    if (index < 0 || !list || !host) return;
    const node = list.querySelector<HTMLElement>(`[data-entry-index="${index}"]`);
    if (!node) return;
    setFollowTail(false);
    revealInHost(host, node);
    node.classList.remove("is-flash");
    void node.offsetWidth;
    node.classList.add("is-flash");
    window.setTimeout(() => node.classList.remove("is-flash"), 1400);
  }, [selectedStepId, entries]);

  const handleEntryClick = useCallback(
    (entry: NarrativeEntry) => {
      // 拖选文本时不切换节点焦点，便于系统复制
      if (hasTextSelection()) return;
      onSelectStep(entry.stepId && entry.stepId !== selectedStepId ? entry.stepId : null);
    },
    [onSelectStep, selectedStepId],
  );

  const flashCopied = useCallback((id: string) => {
    setCopiedId(id);
    setCopyError(null);
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
  }, []);

  const writeClipboard = useCallback(
    async (text: string, id: string) => {
      const ok = await copyText(text);
      if (ok) flashCopied(id);
      else setCopyError(t("复制失败"));
    },
    [flashCopied, t],
  );

  const pickedEntries = useMemo(() => entries.filter((e) => picked[e.id]), [entries, picked]);
  const diagnosticMd = useMemo(
    () => formatNarrativeAsDiagnostic({ run, entries: pickedEntries.length > 0 ? pickedEntries : entries }),
    [run, pickedEntries, entries],
  );
  const allPlain = useMemo(() => formatNarrativePlainText({ run, entries }), [run, entries]);

  const pickFailed = useCallback(() => {
    const next: Record<string, boolean> = {};
    for (const entry of entries) {
      if (entry.tone === "error" || entry.kind === "step-fail" || entry.kind === "run-fail") {
        next[entry.id] = true;
      }
    }
    setPicked(next);
  }, [entries]);

  return (
    <div className="wf-narrative" aria-label={t("执行解释")} data-testid={`wf-narrative-${run.runId}`}>
      <div className="wf-narrative-header">
        <span className="wf-narrative-title">{t("执行解释")}</span>
        {pickedEntries.length > 0 && (
          <span className="wf-narrative-picked" data-testid={`wf-narrative-picked-${run.runId}`}>
            {t("已选 {0} 条").replace("{0}", String(pickedEntries.length))}
          </span>
        )}
        <button
          type="button"
          className={`btn btn-ghost wf-narrative-follow${followTail ? " is-on" : ""}`}
          aria-pressed={followTail}
          onClick={() => {
            setFollowTail(true);
            const list = listRef.current;
            const host = scrollHostOf(list);
            const last = list?.lastElementChild as HTMLElement | null;
            if (host && last) revealInHost(host, last);
            else if (host) host.scrollTop = host.scrollHeight;
          }}
        >
          <ArrowDownToLine size={12} aria-hidden />
          {t("跟随最新")}
        </button>
      </div>
      {(stepOptions.length > 0 || modelOptions.length > 0) && (
        <div className="wf-narrative-filters">
          {stepOptions.length > 0 && (
            <label className="wf-narrative-filter">
              <span>{t("步骤")}</span>
              <select
                data-testid={`wf-narrative-step-filter-${run.runId}`}
                aria-label={t("按步骤过滤")}
                title={t("按步骤过滤")}
                value={stepFilter}
                onChange={(event) => setStepFilter(event.target.value)}
              >
                <option value="">{t("全部步骤")}</option>
                {stepOptions.map((id) => (
                  <option key={id} value={id}>{id}</option>
                ))}
              </select>
            </label>
          )}
          {modelOptions.length > 0 && (
            <label className="wf-narrative-filter">
              <span>{t("模型")}</span>
              <select
                data-testid={`wf-narrative-model-filter-${run.runId}`}
                aria-label={t("按模型过滤")}
                title={t("按模型过滤")}
                value={modelFilter}
                onChange={(event) => setModelFilter(event.target.value)}
              >
                <option value="">{t("全部模型")}</option>
                {modelOptions.map((key) => (
                  <option key={key} value={key}>{key}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {entries.length > 0 && (
        <div className="wf-narrative-tools">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid={`wf-narrative-copy-all-${run.runId}`}
            title={t("复制全部执行记录")}
            onClick={() => void writeClipboard(allPlain, "all")}
          >
            <Copy size={12} /> {copiedId === "all" ? t("已复制") : t("复制全部")}
          </button>
          <button type="button" className="btn btn-ghost" onClick={pickFailed}>
            {t("全选失败记录")}
          </button>
          {pickedEntries.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setPicked({})}
            >
              {t("清除选择")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            data-testid={`wf-narrative-copy-diag-${run.runId}`}
            disabled={entries.length === 0}
            title={
              pickedEntries.length > 0
                ? t("复制为诊断信息")
                : t("未勾选时复制全部为诊断信息")
            }
            onClick={() => void writeClipboard(diagnosticMd, "diag")}
          >
            {copiedId === "diag" ? t("已复制") : t("复制为诊断信息")}
          </button>
          {onUseAsDiagnostic && pickedEntries.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid={`wf-narrative-use-diag-${run.runId}`}
              disabled={entries.length === 0}
              onClick={() => onUseAsDiagnostic(diagnosticMd)}
            >
              {t("用所选做 AI 诊断")}
            </button>
          )}
        </div>
      )}
      {copyError && <p className="wf-narrative-copy-err">{copyError}</p>}
      <div
        className={`wf-narrative-list${selectedStepId ? " has-step-selection" : ""}`}
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        data-has-selection={selectedStepId ? "true" : undefined}
      >
        {entries.length === 0 ? (
          <p className="wf-narrative-empty">{t("暂无执行记录")}</p>
        ) : (
          entries.map((entry, index) => {
            const chipColor = entry.stepId ? (STEP_TYPE_COLORS[stepTypeById[entry.stepId] ?? ""] ?? "#64748b") : undefined;
            const isOpen = expanded[entry.id] === true;
            const isPicked = picked[entry.id] === true;
            const entryCopied = copiedId === entry.id;
            return (
              <div
                key={entry.id}
                data-entry-index={index}
                data-testid={entry.stepId ? `wf-narrative-step-${entry.stepId}` : undefined}
                className={`wf-narrative-entry tone-${entry.tone}${
                  entry.stepId && entry.stepId === selectedStepId ? " is-selected" : ""
                }${isPicked ? " is-picked" : ""}`}
                onClick={() => handleEntryClick(entry)}
              >
                <label
                  className="wf-narrative-pick"
                  title={t("选作诊断来源")}
                  onClick={(event) => event.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    data-testid={`wf-narrative-pick-${index}`}
                    checked={isPicked}
                    onChange={() =>
                      setPicked((prev) => {
                        const next = { ...prev };
                        if (next[entry.id]) delete next[entry.id];
                        else next[entry.id] = true;
                        return next;
                      })
                    }
                  />
                </label>
                <span className="wf-narrative-bar" aria-hidden="true" />
                <span className="wf-narrative-body">
                  <span className="wf-narrative-meta">
                    <span>{entry.ts ? new Date(entry.ts).toLocaleTimeString() : ""}</span>
                    {entry.stepId && (
                      <span className="wf-narrative-chip" style={{ backgroundColor: chipColor }}>
                        {entry.stepId}
                      </span>
                    )}
                    {entry.model && (
                      <span
                        className="wf-narrative-chip wf-narrative-model-chip"
                        title={entry.dispatchId ?? undefined}
                      >
                        {narrativeModelKey(entry)}
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon wf-narrative-copy-btn"
                      data-testid={`wf-narrative-copy-entry-${index}`}
                      title={t("复制本条")}
                      aria-label={t("复制本条")}
                      onClick={(event) => {
                        event.stopPropagation();
                        void writeClipboard(formatNarrativeEntryText(entry, run), entry.id);
                      }}
                    >
                      <Copy size={11} />
                      {entryCopied ? <span className="wf-narrative-copied">{t("已复制")}</span> : null}
                    </button>
                  </span>
                  <span className="wf-narrative-line">{entry.title}</span>
                  {entry.raw && (
                    <>
                      <span
                        className="wf-narrative-raw-toggle"
                        role="presentation"
                        onClick={(event) => {
                          event.stopPropagation();
                          setExpanded((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }));
                        }}
                      >
                        {isOpen ? "▲" : "▼"} {t("原始数据")}
                      </span>
                      {isOpen && <pre className="wf-narrative-raw">{entry.raw}</pre>}
                    </>
                  )}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
