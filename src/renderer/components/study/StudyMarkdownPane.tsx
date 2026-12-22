import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ensureKatex,
  isKatexReady,
  looksLikeMath,
  renderMarkdown,
  subscribeKatexReady,
} from "../../markdown";
import { useTranslation } from "../../i18n";
import { useStore } from "../../store";
import {
  injectStudyHeadingIds,
  markdownHeadingsToToc,
  parseMarkdownHeadings,
  searchMarkdownText,
  type StudyMdHighlight,
  type StudySearchMatch,
} from "../../../shared/study-reader";
import type { StudyJumpRequest, StudySelectionPayload, StudyTocItem } from "./StudyPdfViewer";

export type StudyMarkdownPaneHandle = {
  searchText: (query: string) => Promise<StudySearchMatch[]>;
  /** 当前显示的 Markdown 原文 */
  getText: () => string;
};

type Props = {
  filePath: string | null;
  fallbackMarkdown?: string | null;
  onSelection?: (sel: StudySelectionPayload | null) => void;
  onToc?: (items: StudyTocItem[]) => void;
  onText?: (text: string) => void;
  onHeadingChange?: (page: number, total: number) => void;
  jumpRequest?: StudyJumpRequest | null;
  highlights?: readonly StudyMdHighlight[];
  activeHighlightId?: string | null;
  onHighlightClick?: (id: string) => void;
};

const SKIP_HIGHLIGHT_TAGS = new Set(["PRE", "CODE", "SCRIPT", "STYLE", "MARK"]);

function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/["\\]/g, "\\$&");
}

/** 拆掉上一轮注入的 study 高亮 mark，保留文本节点。 */
function unwrapStudyMarks(root: HTMLElement): void {
  const marks = Array.from(root.querySelectorAll("mark.study-md-hl"));
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  }
  root.normalize();
}

function wrapQuoteInRoot(
  root: HTMLElement,
  quote: string,
  className: string,
  attrs: Record<string, string>,
): boolean {
  const needle = quote.trim();
  if (!needle) return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) {
    const parent = n.parentElement;
    if (!parent) continue;
    if (SKIP_HIGHLIGHT_TAGS.has(parent.tagName)) continue;
    if (parent.closest("pre, code, mark.study-md-hl")) continue;
    nodes.push(n as Text);
  }
  const joined = nodes.map((t) => t.nodeValue ?? "").join("");
  const lower = joined.toLowerCase();
  const qLower = needle.toLowerCase();
  const at = lower.indexOf(qLower);
  if (at < 0) return false;

  let remaining = at;
  let startNode: Text | null = null;
  let startOffset = 0;
  for (const node of nodes) {
    const len = (node.nodeValue ?? "").length;
    if (remaining < len) {
      startNode = node;
      startOffset = remaining;
      break;
    }
    remaining -= len;
  }
  if (!startNode) return false;

  let endRemaining = at + needle.length;
  let endNode: Text | null = null;
  let endOffset = 0;
  for (const node of nodes) {
    const len = (node.nodeValue ?? "").length;
    if (endRemaining <= len) {
      endNode = node;
      endOffset = endRemaining;
      break;
    }
    endRemaining -= len;
  }
  if (!endNode) return false;

  try {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const mark = document.createElement("mark");
    mark.className = className;
    for (const [k, v] of Object.entries(attrs)) mark.setAttribute(k, v);
    range.surroundContents(mark);
    return true;
  } catch {
    // 跨元素选区 surroundContents 可能失败；降级为不渲染该条高亮
    return false;
  }
}

/** 非 PDF：本地 md/txt/html 或 Job 产出的 source.md / 元数据占位。 */
export const StudyMarkdownPane = forwardRef<StudyMarkdownPaneHandle, Props>(
  function StudyMarkdownPane(
    {
      filePath,
      fallbackMarkdown,
      onSelection,
      onToc,
      onText,
      onHeadingChange,
      jumpRequest,
      highlights,
      activeHighlightId,
      onHighlightClick,
    },
    ref,
  ) {
    const t = useTranslation();
    const bridge = useStore((s) => s.bridge);
    const [text, setText] = useState(fallbackMarkdown ?? "");
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(Boolean(filePath));
    const paneRef = useRef<HTMLDivElement>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const lastJumpNonce = useRef(0);
    const onTocRef = useRef(onToc);
    const onTextRef = useRef(onText);
    const onHeadingChangeRef = useRef(onHeadingChange);
    onTocRef.current = onToc;
    onTextRef.current = onText;
    onHeadingChangeRef.current = onHeadingChange;
    const [katexGen, setKatexGen] = useState(0);

    useEffect(() => {
      if (!looksLikeMath(text || "")) return;
      // 已含 mhchem 尝试结束：首渲即可；否则等 ensureKatex 完成后再 bump 重渲
      if (isKatexReady()) return;
      let alive = true;
      const unsub = subscribeKatexReady(() => {
        if (alive) setKatexGen((n) => n + 1);
      });
      void ensureKatex();
      return () => {
        alive = false;
        unsub();
      };
    }, [text]);

    useEffect(() => {
      if (!filePath) {
        setText(fallbackMarkdown ?? "");
        setLoading(false);
        setError(null);
        return;
      }
      let alive = true;
      setLoading(true);
      setError(null);
      void (async () => {
        if (!bridge?.exportReadPreview) {
          if (alive) {
            setError(t("预览不可用"));
            setLoading(false);
          }
          return;
        }
        const r = await bridge.exportReadPreview({ path: filePath });
        if (!alive) return;
        if (!r.ok) {
          setError(r.error);
          setText(fallbackMarkdown ?? "");
          setLoading(false);
          return;
        }
        if ("text" in r && typeof r.text === "string") {
          setText(r.text);
        } else {
          setText(fallbackMarkdown ?? "");
        }
        setLoading(false);
      })();
      return () => {
        alive = false;
      };
      // 故意不把 fallbackMarkdown 放进 deps：本地文件加载成功后父组件会经 onText 回写
      // extractedMd，若列入 deps 会反复触发预览 IPC。
      // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
    }, [bridge, filePath, t]);

    const headings = useMemo(() => parseMarkdownHeadings(text || ""), [text]);

    useEffect(() => {
      onTextRef.current?.(text || "");
    }, [text]);

    useEffect(() => {
      onTocRef.current?.(markdownHeadingsToToc(headings));
      onHeadingChangeRef.current?.(1, Math.max(1, headings.length));
    }, [headings]);

    const html = useMemo(() => {
      void katexGen;
      const raw = renderMarkdown(text || "");
      return injectStudyHeadingIds(raw, headings);
    }, [text, headings, katexGen]);

    useEffect(() => {
      const body = bodyRef.current;
      if (!body) return;
      unwrapStudyMarks(body);
      for (const hl of highlights ?? []) {
        wrapQuoteInRoot(body, hl.quote, `study-md-hl study-md-hl-${hl.color}`, {
          "data-study-hl-id": hl.id,
          title: hl.note || hl.quote,
        });
      }
      if (activeHighlightId) {
        body
          .querySelector(`mark.study-md-hl[data-study-hl-id="${cssEscape(activeHighlightId)}"]`)
          ?.classList.add("active");
      }
    }, [html, highlights, activeHighlightId]);

    const scrollToQuote = useCallback((quote: string) => {
      const body = bodyRef.current;
      if (!body || !quote.trim()) return;
      const marks = body.querySelectorAll("mark.study-md-hl");
      for (const mark of marks) {
        if ((mark.textContent ?? "").includes(quote.slice(0, 24))) {
          mark.scrollIntoView({ block: "center", behavior: "smooth" });
          return;
        }
      }
      // 无高亮 mark 时：临时包一层闪现
      if (wrapQuoteInRoot(body, quote, "study-md-hl study-md-hl-flash", { "data-study-flash": "1" })) {
        const flash = body.querySelector("mark[data-study-flash]");
        flash?.scrollIntoView({ block: "center", behavior: "smooth" });
        window.setTimeout(() => {
          const parent = flash?.parentNode;
          if (flash && parent) {
            while (flash.firstChild) parent.insertBefore(flash.firstChild, flash);
            parent.removeChild(flash);
            parent.normalize();
          }
        }, 2600);
      }
    }, []);

    useEffect(() => {
      if (!jumpRequest) return;
      // 搜索命中优先 quote；否则 headingId / page→h-N。依赖 html：id 注入完成后再跳。
      const syncActive = (headingId?: string, page?: number): void => {
        if (headingId) {
          const idx = headings.findIndex((h) => h.id === headingId);
          if (idx >= 0) onHeadingChangeRef.current?.(idx + 1, Math.max(1, headings.length));
          return;
        }
        if (typeof page === "number" && page >= 1) {
          onHeadingChangeRef.current?.(page, Math.max(1, headings.length));
        }
      };

      if (jumpRequest.quote) {
        if (jumpRequest.nonce === lastJumpNonce.current) return;
        lastJumpNonce.current = jumpRequest.nonce;
        scrollToQuote(jumpRequest.quote);
        syncActive(jumpRequest.headingId, jumpRequest.page);
        return;
      }

      const headingId =
        jumpRequest.headingId ??
        (typeof jumpRequest.page === "number" && jumpRequest.page >= 1
          ? `h-${jumpRequest.page - 1}`
          : null);
      if (!headingId) return;
      const el =
        bodyRef.current?.querySelector(`[data-study-heading="${cssEscape(headingId)}"]`) ??
        bodyRef.current?.querySelector(`#${cssEscape(headingId)}`);
      if (!el) return; // 等 html 带上 id 后本 effect 因 html 变化再跑
      if (jumpRequest.nonce === lastJumpNonce.current) return;
      lastJumpNonce.current = jumpRequest.nonce;
      el.scrollIntoView({ block: "start", behavior: "smooth" });
      syncActive(headingId, jumpRequest.page);
    }, [jumpRequest, headings, html, scrollToQuote]);

    useImperativeHandle(
      ref,
      () => ({
        searchText: async (query: string) => searchMarkdownText(text || "", query),
        getText: () => text || "",
      }),
      [text],
    );

    useEffect(() => {
      const pane = paneRef.current;
      if (!pane || headings.length === 0) return;
      if (typeof IntersectionObserver === "undefined") return;
      const obs = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((e) => e.isIntersecting)
            .map((e) => {
              const id = (e.target as HTMLElement).dataset.studyHeading ?? "";
              const idx = headings.findIndex((h) => h.id === id);
              return { idx, top: e.boundingClientRect.top };
            })
            .filter((x) => x.idx >= 0)
            .sort((a, b) => a.top - b.top);
          if (visible[0]) onHeadingChangeRef.current?.(visible[0].idx + 1, headings.length);
        },
        { root: pane, rootMargin: "-10% 0px -70% 0px", threshold: [0, 0.25, 0.5] },
      );
      for (const h of headings) {
        const el = bodyRef.current?.querySelector(`[data-study-heading="${h.id}"]`);
        if (el) obs.observe(el);
      }
      return () => obs.disconnect();
    }, [html, headings]);

    return (
      <div
        ref={paneRef}
        className="study-md-pane"
        data-testid="study-md-pane"
        onMouseUp={() => {
          const sel = window.getSelection();
          const raw = sel?.toString().trim() ?? "";
          if (!raw || !sel || sel.rangeCount === 0) {
            onSelection?.(null);
            return;
          }
          const range = sel.getRangeAt(0);
          const rect = range.getBoundingClientRect();
          onSelection?.({
            text: raw.slice(0, 2000),
            page: 1,
            rect: {
              top: rect.top,
              left: rect.left,
              bottom: rect.bottom,
              right: rect.right,
            },
          });
        }}
        onClick={(e) => {
          const mark = (e.target as HTMLElement | null)?.closest?.("mark.study-md-hl[data-study-hl-id]");
          if (!mark) return;
          const id = mark.getAttribute("data-study-hl-id");
          if (id) onHighlightClick?.(id);
        }}
      >
        {loading ? (
          <div className="study-pdf-status" role="status">
            {t("加载中…")}
          </div>
        ) : null}
        {error ? (
          <div className="study-pdf-status study-pdf-error" role="alert">
            {error}
          </div>
        ) : null}
        {!loading && !text ? (
          <p className="muted">{t("正文尚未就绪；后台仍在解析，可稍后再看或查看顶栏进度。")}</p>
        ) : null}
        <div
          ref={bodyRef}
          className="study-md-body markdown-body"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    );
  },
);
