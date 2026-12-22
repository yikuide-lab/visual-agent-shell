import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { requestConfirm } from "../ui/ConfirmHost";
import {
  Bookmark,
  BookMarked,
  Check,
  Columns2,
  Copy,
  Download,
  FileCheck2,
  FileText,
  Languages,
  Library,
  ListTree,
  MessageSquare,
  MessageSquarePlus,
  Network,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useStore } from "../../store";
import { buildBlockPrompt, type HeadingHint } from "../../../shared/study-blocks";
import { StudyRevisionPanel } from "./StudyRevisionPanel";
import { StudyTranslateBar } from "./StudyTranslateBar";
import type { TranslateJobState } from "../../../shared/study-translate";
import {
  STUDY_USAGE_TICK_MS,
  addStudyReadingSeconds,
  formatReadingTime,
  isReadingActive,
  readStudyUsage,
} from "../../../shared/study-usage";
import { StudyRegionPopover } from "./StudyRegionPopover";
import { StudyVisualPanel, type StudyVisualJob, type StudyVisualSourceRef } from "./StudyVisualPanel";
import {
  attachmentContextText,
  buildStudyVisualPrompt,
  defaultViewForTarget,
  isViewAllowed,
  parseStudyVisualReply,
  putStudyVisualResult,
  readStudyVisualCache,
  studyVisualFingerprint,
  targetKindFromBlockSelection,
  visualCacheEntryKey,
  writeStudyVisualCache,
  type StudyVisualCache,
  type StudyVisualResult,
  type StudyVisualTarget,
  type StudyVisualView,
} from "../../../shared/study-visual";
import { useLocale } from "../../i18n";
import {
  buildAttachmentExplainPrompt,
  buildFormulaLatexPrompt,
  buildStudyAttachments,
  readFormulaLatex,
  writeFormulaLatex,
  type StudyAttachment,
} from "../../../shared/study-attachments";
import {
  REVISION_CONFIRMED_TAG,
  REVISION_REQUEST_PROMPT,
  checkRevisionBase,
} from "../../../shared/study-revision";
import type { RevisionPlan } from "../../../shared/study-revision";
import { useTranslation } from "../../i18n";
import {
  type AnnotatedPdfPageSnapshot,
  buildAnnotatedPdfExportHtml,
  buildSelectionTranslatePrompt,
  buildStudyAssistAttachment,
  clampStudyLayoutPrefs,
  deleteStudyAnnotationInBody,
  ensureStudyAssistPromptHasPath,
  filterStudyAnnotations,
  findActiveTocIndex,
  formatAnnotationAnchor,
  formatAnnotationAnchorLabel,
  formatAnnotationCopyText,
  formatStudyAssistPromptContext,
  HIGHLIGHT_ONLY_MARKER,
  isPdfPath,
  type LayoutBlockRef,
  parseAnnotationColor,
  parseAnnotationPage,
  parseAnnotationQuote,
  parseStudyAnnotations,
  readAnnoRecoverySig,
  readStudyBookmarks,
  readStudyLayoutPrefs,
  readStudyPaperNote,
  replaceStudyAnnotationAnchorInBody,
  resolveAnnotationHighlights,
  resolveMarkdownHighlights,
  resolveStudyReaderDocId,
  resolveStudyReaderFilePath,
  resolveStudyReaderSourceMdPath,
  selectStudyReaderJobs,
  sliceStudyAskTemplates,
  STUDY_HIGHLIGHT_COLORS,
  studySourceBasename,
  type StudyAnnotationItem,
  type StudyBookmark,
  type StudyHighlightColor,
  type StudyHighlightItem,
  type NormalizedRect,
  type StudyLayoutPrefs,
  type StudySearchMatch,
  toggleStudyBookmark,
  updateStudyAnnotationInBody,
  writeAnnoRecoverySig,
  writeStudyBookmarks,
  writeStudyLayoutPrefs,
  writeStudyPaperNote,
  buildReflowBlocksFromMarkdown,
} from "../../../shared/study-reader";
import {
  EMPTY_STUDY_UNDO_STACK,
  planStudyUndo,
  pushStudyUndo,
  shouldHandleStudyUndoKey,
  type StudyUndoStack,
} from "../../../shared/study-annotation-undo";
import {
  learningPhaseLabel,
  pickPrimaryLearningJob,
} from "../../../shared/learning";
import {
  type StudyJumpRequest,
  StudyPdfViewer,
  type StudyPdfViewerHandle,
  type StudySelectionPayload,
  type StudyTocItem,
  type StudyTocMeta,
} from "./StudyPdfViewer";
import { planAnnotationRelocation } from "../../../shared/study-anno-relocate";
import {
  buildStudyDiagBundle,
  classifyStudyExportError,
  studyDiag,
} from "../../../shared/study-diagnostics";
import { nextStudyAssistTitle, pickStudyAssistKernel } from "../../../shared/study-assist-sessions";
import { StudyNavTree } from "./StudyNavTree";
import { StudyReaderTabs } from "./StudyReaderTabs";
import {
  closeTabs,
  cycleTab,
  pushClosed,
  readStudyTabsEnabled,
  readStudyViewMode,
  reopenClosed,
  reorderTabs,
  studyTabKeyAction,
  tabByNumber,
  writeStudyTabsEnabled,
  writeStudyTabsSession,
  writeStudyViewMode,
  type ClosedBatch,
  type StudyViewMode,
} from "../../../shared/study-tabs";
import {
  applyNavOverrides,
  buildNavBase,
  diffNavOverrides,
  readNavOverrides,
  restoreNavKinds,
  writeNavOverrides,
  type NavNode,
  type NavOverrides,
} from "../../../shared/study-nav-tree";
import { StudyMarkdownPane, type StudyMarkdownPaneHandle } from "./StudyMarkdownPane";
import { StudyBilingualReflowPane } from "./StudyBilingualReflowPane";
import { StudyParallelTranslationPane } from "./StudyParallelTranslationPane";
import { LessonConfirmForm } from "./LessonConfirmForm";

type Selection = StudySelectionPayload | null;

/**
 * NeoRead 风格研读工作区：左目录 / 中正文 / 右读后卡·批注·助读。
 * 后台 study-paper Job 与顶栏进度并行，不阻塞进入阅读态。
 */
/** 引用跳转后的临时高亮时长（毫秒） */
const STUDY_FLASH_MS = 2600;

export function StudyReaderWorkspace() {
  const t = useTranslation();
  const studyReader = useStore((s) => s.studyReader);
  const jobs = useStore((s) => s.learningJobs);
  const lessonConfirm = useStore((s) => s.lessonConfirm);
  const knowledgeOpen = useStore((s) => s.knowledgeOpen);
  const toggleKnowledge = useStore((s) => s.toggleKnowledge);
  const annotateKnowledgeDoc = useStore((s) => s.annotateKnowledgeDoc);
  const readKnowledgeDoc = useStore((s) => s.readKnowledgeDoc);
  const upsertKnowledgeDoc = useStore((s) => s.upsertKnowledgeDoc);
  const createSession = useStore((s) => s.createSession);
  const setActive = useStore((s) => s.setActive);
  const activeAssistSessionId = useStore((s) =>
    s.studyReader.activeAssistSessionId && s.sessions[s.studyReader.activeAssistSessionId]
      ? s.studyReader.activeAssistSessionId
      : null,
  );
  const assistItems = useStore((s) =>
    activeAssistSessionId ? s.sessions[activeAssistSessionId]?.items : undefined,
  );
  const prefillComposer = useStore((s) => s.prefillComposer);
  const settings = useStore((s) => s.settings);
  const kernels = useStore((s) => s.kernels);
  const closeStudyReader = useStore((s) => s.closeStudyReader);
  const setStudyReader = useStore((s) => s.setStudyReader);
  const retryLearningJob = useStore((s) => s.retryLearningJob);
  const notify = useStore((s) => s.notify);

  const noteInputRef = useRef<HTMLTextAreaElement>(null);
  const askInputRef = useRef<HTMLTextAreaElement>(null);
  const pdfViewerRef = useRef<StudyPdfViewerHandle>(null);
  const mdViewerRef = useRef<StudyMarkdownPaneHandle>(null);
  const mainPaneRef = useRef<HTMLElement>(null);

  const [toc, setToc] = useState<StudyTocItem[]>([]);
  const [tocMeta, setTocMeta] = useState<StudyTocMeta | undefined>(undefined);
  const [jumpRequest, setJumpRequest] = useState<StudyJumpRequest | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [selection, setSelection] = useState<Selection>(null);
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState("");
  const [askTplPage, setAskTplPage] = useState(0);
  const [annotating, setAnnotating] = useState(false);
  const [railTab, setRailTab] = useState<"card" | "note" | "paperNote" | "ask" | "visual">("card");
  const locale = useLocale();
  const [leftTab, setLeftTab] = useState<"toc" | "search">("toc");
  const [leftSearchQuery, setLeftSearchQuery] = useState("");
  const [leftSearchHits, setLeftSearchHits] = useState<StudySearchMatch[]>([]);
  const [activeReflowBlockId, setActiveReflowBlockId] = useState<string | null>(null);
  const [layoutPrefs, setLayoutPrefs] = useState<StudyLayoutPrefs>(() => readStudyLayoutPrefs());
  const [draggingSide, setDraggingSide] = useState<"left" | "right" | "parallel" | null>(null);
  const [docBody, setDocBody] = useState("");
  const [docMeta, setDocMeta] = useState<{
    title: string;
    tags: string[];
    category?: string;
    domain?: string;
  } | null>(null);
  const [extractedMd, setExtractedMd] = useState<string | null>(null);
  const [annoTick, setAnnoTick] = useState(0);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [regionPop, setRegionPop] = useState<{ att: StudyAttachment; at: { x: number; y: number } } | null>(null);
  const [formulaMap, setFormulaMap] = useState<Record<string, string>>({});
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);
  const [tabsEnabled, setTabsEnabled] = useState<boolean>(() => readStudyTabsEnabled());
  const [viewMode, setViewModeRaw] = useState<StudyViewMode>(() =>
    readStudyTabsEnabled() ? readStudyViewMode(studyReader.activePath ?? "") : "original",
  );
  // 标签页开启时：阅读模式按文档记忆（切换文档时恢复，修改时立即写入当前文档）
  const modeDocRef = useRef<string>(studyReader.activePath ?? "");
  const tabsEnabledRef = useRef(tabsEnabled);
  useEffect(() => {
    tabsEnabledRef.current = tabsEnabled;
  }, [tabsEnabled]);
  const setViewMode = useCallback((v: StudyViewMode | ((prev: StudyViewMode) => StudyViewMode)) => {
    setViewModeRaw((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      if (tabsEnabledRef.current && modeDocRef.current) writeStudyViewMode(modeDocRef.current, next);
      return next;
    });
  }, []);
  const [exportingPdf, setExportingPdf] = useState(false);

  // 高亮色、批注筛选与行内编辑
  const [noteColor, setNoteColor] = useState<StudyHighlightColor>("yellow");
  const [annoFilterKind, setAnnoFilterKind] = useState<"all" | "note" | "highlight">("all");
  const [annoFilterColor, setAnnoFilterColor] = useState<"all" | StudyHighlightColor>("all");
  const [annoSearch, setAnnoSearch] = useState("");
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingNote, setEditingNote] = useState("");
  const [editingColor, setEditingColor] = useState<StudyHighlightColor>("yellow");

  // 页书签与自由论文笔记本
  const [navOverrides, setNavOverrides] = useState<NavOverrides>(() =>
    readNavOverrides(studyReader.activePath || studyReader.docId || studyReader.identifier || ""),
  );
  const bookmarkKey = studyReader.activePath || studyReader.docId || studyReader.identifier || "";
  const [bookmarks, setBookmarks] = useState<StudyBookmark[]>(() =>
    readStudyBookmarks(bookmarkKey),
  );
  const [paperNote, setPaperNote] = useState<string>(() => readStudyPaperNote(bookmarkKey));
  useEffect(() => {
    setBookmarks(readStudyBookmarks(bookmarkKey));
    setPaperNote(readStudyPaperNote(bookmarkKey));
    setNavOverrides(readNavOverrides(bookmarkKey));
  }, [bookmarkKey]);

  const updateLayoutPrefs = useCallback(
    (updater: (prev: StudyLayoutPrefs) => StudyLayoutPrefs) => {
      setLayoutPrefs((prev) => {
        const next = clampStudyLayoutPrefs(updater(prev));
        writeStudyLayoutPrefs(next);
        return next;
      });
    },
    [],
  );

  // Cmd/Ctrl + L / J 快捷折叠左右侧栏（对齐 NeoRead）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || !(e.ctrlKey || e.metaKey)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const k = e.key.toLowerCase();
      if (k === "l") {
        e.preventDefault();
        updateLayoutPrefs((p) => ({ ...p, leftCollapsed: !p.leftCollapsed }));
      } else if (k === "j") {
        e.preventDefault();
        updateLayoutPrefs((p) => ({ ...p, rightCollapsed: !p.rightCollapsed }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [updateLayoutPrefs]);

  const startResize = useCallback(
    (side: "left" | "right", e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = side === "left" ? layoutPrefs.leftWidth : layoutPrefs.rightWidth;
      setDraggingSide(side);
      const onMove = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        const nextW = side === "left" ? startWidth + dx : startWidth - dx;
        updateLayoutPrefs((p) =>
          side === "left" ? { ...p, leftWidth: nextW } : { ...p, rightWidth: nextW },
        );
      };
      const onUp = (): void => {
        setDraggingSide(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [layoutPrefs.leftWidth, layoutPrefs.rightWidth, updateLayoutPrefs],
  );

  const startParallelResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const hostW = mainPaneRef.current?.clientWidth || 800;
      const startX = e.clientX;
      const startPct = layoutPrefs.parallelSplitPct;
      setDraggingSide("parallel");
      const onMove = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        const nextPct = startPct + (dx / Math.max(200, hostW)) * 100;
        updateLayoutPrefs((p) => ({ ...p, parallelSplitPct: nextPct }));
      };
      const onUp = (): void => {
        setDraggingSide(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [layoutPrefs.parallelSplitPct, updateLayoutPrefs],
  );

  const runLeftSearch = useCallback(async (q: string) => {
    setLeftSearchQuery(q);
    if (!q.trim()) {
      setLeftSearchHits([]);
      return;
    }
    if (pdfViewerRef.current) {
      const hits = await pdfViewerRef.current.searchText(q);
      setLeftSearchHits(hits);
      return;
    }
    if (mdViewerRef.current) {
      const hits = await mdViewerRef.current.searchText(q);
      setLeftSearchHits(hits);
    }
  }, []);

  const savePaperNoteToKb = async (): Promise<void> => {
    const content = paperNote.trim();
    if (!content) return;
    const baseId = studyReader.docId || `study-${Date.now()}`;
    const r = await upsertKnowledgeDoc({
      scope: "project",
      id: `paper-note-${baseId}`,
      title: `${title} · 笔记`,
      body: content,
      category: "note",
      domain: "research",
      tags: ["paper-note", "study"],
    });
    if (!r.ok) {
      notify("warning", r.error ?? t("批注失败"));
      return;
    }
    notify("info", t("写入知识库"));
  };

  const gridTemplateColumns = useMemo(() => {
    const cols: string[] = [];
    if (!layoutPrefs.leftCollapsed) {
      cols.push(`${layoutPrefs.leftWidth}px`, "4px");
    }
    cols.push("minmax(0, 1fr)");
    if (!layoutPrefs.rightCollapsed) {
      cols.push("4px", `${layoutPrefs.rightWidth}px`);
    }
    return cols.join(" ");
  }, [layoutPrefs]);

  const requestJumpPage = useCallback(
    (
      page: number,
      remember = false,
      extra?: { headingId?: string; quote?: string; offset?: number },
    ) => {
      setJumpRequest((prev) => ({
        page,
        nonce: (prev?.nonce ?? 0) + 1,
        ...(remember ? { remember: true } : {}),
        ...(extra?.headingId ? { headingId: extra.headingId } : {}),
        ...(extra?.quote ? { quote: extra.quote } : {}),
        ...(typeof extra?.offset === "number" ? { offset: extra.offset } : {}),
      }));
    },
    [],
  );

  const [pdfTotal, setPdfTotal] = useState(0);
  const handlePageChange = useCallback((page: number, total: number) => {
    setCurrentPage(page);
    setPdfTotal(total);
  }, []);

  const activePath = studyReader.activePath;
  const pdf = activePath ? isPdfPath(activePath) : false;

  useEffect(() => {
    setToc([]);
    setTocMeta(undefined);
    setLeftSearchHits([]);
    setLeftSearchQuery("");
    setSelection(null);
    setCurrentPage(1);
    setPdfTotal(0);
  }, [activePath]);

  const studyJobs = useMemo(
    () =>
      selectStudyReaderJobs(jobs, {
        jobIds: studyReader.jobIds,
        activePath: studyReader.activePath,
        identifier: studyReader.identifier,
      }),
    [jobs, studyReader.jobIds, studyReader.activePath, studyReader.identifier],
  );

  const primary =
    studyJobs.find((j) => j.status === "running" || j.status === "queued" || j.status === "waiting") ??
    pickPrimaryLearningJob(studyJobs);

  const resolvedFilePath = useMemo(
    () =>
      resolveStudyReaderFilePath(
        { activePath: studyReader.activePath, paths: studyReader.paths },
        studyJobs,
      ),
    [studyReader.activePath, studyReader.paths, studyJobs],
  );

  const publishedSourceMd = useMemo(
    () => resolveStudyReaderSourceMdPath(studyJobs),
    [studyJobs],
  );

  const resolvedDocId = useMemo(() => resolveStudyReaderDocId(studyJobs), [studyJobs]);

  // Job 索引出 paper-* 后确定性绑定唯一 docId（避免多候选 Job 之间往返触发 setStudyReader 死循环）
  useEffect(() => {
    if (resolvedDocId && studyReader.docId !== resolvedDocId) {
      setStudyReader({ docId: resolvedDocId });
    }
  }, [resolvedDocId, studyReader.docId, setStudyReader]);

  useEffect(() => {
    if (lessonConfirm?.kind === "study-paper") setRailTab("card");
  }, [lessonConfirm?.kind, lessonConfirm?.jobId]);

  // KB 正文（批注列表）+ 抽出 Markdown（DOI / Job source.md，在 KB 未就绪时同样给 PDF 助读供正文）
  useEffect(() => {
    let alive = true;
    const docId = studyReader.docId;
    if (docId) {
      void readKnowledgeDoc("project", docId).then((r) => {
        if (!alive) return;
        if (r?.body) {
          setDocBody(r.body);
          setDocMeta({
            title: r.title,
            tags: r.tags,
            category: r.document?.category,
            domain: r.document?.domain,
          });
          if (!pdf) setExtractedMd(r.body);
        } else {
          setDocBody("");
          setDocMeta(null);
        }
      });
    } else {
      setDocBody("");
      setDocMeta(null);
    }
    if (publishedSourceMd && !docId) {
      const bridge = useStore.getState().bridge;
      if (bridge?.exportReadPreview) {
        void bridge.exportReadPreview({ path: publishedSourceMd }).then((r) => {
          if (!alive) return;
          if (r.ok && "text" in r && typeof r.text === "string" && r.text.trim()) {
            setExtractedMd(r.text);
          }
        });
      }
    }
    return () => {
      alive = false;
    };
  }, [studyReader.docId, publishedSourceMd, pdf, readKnowledgeDoc, annoTick]);

  const annotations: StudyAnnotationItem[] = useMemo(
    () => parseStudyAnnotations(docBody),
    [docBody],
  );

  const layoutBlocks: LayoutBlockRef[] = useMemo(() => {
    for (const j of studyJobs) {
      const layoutObj = j.body.layout as { blocks?: unknown } | undefined;
      const blocks = Array.isArray(layoutObj?.blocks) ? layoutObj.blocks : j.body.layoutBlocks;
      if (Array.isArray(blocks) && blocks.length > 0) {
        return blocks as LayoutBlockRef[];
      }
    }
    return [];
  }, [studyJobs]);

  // 图表/表格/公式附件：优先用解析时写入的 attachments，旧任务回退用版面结果现算
  const attachments: StudyAttachment[] = useMemo(() => {
    for (const j of studyJobs) {
      const layoutObj = j.body.layout as
        | { attachments?: unknown; blocks?: unknown; figures?: unknown }
        | undefined;
      if (!layoutObj) continue;
      if (Array.isArray(layoutObj.attachments) && layoutObj.attachments.length > 0) {
        return layoutObj.attachments as StudyAttachment[];
      }
      if (Array.isArray(layoutObj.blocks) || Array.isArray(layoutObj.figures)) {
        const built = buildStudyAttachments(
          layoutObj as Parameters<typeof buildStudyAttachments>[0],
        );
        if (built.length > 0) return built;
      }
    }
    return [];
  }, [studyJobs]);

  const highlights = useMemo(
    () => resolveAnnotationHighlights(annotations, layoutBlocks),
    [annotations, layoutBlocks],
  );
  const mdHighlights = useMemo(() => resolveMarkdownHighlights(annotations), [annotations]);

  // 助读回答里的原文引用：跳转 + 临时高亮（块引用用版面块 bbox，页引用整页轻闪），可用 Cmd/Ctrl+[ 返回
  const pendingJump = studyReader.jump ?? null;
  const [flash, setFlash] = useState<StudyHighlightItem | null>(null);
  useEffect(() => {
    if (!pendingJump) return;
    setStudyReader({ jump: null });
    if (viewMode === "reflow") setViewMode("original");
    requestJumpPage(pendingJump.page, true);
    let rects: NormalizedRect[] = [];
    if (pendingJump.blockId) {
      rects =
        resolveAnnotationHighlights(
          [{ anchor: pendingJump.blockId, note: "", highlightOnly: true } as StudyAnnotationItem],
          layoutBlocks,
        )[0]?.rects ?? [];
    }
    if (rects.length === 0) rects = [{ x0: 0.02, y0: 0.02, x1: 0.98, y1: 0.98 }];
    setFlash({
      id: `flash-${pendingJump.nonce}`,
      page: pendingJump.page,
      anchor: pendingJump.blockId ?? `p${pendingJump.page}`,
      note: "",
      rects,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在收到新的跳转请求时触发
  }, [pendingJump?.nonce]);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), STUDY_FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);
  const viewerHighlights = useMemo(() => (flash ? [...highlights, flash] : highlights), [highlights, flash]);

  const handleHighlightClick = useCallback((id: string) => {
    if (id.startsWith("flash-")) return;
    setActiveHighlightId(id);
    setRailTab("note");
  }, []);

  const sectionToc = useMemo(() => {
    const items: StudyTocItem[] = [];
    for (const j of studyJobs) {
      const structure = j.body.structure as
        | { sections?: Array<{ heading?: string; anchor?: string }> }
        | undefined;
      if (structure?.sections?.length) {
        structure.sections.forEach((s, i) => {
          if (s.heading) items.push({ title: s.heading, pageIndex: i + 1 });
        });
        break;
      }
    }
    return items;
  }, [studyJobs]);

  const displayToc = toc.length > 0 ? toc : sectionToc;
  const activeTocIdx = useMemo(
    () => findActiveTocIndex(displayToc, currentPage),
    [displayToc, currentPage],
  );

  const navBase = useMemo(
    () =>
      buildNavBase(
        displayToc,
        bookmarks,
        toc.length > 0 ? restoreNavKinds(tocMeta?.readerNavigation, toc) : null,
      ),
    [displayToc, bookmarks, toc, tocMeta],
  );
  const navNodes = useMemo(() => applyNavOverrides(navBase, navOverrides), [navBase, navOverrides]);
  // 目录标题线索：帮助阅读器确认标题与层级（只取目录项，不含书签）
  const headingHints: HeadingHint[] = useMemo(
    () => navNodes.filter((n) => n.kind === "toc").map((n) => ({ title: n.title, page: n.page, depth: n.depth })),
    [navNodes],
  );
  const activeNavId = useMemo(() => {
    const idx = findActiveTocIndex(
      navNodes.map((n) => ({ pageIndex: n.page })),
      currentPage,
    );
    return idx >= 0 ? (navNodes[idx]?.id ?? null) : null;
  }, [navNodes, currentPage]);

  const handleNavChange = useCallback(
    (next: NavNode[], removed: NavNode[]) => {
      const nextOverrides = diffNavOverrides(navBase, next);
      // 被删除的书签节点：同步移除书签本身，并不再保留其覆盖记录
      const removedBookmarkPages = removed
        .filter((n) => n.source === "bookmark")
        .map((n) => n.page);
      for (const n of removed) if (n.source === "bookmark") delete nextOverrides[n.id];
      setNavOverrides(nextOverrides);
      writeNavOverrides(bookmarkKey, nextOverrides);
      if (removedBookmarkPages.length > 0) {
        const nextBm = bookmarks.filter((b) => !removedBookmarkPages.includes(b.page));
        setBookmarks(nextBm);
        writeStudyBookmarks(bookmarkKey, nextBm);
      }
    },
    [navBase, bookmarkKey, bookmarks],
  );

  const onToc = useCallback((items: StudyTocItem[], meta?: StudyTocMeta) => {
    setToc(items);
    setTocMeta(meta);
  }, []);

  const failedJob = useMemo(
    () => studyJobs.find((j) => j.status === "failed") ?? null,
    [studyJobs],
  );

  const popoverStyle = useMemo(() => {
    const rect = selection?.rect;
    if (!selection?.text || !rect) return null;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
    // 段/节选区的菜单更宽（带状态标签与解释/总结）；从把柄右侧展开，不盖住上一段的把柄
    const left = selection.block
      ? Math.max(12, Math.min(vw - 650, rect.left + 22))
      : Math.max(12, Math.min(vw - 300, (rect.left + rect.right) / 2 - 130));
    const top = rect.top > 56 ? rect.top - 40 : rect.bottom + 8;
    return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  }, [selection]);

  const filteredAnnotations = useMemo(
    () =>
      filterStudyAnnotations(annotations, {
        kind: annoFilterKind,
        color: annoFilterColor,
        query: annoSearch,
      }),
    [annotations, annoFilterKind, annoFilterColor, annoSearch],
  );

  const isCurrentPageBookmarked = useMemo(
    () => bookmarks.some((b) => b.page === currentPage),
    [bookmarks, currentPage],
  );

  const handleToggleBookmark = useCallback(() => {
    if (!bookmarkKey) return;
    const activeToc = activeTocIdx >= 0 ? displayToc[activeTocIdx] : null;
    const label = activeToc?.title ? `${activeToc.title} (p${currentPage})` : `p${currentPage}`;
    const next = toggleStudyBookmark(bookmarks, currentPage, label);
    setBookmarks(next);
    writeStudyBookmarks(bookmarkKey, next);
  }, [activeTocIdx, bookmarkKey, bookmarks, currentPage, displayToc]);

  // ---- 批注撤销（Cmd/Ctrl+Z）：按文档保存正文快照栈，仅本次运行 ----
  const undoStacksRef = useRef(new Map<string, StudyUndoStack>());
  const undoBusyRef = useRef(false);

  const readKbBody = useCallback(
    async (docId: string): Promise<string | null> => {
      const r = await readKnowledgeDoc("project", docId);
      return typeof r?.body === "string" ? r.body : null;
    },
    [readKnowledgeDoc],
  );

  /** 包裹一次批注变更：成功且正文确有变化时记入撤销栈；失败/无变化不入栈。 */
  const withUndo = async <R extends { ok: boolean }>(
    docId: string,
    mutate: () => Promise<R>,
  ): Promise<R> => {
    const before = await readKbBody(docId);
    const result = await mutate();
    if (!result.ok || before === null) return result;
    const after = await readKbBody(docId);
    if (after !== null) {
      const stacks = undoStacksRef.current;
      stacks.set(
        docId,
        pushStudyUndo(stacks.get(docId) ?? EMPTY_STUDY_UNDO_STACK, { before, after }),
      );
    }
    return result;
  };

  const undoAnnotation = async (): Promise<void> => {
    const docId = studyReader.docId;
    if (!docId || !docMeta || undoBusyRef.current || annotating) return;
    undoBusyRef.current = true;
    setAnnotating(true);
    try {
      const stacks = undoStacksRef.current;
      const current = await readKbBody(docId);
      if (current === null) return;
      const plan = planStudyUndo(stacks.get(docId) ?? EMPTY_STUDY_UNDO_STACK, current);
      if (plan.kind === "empty") {
        notify("info", t("没有可撤销的批注操作"));
        return;
      }
      if (plan.kind === "conflict") {
        stacks.delete(docId);
        notify("warning", t("批注已被其他位置修改，无法撤销，已清空撤销历史"));
        setAnnoTick((n) => n + 1);
        return;
      }
      const r = await upsertKnowledgeDoc({
        scope: "project",
        id: docId,
        title: docMeta.title,
        body: plan.restoreBody,
        tags: docMeta.tags,
        ...(docMeta.category ? { category: docMeta.category } : {}),
        ...(docMeta.domain ? { domain: docMeta.domain } : {}),
      });
      if (!r.ok) {
        notify("warning", r.error ?? t("撤销批注失败"));
        return;
      }
      stacks.set(docId, plan.rest);
      setDocBody(plan.restoreBody);
      setEditingIndex(null);
      setEditingNote("");
      notify("info", t("已撤销批注操作"));
      setAnnoTick((n) => n + 1);
    } finally {
      undoBusyRef.current = false;
      setAnnotating(false);
    }
  };

  const undoAnnotationRef = useRef(undoAnnotation);
  const undoDocIdRef = useRef<string | null>(null);
  useEffect(() => {
    undoAnnotationRef.current = undoAnnotation;
    undoDocIdRef.current = studyReader.docId ?? null;
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (
        !shouldHandleStudyUndoKey({
          key: e.key,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          isComposing: e.isComposing,
          targetTag: target?.tagName,
          targetEditable: target?.isContentEditable,
        })
      ) {
        return;
      }
      if (!undoDocIdRef.current) return;
      e.preventDefault();
      void undoAnnotationRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const persistBodyUpdate = async (
    nextBody: string,
    okMsg: string,
    extraTags: readonly string[] = [],
  ): Promise<boolean> => {
    const docId = studyReader.docId;
    if (!docId || !docMeta) {
      notify("warning", t("文献尚未入库，请稍候再批注"));
      return false;
    }
    setAnnotating(true);
    try {
      const r = await withUndo(docId, () =>
        upsertKnowledgeDoc({
          scope: "project",
          id: docId,
          title: docMeta.title,
          body: nextBody,
          tags: Array.from(new Set([...docMeta.tags, ...extraTags])),
          ...(docMeta.category ? { category: docMeta.category } : {}),
          ...(docMeta.domain ? { domain: docMeta.domain } : {}),
        }),
      );
      if (!r.ok) {
        notify("warning", r.error ?? t("批注失败"));
        return false;
      }
      if (extraTags.length > 0) {
        setDocMeta((m) => (m ? { ...m, tags: Array.from(new Set([...m.tags, ...extraTags])) } : m));
      }
      setDocBody(nextBody);
      notify("info", okMsg);
      setAnnoTick((n) => n + 1);
      return true;
    } finally {
      setAnnotating(false);
    }
  };

  /** 确认修订：保存前重读 KB 正文做基线版本校验，防止覆盖 diff 展示后发生的变化。 */
  const confirmRevision = async (plan: Extract<RevisionPlan, { ok: true }>): Promise<boolean> => {
    const docId = studyReader.docId;
    if (!docId) return false;
    const current = await readKbBody(docId);
    if (current === null || !checkRevisionBase(current, plan.baseVersion)) {
      notify("warning", t("文档已变化，请重新让助读提出修订"));
      return false;
    }
    return persistBodyUpdate(plan.text, t("已保存修订（可 Cmd/Ctrl+Z 撤销）"), [REVISION_CONFIRMED_TAG]);
  };

  const quickHighlight = async (color: StudyHighlightColor): Promise<void> => {
    if (!selection?.text.trim()) return;
    const docId = studyReader.docId;
    if (!docId) {
      notify("warning", t("文献尚未入库，请稍候再批注"));
      return;
    }
    setAnnotating(true);
    try {
      const anchor = formatAnnotationAnchor(
        selection.page,
        selection.text,
        selection.normRects,
        color,
      );
      const r = await withUndo(docId, () =>
        annotateKnowledgeDoc({
          scope: "project",
          docId,
          anchor,
          note: HIGHLIGHT_ONLY_MARKER,
        }),
      );
      if (!r.ok) {
        notify("warning", r.error ?? t("批注失败"));
        return;
      }
      window.getSelection()?.removeAllRanges();
      setSelection(null);
      notify("info", t("已高亮"));
      setAnnoTick((n) => n + 1);
    } finally {
      setAnnotating(false);
    }
  };

  const saveAnnotation = async (): Promise<void> => {
    if (!selection?.text.trim() || !note.trim()) return;
    const docId = studyReader.docId;
    if (!docId) {
      notify("warning", t("文献尚未入库，请稍候再批注"));
      return;
    }
    setAnnotating(true);
    try {
      const anchor = formatAnnotationAnchor(
        selection.page,
        selection.text,
        selection.normRects,
        noteColor,
      );
      const r = await withUndo(docId, () =>
        annotateKnowledgeDoc({
          scope: "project",
          docId,
          anchor,
          note: note.trim(),
        }),
      );
      if (!r.ok) {
        notify("warning", r.error ?? t("批注失败"));
        return;
      }
      notify("info", t("批注已写入知识库"));
      setNote("");
      setSelection(null);
      setAnnoTick((n) => n + 1);
    } finally {
      setAnnotating(false);
    }
  };

  const commitEditAnnotation = async (): Promise<void> => {
    if (editingIndex === null) return;
    const nextBody = updateStudyAnnotationInBody(docBody, editingIndex, {
      note: editingNote,
      color: editingColor,
    });
    const ok = await persistBodyUpdate(nextBody, t("已更新批注"));
    if (ok) {
      setEditingIndex(null);
      setEditingNote("");
    }
  };

  const deleteAnnotationAt = async (index: number): Promise<void> => {
    const nextBody = deleteStudyAnnotationInBody(docBody, index);
    const ok = await persistBodyUpdate(nextBody, t("已删除批注"));
    if (ok && editingIndex === index) {
      setEditingIndex(null);
    }
  };

  // ---- 多文档标签页（设置开关，默认关闭） ----
  const draftsRef = useRef(new Map<string, { note: string; ask: string }>());
  const [draftPaths, setDraftPaths] = useState<ReadonlySet<string>>(new Set());
  const closedStackRef = useRef<ClosedBatch[]>([]);
  const liveDraftRef = useRef({ note, ask });
  useEffect(() => {
    liveDraftRef.current = { note, ask };
  });

  const refreshDraftPaths = useCallback((current: string | null) => {
    const set = new Set<string>();
    for (const [p, d] of draftsRef.current) if (d.note.trim() || d.ask.trim()) set.add(p);
    const live = liveDraftRef.current;
    if (current && (live.note.trim() || live.ask.trim())) set.add(current);
    setDraftPaths(set);
  }, []);

  // 切换文档：保存离开文档的草稿 / 阅读模式，恢复进入文档的
  const lastPathRef = useRef<string | null>(studyReader.activePath);
  useEffect(() => {
    const prev = lastPathRef.current;
    const next = studyReader.activePath;
    if (prev === next) return;
    lastPathRef.current = next;
    modeDocRef.current = next ?? "";
    if (!tabsEnabledRef.current) return;
    if (prev) draftsRef.current.set(prev, { ...liveDraftRef.current });
    const incoming = next ? draftsRef.current.get(next) : undefined;
    setNote(incoming?.note ?? "");
    setAsk(incoming?.ask ?? "");
    setViewModeRaw(next ? readStudyViewMode(next) : "original");
    refreshDraftPaths(next);
  }, [studyReader.activePath, refreshDraftPaths]);
  useEffect(() => {
    if (tabsEnabled) refreshDraftPaths(studyReader.activePath);
  }, [tabsEnabled, note, ask, studyReader.activePath, refreshDraftPaths]);

  const appVersion = useStore((st) => st.appVersion);
  /** 导出脱敏诊断包（仅事件计数/枚举字段，不含文档内容、路径、密钥） */
  const exportDiagnostics = async (): Promise<void> => {
    const bridge = useStore.getState().bridge;
    if (!bridge?.exportSaveText) {
      notify("warning", t("当前环境不支持导出"));
      return;
    }
    const nav = typeof navigator !== "undefined" ? navigator.platform : "";
    const platform = /mac/i.test(nav) ? "darwin" : /win/i.test(nav) ? "win32" : /linux/i.test(nav) ? "linux" : "other";
    const content = buildStudyDiagBundle(studyDiag.snapshot(), { appVersion, platform });
    const r = await bridge.exportSaveText({
      content,
      defaultPath: "vas-study-diagnostics.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (r.ok) notify("info", t("诊断包已导出（仅含事件计数，不含文档内容与路径）"));
    else if (!r.canceled) notify("warning", r.error ?? t("导出诊断包失败"));
  };

  const toggleTabs = (): void => {
    const next = !tabsEnabled;
    setTabsEnabled(next);
    writeStudyTabsEnabled(next);
    if (next) {
      modeDocRef.current = studyReader.activePath ?? "";
      if (modeDocRef.current) writeStudyViewMode(modeDocRef.current, viewMode);
    }
  };

  // 重启恢复：标签开启时持久化标签顺序与当前文档（全部关闭时不覆盖，避免清掉上次的现场）
  useEffect(() => {
    if (!tabsEnabled || studyReader.paths.length === 0) return;
    writeStudyTabsSession({ paths: studyReader.paths, active: studyReader.activePath });
  }, [tabsEnabled, studyReader.paths, studyReader.activePath]);

  // 各标签的翻译进度徽标（后台任务不依赖当前阅读的文档）
  const [tabTranslate, setTabTranslate] = useState<Record<string, TranslateJobState>>({});
  useEffect(() => {
    const bridge = useStore.getState().bridge;
    if (!tabsEnabled || !bridge?.studyTranslate) return;
    let alive = true;
    for (const p of studyReader.paths) {
      void bridge.studyTranslate({ op: "get", docKey: p }).then((r) => {
        if (alive && r.ok) setTabTranslate((m) => ({ ...m, [p]: r.state }));
      });
    }
    const off = bridge.onStudyTranslateEvent?.((ev) => {
      if (studyReader.paths.includes(ev.docKey)) setTabTranslate((m) => ({ ...m, [ev.docKey]: ev.state }));
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [tabsEnabled, studyReader.paths]);
  const tabBadges = useMemo(() => {
    const out: Record<string, { text: string; failed: boolean }> = {};
    for (const [p, st] of Object.entries(tabTranslate)) {
      if (st.status === "failed") out[p] = { text: "", failed: true };
      else if (st.status === "running" || st.status === "paused") {
        out[p] = { text: `${st.done}/${st.total}`, failed: false };
      }
    }
    return out;
  }, [tabTranslate]);
  const retryTabTranslate = (path: string): void => {
    void useStore.getState().bridge?.studyTranslate?.({ op: "resume", docKey: path });
  };

  const selectTab = (path: string): void => {
    if (path !== studyReader.activePath) setStudyReader({ activePath: path });
  };

  const closeTabPaths = async (toClose: string[]): Promise<void> => {
    if (toClose.length === 0) return;
    const withDraft = toClose.filter((p) => {
      const d = p === studyReader.activePath ? liveDraftRef.current : draftsRef.current.get(p);
      return Boolean(d && (d.note.trim() || d.ask.trim()));
    });
    if (
      withDraft.length > 0 &&
      !(await requestConfirm({
        message: t("{0} 个标签有未发送的草稿，关闭后草稿将丢失。确定关闭？").replace("{0}", String(withDraft.length)),
        danger: true,
      }))
    ) {
      return;
    }
    const r = closeTabs(studyReader.paths, studyReader.activePath, toClose);
    for (const p of toClose) draftsRef.current.delete(p);
    if (r.paths.length === 0) {
      closeStudyReader();
      return;
    }
    closedStackRef.current = pushClosed(closedStackRef.current, r.batch);
    setStudyReader({ paths: r.paths, activePath: r.active });
  };

  const reopenClosedTab = (): void => {
    const r = reopenClosed(studyReader.paths, closedStackRef.current);
    if (!r.active) {
      closedStackRef.current = r.stack;
      return;
    }
    closedStackRef.current = r.stack;
    setStudyReader({ paths: r.paths, activePath: r.active });
  };

  const tabKeyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    tabKeyHandlerRef.current = (e: KeyboardEvent): void => {
      if (!tabsEnabled || studyReader.paths.length === 0) return;
      const action = studyTabKeyAction(e);
      if (!action) return;
      e.preventDefault();
      if (action.type === "close") {
        if (studyReader.activePath) closeTabPaths([studyReader.activePath]);
      } else if (action.type === "reopen") {
        reopenClosedTab();
      } else if (action.type === "cycle") {
        const to = cycleTab(studyReader.paths, studyReader.activePath, action.dir);
        if (to) selectTab(to);
      } else {
        const to = tabByNumber(studyReader.paths, action.n);
        if (to) selectTab(to);
      }
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => tabKeyHandlerRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /**
   * 批注重新定位：按原文摘录在文字层里找回漂移 / 无法解析矩形的批注。
   * 只改锚点（笔记/颜色/时间戳保留）、整体可撤销；找不到的保持原样，绝不删除。
   */
  const relocateAnnotations = async (mode: "auto" | "manual"): Promise<void> => {
    const viewer = pdfViewerRef.current;
    if (!pdf || !viewer || annotations.length === 0 || annotating) {
      if (mode === "manual" && annotations.length === 0) notify("info", t("没有可重新定位的批注"));
      return;
    }
    const pages = [
      ...new Set(annotations.map((a) => parseAnnotationPage(a.anchor)).filter((p): p is number => !!p)),
    ];
    const itemsByPage = await viewer.getPageTextItems(pages);
    const plan = planAnnotationRelocation(annotations, highlights, itemsByPage);
    if (plan.checked === 0) {
      if (mode === "manual") notify("warning", t("该文档没有可用的文字层，无法重新定位批注"));
      return;
    }
    if (plan.moves.length > 0) {
      let nextBody = docBody;
      for (const m of plan.moves) nextBody = replaceStudyAnnotationAnchorInBody(nextBody, m.index, m.anchor);
      const base = t("已重新定位 {0} 条批注，可按 Ctrl/⌘+Z 撤销").replace("{0}", String(plan.moves.length));
      const msg =
        plan.unlocatable > 0
          ? `${base}；${t("另有 {0} 条无法定位，已保持原样").replace("{0}", String(plan.unlocatable))}`
          : base;
      const ok = await persistBodyUpdate(nextBody, msg);
      if (!ok) return;
    } else if (mode === "manual") {
      notify(
        plan.unlocatable > 0 ? "warning" : "info",
        plan.unlocatable > 0
          ? t("有 {0} 条批注无法定位，已保持原样").replace("{0}", String(plan.unlocatable))
          : t("所有批注位置正确，无需重新定位"),
      );
    } else if (plan.unlocatable > 0) {
      notify("warning", t("有 {0} 条批注无法定位，已保持原样").replace("{0}", String(plan.unlocatable)));
    }
    writeAnnoRecoverySig(annoRecoveryKey, annoRecoverySig);
  };

  const annoRecoveryKey = activePath ?? "";
  const annoRecoverySig = `${pdfTotal}|${layoutBlocks.length}|${annotations.length}`;
  const relocateAutoRef = useRef(relocateAnnotations);
  useEffect(() => {
    relocateAutoRef.current = relocateAnnotations;
  });
  useEffect(() => {
    if (!pdf || !annoRecoveryKey || pdfTotal <= 0 || annotations.length === 0 || !docMeta) return;
    if (readAnnoRecoverySig(annoRecoveryKey) === annoRecoverySig) return;
    const timer = window.setTimeout(() => void relocateAutoRef.current("auto"), 800);
    return () => window.clearTimeout(timer);
  }, [pdf, annoRecoveryKey, annoRecoverySig, pdfTotal, annotations.length, docMeta]);

  const title =
    (resolvedFilePath && studySourceBasename(resolvedFilePath)) ||
    (activePath && studySourceBasename(activePath)) ||
    studyReader.identifier ||
    t("研读");

  const openPromptInSession = async (prompt: string): Promise<void> => {
    const cwd = settings?.activeProjectPath?.trim();
    if (!cwd) {
      notify("warning", t("请先选择项目目录"));
      return;
    }
    const kernel = pickStudyAssistKernel(settings?.defaultKernel, kernels) as import("../../../shared/protocol").KernelId;
    const contextInput = {
      title,
      filePath: resolvedFilePath,
      sourceMdPath: publishedSourceMd,
      docId: studyReader.docId,
      identifier: studyReader.identifier,
      currentPage,
      bodyText: docBody || extractedMd,
      selectionText: selection?.text,
    };
    const contextAttachment = buildStudyAssistAttachment(contextInput);
    const fullPrompt = ensureStudyAssistPromptHasPath(prompt, contextInput);
    try {
      const existingTitles = (useStore.getState().studyReader.assistSessionIds ?? [])
        .map((id) => useStore.getState().sessions[id]?.meta.title)
        .filter((x): x is string => Boolean(x));
      await createSession({
        kernel,
        cwd,
        studyAssist: true,
        title: nextStudyAssistTitle(title, existingTitles),
      });
      prefillComposer(fullPrompt, [contextAttachment]);
      notify("info", t("已开会话并预填问题到输入框"));
    } catch (err) {
      notify("warning", String((err as Error)?.message ?? err));
    }
  };

  const askInSession = async (): Promise<void> => {
    const q = ask.trim() || selection?.text.trim();
    if (!q) {
      notify("warning", t("请输入问题或先选中文段"));
      return;
    }
    const quote = selection?.text
      ? `\n\n> 选区（p${selection.page}）：\n> ${selection.text.slice(0, selection.block ? 6000 : 800).replace(/\n/g, "\n> ")}`
      : "";
    const footer = formatStudyAssistPromptContext({
      title,
      filePath: resolvedFilePath,
      sourceMdPath: publishedSourceMd,
      docId: studyReader.docId,
      identifier: studyReader.identifier,
      currentPage,
    });
    const prompt = `${q}${quote}\n\n${footer}`;
    await openPromptInSession(prompt);
    setAsk("");
  };

  const mdFallback =
    extractedMd ||
    (studyReader.identifier
      ? `# ${studyReader.identifier}\n\n${t("正在拉取元数据与摘要…")}`
      : primary
        ? `# ${title}\n\n${t("正文尚未就绪；后台仍在解析，可稍后再看或查看顶栏进度。")}`
        : null);

  const exportAnnotatedPdf = async (): Promise<void> => {
    const bridge = useStore.getState().bridge;

    // 首选：写成真 PDF 批注的原文副本（其他阅读器可见高亮颜色与评论；原文件不变）
    const sourcePdf = resolvedFilePath && isPdfPath(resolvedFilePath) ? resolvedFilePath : null;
    if (bridge?.studyExportAnnotatedPdf && sourcePdf) {
      // 目录/书签被编辑过或有书签时，一并写入标准 Outline（并记录类型清单供重导入还原）
      const navigation =
        Object.keys(navOverrides).length > 0 || bookmarks.length > 0
          ? navNodes.map((n) => ({ title: n.title, page: n.page, depth: n.depth, kind: n.kind }))
          : [];
      if (highlights.length === 0 && navigation.length === 0) {
        notify("warning", t("没有可导出的批注"));
        return;
      }
      setExportingPdf(true);
      try {
        const baseName = studySourceBasename(sourcePdf).replace(/\.pdf$/i, "");
        const res = await bridge.studyExportAnnotatedPdf({
          path: sourcePdf,
          defaultPath: `${baseName || "study"}-annotated.pdf`,
          ...(navigation.length > 0 ? { navigation } : {}),
          annotations: highlights.map((h) => ({
            page: h.page,
            rects: h.rects,
            color: h.color ?? "yellow",
            note: h.note === HIGHLIGHT_ONLY_MARKER ? "" : h.note,
          })),
        });
        if (!res.ok) {
          if (!res.canceled) {
            studyDiag.record("study.export.failed", { reason: classifyStudyExportError(res.error) });
            notify("warning", res.error ?? t("导出批注 PDF 失败"));
          }
          return;
        }
        // 无法定位 = 导出端跳过 + 解析阶段没有对应高亮矩形的批注
        const skipped = res.skipped + Math.max(0, annotations.length - highlights.length);
        notify(
          "info",
          skipped > 0
            ? t("已导出带批注的 PDF（写入 {0} 条，{1} 条无法定位已跳过）")
                .replace("{0}", String(res.written))
                .replace("{1}", String(skipped))
            : t("已导出带批注的 PDF（写入 {0} 条批注）").replace("{0}", String(res.written)),
        );
      } finally {
        setExportingPdf(false);
      }
      return;
    }

    // 回退：旧环境无该通道时，仍用页面截图 + HTML 打印导出
    if (!bridge?.exportHtmlToPdf) {
      notify("warning", t("当前环境不支持 PDF 导出"));
      return;
    }
    setExportingPdf(true);
    try {
      const annotatedPages = [
        ...new Set(
          annotations
            .map((a) => parseAnnotationPage(a.anchor))
            .filter((p): p is number => typeof p === "number" && p >= 1),
        ),
      ].sort((a, b) => a - b);

      let pageSnapshots: AnnotatedPdfPageSnapshot[] = [];
      if (pdfViewerRef.current) {
        pageSnapshots = await pdfViewerRef.current.capturePages(
          annotatedPages.length > 0 ? annotatedPages : undefined,
        );
      }
      if (pageSnapshots.length === 0) {
        const pageEls = document.querySelectorAll<HTMLElement>(
          ".study-pdf-viewer [data-study-page]",
        );
        pageEls.forEach((el) => {
          const page = Number(el.dataset.studyPage);
          const canvas = el.querySelector<HTMLCanvasElement>("canvas");
          if (!page || !canvas || canvas.width === 0 || canvas.height === 0) return;
          try {
            pageSnapshots.push({
              page,
              dataUrl: canvas.toDataURL("image/png"),
              width: canvas.width,
              height: canvas.height,
            });
          } catch {
            /* ignore tainted canvas */
          }
        });
      }
      const html = buildAnnotatedPdfExportHtml({
        title,
        annotations,
        highlights,
        pageSnapshots,
      });
      const baseName = title.replace(/\.pdf$/i, "").replace(/[^\w\u4e00-\u9fa5.-]+/g, "_");
      const res = await bridge.exportHtmlToPdf({
        html,
        defaultPath: `${baseName || "study"}-annotated.pdf`,
      });
      if (!res.ok) {
        if (!res.canceled) notify("warning", res.error ?? t("导出批注 PDF 失败"));
        return;
      }
      notify("info", t("已导出批注 PDF"));
    } finally {
      setExportingPdf(false);
    }
  };

  const translateDocKey = activePath || studyReader.docId || studyReader.identifier || "default";
  const translateBlocks = useMemo(
    () =>
      buildReflowBlocksFromMarkdown(docBody || extractedMd || "").map((b) => ({
        id: b.id,
        page: b.page,
        source: b.source,
      })),
    [docBody, extractedMd],
  );

  // 阅读时长（本地）：窗口可见+聚焦且近期有交互才计时
  const [readSeconds, setReadSeconds] = useState(0);
  const lastActivityRef = useRef(0);
  useEffect(() => {
    setReadSeconds(readStudyUsage()[translateDocKey]?.seconds ?? 0);
    lastActivityRef.current = Date.now();
    const mark = (): void => {
      lastActivityRef.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "wheel", "mousemove"] as const;
    for (const ev of events) window.addEventListener(ev, mark, { passive: true });
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (
        isReadingActive({
          now,
          lastActivityAt: lastActivityRef.current,
          visible: document.visibilityState === "visible",
          focused: document.hasFocus(),
        })
      ) {
        setReadSeconds(addStudyReadingSeconds(translateDocKey, STUDY_USAGE_TICK_MS / 1000, now));
      }
    }, STUDY_USAGE_TICK_MS);
    return () => {
      window.clearInterval(timer);
      for (const ev of events) window.removeEventListener(ev, mark);
    };
  }, [translateDocKey]);

  useEffect(() => {
    setFormulaMap(readFormulaLatex(translateDocKey));
    setRegionPop(null);
  }, [translateDocKey]);

  /** 裁出区域原图（按需渲染）；只有用户点击解释/转 LaTeX/回退展示时才会调用。 */
  const captureAttachment = useCallback(
    async (att: StudyAttachment): Promise<string | null> =>
      (await pdfViewerRef.current?.captureRegion(att.page, att.rect)) ?? null,
    [],
  );

  /** 点击解释：此时才把原图（本地文件路径）发给助读，结果进入新的助读会话并带原文引用。 */
  const sendAttachmentToSession = async (
    att: StudyAttachment,
    build: (att: StudyAttachment, imagePath: string) => string,
  ): Promise<void> => {
    const bridge = useStore.getState().bridge;
    const dataUrl = await captureAttachment(att);
    if (!dataUrl || !bridge?.studySaveCrop) {
      notify("warning", t("无法裁切该区域原图"));
      return;
    }
    const saved = await bridge.studySaveCrop({ docKey: translateDocKey, id: att.id, dataUrl });
    if (!saved.ok) {
      notify("warning", saved.error);
      return;
    }
    await openPromptInSession(build(att, saved.path));
  };

  // ───────── 图解（可视化解读）：留在阅读器内，结果显示在右栏「图解」页 ─────────
  const [visualByDoc, setVisualByDoc] = useState<
    Record<
      string,
      {
        cache: StudyVisualCache;
        target: StudyVisualTarget | null;
        view: StudyVisualView | null;
        job: StudyVisualJob | null;
      }
    >
  >({});
  const visualRunsRef = useRef(new Map<string, string>());
  const visualRequestSeq = useRef(0);
  const [hoverSource, setHoverSource] = useState<StudyHighlightItem | null>(null);

  const visualDoc = visualByDoc[translateDocKey];
  const visualCache = visualDoc?.cache;
  const visualTarget = visualDoc?.target ?? null;
  const visualView = visualDoc?.view ?? null;
  const visualJob = visualDoc?.job ?? null;
  const visualEntryKey =
    visualTarget && visualView ? visualCacheEntryKey(visualTarget.id, visualView) : "";
  const visualResult: StudyVisualResult | null =
    visualEntryKey && visualCache ? visualCache.entries[visualEntryKey] ?? null : null;

  useEffect(() => {
    const cache = readStudyVisualCache(translateDocKey);
    const last = cache.last ? cache.entries[cache.last] : undefined;
    setVisualByDoc((prev) => {
      const existing = prev[translateDocKey] as (typeof prev)[string] | undefined;
      if (existing) return prev;
      const target: StudyVisualTarget | null = last
        ? {
            kind: last.target.kind,
            docKey: last.target.docKey,
            id: last.target.id,
            label: last.target.label,
            pages: last.target.pages,
            text: last.target.text ?? "",
            fingerprint: last.target.fingerprint,
            ...(last.target.caption ? { caption: last.target.caption } : {}),
            ...(last.target.blockIds ? { blockIds: last.target.blockIds } : {}),
            ...(last.target.attachmentId ? { attachmentId: last.target.attachmentId } : {}),
            ...(last.target.latex ? { latex: last.target.latex } : {}),
          }
        : null;
      return {
        ...prev,
        [translateDocKey]: { cache, target, view: last?.view ?? null, job: null },
      };
    });
    setHoverSource(null);
  }, [translateDocKey]);

  const updateVisualDoc = useCallback(
    (
      docKey: string,
      updater: (prev: {
        cache: StudyVisualCache;
        target: StudyVisualTarget | null;
        view: StudyVisualView | null;
        job: StudyVisualJob | null;
      }) => {
        cache: StudyVisualCache;
        target: StudyVisualTarget | null;
        view: StudyVisualView | null;
        job: StudyVisualJob | null;
      },
    ) => {
      setVisualByDoc((prev) => {
        const cur = prev[docKey] ?? { cache: readStudyVisualCache(docKey), target: null, view: null, job: null };
        return { ...prev, [docKey]: updater(cur) };
      });
    },
    [],
  );

  const openVisualRail = (): void => {
    setRailTab("visual");
    if (layoutPrefs.rightCollapsed) updateLayoutPrefs((p) => ({ ...p, rightCollapsed: false }));
  };

  const runVisual = async (
    target: StudyVisualTarget,
    view: StudyVisualView,
    opts: { force?: boolean; attachment?: StudyAttachment } = {},
  ): Promise<void> => {
    const docKey = target.docKey;
    openVisualRail();
    const entryKey = visualCacheEntryKey(target.id, view);
    const cached = (visualByDoc[docKey]?.cache ?? readStudyVisualCache(docKey)).entries[entryKey];
    updateVisualDoc(docKey, (prev) => ({
      ...prev,
      target,
      view,
      cache: cached ? { ...prev.cache, last: entryKey } : prev.cache,
      job: cached && !opts.force && cached.target.fingerprint === target.fingerprint ? null : prev.job,
    }));
    if (cached && !opts.force && cached.target.fingerprint === target.fingerprint) {
      const previous = visualRunsRef.current.get(docKey);
      if (previous) {
        void useStore.getState().bridge?.studyVisual?.({ op: "cancel", requestId: previous });
        visualRunsRef.current.delete(docKey);
      }
      updateVisualDoc(docKey, (prev) => ({ ...prev, job: null }));
      writeStudyVisualCache(docKey, { ...readStudyVisualCache(docKey), last: entryKey });
      return;
    }

    const bridge = useStore.getState().bridge;
    if (!bridge?.studyVisual) {
      updateVisualDoc(docKey, (prev) => ({
        ...prev,
        job: { status: "failed", target, view, error: "当前环境不支持图解生成" },
      }));
      return;
    }

    // 同一文档同时只进行一次生成：取消尚未完成的上一次
    const previous = visualRunsRef.current.get(docKey);
    if (previous) void bridge.studyVisual({ op: "cancel", requestId: previous });
    visualRequestSeq.current += 1;
    const requestId = `visual-${visualRequestSeq.current}-${translateDocKey.length}`;
    visualRunsRef.current.set(docKey, requestId);
    updateVisualDoc(docKey, (prev) => ({ ...prev, job: { status: "running", target, view, requestId } }));

    let imagePath: string | undefined;
    if (opts.attachment) {
      const dataUrl = await captureAttachment(opts.attachment);
      if (dataUrl && bridge.studySaveCrop) {
        const saved = await bridge.studySaveCrop({ docKey, id: opts.attachment.id, dataUrl });
        if (saved.ok) imagePath = saved.path;
      }
    }
    if (visualRunsRef.current.get(docKey) !== requestId) return;

    const prompt = buildStudyVisualPrompt({
      target,
      view,
      language: locale,
      title,
      toc:
        target.kind === "document"
          ? navNodes
              .filter((n) => n.kind === "toc")
              .map((n) => ({ title: n.title, page: n.page, depth: n.depth }))
          : undefined,
      ...(imagePath ? { imagePath } : {}),
    });
    const cwd =
      settings?.activeProjectPath?.trim() ||
      (resolvedFilePath && resolvedFilePath.includes("/")
        ? resolvedFilePath.slice(0, resolvedFilePath.lastIndexOf("/")) || "/"
        : "");
    let res: Awaited<ReturnType<NonNullable<typeof bridge.studyVisual>>>;
    try {
      res = await bridge.studyVisual({
        op: "generate",
        requestId,
        prompt,
        kernel: pickStudyAssistKernel(settings?.defaultKernel, kernels),
        cwd,
      });
    } catch (err) {
      res = { ok: false, error: String((err as Error)?.message ?? err) };
    }
    if (visualRunsRef.current.get(docKey) !== requestId) return;
    visualRunsRef.current.delete(docKey);

    if (!res.ok) {
      updateVisualDoc(docKey, (prev) => ({
        ...prev,
        job: res.canceled
          ? { status: "canceled", target, view }
          : { status: "failed", target, view, error: res.error || "图解生成失败" },
      }));
      return;
    }
    const parsed = parseStudyVisualReply(res.text, target, view);
    if (!parsed.ok) {
      updateVisualDoc(docKey, (prev) => ({
        ...prev,
        job: { status: "failed", target, view, error: parsed.error, fallbackText: parsed.fallbackText },
      }));
      return;
    }
    updateVisualDoc(docKey, (prev) => {
      const cache = putStudyVisualResult(prev.cache, parsed.result);
      writeStudyVisualCache(docKey, cache);
      return { ...prev, cache, job: null };
    });
  };

  const cancelVisual = (): void => {
    const docKey = translateDocKey;
    const requestId = visualRunsRef.current.get(docKey);
    if (requestId) {
      void useStore.getState().bridge?.studyVisual?.({ op: "cancel", requestId });
      visualRunsRef.current.delete(docKey);
    }
    updateVisualDoc(docKey, (prev) =>
      prev.job?.status === "running"
        ? { ...prev, job: { status: "canceled", target: prev.job.target, view: prev.job.view } }
        : prev,
    );
  };

  const documentVisualTarget = (paneText?: string): StudyVisualTarget => {
    const body = docBody || extractedMd || paneText || "";
    return {
      kind: "document",
      docKey: translateDocKey,
      id: "document",
      label: title,
      pages: [1, Math.max(1, pdfTotal)],
      text: body,
      // 目录由正文解析得到，加载时机晚于正文；指纹只取标题和正文，避免目录到达后缓存被误判为过期
      fingerprint: studyVisualFingerprint(`${title}\n${body}`),
    };
  };

  const startDocumentVisual = (view?: StudyVisualView, force = false): void => {
    const target = documentVisualTarget(mdViewerRef.current?.getText() || "");
    if (!target.text.trim() && navNodes.length === 0) {
      openVisualRail();
      updateVisualDoc(translateDocKey, (prev) => ({
        ...prev,
        target,
        view: view ?? "argument-map",
        job: { status: "failed", target, view: view ?? "argument-map", error: "正文尚未就绪，请稍后再试" },
      }));
      return;
    }
    void runVisual(target, view ?? defaultViewForTarget("document"), { force });
  };

  const selectionContext = (text: string): { contextBefore?: string; contextAfter?: string } => {
    const body = docBody || extractedMd || "";
    const needle = text.trim().slice(0, 80);
    if (!body || !needle) return {};
    const idx = body.indexOf(needle);
    if (idx < 0) return {};
    const end = idx + Math.min(text.trim().length, body.length - idx);
    return {
      contextBefore: body.slice(Math.max(0, idx - 600), idx),
      contextAfter: body.slice(end, end + 600),
    };
  };

  const startSelectionVisual = (): void => {
    if (!selection?.text.trim()) return;
    const block = selection.block;
    const kind = block ? targetKindFromBlockSelection(block.kind, block.paragraphs) : "selection";
    const pages: [number, number] = block ? block.pages : [selection.page, selection.page];
    const id = block?.blockIds.length
      ? `blocks:${block.blockIds[0]}..${block.blockIds[block.blockIds.length - 1]}`
      : `sel:p${selection.page}:${studyVisualFingerprint(selection.text)}`;
    const label =
      block?.kind === "section" && block.title
        ? block.title
        : selection.text.replace(/\s+/g, " ").trim().slice(0, 60);
    const target: StudyVisualTarget = {
      kind,
      docKey: translateDocKey,
      id,
      label,
      pages,
      text: selection.text,
      fingerprint: studyVisualFingerprint(selection.text),
      ...(block?.blockIds.length ? { blockIds: block.blockIds } : {}),
      ...selectionContext(selection.text),
    };
    void runVisual(target, defaultViewForTarget(kind, selection.text));
  };

  const attachmentVisualTarget = (att: StudyAttachment): StudyVisualTarget => {
    const latex = att.kind === "formula" ? formulaMap[att.id] : undefined;
    const pageText = attachmentContextText(
      docBody || extractedMd || "",
      att.page,
      att.caption,
      3600,
      latex,
    );
    return {
      kind: att.kind,
      docKey: translateDocKey,
      id: `att:${att.id}`,
      label: att.caption || `${att.kind === "formula" ? "公式" : att.kind === "figure" ? "插图" : "表格"} ${att.id}`,
      pages: [att.page, att.page],
      text: pageText,
      fingerprint: studyVisualFingerprint(`${att.id}|${att.caption ?? ""}|${latex ?? ""}|${pageText}`),
      attachmentId: att.id,
      ...(latex ? { latex } : {}),
      ...(att.caption ? { caption: att.caption } : {}),
    };
  };

  const startAttachmentVisual = (att: StudyAttachment): void => {
    const target = attachmentVisualTarget(att);
    void runVisual(target, defaultViewForTarget(att.kind), { attachment: att });
  };

  const changeVisualView = (view: StudyVisualView): void => {
    if (!visualTarget || !isViewAllowed(visualTarget.kind, view)) return;
    if (visualTarget.kind === "document") {
      startDocumentVisual(view);
      return;
    }
    const att = visualTarget.attachmentId
      ? attachments.find((a) => a.id === visualTarget.attachmentId)
      : undefined;
    void runVisual(visualTarget, view, att ? { attachment: att } : {});
  };

  const regenerateVisual = (): void => {
    if (!visualTarget || !visualView) return;
    if (visualTarget.kind === "document") {
      startDocumentVisual(visualView, true);
      return;
    }
    const att = visualTarget.attachmentId
      ? attachments.find((a) => a.id === visualTarget.attachmentId)
      : undefined;
    // 重新生成时使用当前原文，刷新指纹
    let target = visualTarget;
    if (att) target = attachmentVisualTarget(att);
    else if (selection?.text && visualTarget.id === `sel:p${selection.page}:${studyVisualFingerprint(selection.text)}`) {
      target = { ...visualTarget, text: selection.text, fingerprint: studyVisualFingerprint(selection.text) };
    }
    void runVisual(target, visualView, { force: true, ...(att ? { attachment: att } : {}) });
  };

  const visualLocateSeq = useRef(0);
  const visualHoverSeq = useRef(0);

  /** 解析图解来源的精确位置：版面块 pN-bM、段落块 pN-sM，或原文摘录。找不到时返回空数组。 */
  const resolveVisualSourceRects = async (ref: StudyVisualSourceRef): Promise<NormalizedRect[]> => {
    if (ref.blockId && /-b\d+$/.test(ref.blockId)) {
      const rects =
        resolveAnnotationHighlights(
          [{ anchor: ref.blockId, note: "", highlightOnly: true } as StudyAnnotationItem],
          layoutBlocks,
        )[0]?.rects ?? [];
      if (rects.length > 0) return rects;
    }
    const viewer = pdfViewerRef.current;
    if (!viewer) return [];
    if (ref.blockId && /-s\d+$/.test(ref.blockId) && viewer.getTextBlocks) {
      const blocks = await viewer.getTextBlocks(ref.page);
      const hit = blocks.find((b) => b.id === ref.blockId);
      if (hit) return hit.lineRects.length > 0 ? hit.lineRects.slice(0, 12) : [hit.rect];
    }
    if (ref.quote && viewer.findQuoteRects) {
      const rects = await viewer.findQuoteRects(ref.page, ref.quote);
      if (rects.length > 0) return rects;
    }
    return [];
  };

  const jumpToVisualSource = (ref: StudyVisualSourceRef): void => {
    if (viewMode === "reflow") setViewMode("original");
    visualLocateSeq.current += 1;
    const seq = visualLocateSeq.current;
    const nonce = seq;
    setStudyReader({
      jump: {
        page: ref.page,
        ...(ref.blockId && /-b\d+$/.test(ref.blockId) ? { blockId: ref.blockId } : {}),
        nonce,
      },
    });
    if (!pdf) {
      if (ref.quote) requestJumpPage(ref.page, false, { quote: ref.quote });
      return;
    }
    const needsDetail = Boolean((ref.blockId && /-s\d+$/.test(ref.blockId)) || (ref.quote && !(ref.blockId && /-b\d+$/.test(ref.blockId))));
    if (!needsDetail) return;
    void resolveVisualSourceRects(ref).then((rects) => {
      if (seq !== visualLocateSeq.current || rects.length === 0) return;
      // 等页级跳转的整页闪烁先写入，再用精确位置替换
      window.setTimeout(() => {
        if (seq !== visualLocateSeq.current) return;
        setFlash({
          id: `flash-visual-${seq}`,
          page: ref.page,
          anchor: ref.blockId ?? `p${ref.page}`,
          note: "",
          rects,
        });
      }, 0);
    });
  };

  const hoverVisualSource = (ref: StudyVisualSourceRef | null): void => {
    visualHoverSeq.current += 1;
    const seq = visualHoverSeq.current;
    if (!ref) {
      setHoverSource(null);
      return;
    }
    const show = (rects: NormalizedRect[]): void => {
      if (seq !== visualHoverSeq.current) return;
      setHoverSource({
        id: "hover-source",
        page: ref.page,
        anchor: ref.blockId ?? `p${ref.page}`,
        note: "",
        rects: rects.length > 0 ? rects : [{ x0: 0.02, y0: 0.02, x1: 0.98, y1: 0.98 }],
      });
    };
    if (!pdf) {
      show([]);
      return;
    }
    void resolveVisualSourceRects(ref).then(show, () => show([]));
  };

  const visualCurrentFingerprint = ((): string | undefined => {
    if (!visualTarget) return undefined;
    if (visualTarget.kind === "document") return documentVisualTarget().fingerprint;
    if (visualTarget.attachmentId) {
      const att = attachments.find((a) => a.id === visualTarget.attachmentId);
      return att ? attachmentVisualTarget(att).fingerprint : undefined;
    }
    if (selection?.text) {
      const block = selection.block;
      const id = block?.blockIds.length
        ? `blocks:${block.blockIds[0]}..${block.blockIds[block.blockIds.length - 1]}`
        : `sel:p${selection.page}:${studyVisualFingerprint(selection.text)}`;
      if (id === visualTarget.id) return studyVisualFingerprint(selection.text);
    }
    return undefined;
  })();

  const visualHighlights = useMemo(
    () => (hoverSource ? [...viewerHighlights, hoverSource] : viewerHighlights),
    [viewerHighlights, hoverSource],
  );

  return (
    <div className="study-reader" data-testid="study-reader">
      <header className="study-reader-bar">
        <div className="study-reader-bar-main">
          <BookMarked size={16} strokeWidth={1.75} aria-hidden />
          <strong className="study-reader-title" title={title}>
            {title}
          </strong>
          {readSeconds >= 60 ? (
            <span className="muted small" data-testid="study-reader-read-time" title={t("阅读时长（仅本机统计）")}>
              {t("阅读时长")} {formatReadingTime(readSeconds)}
            </span>
          ) : null}
          {primary ? (
            <span className="study-reader-phase muted small" data-testid="study-reader-phase">
              {t(learningPhaseLabel(primary.phase))}
              {primary.unitsTotal > 0
                ? ` ${primary.unitsDone}/${primary.unitsTotal}`
                : ""}
              {primary.message ? ` · ${primary.message}` : ""}
            </span>
          ) : null}
        </div>
        <div className="study-reader-bar-actions">
          <StudyTranslateBar
            docKey={translateDocKey}
            blocks={translateBlocks}
            pages={pdfTotal}
            kernel={String(pickStudyAssistKernel(settings?.defaultKernel, kernels))}
            cwd={settings?.activeProjectPath?.trim() || undefined}
          />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="study-reader-visual-document"
            onClick={() => startDocumentVisual()}
            title={t("用结构图解读整篇文章")}
          >
            <Network size={13} aria-hidden />
            {t("全文图解")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="study-reader-revision"
            disabled={!docMeta}
            onClick={() => setRevisionOpen(true)}
            title={t("修订解析稿")}
          >
            {t("修订解析稿")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="study-reader-diagnostics"
            onClick={() => void exportDiagnostics()}
            title={t("导出脱敏诊断包（仅含事件计数，不含文档内容、路径与密钥）")}
          >
            {t("诊断包")}
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-sm${tabsEnabled ? " active" : ""}`}
            data-testid="study-reader-tabs-toggle"
            aria-pressed={tabsEnabled}
            onClick={toggleTabs}
            title={t("多文档标签页（Cmd/Ctrl+W 关闭，Cmd/Ctrl+Shift+T 重开，Ctrl+Tab 切换）")}
          >
            {t("标签页")}
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm${layoutPrefs.leftCollapsed ? "" : " active"}`}
            data-testid="study-reader-left-toggle"
            aria-pressed={!layoutPrefs.leftCollapsed}
            onClick={() => updateLayoutPrefs((p) => ({ ...p, leftCollapsed: !p.leftCollapsed }))}
            title={`${t("折叠目录")} (Cmd/Ctrl+L)`}
            aria-label={t("折叠目录")}
          >
            <PanelLeft size={14} />
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm${layoutPrefs.rightCollapsed ? "" : " active"}`}
            data-testid="study-reader-right-toggle"
            aria-pressed={!layoutPrefs.rightCollapsed}
            onClick={() => updateLayoutPrefs((p) => ({ ...p, rightCollapsed: !p.rightCollapsed }))}
            title={`${t("折叠侧栏")} (Cmd/Ctrl+J)`}
            aria-label={t("折叠侧栏")}
          >
            <PanelRight size={14} />
          </button>
          {activeAssistSessionId ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="study-reader-switch-session"
              onClick={() => setActive(activeAssistSessionId)}
              title={t("研读会话")}
            >
              <MessageSquarePlus size={13} aria-hidden />
              {t("研读会话")}
            </button>
          ) : null}
          <button
            type="button"
            className={`btn btn-ghost btn-sm${isCurrentPageBookmarked ? " active" : ""}`}
            data-testid="study-reader-bookmark-toggle"
            aria-pressed={isCurrentPageBookmarked}
            onClick={handleToggleBookmark}
            title={isCurrentPageBookmarked ? t("取消书签") : t("收藏当前页")}
          >
            <Bookmark size={13} aria-hidden />
            {isCurrentPageBookmarked ? t("取消书签") : t("书签")}
          </button>
          <span className="study-view-mode-group" role="group">
            <button
              type="button"
              className={`btn btn-ghost btn-sm${viewMode === "parallel" ? " active" : ""}`}
              data-testid="study-reader-parallel-toggle"
              aria-pressed={viewMode === "parallel"}
              onClick={() => setViewMode((m) => (m === "parallel" ? "original" : "parallel"))}
              title={t("平行对照")}
            >
              <Columns2 size={13} aria-hidden />
              {t("平行对照")}
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm${viewMode === "reflow" ? " active" : ""}`}
              data-testid="study-reader-reflow-toggle"
              aria-pressed={viewMode === "reflow"}
              onClick={() => setViewMode((m) => (m === "reflow" ? "original" : "reflow"))}
              title={t("切换双语重排阅读")}
            >
              <Languages size={13} aria-hidden />
              {viewMode === "reflow" ? t("原版视图") : t("双语重排")}
            </button>
          </span>
          {pdf ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={exportingPdf}
              data-testid="study-reader-export-pdf"
              onClick={() => void exportAnnotatedPdf()}
              title={t("导出含高亮与批注的 PDF")}
            >
              <Download size={13} aria-hidden />
              {t("导出批注 PDF")}
            </button>
          ) : null}
          <button
            type="button"
            className={`btn btn-ghost btn-sm${knowledgeOpen ? " active" : ""}`}
            data-testid="study-reader-knowledge"
            aria-pressed={knowledgeOpen}
            onClick={() => toggleKnowledge()}
          >
            <Library size={13} aria-hidden />
            {knowledgeOpen ? t("收起知识库") : t("打开知识库")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            data-testid="study-reader-close"
            title={t("返回开始会话")}
            onClick={() => closeStudyReader()}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {tabsEnabled && studyReader.paths.length > 0 ? (
        <StudyReaderTabs
          paths={studyReader.paths}
          activePath={studyReader.activePath}
          draftPaths={draftPaths}
          badges={tabBadges}
          onBadgeRetry={retryTabTranslate}
          onSelect={selectTab}
          onClose={closeTabPaths}
          onReorder={(from, to) => setStudyReader({ paths: reorderTabs(studyReader.paths, from, to) })}
        />
      ) : null}

      {failedJob ? (
        <div className="study-reader-error-banner" role="alert" data-testid="study-reader-error">
          <span>{failedJob.error || failedJob.message || t("研读失败")}</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void retryLearningJob(failedJob.id)}
          >
            <RotateCcw size={12} aria-hidden />
            {t("重试")}
          </button>
        </div>
      ) : null}

      <div
        className={`study-reader-body${railTab === "visual" ? " study-reader-body--visual" : ""}`}
        style={{ gridTemplateColumns }}
      >
        {!layoutPrefs.leftCollapsed ? (
          <>
            <aside className="study-reader-toc" data-testid="study-reader-toc" aria-label={t("目录")}>
              <div className="study-left-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  className={leftTab === "toc" ? "active" : ""}
                  aria-selected={leftTab === "toc"}
                  onClick={() => setLeftTab("toc")}
                >
                  <ListTree size={12} aria-hidden />
                  {t("目录")}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={leftTab === "search" ? "active" : ""}
                  aria-selected={leftTab === "search"}
                  data-testid="study-left-search-tab"
                  onClick={() => setLeftTab("search")}
                >
                  <Search size={12} aria-hidden />
                  {t("搜索")}
                  {leftSearchHits.length > 0 ? ` (${leftSearchHits.length})` : ""}
                </button>
              </div>
              {leftTab === "search" ? (
                <div className="study-rail-note" data-testid="study-left-search-pane">
                  <input
                    type="text"
                    className="input"
                    value={leftSearchQuery}
                    placeholder={t("输入关键词搜索全文…")}
                    onChange={(e) => void runLeftSearch(e.target.value)}
                    data-testid="study-left-search-input"
                  />
                  {leftSearchQuery.trim() && leftSearchHits.length === 0 ? (
                    <p className="muted small">{t("无匹配")}</p>
                  ) : (
                    <ul className="study-search-hits">
                      {leftSearchHits.map((hit, idx) => (
                        <li key={`${hit.page}-${idx}`}>
                          <button
                            type="button"
                            className="study-search-hit-btn"
                            onClick={() => {
                              if (viewMode === "reflow") setViewMode("original");
                              requestJumpPage(hit.page, false, {
                                ...(hit.headingId ? { headingId: hit.headingId } : {}),
                                ...(typeof hit.offset === "number" ? { offset: hit.offset } : {}),
                                ...(!pdf && leftSearchQuery.trim()
                                  ? { quote: leftSearchQuery.trim() }
                                  : {}),
                              });
                            }}
                          >
                            <span className="muted small">{pdf ? `p${hit.page}` : `#${hit.page}`}</span>
                            <span>{hit.excerpt}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <>
                  {navNodes.length === 0 ? (
                    <p className="muted small">{t("解析大纲后显示；也可按页浏览")}</p>
                  ) : (
                    <StudyNavTree
                      nodes={navNodes}
                      activeId={activeNavId}
                      onJump={(page) => {
                        if (viewMode === "reflow") setViewMode("original");
                        // Markdown：page 为标题序号；附带 headingId 便于中栏精确定位
                        requestJumpPage(
                          page,
                          false,
                          !pdf && page >= 1 ? { headingId: `h-${page - 1}` } : undefined,
                        );
                      }}
                      onChange={handleNavChange}
                    />
                  )}
                  {studyReader.paths.length > 1 ? (
                    <div className="study-path-list">
                      <div className="study-rail-section-title">{t("文件")}</div>
                      {studyReader.paths.map((p) => (
                        <button
                          key={p}
                          type="button"
                          className={`study-toc-item${p === activePath ? " active" : ""}`}
                          onClick={() => setStudyReader({ activePath: p })}
                        >
                          {studySourceBasename(p)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              )}
            </aside>
            <div
              className={`study-resize-handle${draggingSide === "left" ? " dragging" : ""}`}
              onPointerDown={(e) => startResize("left", e)}
              role="separator"
              aria-orientation="vertical"
            />
          </>
        ) : null}

        <main ref={mainPaneRef} className="study-reader-main" data-testid="study-reader-main">
          {viewMode === "reflow" ? (
            <StudyBilingualReflowPane
              docKey={activePath || studyReader.docId || studyReader.identifier || "default"}
              markdown={docBody || extractedMd || ""}
              currentPage={currentPage}
              activeBlockId={activeReflowBlockId}
              onActiveBlockChange={(id, page) => {
                setActiveReflowBlockId(id);
                setCurrentPage(page);
              }}
              onJumpPdfPage={(page) => {
                setViewMode("original");
                requestJumpPage(page);
              }}
              onTranslateInSession={(prompt) => void openPromptInSession(prompt)}
            />
          ) : null}
          <div
            className="study-parallel-split"
            style={{
              display: viewMode === "reflow" ? "none" : "grid",
              gridTemplateColumns:
                viewMode === "parallel"
                  ? `${layoutPrefs.parallelSplitPct}% 4px minmax(0, 1fr)`
                  : "minmax(0, 1fr)",
            }}
          >
            <div className="study-parallel-left">
              {pdf && activePath ? (
                <StudyPdfViewer
                  ref={pdfViewerRef}
                  filePath={activePath}
                  hidden={viewMode === "reflow"}
                  layoutBusy={draggingSide !== null}
                  onToc={onToc}
                  onPageChange={handlePageChange}
                  jumpRequest={jumpRequest}
                  onSelection={setSelection}
                  highlights={visualHighlights}
                  activeHighlightId={activeHighlightId}
                  onHighlightClick={handleHighlightClick}
                  regions={attachments}
                  onRegionClick={(att, at) => setRegionPop({ att, at })}
                  headingHints={headingHints}
                  selectedBlockIds={selection?.block?.blockIds}
                />
              ) : (
                <StudyMarkdownPane
                  ref={mdViewerRef}
                  filePath={activePath && !pdf ? activePath : publishedSourceMd}
                  fallbackMarkdown={mdFallback}
                  onSelection={setSelection}
                  onToc={onToc}
                  onText={setExtractedMd}
                  onHeadingChange={handlePageChange}
                  jumpRequest={jumpRequest}
                  highlights={mdHighlights}
                  activeHighlightId={activeHighlightId}
                  onHighlightClick={handleHighlightClick}
                />
              )}
            </div>
            {viewMode === "parallel" ? (
              <>
                <div
                  className={`study-resize-handle${draggingSide === "parallel" ? " dragging" : ""}`}
                  onPointerDown={startParallelResize}
                  role="separator"
                  aria-orientation="vertical"
                />
                <StudyParallelTranslationPane
                  docKey={activePath || studyReader.docId || studyReader.identifier || "default"}
                  markdown={docBody || extractedMd || ""}
                  currentPage={currentPage}
                  onJumpPdfPage={(page) => requestJumpPage(page)}
                  onTranslateInSession={(prompt) => void openPromptInSession(prompt)}
                />
              </>
            ) : null}
          </div>
          {popoverStyle && selection?.text ? (
            <div
              className="study-selection-popover"
              style={popoverStyle}
              data-testid="study-selection-popover"
              onMouseDown={(e) => e.preventDefault()}
            >
              {selection.block ? (
                <>
                  <span
                    className="study-block-chip"
                    data-testid="study-block-chip"
                    title={selection.block.singlePage ? undefined : t("跨页选区不能高亮")}
                  >
                    {selection.block.kind === "section"
                      ? t("已选本节")
                      : selection.block.kind === "range"
                        ? t("已选范围")
                        : t("已选此段")}
                    {selection.block.kind !== "paragraph" && selection.block.paragraphs > 0
                      ? ` · ${selection.block.paragraphs} ${t("段")}`
                      : ""}
                  </span>
                  <span className="study-pdf-toolbar-sep" aria-hidden />
                </>
              ) : null}
              {!selection.block || selection.block.singlePage ? (
                <>
                  <span className="study-color-swatches" role="group" aria-label={t("一键高亮")}>
                    {STUDY_HIGHLIGHT_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className="study-color-dot"
                        data-color={c}
                        data-testid={`study-quick-hl-${c}`}
                        disabled={annotating}
                        title={t("一键高亮")}
                        aria-label={`${t("一键高亮")} (${c})`}
                        onClick={() => void quickHighlight(c)}
                      />
                    ))}
                  </span>
                  <span className="study-pdf-toolbar-sep" aria-hidden />
                </>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setRailTab("note");
                  window.requestAnimationFrame(() => noteInputRef.current?.focus());
                }}
              >
                <NotebookPen size={13} aria-hidden />
                {t("批注")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setRailTab("ask");
                  window.requestAnimationFrame(() => askInputRef.current?.focus());
                }}
              >
                <MessageSquarePlus size={13} aria-hidden />
                {t("助读")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="study-selection-visual"
                title={
                  selection.block?.kind === "section"
                    ? t("用结构图解读这一节")
                    : selection.block?.kind === "range"
                      ? t("用结构图解读这几段")
                      : t("用结构图解读这一段")
                }
                onClick={startSelectionVisual}
              >
                <Network size={13} aria-hidden />
                {t("图解")}
              </button>
              {selection.block ? (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="study-block-explain"
                    onClick={() => void openPromptInSession(buildBlockPrompt("explain", selection.block!))}
                  >
                    <Sparkles size={13} aria-hidden />
                    {t("解释")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-testid="study-block-summarize"
                    onClick={() => void openPromptInSession(buildBlockPrompt("summarize", selection.block!))}
                  >
                    <ListTree size={13} aria-hidden />
                    {t("总结")}
                  </button>
                </>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="study-selection-translate"
                onClick={() => {
                  void openPromptInSession(
                    selection.block
                      ? buildBlockPrompt("translate", selection.block)
                      : buildSelectionTranslatePrompt(selection.text, selection.page),
                  );
                }}
              >
                <Languages size={13} aria-hidden />
                {t("翻译")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(selection.text).then(
                    () => notify("info", t("已复制选区")),
                    () => undefined,
                  );
                }}
              >
                <Copy size={13} aria-hidden />
                {t("复制")}
              </button>
              {selection.block ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  data-testid="study-block-clear"
                  title={t("取消选择")}
                  aria-label={t("取消选择")}
                  onClick={() => setSelection(null)}
                >
                  <X size={13} aria-hidden />
                </button>
              ) : null}
            </div>
          ) : null}
        </main>

        {!layoutPrefs.rightCollapsed ? (
          <>
            <div
              className={`study-resize-handle${draggingSide === "right" ? " dragging" : ""}`}
              onPointerDown={(e) => startResize("right", e)}
              role="separator"
              aria-orientation="vertical"
            />
            <aside className="study-reader-rail" data-testid="study-reader-rail" aria-label={t("研读侧栏")}>
              <div className="study-rail-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  className={railTab === "card" ? "active" : ""}
                  aria-selected={railTab === "card"}
                  onClick={() => setRailTab("card")}
                >
                  <FileCheck2 size={12} aria-hidden />
                  {t("读后卡")}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={railTab === "note" ? "active" : ""}
                  aria-selected={railTab === "note"}
                  onClick={() => setRailTab("note")}
                >
                  <NotebookPen size={12} aria-hidden />
                  {t("批注")}
                  {annotations.length > 0 ? ` (${annotations.length})` : ""}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={railTab === "paperNote" ? "active" : ""}
                  aria-selected={railTab === "paperNote"}
                  data-testid="study-rail-paper-note-tab"
                  onClick={() => setRailTab("paperNote")}
                >
                  <FileText size={12} aria-hidden />
                  {t("笔记")}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={railTab === "ask" ? "active" : ""}
                  aria-selected={railTab === "ask"}
                  onClick={() => setRailTab("ask")}
                >
                  <Sparkles size={12} aria-hidden />
                  {t("助读")}
                </button>
                <button
                  type="button"
                  role="tab"
                  className={railTab === "visual" ? "active" : ""}
                  aria-selected={railTab === "visual"}
                  data-testid="study-rail-visual-tab"
                  onClick={() => setRailTab("visual")}
                >
                  <Network size={12} aria-hidden />
                  {t("图解")}
                </button>
              </div>

          {railTab === "card" ? (
            lessonConfirm ? (
              <LessonConfirmForm variant="compact" />
            ) : (
              <p className="muted small" data-testid="study-rail-card-empty">
                {t("读后卡生成后可在此确认写入知识库；顶栏也会提示。")}
              </p>
            )
          ) : null}

          {railTab === "note" ? (
            <div className="study-rail-note" data-testid="study-rail-note">
              {selection?.text ? (
                <blockquote className="study-selection-quote">
                  <span className="muted small">p{selection.page}</span>
                  <p>{selection.text.slice(0, 400)}</p>
                </blockquote>
              ) : (
                <p className="muted small">{t("在正文中选中文字后可添加批注")}</p>
              )}
              <textarea
                ref={noteInputRef}
                className="input"
                rows={4}
                value={note}
                placeholder={t("批注内容")}
                onChange={(e) => setNote(e.target.value)}
                data-testid="study-annotate-note"
              />
              <div className="study-anno-filter-row">
                <span className="study-color-swatches">
                  {STUDY_HIGHLIGHT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`study-color-dot${noteColor === c ? " active" : ""}`}
                      data-color={c}
                      aria-label={c}
                      onClick={() => setNoteColor(c)}
                    />
                  ))}
                </span>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={annotating || !selection?.text || !note.trim()}
                  data-testid="study-annotate-save"
                  onClick={() => void saveAnnotation()}
                >
                  <Plus size={12} aria-hidden />
                  {t("添加批注")}
                </button>
              </div>
              <div className="study-anno-list" data-testid="study-anno-list">
                <div className="study-rail-section-title">
                  {t("已有批注")}
                  {annotations.length > 0 ? ` (${filteredAnnotations.length}/${annotations.length})` : ""}
                  {pdf && annotations.length > 0 ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid="study-anno-relocate"
                      disabled={annotating}
                      title={t("按原文摘录重新定位位置漂移的批注（可撤销，不会删除批注）")}
                      onClick={() => void relocateAnnotations("manual")}
                    >
                      {t("重新定位")}
                    </button>
                  ) : null}
                </div>
                {annotations.length > 0 ? (
                  <div className="study-anno-filters" data-testid="study-anno-filters">
                    <input
                      type="text"
                      className="input"
                      value={annoSearch}
                      placeholder={t("筛选批注…")}
                      onChange={(e) => setAnnoSearch(e.target.value)}
                      data-testid="study-anno-search"
                    />
                    <div className="study-anno-filter-row">
                      <span className="study-anno-filter-pills">
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm${annoFilterKind === "all" ? " active" : ""}`}
                          aria-pressed={annoFilterKind === "all"}
                          onClick={() => setAnnoFilterKind("all")}
                        >
                          {t("全部")}
                        </button>
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm${annoFilterKind === "note" ? " active" : ""}`}
                          aria-pressed={annoFilterKind === "note"}
                          onClick={() => setAnnoFilterKind("note")}
                        >
                          {t("有笔记")}
                        </button>
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm${annoFilterKind === "highlight" ? " active" : ""}`}
                          aria-pressed={annoFilterKind === "highlight"}
                          onClick={() => setAnnoFilterKind("highlight")}
                        >
                          {t("仅高亮")}
                        </button>
                      </span>
                      <span className="study-color-swatches">
                        <button
                          type="button"
                          className={`btn btn-ghost btn-sm${annoFilterColor === "all" ? " active" : ""}`}
                          aria-pressed={annoFilterColor === "all"}
                          onClick={() => setAnnoFilterColor("all")}
                        >
                          {t("全部")}
                        </button>
                        {STUDY_HIGHLIGHT_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={`study-color-dot${annoFilterColor === c ? " active" : ""}`}
                            data-color={c}
                            aria-label={c}
                            onClick={() =>
                              setAnnoFilterColor((prev) => (prev === c ? "all" : c))
                            }
                          />
                        ))}
                      </span>
                    </div>
                  </div>
                ) : null}
                {annotations.length === 0 ? (
                  <p className="muted small">{t("暂无批注")}</p>
                ) : filteredAnnotations.length === 0 ? (
                  <p className="muted small">{t("无匹配")}</p>
                ) : (
                  <ul className="study-anno-items">
                    {filteredAnnotations.map(({ item: a, index: origIdx }) => {
                      const targetPage = parseAnnotationPage(a.anchor);
                      const annoId = `${a.anchor}-${origIdx}`;
                      const label = formatAnnotationAnchorLabel(a.anchor);
                      const color = a.color ?? parseAnnotationColor(a.anchor);
                      const isActive = activeHighlightId === annoId;
                      const isEditing = editingIndex === origIdx;
                      return (
                        <li
                          key={annoId}
                          className={`study-anno-item${isActive ? " active" : ""}`}
                        >
                          {isEditing ? (
                            <div className="study-anno-edit" data-testid="study-anno-edit-form">
                              <span className="study-color-swatches">
                                {STUDY_HIGHLIGHT_COLORS.map((c) => (
                                  <button
                                    key={c}
                                    type="button"
                                    className={`study-color-dot${editingColor === c ? " active" : ""}`}
                                    data-color={c}
                                    aria-label={c}
                                    onClick={() => setEditingColor(c)}
                                  />
                                ))}
                              </span>
                              <textarea
                                className="input"
                                rows={3}
                                value={editingNote}
                                placeholder={t("批注内容")}
                                onChange={(e) => setEditingNote(e.target.value)}
                              />
                              <div className="study-anno-actions">
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => setEditingIndex(null)}
                                >
                                  <X size={12} aria-hidden />
                                  {t("取消")}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  disabled={annotating}
                                  onClick={() => void commitEditAnnotation()}
                                >
                                  <Check size={12} aria-hidden />
                                  {t("保存")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              {targetPage || (!pdf && parseAnnotationQuote(a.anchor)) ? (
                                <button
                                  type="button"
                                  className="study-anno-item-btn"
                                  onClick={() => {
                                    setActiveHighlightId(annoId);
                                    if (viewMode === "reflow") setViewMode("original");
                                    const quote = parseAnnotationQuote(a.anchor) ?? undefined;
                                    requestJumpPage(targetPage ?? 1, false, {
                                      ...(quote ? { quote } : {}),
                                    });
                                  }}
                                >
                                  <div className="study-anno-head">
                                    <span className="study-color-dot" data-color={color} aria-hidden />
                                    <code className="study-anno-anchor">{label}</code>
                                    {a.highlightOnly ? (
                                      <span className="muted small">{t("仅高亮")}</span>
                                    ) : null}
                                  </div>
                                  {a.note ? <p>{a.note.slice(0, 280)}</p> : null}
                                </button>
                              ) : (
                                <>
                                  <div className="study-anno-head">
                                    <span className="study-color-dot" data-color={color} aria-hidden />
                                    <code className="study-anno-anchor">{label}</code>
                                  </div>
                                  {a.note ? <p>{a.note.slice(0, 280)}</p> : null}
                                </>
                              )}
                              <div className="study-anno-actions">
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title={t("复制")}
                                  aria-label={t("复制")}
                                  onClick={() => {
                                    void navigator.clipboard
                                      ?.writeText(formatAnnotationCopyText(a))
                                      .then(
                                        () => notify("info", t("已复制批注")),
                                        () => undefined,
                                      );
                                  }}
                                >
                                  <Copy size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title={t("编辑")}
                                  aria-label={t("编辑")}
                                  disabled={annotating || !docMeta}
                                  onClick={() => {
                                    setEditingIndex(origIdx);
                                    setEditingNote(a.note);
                                    setEditingColor(color);
                                  }}
                                >
                                  <Pencil size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-icon btn-sm"
                                  title={t("删除")}
                                  aria-label={t("删除")}
                                  disabled={annotating || !docMeta}
                                  onClick={() => void deleteAnnotationAt(origIdx)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          ) : null}

          {railTab === "paperNote" ? (
            <div className="study-paper-note-pane" data-testid="study-paper-note-pane">
              <textarea
                className="input"
                value={paperNote}
                placeholder={t("记录本篇论文的自由笔记（自动本地保存）…")}
                onChange={(e) => {
                  const v = e.target.value;
                  setPaperNote(v);
                  writeStudyPaperNote(bookmarkKey, v);
                }}
                data-testid="study-paper-note-input"
              />
              <div className="study-anno-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={!paperNote.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(paperNote).then(
                      () => notify("info", t("已复制笔记")),
                      () => undefined,
                    );
                  }}
                >
                  <Copy size={12} aria-hidden />
                  {t("复制")}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!paperNote.trim()}
                  onClick={() => void savePaperNoteToKb()}
                >
                  <Save size={12} aria-hidden />
                  {t("写入知识库")}
                </button>
              </div>
            </div>
          ) : null}

          {railTab === "ask" ? (
            <div className="study-rail-ask" data-testid="study-rail-ask">
              {selection?.text ? (
                <blockquote className="study-selection-quote">
                  <span className="muted small">p{selection.page}</span>
                  <p>{selection.text.slice(0, 280)}</p>
                </blockquote>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost btn-sm study-ask-visual-btn"
                data-testid="study-ask-visual-document"
                onClick={() => startDocumentVisual()}
                title={t("用结构图解读整篇文章")}
              >
                <Network size={12} aria-hidden />
                {t("全文图解")}
              </button>
              {(() => {
                const batch = sliceStudyAskTemplates(askTplPage, 3);
                return (
                  <div className="study-ask-templates" data-testid="study-ask-templates">
                    <div className="study-ask-templates-head">
                      <span className="study-rail-section-title">
                        {t("常用提问")} ({batch.page + 1}/{batch.totalPages})
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid="study-ask-next-batch"
                        onClick={() => setAskTplPage(batch.nextPage)}
                      >
                        <RefreshCw size={11} aria-hidden />
                        {t("下三条")}
                      </button>
                    </div>
                    <div className="study-ask-templates-list">
                      {batch.items.map((tplKey, idx) => {
                        const label = t(tplKey);
                        return (
                          <button
                            key={tplKey}
                            type="button"
                            className="study-ask-tpl-btn"
                            data-testid={`study-ask-tpl-${idx}`}
                            onClick={() => {
                              setAsk(label);
                              window.requestAnimationFrame(() => askInputRef.current?.focus());
                            }}
                          >
                            <MessageSquare size={11} aria-hidden />
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
              <textarea
                ref={askInputRef}
                className="input"
                rows={4}
                value={ask}
                placeholder={t("针对当前文献提问…")}
                onChange={(e) => setAsk(e.target.value)}
                data-testid="study-ask-input"
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="study-ask-submit"
                onClick={() => void askInSession()}
              >
                <MessageSquarePlus size={14} aria-hidden />
                {t("在会话中提问")}
              </button>
            </div>
          ) : null}

          {railTab === "visual" ? (
            <StudyVisualPanel
              target={visualTarget}
              view={visualView}
              result={visualResult}
              job={visualJob}
              currentFingerprint={visualCurrentFingerprint}
              onViewChange={changeVisualView}
              onRegenerate={regenerateVisual}
              onCancel={cancelVisual}
              onDocumentVisual={() => startDocumentVisual()}
              onJump={jumpToVisualSource}
              onHoverSource={hoverVisualSource}
              onSaveToNote={(text) => {
                const next = paperNote.trim() ? `${paperNote.trimEnd()}\n\n${text}` : text;
                setPaperNote(next);
                writeStudyPaperNote(bookmarkKey, next);
                notify("info", t("已存入本篇笔记"));
              }}
              onAskAssist={(text) => void openPromptInSession(text)}
              onCopied={() => notify("info", t("已复制图解文字版"))}
            />
          ) : null}
            </aside>
          </>
        ) : null}
      </div>
      {regionPop ? (
        <StudyRegionPopover
          att={regionPop.att}
          at={regionPop.at}
          latex={formulaMap[regionPop.att.id]}
          items={assistItems ?? []}
          getCrop={() => captureAttachment(regionPop.att)}
          onExplain={() => void sendAttachmentToSession(regionPop.att, buildAttachmentExplainPrompt)}
          onVisual={() => startAttachmentVisual(regionPop.att)}
          onFormulaRequest={() => void sendAttachmentToSession(regionPop.att, buildFormulaLatexPrompt)}
          onAdopt={(latex) => setFormulaMap(writeFormulaLatex(translateDocKey, regionPop.att.id, latex))}
          onClose={() => setRegionPop(null)}
        />
      ) : null}
      {revisionOpen ? (
        <StudyRevisionPanel
          body={docBody}
          items={assistItems ?? []}
          onConfirm={confirmRevision}
          onRequestProposal={() => {
            void openPromptInSession(REVISION_REQUEST_PROMPT);
            setRevisionOpen(false);
          }}
          onClose={() => setRevisionOpen(false)}
        />
      ) : null}
    </div>
  );
}

export default StudyReaderWorkspace;
