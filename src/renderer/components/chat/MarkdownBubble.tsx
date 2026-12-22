import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../../store";
import {
  ensureKatex,
  isKatexReady,
  looksLikeMath,
  renderMarkdown,
  renderMarkdownStreamingParts,
  type MarkdownStreamCache,
} from "../../markdown";
import { linkifyStudyCitations, parseCitationHref } from "../../../shared/study-citation";

/**
 * 记忆化 markdown 气泡（三级性能防护）：
 * - 懒解析：切会话/切项目挂载长会话时，每条历史气泡同步全文解析
 *   （marked+hljs+DOMPurify）是数百 ms–秒级主线程阻塞的真身（content-visibility
 *   只省绘制不省 JS）。视口外气泡先渲染纯文本占位，接近视口（±400px）才解析。
 * - 流式节流：bench 实测 50KB 累积文本全文重解析 ≈ 20ms/chunk；流式
 *   气泡最多每 150ms 重解析一次（尾沿收敛），最终文本一定上屏。
 * - 块级增量：流式期只重解析尾部单元（renderMarkdownStreaming），
 *   已闭合块直接复用缓存 HTML；流结束改全文渲染一次，与历史气泡语义一致。
 */
const MARKDOWN_THROTTLE_MS = 150;
const LAZY_MARGIN_PX = 400;

export const MarkdownBubble = memo(function MarkdownBubble({
  text,
  streaming,
  studyCitations,
}: {
  text: string;
  streaming?: boolean;
  /** 助读会话：把回答里的 [p12] / p12-b4 等原文引用变成可点击链接 */
  studyCitations?: boolean;
}) {
  const requestStudyJump = useStore((s) => s.requestStudyJump);
  const onCiteClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!studyCitations) return;
    const a = (e.target as HTMLElement | null)?.closest?.("a");
    const cite = parseCitationHref(a?.getAttribute("href"));
    if (!cite) return;
    e.preventDefault();
    e.stopPropagation();
    requestStudyJump(cite);
  };
  // 流式气泡永远在底部可视区：直接解析；历史气泡等待接近视口
  const [inView, setInView] = useState(streaming === true);
  const holderRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inView || streaming) return;
    const el = holderRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          setInView(true);
        }
      },
      { rootMargin: `${LAZY_MARGIN_PX}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView, streaming]);

  const [throttled, setThrottled] = useState(text);
  const lastRenderAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!inView) return;
    if (throttled === text) return;
    const now = Date.now();
    const due = lastRenderAt.current + MARKDOWN_THROTTLE_MS;
    if (!streaming || now >= due) {
      lastRenderAt.current = now;
      setThrottled(text);
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      lastRenderAt.current = Date.now();
      setThrottled(text);
    }, due - now);
  }, [text, streaming, throttled, inView]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // KaTeX 懒加载完成后强制重算
  const [katexGen, setKatexGen] = useState(0);
  const katexReadyRef = useRef(isKatexReady());
  useEffect(() => {
    if (!inView || !looksLikeMath(throttled)) return;
    if (isKatexReady()) {
      if (!katexReadyRef.current) {
        katexReadyRef.current = true;
        setKatexGen((g) => g + 1);
      }
      return;
    }
    let alive = true;
    void ensureKatex().then(() => {
      if (!alive) return;
      katexReadyRef.current = true;
      setKatexGen((g) => g + 1);
    });
    return () => {
      alive = false;
    };
  }, [inView, throttled]);

  const streamCache = useMemo<MarkdownStreamCache>(() => ({ units: [], htmls: [] }), []);
  const streamParts = useMemo(() => {
    void katexGen;
    if (!inView || !streaming) return null;
    return renderMarkdownStreamingParts(studyCitations ? linkifyStudyCitations(throttled) : throttled, streamCache);
  }, [throttled, inView, katexGen, streaming, streamCache, studyCitations]);
  const html = useMemo(() => {
    void katexGen;
    if (!inView || streaming) return "";
    return renderMarkdown(studyCitations ? linkifyStudyCitations(throttled) : throttled);
  }, [throttled, inView, katexGen, streaming, studyCitations]);

  const stableEl = useRef<HTMLDivElement>(null);
  const tailEl = useRef<HTMLDivElement>(null);
  const prevStableHtml = useRef("");
  useLayoutEffect(() => {
    if (!streamParts) return;
    const s = stableEl.current;
    if (s) {
      const prev = prevStableHtml.current;
      if (prev && streamParts.stableHtml.startsWith(prev)) {
        if (streamParts.stableHtml.length > prev.length) {
          s.insertAdjacentHTML("beforeend", streamParts.stableHtml.slice(prev.length));
        }
      } else if (s.innerHTML !== streamParts.stableHtml) {
        s.innerHTML = streamParts.stableHtml;
      }
      prevStableHtml.current = streamParts.stableHtml;
    }
    const tEl = tailEl.current;
    if (tEl && tEl.innerHTML !== streamParts.tailHtml) {
      tEl.innerHTML = streamParts.tailHtml;
    }
  }, [streamParts]);

  if (!inView) {
    return (
      <div ref={holderRef} className="bubble assistant-bubble assistant-bubble-raw">
        {text}
      </div>
    );
  }
  if (streaming) {
    return (
      <div className="bubble assistant-bubble" onClick={onCiteClick}>
        <div ref={stableEl} className="md-part md-stable" />
        <div ref={tailEl} className="md-part md-tail" />
      </div>
    );
  }
  return <div className="bubble assistant-bubble" onClick={onCiteClick} dangerouslySetInnerHTML={{ __html: html }} />;
});
