import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  briefTitle,
  isWorkflowKernelId,
  useStore,
  type SessionState,
} from "../store";
import type { CheckpointTurnInfo } from "../../shared/ipc";
import { buildTimeline } from "../timeline";
import { isStudyAssistSession } from "../../shared/study-reader";
import { PlanCard } from "./PlanCard";
import { RewindPreviewModal } from "./RewindPreviewModal";
import { ChatTimelineRow } from "./chat/ChatTimelineRow";
import {
  ChevronsDown,
  ChevronsUp,
} from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { isComposerInput, isPageDown, isPageUp } from "../page-nav";

export { MarkdownBubble } from "./chat/MarkdownBubble";

const NEAR_BOTTOM_PX = 120;
const NEAR_TOP_PX = 80;
/** 自动贴底最小间隔：气泡 DOM 每 150ms 才更新一次，滚动同频即可，少一次滚动少一轮合成器光栅 */
const AUTO_FOLLOW_MS = 120;

/** 钢琴轨 hover 高斯放大：波峰在指针处，邻键按距离衰减（类 macOS Dock） */
const RAIL_GAUSS_SIGMA_PX = 28;
const RAIL_GAUSS_AMP = 2.6;
const RAIL_GAUSS_WIDTH = 0.72;

/** 统一读取位置后仅写 transform，避免 hover 触发布局抖动；clientY=null 时复位。 */
export function applyRailGauss(rail: HTMLElement, clientY: number | null): void {
  const reduce =
    typeof window !== "undefined" &&
    !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const active = clientY != null && !reduce;
  const keys = Array.from(rail.querySelectorAll<HTMLElement>("[data-rail-key]"));
  const centers = active
    ? keys.map((el) => {
        const r = el.getBoundingClientRect();
        return r.top + r.height / 2;
      })
    : [];
  keys.forEach((el, index) => {
    const t = active
      ? Math.exp(-0.5 * (((clientY as number) - centers[index]!) / RAIL_GAUSS_SIGMA_PX) ** 2)
      : 0;
    el.dataset.boost = String(1 + RAIL_GAUSS_AMP * t);
    el.style.setProperty("--rail-t", String(t));
    el.style.transform = t > 0.02 ? `scaleX(${1 + RAIL_GAUSS_WIDTH * t})` : "";
    el.style.zIndex = t > 0.02 ? String(Math.round(1 + t * 30)) : "";
    el.classList.toggle("gauss-hot", t > 0.55);
  });
  rail.classList.toggle("gauss-active", active);
}

/** 回合内子 section 类型（钢琴键细粒度着色） */
type RailSecKind =
  | "prompt"
  | "thought"
  | "reply"
  | "read"
  | "edit"
  | "exec"
  | "search"
  | "fetch"
  | "workflow"
  | "other";

interface RailSection {
  id: string;
  turn: number;
  timelineIdx: number;
  kind: RailSecKind;
  label: string;
  weight: number;
  status?: "pending" | "in_progress" | "completed" | "failed";
  toolId?: string;
}

/** 一轮用户会话：组高∝体量；内含 prompt / 思考 / 工具 / 回复等子 section */
interface RailTurn {
  ordinal: number;
  timelineIdx: number;
  label: string;
  weight: number;
  hasCheckpoint: boolean;
  hasFailedTool: boolean;
  sections: RailSection[];
}

const SEC_LABEL: Record<RailSecKind, string> = {
  prompt: "提问",
  thought: "思考",
  reply: "回复",
  read: "读取",
  edit: "编辑",
  exec: "执行",
  search: "搜索",
  fetch: "拉取",
  workflow: "工作流",
  other: "工具",
};

function toolSecKind(kind: string): RailSecKind {
  if (kind === "edit" || kind === "delete" || kind === "move") return "edit";
  if (kind === "execute") return "exec";
  if (kind === "read") return "read";
  if (kind === "search") return "search";
  if (kind === "fetch") return "fetch";
  if (kind === "think") return "thought";
  return "other";
}

/** 单遍扫描：按 user 回合分组，回合内再拆子 section（连续同类合并，工具各自一键） */
function buildRailTurns(
  timeline: ReturnType<typeof buildTimeline>,
  checkpointTurns: Set<number>,
): { turns: RailTurn[]; marks: ({ id: string; turn: number } | null)[] } {
  const turns: RailTurn[] = [];
  const marks: ({ id: string; turn: number } | null)[] = new Array(timeline.length).fill(null);
  let cur: RailTurn | null = null;
  let userCount = 0;

  const mark = (i: number, id: string, turn: number): void => {
    marks[i] = { id, turn };
  };

  const pushSec = (sec: Omit<RailSection, "turn">, at: number): void => {
    if (!cur) return;
    const full = { ...sec, turn: cur.ordinal };
    cur.sections.push(full);
    cur.weight += sec.weight;
    mark(at, full.id, full.turn);
  };

  const flush = (): void => {
    if (!cur) return;
    cur.weight = Math.max(1, cur.weight);
    cur.hasCheckpoint = checkpointTurns.has(cur.ordinal);
    turns.push(cur);
    cur = null;
  };

  for (let i = 0; i < timeline.length; i += 1) {
    const e = timeline[i];
    if (e.type === "item") {
      if (e.item.kind === "user") {
        flush();
        userCount += 1;
        cur = {
          ordinal: userCount,
          timelineIdx: i,
          label: briefTitle(e.item.text, 16),
          weight: 0,
          hasCheckpoint: false,
          hasFailedTool: false,
          sections: [],
        };
        pushSec(
          {
            id: `turn-${userCount}-prompt`,
            timelineIdx: i,
            kind: "prompt",
            label: briefTitle(e.item.text, 24),
            weight: 1,
          },
          i,
        );
      } else if (cur) {
        const kind: RailSecKind = e.item.kind === "thought" ? "thought" : "reply";
        const last = cur.sections[cur.sections.length - 1];
        if (last && last.kind === kind && !last.toolId) {
          last.weight += 1;
          cur.weight += 1;
          mark(i, last.id, last.turn);
        } else {
          pushSec(
            {
              id: `turn-${cur.ordinal}-${kind}-${i}`,
              timelineIdx: i,
              kind,
              label: kind === "thought" ? "思考过程" : briefTitle(e.item.text, 20),
              weight: 1,
            },
            i,
          );
        }
      }
    } else if (e.type === "workflow-run") {
      if (!cur) {
        // 无前置提问时仍自成一「回合」，避免 Run 卡片掉出钢琴轨
        userCount += 1;
        cur = {
          ordinal: userCount,
          timelineIdx: i,
          label: e.run.workflowName ?? e.run.runId,
          weight: 0,
          hasCheckpoint: false,
          hasFailedTool: false,
          sections: [],
        };
      }
      pushSec(
        {
          id: `wf-${e.run.runId}`,
          timelineIdx: i,
          kind: "workflow",
          label: e.run.workflowName ?? e.run.runId,
          weight: 2,
          status:
            e.run.status === "failed"
              ? "failed"
              : e.run.status === "running" || e.run.status === "awaiting_gate" || e.run.status === "awaiting_input"
                ? "in_progress"
                : e.run.status === "completed"
                  ? "completed"
                  : "pending",
        },
        i,
      );
      if (e.run.status === "failed") cur.hasFailedTool = true;
    } else if (cur) {
      const kind = toolSecKind(e.tool.kind);
      pushSec(
        {
          id: `tool-${e.tool.id}`,
          timelineIdx: i,
          kind,
          label: e.tool.title || SEC_LABEL[kind],
          weight: 1,
          status: e.tool.status,
          toolId: e.tool.id,
        },
        i,
      );
      if (e.tool.status === "failed") cur.hasFailedTool = true;
    }
  }
  flush();
  return { turns, marks };
}
/**
 * 时间线窗口化：切项目/会话挂载 O(全部行) 的 React 协调是卡死真身
 * （bench：800 行纯协调 ~192ms，含工具 ~533ms；content-visibility 只省绘制）。
 * 只挂载末尾 WINDOW_CHUNK 行，上方用占位块；滚动接近顶部自动向前扩一段，
 * 扩展时做滚动锚定（保持视口内容不跳）。
 */
const WINDOW_CHUNK = 60;
/** 行高估算：占位块高度（浏览器侧 content-visibility 用 contain-intrinsic-size 兜底） */
const ROW_EST_PX = 88;

export function ChatView({ session }: { session: SessionState }) {
  const t = useTranslation();
  const locale = useLocale();
  const showThoughts = useStore((s) => s.settings?.ui.showThoughts ?? true);
  const prefillComposer = useStore((s) => s.prefillComposer);
  const prepareWorkflowReask = useStore((s) => s.prepareWorkflowReask);
  const forkFromReply = useStore((s) => s.forkFromReply);
  const setMessageFeedback = useStore((s) => s.setMessageFeedback);
  const isStudyAssist = useStore((s) => isStudyAssistSession(s.studyReader, session.meta.sessionId));
  const enqueueLessonDistill = useStore((s) => s.enqueueLessonDistill);
  const isWorkflowSession = isWorkflowKernelId(session.meta.kernel);
  const rewindTo = useStore((s) => s.rewindTo);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);
  const [nearBottom, setNearBottom] = useState(true);
  const [nearTop, setNearTop] = useState(false);
  const [rewindPreview, setRewindPreview] = useState<CheckpointTurnInfo | null>(null);
  // 窗口状态 = 末尾 WINDOW_CHUNK 行 + 向前多展开的 extra 行
  const [extra, setExtra] = useState(0);
  const pendingTopJump = useRef(false);
  const pendingJump = useRef<{ secId: string; timelineIdx: number } | null>(null);
  const flashTimer = useRef<number>(0);
  const [pinnedSecId, setPinnedSecId] = useState<string | null>(null);
  const [flashSecId, setFlashSecId] = useState<string | null>(null);
  // 会话切换：窗口重置回末尾（贴底展示最新内容）
  useEffect(() => {
    setExtra(0);
    setNearBottom(true);
    setNearTop(false);
    pendingTopJump.current = false;
    setPinnedSecId(null);
    setFlashSecId(null);
    pendingJump.current = null;
    window.clearTimeout(flashTimer.current);
    return () => window.clearTimeout(flashTimer.current);
  }, [session.meta.sessionId]);
  const anchor = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  // PageUp 触发的扩窗：完成锚定后再向上翻一页，让新露出的更早内容进入视口
  // （滚轮/点击展开保持纯锚定，视口不跳）
  const pagedExpand = useRef(false);
  // 抑制 pagedExpand 之后的首个 onScroll 自动扩窗
  const suppressAutoExpand = useRef(false);
  // 扩展窗口后的滚动锚定：scrollTop += 新增占位高度差（视口内容不跳）
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !anchor.current) return;
    const { prevHeight, prevTop } = anchor.current;
    anchor.current = null;
    const anchored = prevTop + (el.scrollHeight - prevHeight);
    if (pagedExpand.current) {
      pagedExpand.current = false;
      const page = Math.max(240, el.clientHeight * 0.9);
      const target = Math.max(0, anchored - page);
      if (Math.abs(el.scrollTop - target) > 0.5) {
        suppressAutoExpand.current = true;
        el.scrollTop = target;
      }
    } else {
      el.scrollTop = anchored;
    }
  }, [extra]);

  const timeline = useMemo(() => buildTimeline(session, showThoughts), [session, showThoughts]);
  const from = Math.max(0, timeline.length - WINDOW_CHUNK - extra);
  const hiddenCount = from;
  const expandWindow = (): void => {
    if (from === 0) return;
    const el = scrollRef.current;
    if (el) anchor.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
    setExtra((e) => e + WINDOW_CHUNK);
  };

  // PageUp/PageDown 全局翻页：焦点不在提示词框时翻对话区；
  // 顶部再 PageUp = 扩窗继续回溯（滚动锚定，内容不跳），可一路翻到最早一条
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!isPageUp(e) && !isPageDown(e)) return;
      // 提示词框消费掉的按键（回溯发送历史）已 preventDefault，此处只接管其余情况：
      // 无发送历史 / PageDown 未在回溯时，即使焦点在输入框也翻对话区
      if (e.defaultPrevented) return;
      const composerFocused = isComposerInput(document.activeElement) || isComposerInput(e.target);
      const hasPrompts = session.items.some((it) => it.kind === "user" && it.text.trim().length > 0);
      if (composerFocused && isPageUp(e) && hasPrompts) return;
      const el = scrollRef.current;
      if (!el) return;
      e.preventDefault();
      const page = Math.max(240, el.clientHeight * 0.9);
      if (isPageDown(e)) {
        el.scrollTop += page;
        return;
      }
      setNearBottom(false);
      if (el.scrollTop <= 8) {
        // 已在顶部：有折叠则扩窗回溯（随后锚定再向上翻一页，使更早内容可见）；否则已到最早一条
        if (from === 0) return;
        pagedExpand.current = true;
        expandWindow();
      } else {
        el.scrollTop -= page;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- expandWindow 闭包读取 from，from 变化需重挂
  }, [from, session.items]);

  // —— 会话钢琴轨：回合组 + 子 section——
  const { turns, marks: railMarks } = useMemo(
    () => buildRailTurns(timeline, new Set(session.checkpoints.map((c) => c.turnNo))),
    [timeline, session.checkpoints],
  );
  const totalSections = useMemo(
    () => turns.reduce((n, t) => n + t.sections.length, 0),
    [turns],
  );
  const showRail = turns.length > 1 || totalSections > 3;
  const [activeTurn, setActiveTurn] = useState(0);
  const [activeSecId, setActiveSecId] = useState<string | null>(null);

  const findRailTarget = (secId: string): HTMLElement | null => {
    const root = scrollRef.current;
    if (!root) return null;
    const el =
      root.querySelector(`[data-rail-sec="${secId}"]`) ??
      (secId.startsWith("tool-") ? root.querySelector(`#${CSS.escape(secId)}`) : null);
    return el instanceof HTMLElement ? el : null;
  };

  const pulseTarget = (secId: string): void => {
    const el = findRailTarget(secId);
    if (!el) return;
    el.classList.remove("rail-flash");
    void el.offsetWidth;
    el.classList.add("rail-flash");
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      el.classList.remove("rail-flash");
      setFlashSecId((cur) => (cur === secId ? null : cur));
    }, 1600);
  };

  // 扩窗渲染完成后补跳（被折叠挡住的 section：先扩到该行再滚过去）
  useEffect(() => {
    if (pendingJump.current == null) return;
    const secId = pendingJump.current.secId;
    const el = findRailTarget(secId);
    if (el) {
      pendingJump.current = null;
      el.scrollIntoView({ behavior: "auto", block: "center" });
      pulseTarget(secId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在扩窗后探测 DOM
  }, [extra, timeline.length]);

  const jumpToSection = (sec: RailSection): void => {
    setActiveTurn(sec.turn);
    setActiveSecId(sec.id);
    setPinnedSecId(sec.id);
    setFlashSecId(sec.id);
    // 钢琴轨点到工作流 Run：打开/切到右侧拓扑，并让出 VAS Agent 等互斥侧栏
    if (sec.kind === "workflow" && sec.id.startsWith("wf-")) {
      const runId = sec.id.slice(3);
      if (runId) {
        useStore.getState().focusWorkflowRun({
          sessionId: session.meta.sessionId,
          runId,
        });
      }
    }
    const el = findRailTarget(sec.id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      pulseTarget(sec.id);
      return;
    }
    pendingJump.current = { secId: sec.id, timelineIdx: sec.timelineIdx };
    const need = timeline.length - WINDOW_CHUNK - sec.timelineIdx;
    if (need > extra) setExtra(Math.max(need, 0));
  };

  const jumpToTurn = (t: RailTurn): void => {
    const first = t.sections[0];
    if (first) jumpToSection(first);
  };

  // 滚动间谍：视口顶部所在子 section / 回合高亮。
  // 行按文档序渲染：首个越过 120px 基准线的行之后不再有命中，直接 break，
  // 把每次滚动的 getBoundingClientRect 从 O(行数) 降到 O(命中数)。
  const updateActiveNode = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    let secId: string | null = null;
    let turn = 0;
    for (const row of el.querySelectorAll<HTMLElement>("[data-rail-sec]")) {
      if (row.getBoundingClientRect().top - top <= 120) {
        secId = row.dataset.railSec ?? null;
        turn = Number(row.dataset.railTurn ?? 0) || turn;
      } else {
        break;
      }
    }
    if (!secId) {
      for (const row of el.querySelectorAll<HTMLElement>("[data-rail-idx]")) {
        if (row.getBoundingClientRect().top - top <= 120) turn = Number(row.dataset.railIdx);
        else break;
      }
    }
    setActiveSecId(secId);
    if (turn > 0) setActiveTurn(turn);
  };
  // user 消息序数（1 基）↔ 检查点回合号 + O(1) item 下标索引（消除渲染循环中的 O(N²) indexOf）
  const { userOrdinal, itemIndexMap } = useMemo(() => {
    const ord = new WeakMap<object, number>();
    const idxMap = new WeakMap<object, number>();
    let n = 0;
    for (let i = 0; i < session.items.length; i++) {
      const it = session.items[i];
      idxMap.set(it, i);
      if (it.kind === "user") ord.set(it, ++n);
    }
    return { userOrdinal: ord, itemIndexMap: idxMap };
  }, [session.items]);
  const cpByTurn = useMemo(
    () => new Map(session.checkpoints.map((c) => [c.turnNo, c])),
    [session.checkpoints],
  );
  const handlePreviewRewind = useCallback((cp: CheckpointTurnInfo) => {
    setRewindPreview(cp);
  }, []);

  const lastText = session.items[session.items.length - 1]?.text;
  // 自动贴底：流式期间每个消息块都会触发，scrollIntoView 会先读布局
  // 再写滚动（每帧两次强制布局）；直接写 scrollTop 到 scrollHeight（浏览器
  // 钳制到最大滚动位）成本最低。再做 120ms 节流：与气泡 DOM 更新节奏对齐，
  // 避免"内容没动也滚动"引发的多余光栅。
  const lastFollowAt = useRef(0);
  useEffect(() => {
    if (!nearBottom) return;
    const el = scrollRef.current;
    if (!el) return;
    const now = Date.now();
    const due = lastFollowAt.current + AUTO_FOLLOW_MS;
    if (now >= due) {
      lastFollowAt.current = now;
      el.scrollTop = el.scrollHeight;
      return;
    }
    const t = window.setTimeout(() => {
      lastFollowAt.current = Date.now();
      el.scrollTop = el.scrollHeight;
    }, due - now);
    return () => window.clearTimeout(t);
  }, [timeline.length, lastText, session.tools, nearBottom]);

  const syncScrollEdges = (): void => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setNearBottom(distance < NEAR_BOTTOM_PX);
    // 折叠窗口未展开完时，视口顶 ≠ 会话真头部
    setNearTop(el.scrollTop < NEAR_TOP_PX && from === 0);
  };

  const jumpToTop = (): void => {
    const need = Math.max(0, timeline.length - WINDOW_CHUNK);
    if (extra < need) {
      pendingTopJump.current = true;
      setExtra(need);
      return;
    }
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    setNearTop(true);
    setNearBottom(false);
  };

  const jumpToBottom = (): void => {
    setNearBottom(true);
    setNearTop(false);
    // 回到底部时收缩已展开的历史窗口，避免长会话回溯后 DOM 节点永久膨胀
    if (extra > 0) setExtra(0);
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  };

  // 跳到头部：扩窗完成后滚到顶（不走滚动锚定，否则会停在原视口）
  useEffect(() => {
    if (!pendingTopJump.current) return;
    if (from > 0) return;
    pendingTopJump.current = false;
    anchor.current = null;
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    setNearTop(true);
    setNearBottom(false);
  }, [extra, from]);

  const showJumpTop = !nearTop && timeline.length > 0;
  const showJumpBottom = !nearBottom && timeline.length > 0;

  const railRef = useRef<HTMLElement>(null);
  // 指针 Y → 高斯波峰；rAF 节流，直接改 DOM 以免整树重渲染掉帧
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !showRail) return;
    let raf = 0;
    const onMove = (e: PointerEvent): void => {
      cancelAnimationFrame(raf);
      const y = e.clientY;
      raf = requestAnimationFrame(() => applyRailGauss(rail, y));
    };
    const onLeave = (): void => {
      cancelAnimationFrame(raf);
      applyRailGauss(rail, null);
    };
    rail.addEventListener("pointermove", onMove);
    rail.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      rail.removeEventListener("pointermove", onMove);
      rail.removeEventListener("pointerleave", onLeave);
      applyRailGauss(rail, null);
    };
  }, [showRail, turns]);

  return (
    <div className="chat-area">
      {session.meta.role === "subagent" && session.meta.parentSessionId && (
        <div className="subagent-bar">
          <button
            className="btn btn-ghost"
            onClick={() => useStore.getState().setActive(session.meta.parentSessionId!)}
          >
            {t("返回父会话")}
          </button>
        </div>
      )}
      {showRail && (
        <nav
          ref={railRef}
          className="chat-rail"
          aria-label={t("会话片段导航")}
          data-testid="chat-rail"
        >
          {turns.map((turn) => {
            const turnOn = turn.ordinal === activeTurn;
            const turnMeta = [
              t("第 {0} 轮").replace("{0}", String(turn.ordinal)),
              t(turn.label),
              t("{0} 段").replace("{0}", String(turn.sections.length)),
              turn.hasCheckpoint ? t("可回滚") : null,
              turn.hasFailedTool ? t("含失败") : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <div
                key={turn.ordinal}
                className={`chat-rail-turn${turnOn ? " on" : ""}${turn.hasCheckpoint ? " has-cp" : ""}${turn.hasFailedTool ? " failed" : ""}`}
                style={{ flexGrow: turn.weight }}
                data-testid={`chat-rail-turn-${turn.ordinal}`}
                data-weight={turn.weight}
                title={turnMeta}
              >
                <button
                  type="button"
                  className={`chat-rail-turn-mark${turn.hasCheckpoint ? " cp" : ""}`}
                  aria-label={t("跳到第 {0} 轮：{1}").replace("{0}", String(turn.ordinal)).replace("{1}", String(t(turn.label)))}
                  data-testid={`chat-rail-key-${turn.ordinal}`}
                  data-rail-key="mark"
                  data-weight={1}
                  title={turnMeta}
                  onClick={() => jumpToTurn(turn)}
                />
                {turn.sections.map((sec) => {
                  const secOn = sec.id === activeSecId;
                  const pinned = sec.id === pinnedSecId;
                  const statusCls = sec.status ? ` s-${sec.status}` : "";
                  const meta = [
                    t("第 {0} 轮").replace("{0}", String(sec.turn)),
                    t(SEC_LABEL[sec.kind]),
                    t(sec.label),
                    sec.status === "failed" ? t("失败") : sec.status === "in_progress" ? t("进行中") : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  const weight = Math.max(1, sec.weight);
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      className={`chat-rail-sec t-${sec.kind}${statusCls}${secOn ? " on" : ""}${pinned ? " pinned" : ""}`}
                      style={{ flexGrow: weight }}
                      title={meta}
                      aria-label={t("跳到{0}：{1}").replace("{0}", String(t(SEC_LABEL[sec.kind]))).replace("{1}", String(t(sec.label)))}
                      aria-current={secOn ? "true" : undefined}
                      data-testid={`chat-rail-sec-${sec.id}`}
                      data-rail-key="sec"
                      data-kind={sec.kind}
                      data-weight={weight}
                      data-status={sec.status}
                      onClick={(e) => {
                        e.stopPropagation();
                        jumpToSection(sec);
                      }}
                    >
                      {pinned && (
                        <span className="chat-rail-arrow" aria-hidden data-testid="chat-rail-arrow">
                          ›
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>
      )}
    <div className="chat-scroll-wrap">
    <div
      className="chat-scroll"
      ref={scrollRef}
      onScroll={() => {
        cancelAnimationFrame(scrollRaf.current);
        scrollRaf.current = requestAnimationFrame(() => {
          const el = scrollRef.current;
          if (!el) return;
          syncScrollEdges();
          updateActiveNode();
          // PageUp 主动扩窗后的首个滚动事件不再自动扩窗（避免一按连扩两段）
          const suppress = suppressAutoExpand.current;
          suppressAutoExpand.current = false;
          // 接近顶部：自动向前扩一段（滚动锚定在 useLayoutEffect 里补偿）
          if (!suppress && el.scrollTop < 240 && from > 0) expandWindow();
        });
      }}
    >
      <div className="chat-inner">
        {session.notices.map((n) => {
          const isNoRoute = n.code === "no_route" || n.message.startsWith("无可用 LLM 路由");
          const lastUserItem = isNoRoute
            ? [...session.items].reverse().find((it) => it.kind === "user" && it.text.trim())
            : undefined;
          return (
            <div
              key={n.id}
              className={`notice notice-${n.level}${isNoRoute ? " notice-actionable" : ""}`}
              data-testid={isNoRoute ? "notice-no-route" : undefined}
            >
              <span className="notice-text">{translateNotice(locale, n.message)}</span>
              {isNoRoute && (
                <div className="notice-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid="notice-action-models"
                    onClick={() => useStore.getState().openSettingsSection?.("providers")}
                  >
                    {t("配置模型")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="notice-action-switch-kernel"
                    onClick={() => {
                      const ev = new CustomEvent("vas:open-seat-picker", { cancelable: true });
                      const handled = !window.dispatchEvent(ev);
                      if (!handled) useStore.getState().openKernelHub?.("overview");
                    }}
                  >
                    {t("切换内核")}
                  </button>
                  {lastUserItem && !session.busy && !session.closed && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid="notice-action-retry"
                      onClick={() => void useStore.getState().sendText?.(lastUserItem.text)}
                    >
                      {t("重试")}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {hiddenCount > 0 && (
          <button
            className="timeline-spacer"
            style={{ height: Math.round(hiddenCount * ROW_EST_PX * 0.6) }}
            title={t("更早的 {0} 条已折叠（点击或 PageUp 展开）").replace("{0}", String(hiddenCount))}
            onClick={expandWindow}
          >
            
            {t("↑ 展开更早的")} {hiddenCount}  {t("条")}
          </button>
        )}
        {timeline.slice(from).map((entry, offset) => {
          const absIdx = from + offset;
          const mark = railMarks[absIdx];
          const railSec = mark?.id;
          const railTurn = mark?.turn;
          const railPin = railSec && railSec === pinnedSecId ? "1" : undefined;
          const railFlash = railSec && railSec === flashSecId ? "1" : undefined;
          const itemIdx = entry.type === "item" ? (itemIndexMap.get(entry.item) ?? -1) : -1;
          const turnNo = entry.type === "item" && entry.item.kind === "user" ? (userOrdinal.get(entry.item) ?? 0) : 0;
          const checkpoint = turnNo > 0 ? cpByTurn.get(turnNo) : undefined;
          const feedback = itemIdx >= 0 ? session.messageFeedback?.[itemIdx] : undefined;
          return (
            <ChatTimelineRow
              key={entry.key}
              entry={entry}
              sessionId={session.meta.sessionId}
              sessionTitle={session.meta.title}
              sessionCwd={session.meta.cwd}
              busy={Boolean(session.busy)}
              archived={Boolean(session.meta.archived)}
              closed={Boolean(session.closed)}
              isWorkflowSession={isWorkflowSession}
              isStudyAssist={isStudyAssist}
              itemIdx={itemIdx}
              turnNo={turnNo}
              checkpoint={checkpoint}
              feedback={feedback}
              railSec={railSec}
              railTurn={railTurn}
              railPin={railPin}
              railFlash={railFlash}
              onPreviewRewind={handlePreviewRewind}
              prefillComposer={prefillComposer}
              prepareWorkflowReask={prepareWorkflowReask}
              setMessageFeedback={setMessageFeedback}
              enqueueLessonDistill={enqueueLessonDistill}
              forkFromReply={forkFromReply}
            />
          );
        })}
        {session.plan.length > 0 && <PlanCard plan={session.plan} />}
        <div ref={bottomRef} />
      </div>
      {rewindPreview && (
        <RewindPreviewModal
          session={session}
          checkpoint={rewindPreview}
          onConfirm={async (turnNo) => {
            await rewindTo(session.meta.sessionId, turnNo);
          }}
          onClose={() => setRewindPreview(null)}
        />
      )}
    </div>
      {(showJumpTop || showJumpBottom) && (
        <div className="chat-jump" data-testid="chat-jump">
          {showJumpTop && (
            <button
              type="button"
              className="chat-jump-btn"
              title={t("跳到会话头部")}
              aria-label={t("跳到会话头部")}
              data-testid="chat-jump-top"
              onClick={jumpToTop}
            >
              <ChevronsUp size={16} />
            </button>
          )}
          {showJumpBottom && (
            <button
              type="button"
              className="chat-jump-btn"
              title={t("跳到会话尾部")}
              aria-label={t("跳到会话尾部")}
              data-testid="chat-jump-bottom"
              onClick={jumpToBottom}
            >
              <ChevronsDown size={16} />
            </button>
          )}
        </div>
      )}
    </div>
    </div>
  );
}
