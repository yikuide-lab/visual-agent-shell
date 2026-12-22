import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  Maximize2,
  Moon,
  Search,
  Sun,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../../i18n";
import { useStore } from "../../store";
import { normalizeForMatch, type PageTextItem } from "../../../shared/study-anno-relocate";
import {
  BLOCKS_MAX_PAGES,
  buildDocumentBlocks,
  describeBlockSelection,
  sectionRange,
  type BlockPageInput,
  type BlockRect,
  type HeadingHint,
  type StudyBlockSelection,
  type StudyTextBlock,
} from "../../../shared/study-blocks";
import {
  ATTACHMENT_KIND_LABEL,
  hitAttachment,
  type StudyAttachment,
  type StudyAttachmentRect,
} from "../../../shared/study-attachments";
import { buildBlockHandleLayer } from "./study-block-handles";
import { classifyPdfOpenError, studyDiag } from "../../../shared/study-diagnostics";
import {
  type AnnotatedPdfPageSnapshot,
  buildPdfPageColors,
  clampPageNumber,
  computeWheelScale,
  createSettledWidthScheduler,
  type SettledWidthScheduler,
  isSafePdfLinkUrl,
  type NormalizedRect,
  popNavHistory,
  pushNavHistory,
  quantizeStudyScale,
  readStudyBlockHandles,
  readStudyPdfTheme,
  readStudyProgress,
  readStudyScale,
  resolvePdfAssetUrls,
  searchPdfPages,
  staleScaleRatio,
  STUDY_PDF_MAX_SCALE,
  STUDY_PDF_MIN_SCALE,
  type StudyHighlightItem,
  type StudyNavEntry,
  type StudyPdfTheme,
  type StudySearchMatch,
  viewportRectToBox,
  writeStudyBlockHandles,
  writeStudyPdfTheme,
  writeStudyProgress,
  writeStudyScale,
} from "../../../shared/study-reader";

/** depth：Outline 中的层级（0 起，先序）；无 Outline 时来源于解析章节，缺省视为 0 */
export type StudyTocItem = { title: string; pageIndex: number; depth?: number };

/** PDF 附带信息：导出时写入 Info.ReaderNavigation 的类型清单（原样 JSON 字符串） */
export type StudyTocMeta = { readerNavigation?: string | null };

export type StudySelectionPayload = {
  text: string;
  page: number;
  rect?: { top: number; left: number; bottom: number; right: number };
  normRects?: NormalizedRect[];
  /** 由「段/节把柄」产生的选区（非原生文字选择） */
  block?: StudyBlockSelection;
};

/** remember：跳转前把当前位置压入返回栈（Cmd/Ctrl+[ 可回到原位置） */
export type StudyJumpRequest = {
  page: number;
  nonce: number;
  remember?: boolean;
  /** Markdown：滚到标题 id（`h-N`） */
  headingId?: string;
  /** Markdown：滚到含该引用的文本 */
  quote?: string;
  /** Markdown：源码字符偏移（搜索命中） */
  offset?: number;
};

export type StudyPdfViewerHandle = {
  capturePages: (pages?: number[]) => Promise<AnnotatedPdfPageSnapshot[]>;
  searchText: (query: string) => Promise<StudySearchMatch[]>;
  /** 取指定页的文字条目（归一化显示坐标，左上原点），用于批注重新定位；失败页不出现在结果里 */
  getPageTextItems: (pages: number[]) => Promise<Map<number, PageTextItem[]>>;
  /** 把指定页的归一化区域裁成 PNG data URL（按需渲染；失败返回 null）。图表/公式点击解释时才调用 */
  captureRegion: (page: number, rect: StudyAttachmentRect) => Promise<string | null>;
  /** 段/节文字块（id 形如 p3-s2），供图解来源定位；与把柄是否显示无关 */
  getTextBlocks: (page: number) => Promise<StudyTextBlock[]>;
  /** 在指定页查找原文摘录，返回命中文字的归一化矩形 */
  findQuoteRects: (page: number, quote: string) => Promise<BlockRect[]>;
};

type Props = {
  filePath: string;
  /** 双语重排等模式下保持挂载仅隐藏，避免导出批注 PDF 或切回原版时重解码 */
  hidden?: boolean;
  /** 分栏/侧栏拖动进行中：保持当前比例，松手并稳定后只适配一次 */
  layoutBusy?: boolean;
  onToc?: (items: StudyTocItem[], meta?: StudyTocMeta) => void;
  onPageChange?: (page: number, total: number) => void;
  onSelection?: (sel: StudySelectionPayload | null) => void;
  jumpRequest?: StudyJumpRequest | null;
  highlights?: StudyHighlightItem[];
  activeHighlightId?: string | null;
  onHighlightClick?: (id: string) => void;
  /** 图表/表格/公式区域：悬停显示低对比提示，点击回调（附点击位置，供弹出菜单定位） */
  regions?: StudyAttachment[];
  onRegionClick?: (att: StudyAttachment, at: { x: number; y: number }) => void;
  /** 目录/书签标题线索：确认标题并定层级 */
  headingHints?: readonly HeadingHint[];
  /** 当前由把柄选中的块 id（高亮用；由上层选区状态派生） */
  selectedBlockIds?: readonly string[];
};

type PdfJsModule = typeof import("pdfjs-dist");

/** 取一页的文字条目（归一化显示坐标，左上原点）与页面宽高比；失败返回 null。 */
async function extractPageItems(
  doc: PdfDocProxy,
  p: number,
  opts: { skipRotated?: boolean } = {},
): Promise<{ items: PageTextItem[]; aspect: number } | null> {
  try {
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items: PageTextItem[] = [];
    for (const it of tc.items) {
      if (!("str" in it) || typeof it.str !== "string" || !it.str.trim()) continue;
      const [e, f] = [it.transform[4] as number, it.transform[5] as number];
      if (opts.skipRotated) {
        // 竖排页边水印（如 arXiv 编号）等旋转文字不参与分段；页面自身旋转 90° 时以 b/a 互换判断
        const a = Math.abs(it.transform[0] as number);
        const b = Math.abs(it.transform[1] as number);
        const upright = vp.rotation % 180 === 0 ? b <= 0.2 * a : a <= 0.2 * b;
        if (!upright) continue;
      }
      const h = it.height || Math.abs(it.transform[3] as number) || 0;
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle([e, f, e + it.width, f + h]);
      const x0 = Math.min(x1, x2) / vp.width;
      const xe = Math.max(x1, x2) / vp.width;
      const y0 = Math.min(y1, y2) / vp.height;
      const ye = Math.max(y1, y2) / vp.height;
      if (![x0, xe, y0, ye].every(Number.isFinite)) continue;
      items.push({
        str: it.str,
        x0: Math.max(0, x0),
        y0: Math.max(0, y0),
        x1: Math.min(1, xe),
        y1: Math.min(1, ye),
      });
    }
    page.cleanup();
    return { items, aspect: vp.width / vp.height };
  } catch {
    return null;
  }
}
type PdfDocProxy = Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>;
type PdfRenderTask = { cancel: () => void; promise: Promise<void> };

let pdfjsPromise: Promise<PdfJsModule> | null = null;

async function loadPdfjs(): Promise<PdfJsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      try {
        const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      } catch {
        /* 测试环境可能无 worker */
      }
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const i = dataUrl.indexOf(",");
  const b64 = i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let n = 0; n < bin.length; n += 1) out[n] = bin.charCodeAt(n);
  return out;
}

/** 页内可被「新内容替换旧内容」的层：画布 / 文字层 / 链接注释层（批注高亮层独立维护）。 */
const PAGE_CONTENT_SELECTOR = ".study-pdf-canvas, .study-pdf-text-layer, .study-pdf-annotation-layer";

function pageContentEls(wrap: HTMLElement): HTMLElement[] {
  return Array.from(wrap.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.matches(PAGE_CONTENT_SELECTOR),
  );
}

function releaseCanvasEl(el: Element): void {
  if (el instanceof HTMLCanvasElement) {
    el.width = 0;
    el.height = 0;
  }
}

function releaseHostCanvases(host: HTMLElement): void {
  host.querySelectorAll("canvas").forEach(releaseCanvasEl);
}

/** 系统开启「减少动态效果」时，跳页/返回一律不使用平滑滚动。 */
function smoothScrollBehavior(smooth: boolean): ScrollBehavior {
  if (!smooth) return "auto";
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return reduced ? "auto" : "smooth";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

/**
 * 精简 PDF.js 页式阅读（借鉴 NeoRead 细节，保持轻量化边界）：
 * - 文档按 filePath 缓存，缩放/resize 不重复读盘解码；
 * - IntersectionObserver 懒渲染可视区及缓冲页 + DPR 封顶 + renderTask.cancel；
 * - ResizeObserver 自动页宽 + 缩放/重排保持当前阅读位置；
 * - Ctrl/Cmd+滚轮 / 快捷键缩放 + 页码跳转 + 文内搜索 + 阅读页码记忆。
 */
export const StudyPdfViewer = forwardRef<StudyPdfViewerHandle, Props>(function StudyPdfViewer(
  {
    filePath,
    hidden = false,
    layoutBusy = false,
    onToc,
    onPageChange,
    onSelection,
    jumpRequest,
    highlights,
    activeHighlightId,
    onHighlightClick,
    regions,
    onRegionClick,
    headingHints,
    selectedBlockIds,
  },
  ref,
) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const pdfjsRef = useRef<PdfJsModule | null>(null);
  const docRef = useRef<PdfDocProxy | null>(null);
  const pageSizesRef = useRef<Array<{ width: number; height: number }>>([]);
  const pageTextsRef = useRef<Map<number, string>>(new Map());
  const renderGen = useRef(0);
  const restoredForPathRef = useRef<string | null>(null);
  /** 当前页容器所属文档（filePath#docVersion）；变化才整体清空，否则复用页容器避免闪白 */
  const hostKeyRef = useRef<string>("");

  const locale = useLocale();
  const localeRef = useRef(locale);
  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);
  const [pwPrompt, setPwPrompt] = useState<{ incorrect: boolean } | null>(null);
  const [pwInput, setPwInput] = useState("");
  const pwUpdateRef = useRef<((pw: string) => void) | null>(null);
  const pwTaskRef = useRef<{ destroy: () => Promise<void> } | null>(null);
  const [docVersion, setDocVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  /** 用户缩放；null 表示按容器自动适合页宽 */
  const [userScale, setUserScaleState] = useState<number | null>(() => readStudyScale(filePath));
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  /** 用户主动缩放：量化到 1% 并按文档持久化；null = 回到自动页宽并清除记录。 */
  const setUserScale = useCallback((next: number | null) => {
    const v = next === null ? null : quantizeStudyScale(next);
    setUserScaleState(v);
    writeStudyScale(filePathRef.current, v);
  }, []);
  const [fitNonce, setFitNonce] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [displayScale, setDisplayScale] = useState(1);
  const displayScaleRef = useRef(1);
  useEffect(() => {
    displayScaleRef.current = displayScale;
  }, [displayScale]);

  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const currentPageRef = useRef(1);
  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  // 内链跳页历史栈（支持 Cmd/Ctrl+[ 返回原阅读位置）
  const navHistoryRef = useRef<StudyNavEntry[]>([]);
  const [canGoBack, setCanGoBack] = useState(false);

  const pushCurrentLocation = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    navHistoryRef.current = pushNavHistory(navHistoryRef.current, {
      page: currentPageRef.current,
      scrollTop: root.scrollTop,
    });
    setCanGoBack(navHistoryRef.current.length > 0);
  }, []);

  const goBackHistory = useCallback(() => {
    const { entry, rest } = popNavHistory(navHistoryRef.current);
    navHistoryRef.current = rest;
    setCanGoBack(rest.length > 0);
    if (!entry) return;
    const root = scrollRef.current;
    if (root) {
      root.scrollTo({ top: entry.scrollTop, behavior: smoothScrollBehavior(true) });
      setCurrentPage(entry.page);
      setPageInput(String(entry.page));
    }
  }, []);

  const pushCurrentLocationRef = useRef(pushCurrentLocation);
  const scrollToPageRef = useRef<(page: number, smooth?: boolean) => void>(() => {});

  // 文内搜索
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<StudySearchMatch[]>([]);
  const [searchIndex, setSearchIndex] = useState(0);

  // 段/节选择把柄：文字层 → 分栏分段 → 每段/每节前一个把柄，点击选中
  const [handlesOn, setHandlesOn] = useState(() => readStudyBlockHandles());
  const [pageInputs, setPageInputs] = useState<BlockPageInput[]>([]);
  const blocks: StudyTextBlock[] = useMemo(
    () => (handlesOn && pageInputs.length > 0 ? buildDocumentBlocks(pageInputs, headingHints ?? []) : []),
    [handlesOn, pageInputs, headingHints],
  );
  const blocksRef = useRef<StudyTextBlock[]>([]);
  blocksRef.current = blocks;
  const headingHintsRef = useRef<readonly HeadingHint[]>([]);
  headingHintsRef.current = headingHints ?? [];
  const blockElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const anchorBlockRef = useRef<number | null>(null);
  const previewIdsRef = useRef<string[]>([]);
  const selectedBlockIdsRef = useRef<readonly string[]>([]);
  selectedBlockIdsRef.current = selectedBlockIds ?? [];

  // 对象级 PDF 主题（light / sepia / dark，配合 pdfjs-dist 补丁）
  const [pdfTheme, setPdfTheme] = useState<StudyPdfTheme>(() => readStudyPdfTheme());
  const cyclePdfTheme = useCallback(() => {
    setPdfTheme((prev) => {
      const next: StudyPdfTheme =
        prev === "light" ? "sepia" : prev === "sepia" ? "dark" : "light";
      writeStudyPdfTheme(next);
      return next;
    });
  }, []);

  const scrollToPage = useCallback((page: number, smooth = true): boolean => {
    const root = scrollRef.current;
    if (!root) return false;
    const target = clampPageNumber(page, pageSizesRef.current.length || pageCount || 1);
    const el = root.querySelector<HTMLElement>(`[data-study-page="${target}"]`);
    if (el) {
      el.scrollIntoView({ behavior: smoothScrollBehavior(smooth), block: "start" });
      setCurrentPage(target);
      setPageInput(String(target));
      return true;
    }
    return false;
  }, [pageCount]);

  useImperativeHandle(
    ref,
    () => ({
      capturePages: async (requestedPages?: number[]): Promise<AnnotatedPdfPageSnapshot[]> => {
        const doc = docRef.current;
        const snapshots: AnnotatedPdfPageSnapshot[] = [];
        if (doc) {
          const targetPages =
            requestedPages && requestedPages.length > 0
              ? [...new Set(requestedPages.map((p) => clampPageNumber(p, doc.numPages)))].sort(
                  (a, b) => a - b,
                )
              : Array.from(
                  scrollRef.current?.querySelectorAll<HTMLElement>("[data-study-page]") ?? [],
                )
                  .filter((el) => {
                    const c = el.querySelector<HTMLCanvasElement>("canvas");
                    return Boolean(c && c.width > 0 && c.height > 0);
                  })
                  .map((el) => Number(el.dataset.studyPage))
                  .filter((p) => Number.isInteger(p) && p >= 1);

          for (const p of targetPages) {
            try {
              const page = await doc.getPage(p);
              const vp = page.getViewport({ scale: 1.35 });
              const c = document.createElement("canvas");
              c.width = Math.max(1, Math.floor(vp.width));
              c.height = Math.max(1, Math.floor(vp.height));
              const ctx = c.getContext("2d");
              if (!ctx) continue;
              const task = page.render({ canvasContext: ctx, viewport: vp }) as PdfRenderTask;
              await task.promise;
              const dataUrl = c.toDataURL("image/png");
              snapshots.push({ page: p, dataUrl, width: c.width, height: c.height });
              c.width = 0;
              c.height = 0;
            } catch {
              /* ignore single page capture failure */
            }
          }
        }
        return snapshots;
      },
      async captureRegion(page: number, rect: StudyAttachmentRect): Promise<string | null> {
        const doc = docRef.current;
        if (!doc || page < 1 || page > doc.numPages) return null;
        try {
          const pg = await doc.getPage(page);
          const base = pg.getViewport({ scale: 1 });
          // 目标：裁切后长边约 1600px，且整页画布不超过 ~4200px，兼顾清晰度与内存
          const rw = Math.max(0.02, rect.x1 - rect.x0) * base.width;
          const rh = Math.max(0.02, rect.y1 - rect.y0) * base.height;
          const scale = Math.min(4200 / Math.max(base.width, base.height), Math.max(1.5, 1600 / Math.max(rw, rh)));
          const vp = pg.getViewport({ scale });
          const full = document.createElement("canvas");
          full.width = Math.max(1, Math.floor(vp.width));
          full.height = Math.max(1, Math.floor(vp.height));
          const fctx = full.getContext("2d");
          if (!fctx) return null;
          await (pg.render({ canvasContext: fctx, viewport: vp }) as PdfRenderTask).promise;
          const sx = Math.floor(rect.x0 * full.width);
          const sy = Math.floor(rect.y0 * full.height);
          const sw = Math.max(1, Math.min(full.width - sx, Math.ceil((rect.x1 - rect.x0) * full.width)));
          const sh = Math.max(1, Math.min(full.height - sy, Math.ceil((rect.y1 - rect.y0) * full.height)));
          const crop = document.createElement("canvas");
          crop.width = sw;
          crop.height = sh;
          crop.getContext("2d")?.drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
          const url = crop.toDataURL("image/png");
          full.width = 0;
          full.height = 0;
          crop.width = 0;
          crop.height = 0;
          return url;
        } catch {
          return null;
        }
      },
      async getTextBlocks(page: number): Promise<StudyTextBlock[]> {
        const known = blocksRef.current.filter((b) => b.page === page);
        if (known.length > 0) return known;
        const doc = docRef.current;
        if (!doc || page < 1 || page > doc.numPages) return [];
        const got = await extractPageItems(doc, page, { skipRotated: true });
        if (!got || !(got.aspect > 0)) return [];
        return buildDocumentBlocks([{ page, items: got.items, aspect: got.aspect }], headingHintsRef.current).filter(
          (b) => b.page === page,
        );
      },
      async findQuoteRects(page: number, quote: string) {
        const doc = docRef.current;
        const needle = normalizeForMatch(quote).slice(0, 80);
        if (!doc || needle.length < 4 || page < 1 || page > doc.numPages) return [];
        const got = await extractPageItems(doc, page);
        if (!got) return [];
        let joined = "";
        const spans: Array<{ start: number; end: number; item: PageTextItem }> = [];
        for (const item of got.items) {
          const s = normalizeForMatch(item.str);
          if (!s) continue;
          spans.push({ start: joined.length, end: joined.length + s.length, item });
          joined += s;
        }
        const at = joined.indexOf(needle);
        if (at < 0) return [];
        const end = at + needle.length;
        return spans
          .filter((sp) => sp.end > at && sp.start < end)
          .map((sp) => ({ x0: sp.item.x0, y0: sp.item.y0, x1: sp.item.x1, y1: sp.item.y1 }))
          .slice(0, 12);
      },
      async getPageTextItems(pages: number[]) {
        const out = new Map<number, PageTextItem[]>();
        const doc = docRef.current;
        if (!doc) return out;
        for (const p of [...new Set(pages)].filter((n) => n >= 1 && n <= doc.numPages)) {
          // 单页失败：不返回该页，调用方不会改动其批注
          const got = await extractPageItems(doc, p);
          if (got) out.set(p, got.items);
        }
        return out;
      },
      async searchText(query?: string) {
        const q = (query ?? "").trim();
        if (!q) return [];
        const doc = docRef.current;
        if (doc) {
          for (let p = 1; p <= doc.numPages; p += 1) {
            if (pageTextsRef.current.has(p)) continue;
            try {
              const page = await doc.getPage(p);
              const tc = await page.getTextContent();
              const joined = tc.items
                .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
                .join(" ");
              pageTextsRef.current.set(p, joined);
            } catch {
              pageTextsRef.current.set(p, "");
            }
          }
        }
        return searchPdfPages(pageTextsRef.current, q);
      },
    }),
    [],
  );

  useEffect(() => {
    pushCurrentLocationRef.current = pushCurrentLocation;
    scrollToPageRef.current = scrollToPage;
  }, [pushCurrentLocation, scrollToPage]);

  const reportSelection = useCallback(() => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? "";
    if (!text || !scrollRef.current?.contains(sel?.anchorNode ?? null)) {
      onSelection?.(null);
      return;
    }
    let page = currentPage;
    const node = sel?.anchorNode;
    const el = node instanceof Element ? node : (node?.parentElement ?? null);
    const pageEl = el?.closest?.("[data-study-page]") as HTMLElement | null;
    if (pageEl?.dataset.studyPage) {
      page = Number(pageEl.dataset.studyPage) || page;
    }
    let rect: StudySelectionPayload["rect"];
    let normRects: NormalizedRect[] | undefined;
    try {
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const r = range.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) {
          rect = { top: r.top, left: r.left, bottom: r.bottom, right: r.right };
        }
        if (pageEl) {
          const pRect = pageEl.getBoundingClientRect();
          if (pRect.width > 0 && pRect.height > 0) {
            const collected: NormalizedRect[] = [];
            for (const cr of Array.from(range.getClientRects())) {
              if (cr.width < 2 || cr.height < 2) continue;
              const x0 = Math.min(1, Math.max(0, (cr.left - pRect.left) / pRect.width));
              const y0 = Math.min(1, Math.max(0, (cr.top - pRect.top) / pRect.height));
              const x1 = Math.min(1, Math.max(0, (cr.right - pRect.left) / pRect.width));
              const y1 = Math.min(1, Math.max(0, (cr.bottom - pRect.top) / pRect.height));
              if (x1 - x0 > 0.002 && y1 - y0 > 0.002) {
                collected.push({ x0, y0, x1, y1 });
              }
            }
            if (collected.length > 0) normRects = collected.slice(0, 12);
          }
        }
      }
    } catch {
      /* ignore range rect */
    }
    onSelection?.({ text: text.slice(0, 2000), page, rect, normRects });
  }, [currentPage, onSelection]);

  // 滚动同步当前页 + 防抖持久化阅读页码
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    let saveTimer: number | null = null;
    const onScroll = (): void => {
      const pages = root.querySelectorAll<HTMLElement>("[data-study-page]");
      if (!pages.length) return;
      const mid = root.scrollTop + root.clientHeight * 0.3;
      let best = 1;
      pages.forEach((p) => {
        if (p.offsetTop <= mid) best = Number(p.dataset.studyPage) || best;
      });
      setCurrentPage(best);
      setPageInput(String(best));
      onPageChange?.(best, pages.length);
      if (saveTimer !== null) window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => writeStudyProgress(filePath, best), 350);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      if (saveTimer !== null) window.clearTimeout(saveTimer);
    };
  }, [filePath, onPageChange, pageCount]);

  // 外部跳页请求（使用 nonce 保证同页重复点击也能跳转；若页面尚未挂载则挂起待渲染完成后应用）
  const jumpRequestRef = useRef(jumpRequest);
  const appliedJumpNonceRef = useRef(0);
  jumpRequestRef.current = jumpRequest;

  useEffect(() => {
    if (hidden || !jumpRequest || jumpRequest.page < 1) return;
    if (jumpRequest.nonce === appliedJumpNonceRef.current) return;
    if (jumpRequest.remember) pushCurrentLocationRef.current();
    if (scrollToPage(jumpRequest.page, true)) {
      appliedJumpNonceRef.current = jumpRequest.nonce;
    }
  }, [hidden, jumpRequest, scrollToPage]);

  // ResizeObserver：窗口缩放/切换侧栏后重算页宽。拖动分栏期间保持比例，松手并稳定 120ms 后只适配一次
  const layoutBusyRef = useRef(layoutBusy);
  layoutBusyRef.current = layoutBusy;
  const widthSchedulerRef = useRef<SettledWidthScheduler | null>(null);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const scheduler = createSettledWidthScheduler({
      initialWidth: root.clientWidth,
      apply: setContainerWidth,
    });
    scheduler.setBusy(layoutBusyRef.current);
    widthSchedulerRef.current = scheduler;
    const ro = new ResizeObserver((entries) => {
      scheduler.push(entries[0]?.contentRect.width ?? root.clientWidth);
    });
    ro.observe(root);
    return () => {
      ro.disconnect();
      scheduler.cancel();
      if (widthSchedulerRef.current === scheduler) widthSchedulerRef.current = null;
    };
  }, []);
  useEffect(() => {
    widthSchedulerRef.current?.setBusy(layoutBusy);
  }, [layoutBusy]);

  // Ctrl/Cmd + 滚轮缩放
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const next = computeWheelScale(displayScaleRef.current, e.deltaY, e.deltaMode, root.clientHeight);
      setUserScale(next);
    };
    root.addEventListener("wheel", onWheel, { passive: false });
    return () => root.removeEventListener("wheel", onWheel);
  }, [setUserScale]);

  // 键盘快捷键：Ctrl/Cmd + +/-/0 缩放、Ctrl/Cmd + F 文内搜索、Escape 清选区/关搜索
  useEffect(() => {
    if (hidden) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen(true);
        window.requestAnimationFrame(() => searchInputRef.current?.focus());
        return;
      }
      if (e.key === "Escape") {
        if (searchOpen) {
          setSearchOpen(false);
          setSearchQuery("");
          setSearchMatches([]);
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && scrollRef.current?.contains(sel.anchorNode)) {
          sel.removeAllRanges();
          onSelection?.(null);
        } else if (selectedBlockIdsRef.current.length > 0) {
          onSelection?.(null);
        }
        return;
      }
      if (!mod || isEditableTarget(e.target)) return;
      if (e.key === "[") {
        if (navHistoryRef.current.length > 0) {
          e.preventDefault();
          goBackHistory();
        }
        return;
      }
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        setUserScale(
          Math.min(STUDY_PDF_MAX_SCALE, Math.round(displayScaleRef.current * 1.1 * 100) / 100),
        );
      } else if (e.key === "-") {
        e.preventDefault();
        setUserScale(
          Math.max(STUDY_PDF_MIN_SCALE, Math.round((displayScaleRef.current / 1.1) * 100) / 100),
        );
      } else if (e.key === "0") {
        e.preventDefault();
        setUserScale(null);
        setFitNonce((n) => n + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hidden, searchOpen, onSelection, goBackHistory, setUserScale]);

  // 第一步：按 filePath 加载并缓存 PDF 文档与基础页尺寸（缩放/resize 不重复解码）
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setUserScaleState(readStudyScale(filePath));
    setPageCount(0);
    setCurrentPage(1);
    setPageInput("1");
    setSearchMatches([]);
    setSearchIndex(0);
    pageSizesRef.current = [];
    pageTextsRef.current.clear();
    restoredForPathRef.current = null;
    navHistoryRef.current = [];
    setCanGoBack(false);

    let loadedDoc: PdfDocProxy | null = null;

    void (async () => {
      let data: Uint8Array;
      if (bridge?.studyReadPdf) {
        // 原始字节直传（不经 base64，上限 300 MB）
        const r = await bridge.studyReadPdf({ path: filePath });
        if (cancelled) return;
        if (!r.ok) {
          setError(translateNotice(localeRef.current, r.error));
          setLoading(false);
          return;
        }
        data = r.bytes;
      } else if (bridge?.exportReadPreview) {
        const r = await bridge.exportReadPreview({ path: filePath });
        if (cancelled) return;
        if (!r.ok || !("dataUrl" in r) || !r.dataUrl) {
          setError(!r.ok ? translateNotice(localeRef.current, r.error) : t("无法加载 PDF"));
          setLoading(false);
          return;
        }
        data = dataUrlToUint8Array(r.dataUrl);
      } else {
        setError(t("预览不可用"));
        setLoading(false);
        return;
      }
      try {
        const pdfjs = await loadPdfjs();
        const assetUrls = resolvePdfAssetUrls();
        const task = pdfjs.getDocument({
          data,
          ...assetUrls,
        });
        // 密码 PDF：弹出口令输入；错误口令可重试；取消则给出明确错误
        task.onPassword = (updatePassword: (pw: string) => void, reason: number) => {
          pwUpdateRef.current = updatePassword;
          pwTaskRef.current = task;
          setPwPrompt({ incorrect: reason === 2 });
          setLoading(false);
        };
        const doc = await task.promise;
        pwUpdateRef.current = null;
        pwTaskRef.current = null;
        setPwPrompt(null);
        setLoading(true);
        if (cancelled) {
          await doc.destroy();
          return;
        }
        loadedDoc = doc;
        pdfjsRef.current = pdfjs;
        docRef.current = doc;

        const sizes: Array<{ width: number; height: number }> = [];
        for (let p = 1; p <= doc.numPages; p += 1) {
          const page = await doc.getPage(p);
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1 });
          sizes.push({ width: vp.width, height: vp.height });
          page.cleanup();
          // 超大文档：每 40 页让出主线程，避免界面卡死
          if (p % 40 === 0) await new Promise<void>((r) => window.setTimeout(r, 0));
        }
        pageSizesRef.current = sizes;
        setPageCount(doc.numPages);
        onPageChange?.(1, doc.numPages);

        try {
          const outline = await doc.getOutline();
          const items: StudyTocItem[] = [];
          if (outline?.length) {
            const stack = outline.map((n) => ({ n, depth: 0 }));
            while (stack.length) {
              const { n, depth } = stack.shift()!;
              const title = String(n.title ?? "").trim();
              let pageIndex = 1;
              try {
                if (n.dest) {
                  const dest =
                    typeof n.dest === "string" ? await doc.getDestination(n.dest) : n.dest;
                  if (Array.isArray(dest) && dest[0]) {
                    const idx = await doc.getPageIndex(
                      dest[0] as Parameters<typeof doc.getPageIndex>[0],
                    );
                    pageIndex = idx + 1;
                  }
                }
              } catch {
                /* ignore dest */
              }
              if (title) items.push({ title, pageIndex, depth });
              if (n.items?.length) stack.unshift(...n.items.map((child) => ({ n: child, depth: depth + 1 })));
            }
          }
          let readerNavigation: string | null = null;
          try {
            const md = await doc.getMetadata();
            const custom = (md.info as { Custom?: Record<string, unknown> } | undefined)?.Custom;
            const v = custom?.ReaderNavigation;
            if (typeof v === "string") readerNavigation = v;
          } catch {
            /* 无元数据：保持默认类型 */
          }
          onToc?.(items, { readerNavigation });
        } catch {
          onToc?.([]);
        }

        if (!cancelled) {
          setLoading(false);
          setDocVersion((v) => v + 1);
        }
      } catch (err) {
        if (!cancelled) {
          studyDiag.record("pdf.open.failed", { reason: classifyPdfOpenError(err) });
          pwUpdateRef.current = null;
          pwTaskRef.current = null;
          setPwPrompt(null);
          setError(
            (err as { name?: string } | null)?.name === "PasswordException"
              ? t("该 PDF 已加密，需要密码才能打开")
              : String((err as Error)?.message ?? err),
          );
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (docRef.current === loadedDoc) docRef.current = null;
      if (loadedDoc) void loadedDoc.destroy();
      void pwTaskRef.current?.destroy();
      pwTaskRef.current = null;
      pwUpdateRef.current = null;
    };
  }, [bridge, filePath, onToc, onPageChange, t]);

  // 第二步：排版占位 + 懒渲染可视区页面 + 缩放/resize 保持视口锚点
  useEffect(() => {
    const doc = docRef.current;
    const pdfjs = pdfjsRef.current;
    const host = scrollRef.current;
    const sizes = pageSizesRef.current;
    if (!doc || !pdfjs || !host || sizes.length === 0) return;

    let cancelled = false;
    const gen = ++renderGen.current;
    const activeTasks = new Set<PdfRenderTask>();
    const renderedPages = new Set<number>();

    // 换文档才整体清空；同一文档的缩放/主题/resize 复用页容器，旧内容保留到新内容绘制完成（不闪白）
    const hostKey = `${filePath}#${docVersion}`;
    if (hostKeyRef.current !== hostKey) {
      releaseHostCanvases(host);
      host.innerHTML = "";
      hostKeyRef.current = hostKey;
    }

    // 记录重排前的视口锚点（页码 + 页内偏移比例）；若有未消费的外部跳页请求则优先定位到该页
    let anchorPage = 1;
    let anchorRatio = 0;
    const pendingJump = jumpRequestRef.current;
    const hasPendingJump =
      Boolean(pendingJump && pendingJump.page >= 1 && pendingJump.nonce !== appliedJumpNonceRef.current);
    const existingPages = host.querySelectorAll<HTMLElement>("[data-study-page]");
    if (hasPendingJump && pendingJump) {
      anchorPage = clampPageNumber(pendingJump.page, sizes.length);
      anchorRatio = 0;
      appliedJumpNonceRef.current = pendingJump.nonce;
      restoredForPathRef.current = filePath;
    } else if (existingPages.length > 0) {
      const topY = host.scrollTop + 16;
      existingPages.forEach((el) => {
        if (el.offsetTop <= topY) {
          anchorPage = Number(el.dataset.studyPage) || anchorPage;
          const h = el.offsetHeight || 1;
          anchorRatio = Math.max(0, Math.min(1, (topY - el.offsetTop) / h));
        }
      });
    } else if (restoredForPathRef.current !== filePath) {
      const saved = readStudyProgress(filePath);
      if (saved && saved <= sizes.length) {
        anchorPage = saved;
        anchorRatio = 0;
      }
      restoredForPathRef.current = filePath;
    }

    const baseWidth = sizes[0]?.width ?? 600;
    const avail = Math.max(240, (host.clientWidth || containerWidth || 640) - 32);
    const fit = baseWidth > 0 ? avail / baseWidth : 1;
    // 量化到 1%：相同倍率不重复重绘，画布与字层共用同一 scale
    const renderScale = quantizeStudyScale(userScale ?? Math.min(1.35, Math.max(0.55, fit)));
    setDisplayScale(renderScale);

    const outputScale = Math.min(2, window.devicePixelRatio || 1);
    const renderKey = `${renderScale.toFixed(2)}|${pdfTheme}|${outputScale}`;
    const pageColors = buildPdfPageColors(pdfTheme);

    const pageWraps = new Map<number, HTMLDivElement>();
    const existingWraps = new Map<number, HTMLDivElement>();
    existingPages.forEach((el) => existingWraps.set(Number(el.dataset.studyPage), el as HTMLDivElement));
    if (existingWraps.size !== sizes.length) {
      releaseHostCanvases(host);
      host.innerHTML = "";
      existingWraps.clear();
    }
    for (let p = 1; p <= sizes.length; p += 1) {
      const sz = sizes[p - 1]!;
      const cssW = Math.floor(sz.width * renderScale);
      const cssH = Math.floor(sz.height * renderScale);
      let wrap = existingWraps.get(p);
      if (!wrap) {
        wrap = document.createElement("div");
        wrap.className = "study-pdf-page";
        wrap.dataset.studyPage = String(p);
        host.appendChild(wrap);
      }
      wrap.style.width = `${cssW}px`;
      wrap.style.height = `${cssH}px`;
      wrap.style.background = pageColors?.background ?? "";
      pageWraps.set(p, wrap);
      // 旧内容（上一倍率/主题）整体按比例临时缩放，直到新内容绘制完成后替换
      const contentScale = Number(wrap.dataset.renderScale);
      if (wrap.dataset.renderKey && wrap.dataset.renderKey !== renderKey && contentScale > 0) {
        const ratio = staleScaleRatio(renderScale, contentScale);
        for (const el of pageContentEls(wrap)) {
          el.style.transformOrigin = "0 0";
          el.style.transform = ratio === 1 ? "" : `scale(${ratio})`;
        }
      }
    }

    // 恢复滚动位置（避免缩放或切侧栏跳回第 1 页）
    const anchorEl = pageWraps.get(anchorPage);
    if (anchorEl && (anchorPage > 1 || anchorRatio > 0)) {
      host.scrollTop = Math.max(0, anchorEl.offsetTop + anchorEl.offsetHeight * anchorRatio - 16);
      setCurrentPage(anchorPage);
      setPageInput(String(anchorPage));
    }

    const renderPage = async (p: number): Promise<void> => {
      if (cancelled || gen !== renderGen.current || renderedPages.has(p)) return;
      const wrap = pageWraps.get(p);
      if (!wrap) return;
      renderedPages.add(p);
      // 同倍率同主题已是最新内容：无需重绘
      if (wrap.dataset.renderKey === renderKey) return;

      // 新内容先以 hidden 暂存；全部完成后才替换旧内容，取消/失败则丢弃并保留旧内容
      const staged: HTMLElement[] = [];
      let committed = false;
      const stage = <T extends HTMLElement>(el: T): T => {
        el.style.visibility = "hidden";
        staged.push(el);
        wrap.appendChild(el);
        return el;
      };

      try {
        const page = await doc.getPage(p);
        if (cancelled || gen !== renderGen.current) return;
        const viewport = page.getViewport({ scale: renderScale });
        const cssW = Math.floor(viewport.width);
        const cssH = Math.floor(viewport.height);

        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        canvas.width = Math.floor(cssW * outputScale);
        canvas.height = Math.floor(cssH * outputScale);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        canvas.className = "study-pdf-canvas";
        stage(canvas);

        const textLayerDiv = document.createElement("div");
        textLayerDiv.className = "textLayer study-pdf-text-layer";
        textLayerDiv.style.width = `${cssW}px`;
        textLayerDiv.style.height = `${cssH}px`;
        textLayerDiv.style.setProperty("--scale-factor", String(renderScale));
        textLayerDiv.style.setProperty("--total-scale-factor", String(renderScale));
        stage(textLayerDiv);

        if (ctx) {
          const transform =
            outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
          const renderParams = {
            canvasContext: ctx,
            viewport,
            ...(transform ? { transform } : {}),
            ...(pageColors ? { pageColors } : {}),
          } as Parameters<typeof page.render>[0];
          const task = page.render(renderParams) as PdfRenderTask;
          activeTasks.add(task);
          try {
            await task.promise;
          } finally {
            activeTasks.delete(task);
          }
        }
        if (cancelled || gen !== renderGen.current) return;

        try {
          const textContent = await page.getTextContent();
          if (cancelled || gen !== renderGen.current) return;
          if (!pageTextsRef.current.has(p)) {
            const joined = textContent.items
              .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
              .join(" ");
            pageTextsRef.current.set(p, joined);
          }
          const layer = new pdfjs.TextLayer({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport,
          });
          await layer.render();
        } catch {
          /* text layer optional */
          studyDiag.recordOnce(`${filePath}#${docVersion}`, "pdf.render.failed", {
            layer: "textLayer",
            path: "staged",
            theme: pdfTheme,
          });
        }

        // PDF 链接注释层（外链安全拦截 + 内链跳页并记录返回历史）
        try {
          const annos = await page.getAnnotations({ intent: "display" });
          if (cancelled || gen !== renderGen.current) return;
          const linkAnnos = annos.filter(
            (a: Record<string, unknown>) =>
              a && a.subtype === "Link" && Array.isArray(a.rect) && a.rect.length === 4,
          );
          if (linkAnnos.length > 0) {
            const annoLayer = document.createElement("div");
            annoLayer.className = "study-pdf-annotation-layer";
            annoLayer.style.width = `${cssW}px`;
            annoLayer.style.height = `${cssH}px`;
            for (const raw of linkAnnos as Array<Record<string, unknown>>) {
              const vpRect = viewport.convertToViewportRectangle(
                raw.rect as [number, number, number, number],
              ) as [number, number, number, number];
              const box = viewportRectToBox(vpRect);
              if (box.width < 2 || box.height < 2) continue;

              const a = document.createElement("a");
              a.className = "study-pdf-link-anno";
              a.style.left = `${box.left}px`;
              a.style.top = `${box.top}px`;
              a.style.width = `${box.width}px`;
              a.style.height = `${box.height}px`;

              const rawUrl = typeof raw.url === "string" ? raw.url : typeof raw.unsafeUrl === "string" ? raw.unsafeUrl : "";
              if (rawUrl) {
                if (!isSafePdfLinkUrl(rawUrl)) continue;
                a.href = rawUrl;
                a.title = rawUrl;
                a.rel = "noopener noreferrer";
                a.addEventListener("click", (ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  window.open(rawUrl, "_blank", "noopener,noreferrer");
                });
              } else if (raw.dest) {
                a.href = "#";
                a.addEventListener("click", (ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  void (async () => {
                    try {
                      const dest =
                        typeof raw.dest === "string"
                          ? await doc.getDestination(raw.dest)
                          : raw.dest;
                      if (Array.isArray(dest) && dest[0]) {
                        const idx = await doc.getPageIndex(
                          dest[0] as Parameters<typeof doc.getPageIndex>[0],
                        );
                        pushCurrentLocationRef.current();
                        scrollToPageRef.current(idx + 1, true);
                      }
                    } catch {
                      /* ignore invalid internal dest */
                    }
                  })();
                });
              } else {
                continue;
              }
              annoLayer.appendChild(a);
            }
            if (annoLayer.childElementCount > 0) stage(annoLayer);
          }
        } catch {
          /* annotation layer optional */
        }
        if (cancelled || gen !== renderGen.current) return;

        // 提交：移除旧内容并显示新内容（单帧完成，无空白间隙）
        for (const old of pageContentEls(wrap)) {
          if (staged.includes(old)) continue;
          releaseCanvasEl(old);
          old.remove();
        }
        for (const el of staged) el.style.visibility = "";
        wrap.dataset.renderKey = renderKey;
        wrap.dataset.renderScale = String(renderScale);
        committed = true;
      } catch (err) {
        /* render cancelled or failed：保留旧内容；真实失败每个阅读实例只记一次（仅图层/路径枚举，无内容无路径） */
        if ((err as { name?: string } | null)?.name !== "RenderingCancelledException" && !cancelled) {
          studyDiag.recordOnce(`${filePath}#${docVersion}`, "pdf.render.failed", {
            layer: "canvas",
            path: "staged",
            theme: pdfTheme,
          });
        }
      } finally {
        if (!committed) {
          for (const el of staged) {
            releaseCanvasEl(el);
            el.remove();
          }
        }
      }
    };

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const p = Number((entry.target as HTMLElement).dataset.studyPage);
            if (p >= 1) void renderPage(p);
          }
        },
        { root: host, rootMargin: "600px 0px" },
      );
      pageWraps.forEach((wrap) => io!.observe(wrap));
      // 立即渲染锚点页及相邻页，不等 observer 首帧
      void renderPage(anchorPage);
      if (anchorPage + 1 <= sizes.length) void renderPage(anchorPage + 1);
      if (anchorPage - 1 >= 1) void renderPage(anchorPage - 1);
    } else {
      for (let p = 1; p <= sizes.length; p += 1) void renderPage(p);
    }

    return () => {
      cancelled = true;
      io?.disconnect();
      activeTasks.forEach((task) => {
        try {
          task.cancel();
        } catch {
          /* ignore */
        }
      });
      activeTasks.clear();
    };
  }, [docVersion, userScale, fitNonce, containerWidth, filePath, pdfTheme]);

  // 持久化批注高亮层（按归一化坐标叠加在对应页面上；点击反查右侧批注）
  useEffect(() => {
    const host = scrollRef.current;
    if (!host) return;
    const byPage = new Map<number, StudyHighlightItem[]>();
    for (const h of highlights ?? []) {
      const list = byPage.get(h.page) ?? [];
      list.push(h);
      byPage.set(h.page, list);
    }
    const pageEls = host.querySelectorAll<HTMLElement>("[data-study-page]");
    pageEls.forEach((wrap) => {
      wrap.querySelectorAll(".study-pdf-highlight-layer").forEach((el) => el.remove());
      const p = Number(wrap.dataset.studyPage);
      const list = byPage.get(p);
      if (!list?.length) return;
      const layer = document.createElement("div");
      layer.className = "study-pdf-highlight-layer";
      for (const item of list) {
        const isActive = item.id === activeHighlightId;
        item.rects.forEach((r, idx) => {
          const mark = document.createElement("div");
          mark.className = `study-pdf-highlight-rect${isActive ? " active" : ""}${item.id.startsWith("flash-") ? " flash" : ""}${item.id === "hover-source" ? " hover-source" : ""}`;
          mark.dataset.highlightId = item.id;
          mark.dataset.color = item.color ?? "yellow";
          mark.style.left = `${(r.x0 * 100).toFixed(3)}%`;
          mark.style.top = `${(r.y0 * 100).toFixed(3)}%`;
          mark.style.width = `${((r.x1 - r.x0) * 100).toFixed(3)}%`;
          mark.style.height = `${((r.y1 - r.y0) * 100).toFixed(3)}%`;
          if (idx === 0 && item.note) mark.title = item.note.slice(0, 120);
          layer.appendChild(mark);
        });
      }
      wrap.appendChild(layer);
    });
  }, [highlights, activeHighlightId, docVersion, userScale, fitNonce, containerWidth, pdfTheme]);

  // 图表/表格/公式区域层：默认几乎不可见，悬停时显示低对比轮廓与类型提示
  useEffect(() => {
    const host = scrollRef.current;
    if (!host) return;
    const byPage = new Map<number, StudyAttachment[]>();
    for (const a of regions ?? []) {
      const list = byPage.get(a.page) ?? [];
      list.push(a);
      byPage.set(a.page, list);
    }
    host.querySelectorAll<HTMLElement>("[data-study-page]").forEach((wrap) => {
      wrap.querySelectorAll(".study-pdf-region-layer").forEach((el) => el.remove());
      const list = byPage.get(Number(wrap.dataset.studyPage));
      if (!list?.length) return;
      const layer = document.createElement("div");
      layer.className = "study-pdf-region-layer";
      for (const a of list) {
        const box = document.createElement("div");
        box.className = "study-pdf-region";
        box.dataset.regionId = a.id;
        box.dataset.kind = a.kind;
        box.dataset.label = t(ATTACHMENT_KIND_LABEL[a.kind]);
        box.style.left = `${(a.rect.x0 * 100).toFixed(3)}%`;
        box.style.top = `${(a.rect.y0 * 100).toFixed(3)}%`;
        box.style.width = `${((a.rect.x1 - a.rect.x0) * 100).toFixed(3)}%`;
        box.style.height = `${((a.rect.y1 - a.rect.y0) * 100).toFixed(3)}%`;
        layer.appendChild(box);
      }
      wrap.appendChild(layer);
    });
  }, [regions, docVersion, userScale, fitNonce, containerWidth, pdfTheme, t]);

  // 把柄：文档加载后在后台读取各页文字层（分批让出主线程）；关闭把柄时不读取
  useEffect(() => {
    const doc = docRef.current;
    if (!handlesOn || docVersion === 0 || !doc) {
      setPageInputs([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const total = Math.min(doc.numPages, BLOCKS_MAX_PAGES);
      const acc: BlockPageInput[] = [];
      for (let p = 1; p <= total; p += 1) {
        if (cancelled || docRef.current !== doc) return;
        const got = await extractPageItems(doc, p, { skipRotated: true });
        if (got && got.aspect > 0) acc.push({ page: p, items: got.items, aspect: got.aspect });
        if (p % 4 === 0) await new Promise<void>((r) => window.setTimeout(r, 0));
      }
      if (!cancelled && docRef.current === doc) setPageInputs(acc);
    })();
    return () => {
      cancelled = true;
    };
  }, [docVersion, handlesOn]);

  // 把柄层：每段/每节一个把柄（节标题用「§」）；本层不拦截文字选择，仅把柄本身可点击
  useEffect(() => {
    const host = scrollRef.current;
    if (!host) return;
    blockElsRef.current = new Map();
    const byPage = new Map<number, StudyTextBlock[]>();
    for (const b of blocks) {
      const list = byPage.get(b.page) ?? [];
      list.push(b);
      byPage.set(b.page, list);
    }
    host.querySelectorAll<HTMLElement>("[data-study-page]").forEach((wrap) => {
      const list = byPage.get(Number(wrap.dataset.studyPage)) ?? [];
      const pageW = wrap.getBoundingClientRect().width || wrap.clientWidth || 0;
      const made = buildBlockHandleLayer(wrap, list, pageW, {
        heading: t("选中本节"),
        paragraph: t("选中此段"),
        hint: t("Shift+点击可扩展选择范围"),
      });
      made.forEach((el, id) => blockElsRef.current.set(id, el));
    });
    // 本轮重建后立即同步选中态
    const selected = new Set(selectedBlockIdsRef.current);
    blockElsRef.current.forEach((el, id) => {
      if (selected.has(id)) el.dataset.selected = "1";
    });
  }, [blocks, docVersion, userScale, fitNonce, containerWidth, pdfTheme, t]);

  // 选中态：只改属性，不重建 DOM
  useEffect(() => {
    const selected = new Set(selectedBlockIds ?? []);
    blockElsRef.current.forEach((el, id) => {
      if (selected.has(id)) el.dataset.selected = "1";
      else delete el.dataset.selected;
    });
  }, [selectedBlockIds, blocks]);

  const clearBlockPreview = useCallback(() => {
    for (const id of previewIdsRef.current) delete blockElsRef.current.get(id)?.dataset.preview;
    previewIdsRef.current = [];
  }, []);

  /** 悬停节把柄时预览整节范围（普通段把柄只靠自身描边） */
  const previewBlockHandle = useCallback(
    (blockId: string | null) => {
      const list = blocksRef.current;
      const idx = blockId ? list.findIndex((b) => b.id === blockId) : -1;
      const ids =
        idx >= 0 && list[idx]!.kind === "heading"
          ? (() => {
              const [a, z] = sectionRange(list, idx);
              return list.slice(a, z).map((b) => b.id);
            })()
          : [];
      if (ids.length === previewIdsRef.current.length && ids.every((id, i) => id === previewIdsRef.current[i])) return;
      clearBlockPreview();
      for (const id of ids) {
        const el = blockElsRef.current.get(id);
        if (el) el.dataset.preview = "1";
      }
      previewIdsRef.current = ids;
    },
    [clearBlockPreview],
  );

  const toggleHandles = useCallback(() => {
    setHandlesOn((on) => {
      writeStudyBlockHandles(!on);
      return !on;
    });
  }, []);

  /** 点击把柄：段 → 该段；节标题 → 整节；Shift+点击 → 自上次点击处到此处的范围；再点同一选区取消 */
  const selectByHandle = useCallback(
    (blockId: string, shift: boolean, handleEl: HTMLElement) => {
      const list = blocksRef.current;
      const idx = list.findIndex((b) => b.id === blockId);
      const block = list[idx];
      if (!block) return;
      let from = idx;
      let to = idx;
      let kind: "paragraph" | "section" | "range" = "paragraph";
      const anchor = anchorBlockRef.current;
      if (shift && anchor !== null && anchor !== idx && list[anchor]) {
        from = Math.min(anchor, idx);
        to = Math.max(anchor, idx);
        kind = "range";
      } else if (block.kind === "heading") {
        const [a, z] = sectionRange(list, idx);
        from = a;
        to = z - 1;
        kind = "section";
      }
      const sel = describeBlockSelection(list, from, to, kind);
      if (!sel) return;
      anchorBlockRef.current = idx;
      const current = selectedBlockIdsRef.current;
      if (!shift && current.length === sel.blockIds.length && current.every((id, i) => id === sel.blockIds[i])) {
        onSelection?.(null);
        return;
      }
      window.getSelection()?.removeAllRanges();
      const r = handleEl.getBoundingClientRect();
      const { normRects, ...meta } = sel;
      onSelection?.({
        text: sel.text,
        page: sel.pages[0],
        rect: { top: r.top, left: r.left, bottom: r.bottom, right: r.right + 160 },
        ...(normRects ? { normRects } : {}),
        block: meta,
      });
    },
    [onSelection],
  );

  const handleScrollMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (blocksRef.current.length > 0) {
        const h = (e.target as HTMLElement | null)?.closest?.(".study-pdf-block-handle") as HTMLElement | null;
        previewBlockHandle(h?.dataset.blockId ?? null);
      }
      if (!regions?.length) return;
      const host = scrollRef.current;
      if (!host) return;
      const pageEl = (e.target as HTMLElement | null)?.closest?.("[data-study-page]") as HTMLElement | null;
      let hitId: string | null = null;
      if (pageEl) {
        const r = pageEl.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          const hit = hitAttachment(
            regions,
            Number(pageEl.dataset.studyPage),
            (e.clientX - r.left) / r.width,
            (e.clientY - r.top) / r.height,
          );
          hitId = hit?.id ?? null;
        }
      }
      host.querySelectorAll<HTMLElement>(".study-pdf-region").forEach((el) => {
        if (el.dataset.regionId === hitId) el.dataset.hover = "1";
        else delete el.dataset.hover;
      });
    },
    [regions, previewBlockHandle],
  );

  // 点击页面高亮反查批注（不阻塞文本拖拽选区）
  const handleScrollClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const handleEl = (e.target as HTMLElement | null)?.closest?.(".study-pdf-block-handle") as HTMLElement | null;
      if (handleEl?.dataset.blockId) {
        selectByHandle(handleEl.dataset.blockId, e.shiftKey, handleEl);
        return;
      }
      if (!(onHighlightClick && highlights?.length) && !(onRegionClick && regions?.length)) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      const target = e.target as HTMLElement | null;
      const pageEl = target?.closest?.("[data-study-page]") as HTMLElement | null;
      if (!pageEl) return;
      const page = Number(pageEl.dataset.studyPage);
      const pRect = pageEl.getBoundingClientRect();
      if (pRect.width <= 0 || pRect.height <= 0) return;
      const nx = (e.clientX - pRect.left) / pRect.width;
      const ny = (e.clientY - pRect.top) / pRect.height;
      const hit = highlights?.find(
        (h) =>
          h.page === page &&
          h.rects.some((r) => nx >= r.x0 && nx <= r.x1 && ny >= r.y0 && ny <= r.y1),
      );
      if (hit) {
        onHighlightClick?.(hit.id);
        return;
      }
      const region = regions ? hitAttachment(regions, page, nx, ny) : null;
      if (region) onRegionClick?.(region, { x: e.clientX, y: e.clientY });
    },
    [highlights, onHighlightClick, regions, onRegionClick, selectByHandle],
  );

  // 执行文内搜索（懒提取未缓存页的文本）
  const runSearch = useCallback(
    async (query: string) => {
      const q = query.trim();
      if (!q) {
        setSearchMatches([]);
        setSearchIndex(0);
        return;
      }
      const doc = docRef.current;
      if (doc) {
        for (let p = 1; p <= doc.numPages; p += 1) {
          if (pageTextsRef.current.has(p)) continue;
          try {
            const page = await doc.getPage(p);
            const tc = await page.getTextContent();
            const joined = tc.items
              .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
              .join(" ");
            pageTextsRef.current.set(p, joined);
          } catch {
            pageTextsRef.current.set(p, "");
          }
        }
      }
      const hits = searchPdfPages(pageTextsRef.current, q);
      setSearchMatches(hits);
      setSearchIndex(0);
      if (hits.length > 0) scrollToPage(hits[0]!.page, true);
    },
    [scrollToPage],
  );

  const stepSearch = (delta: number): void => {
    if (!searchMatches.length) return;
    const next = (searchIndex + delta + searchMatches.length) % searchMatches.length;
    setSearchIndex(next);
    scrollToPage(searchMatches[next]!.page, true);
  };

  const commitPageInput = (): void => {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isFinite(parsed) && pageCount > 0) {
      scrollToPage(clampPageNumber(parsed, pageCount), true);
    } else {
      setPageInput(String(currentPage));
    }
  };

  return (
    <div
      className="study-pdf-viewer"
      data-testid="study-pdf-viewer"
      data-pdf-theme={pdfTheme}
      hidden={hidden}
    >
      <div className="study-pdf-toolbar">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={displayScale <= STUDY_PDF_MIN_SCALE + 0.05}
          onClick={() =>
            setUserScale(
              Math.max(STUDY_PDF_MIN_SCALE, Math.round((displayScale - 0.1) * 100) / 100),
            )
          }
          title={t("缩小")}
          aria-label={t("缩小")}
        >
          <ZoomOut size={13} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setUserScale(1)}
          title={t("适合页宽")}
          data-testid="study-pdf-zoom-pct"
        >
          {Math.round(displayScale * 100)}%
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={displayScale >= STUDY_PDF_MAX_SCALE - 0.05}
          onClick={() =>
            setUserScale(
              Math.min(STUDY_PDF_MAX_SCALE, Math.round((displayScale + 0.1) * 100) / 100),
            )
          }
          title={t("放大")}
          aria-label={t("放大")}
        >
          <ZoomIn size={13} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setUserScale(null);
            setFitNonce((n) => n + 1);
          }}
          title={t("适合页宽")}
        >
          <Maximize2 size={12} aria-hidden />
          {t("页宽")}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={cyclePdfTheme}
          title={t("切换 PDF 阅读主题（日间 / 护眼 / 暗黑）")}
          data-testid="study-pdf-theme-toggle"
        >
          {pdfTheme === "dark" ? <Moon size={13} aria-hidden /> : <Sun size={13} aria-hidden />}
          {pdfTheme === "dark" ? t("暗黑") : pdfTheme === "sepia" ? t("护眼") : t("日间")}
        </button>

        {pageCount > 0 ? (
          <>
            <span className="study-pdf-toolbar-sep" aria-hidden />
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              disabled={currentPage <= 1}
              onClick={() => scrollToPage(currentPage - 1)}
              title={t("上一页")}
              aria-label={t("上一页")}
            >
              <ChevronLeft size={14} />
            </button>
            <form
              className="study-pdf-page-form"
              onSubmit={(e) => {
                e.preventDefault();
                commitPageInput();
              }}
            >
              <input
                type="text"
                inputMode="numeric"
                className="input study-pdf-page-input"
                aria-label={t("跳转页码")}
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={commitPageInput}
              />
              <span className="muted small">/ {pageCount}</span>
            </form>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              disabled={currentPage >= pageCount}
              onClick={() => scrollToPage(currentPage + 1)}
              title={t("下一页")}
              aria-label={t("下一页")}
            >
              <ChevronRight size={14} />
            </button>
            {canGoBack ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={goBackHistory}
                title={`${t("返回原位置")} (Cmd/Ctrl+[)`}
                data-testid="study-pdf-nav-back"
              >
                <ArrowLeft size={13} aria-hidden />
                {t("返回原位置")}
              </button>
            ) : null}
          </>
        ) : null}

        <button
          type="button"
          className={`btn btn-ghost btn-icon btn-sm${handlesOn ? " active" : ""}`}
          onClick={toggleHandles}
          title={handlesOn ? t("隐藏段/节选择把柄") : t("显示段/节选择把柄")}
          aria-label={handlesOn ? t("隐藏段/节选择把柄") : t("显示段/节选择把柄")}
          aria-pressed={handlesOn}
          data-testid="study-pdf-handles-toggle"
        >
          <GripVertical size={14} />
        </button>

        <div className="study-pdf-search">
          {searchOpen ? (
            <>
              <input
                ref={searchInputRef}
                type="text"
                className="input study-pdf-search-input"
                placeholder={t("文内搜索…")}
                value={searchQuery}
                onChange={(e) => {
                  const v = e.target.value;
                  setSearchQuery(v);
                  void runSearch(v);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (searchMatches.length > 0) stepSearch(e.shiftKey ? -1 : 1);
                    else void runSearch(searchQuery);
                  }
                }}
                data-testid="study-pdf-search-input"
              />
              {searchQuery.trim() ? (
                <span className="muted small">
                  {searchMatches.length > 0
                    ? `${searchIndex + 1}/${searchMatches.length}`
                    : t("无匹配")}
                </span>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                disabled={searchMatches.length === 0}
                onClick={() => stepSearch(-1)}
                title={t("上一个匹配")}
                aria-label={t("上一个匹配")}
              >
                <ChevronLeft size={13} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                disabled={searchMatches.length === 0}
                onClick={() => stepSearch(1)}
                title={t("下一个匹配")}
                aria-label={t("下一个匹配")}
              >
                <ChevronRight size={13} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => {
                  setSearchOpen(false);
                  setSearchQuery("");
                  setSearchMatches([]);
                }}
                title={t("关闭")}
                aria-label={t("关闭")}
              >
                <X size={13} />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-sm"
              onClick={() => {
                setSearchOpen(true);
                window.requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              title={t("搜索")}
              aria-label={t("搜索")}
              data-testid="study-pdf-search-toggle"
            >
              <Search size={14} />
            </button>
          )}
        </div>
      </div>

      {pwPrompt ? (
        <form
          className="study-pdf-status study-pdf-password"
          data-testid="study-pdf-password"
          onSubmit={(e) => {
            e.preventDefault();
            const update = pwUpdateRef.current;
            if (!update || !pwInput) return;
            setLoading(true);
            setPwPrompt(null);
            update(pwInput);
            setPwInput("");
          }}
        >
          <div role="alert">
            {pwPrompt.incorrect ? t("密码不正确，请重试") : t("此 PDF 已加密，请输入密码")}
          </div>
          <input
            type="password"
            className="input"
            autoFocus
            aria-label={t("PDF 密码")}
            value={pwInput}
            onChange={(e) => setPwInput(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={!pwInput}>
            {t("解锁并打开")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setPwPrompt(null);
              setPwInput("");
              void pwTaskRef.current?.destroy();
            }}
          >
            {t("取消")}
          </button>
        </form>
      ) : null}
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
      <div
        ref={scrollRef}
        className="study-pdf-scroll"
        lang=""
        onMouseUp={reportSelection}
        onClick={handleScrollClick}
        onMouseMove={handleScrollMove}
        onMouseLeave={clearBlockPreview}
      />
    </div>
  );
});
