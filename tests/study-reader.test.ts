import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStudyKvForTests, studyKvGet, studyKvSet } from "../src/shared/study-kv";
import {
  buildAnnotatedPdfExportHtml,
  buildBilingualTranslatePrompt,
  buildPdfPageColors,
  buildReflowBlocksFromMarkdown,
  buildSelectionTranslatePrompt,
  buildStudyAssistAttachment,
  clampPageNumber,
  clampStudyLayoutPrefs,
  computeWheelScale,
  createSettledWidthScheduler,
  deleteStudyAnnotationInBody,
  emptyStudyReader,
  ensureStudyAssistPromptHasPath,
  filterStudyAnnotations,
  findActiveTocIndex,
  findReflowBlockForPage,
  formatAnnotationAnchor,
  formatAnnotationAnchorLabel,
  formatAnnotationCopyText,
  formatStudyAssistPromptContext,
  groupReflowBlocksByPage,
  HIGHLIGHT_ONLY_MARKER,
  isPdfPath,
  isSafePdfLinkUrl,
  isStudyTextPath,
  mapPdfObjectColor,
  injectStudyHeadingIds,
  plainHeadingLabel,
  markdownHeadingsToToc,
  mergeBilingualTranslations,
  parseAnnotationColor,
  parseAnnotationNormRects,
  parseAnnotationPage,
  parseAnnotationQuote,
  parseBilingualTranslationResponse,
  parseMarkdownHeadings,
  parseStudyAnnotations,
  resolveMarkdownHighlights,
  searchMarkdownText,
  popNavHistory,
  pushNavHistory,
  quantizeStudyScale,
  readStudyScale,
  resolveAnnotationHighlights,
  resolvePdfAssetUrls,
  resolveStudyReaderDocId,
  resolveStudyReaderFilePath,
  resolveStudyReaderSourceMdPath,
  sanitizeStudyMarkdownText,
  searchPdfPages,
  selectStudyReaderJobs,
  sliceStudyAskTemplates,
  staleScaleRatio,
  STUDY_ASK_TEMPLATES,
  STUDY_PDF_MAX_SCALE,
  STUDY_PDF_MIN_SCALE,
  studySourceBasename,
  studySourceMdPath,
  toggleStudyBookmark,
  updateStudyAnnotationInBody,
  viewportRectToBox,
  withAnnotationColor,
  writeStudyScale,
} from "../src/shared/study-reader";

describe("study-reader helpers", () => {
  it("emptyStudyReader 初始为空上下文", () => {
    expect(emptyStudyReader()).toEqual({
      paths: [],
      jobIds: [],
      activePath: null,
      docId: null,
      identifier: null,
    });
  });

  it("isPdfPath 识别扩展名", () => {
    expect(isPdfPath("/a/b/Paper.PDF")).toBe(true);
    expect(isPdfPath("/a/b/notes.md")).toBe(false);
  });

  it("isStudyTextPath 识别 md/txt/html", () => {
    expect(isStudyTextPath("/a/note.MD")).toBe(true);
    expect(isStudyTextPath("x.markdown")).toBe(true);
    expect(isStudyTextPath("a.txt")).toBe(true);
    expect(isStudyTextPath("a.html")).toBe(true);
    expect(isStudyTextPath("a.pdf")).toBe(false);
  });

  it("parseMarkdownHeadings / TOC / 搜索 / quote 高亮", () => {
    const md = `# Title\n\nintro token\n\n## Sec A\n\nhello world\n\n\`\`\`\n# not a heading\n\`\`\`\n\n### Sec B\n\nbye token\n`;
    const headings = parseMarkdownHeadings(md);
    expect(headings.map((h) => h.title)).toEqual(["Title", "Sec A", "Sec B"]);
    expect(headings[1]?.id).toBe("h-1");
    expect(markdownHeadingsToToc(headings)).toEqual([
      { title: "Title", pageIndex: 1, depth: 0 },
      { title: "Sec A", pageIndex: 2, depth: 1 },
      { title: "Sec B", pageIndex: 3, depth: 2 },
    ]);
    const hits = searchMarkdownText(md, "token");
    expect(hits.length).toBe(2);
    expect(hits[0]?.headingId).toBe("h-0");
    expect(hits[1]?.headingId).toBe("h-2");
    expect(parseAnnotationQuote("p1#g:hello world")).toBe("hello world");
    expect(parseAnnotationQuote("p3@0.1,0.2,0.3,0.4:abc")).toBe("abc");
    expect(parseAnnotationQuote("p12-b4")).toBeNull();
    const hl = resolveMarkdownHighlights([
      { anchor: "p1#g:hello world", note: "", highlightOnly: true, color: "green" },
      { anchor: "p2", note: "no quote" },
    ]);
    expect(hl).toHaveLength(1);
    expect(hl[0]?.quote).toBe("hello world");
    expect(hl[0]?.color).toBe("green");
  });

  it("injectStudyHeadingIds 只给 ATX 对齐标题打 id，跳过错位 h", () => {
    const headings = parseMarkdownHeadings("# Real\n\n## Nested\n");
    const html =
      "<h1>Real</h1><h2>HTML Only</h2><h2>Nested</h2><h3>Setext-ish</h3>";
    const out = injectStudyHeadingIds(html, headings);
    expect(out).toContain('id="h-0" data-study-heading="h-0">Real</h1>');
    expect(out).toContain('id="h-1" data-study-heading="h-1">Nested</h2>');
    expect(out).toContain("<h2>HTML Only</h2>");
    expect(out).not.toContain('data-study-heading="h-2"');
    expect(out).toContain("<h3>Setext-ish</h3>");
  });

  it("injectStudyHeadingIds 对 **bold**/code 标题做纯文本归一化，避免连锁失败", () => {
    expect(plainHeadingLabel("**Bold** Title")).toBe("Bold Title");
    expect(plainHeadingLabel("Sec with `code`")).toBe("Sec with code");
    const md = "# **Bold** Title\n\n## Sec with `code`\n\n### Plain\n";
    const headings = parseMarkdownHeadings(md);
    const html =
      "<h1><strong>Bold</strong> Title</h1><h2>Sec with <code>code</code></h2><h3>Plain</h3>";
    const out = injectStudyHeadingIds(html, headings);
    expect(out).toContain('data-study-heading="h-0"');
    expect(out).toContain('data-study-heading="h-1"');
    expect(out).toContain('data-study-heading="h-2"');
    // 若首个失败不推进，后续全丢；此处应三个都在
    expect(out.match(/data-study-heading="/g)?.length).toBe(3);
  });

  it("studySourceBasename 取文件名", () => {
    expect(studySourceBasename("/tmp/papers/foo bar.pdf")).toBe("foo bar.pdf");
    expect(studySourceBasename("alone.md")).toBe("alone.md");
  });

  it("studySourceMdPath 拼 source.md", () => {
    expect(studySourceMdPath("/tmp/learning/published/j1")).toBe(
      "/tmp/learning/published/j1/source.md",
    );
    expect(studySourceMdPath(null)).toBeNull();
  });

  it("parseStudyAnnotations 解析批注块", () => {
    const body = `# Paper\n\n## 批注\n\n### 批注 · \`p1:hello\`\n\n> 2026-01-01T00:00:00.000Z\n\n第一注\n\n### 批注 · \`p2:world\`\n\n第二注无时间戳\n`;
    const items = parseStudyAnnotations(body);
    expect(items).toHaveLength(2);
    expect(items[0]?.anchor).toBe("p1:hello");
    expect(items[0]?.note).toContain("第一注");
    expect(items[0]?.at).toMatch(/^2026/);
    expect(items[1]?.anchor).toBe("p2:world");
    expect(items[1]?.note).toContain("第二注");
  });

  it("parseAnnotationPage 解析批注页码", () => {
    expect(parseAnnotationPage("p3:Transformer architecture")).toBe(3);
    expect(parseAnnotationPage("p12-b4")).toBe(12);
    expect(parseAnnotationPage("p1")).toBe(1);
    expect(parseAnnotationPage("s0-abstract")).toBeNull();
    expect(parseAnnotationPage("p0:invalid")).toBeNull();
  });

  it("findActiveTocIndex 高亮当前页对应章节", () => {
    const toc = [{ pageIndex: 1 }, { pageIndex: 3 }, { pageIndex: 7 }];
    expect(findActiveTocIndex(toc, 1)).toBe(0);
    expect(findActiveTocIndex(toc, 5)).toBe(1);
    expect(findActiveTocIndex(toc, 10)).toBe(2);
    expect(findActiveTocIndex([], 2)).toBe(-1);
  });

  it("clampPageNumber 与 computeWheelScale 边界夹紧", () => {
    expect(clampPageNumber(0, 10)).toBe(1);
    expect(clampPageNumber(99, 10)).toBe(10);
    expect(clampPageNumber(4.7, 10)).toBe(4);
    const up = computeWheelScale(1, -100, 0);
    expect(up).toBeCloseTo(1.2, 2);
    const back = computeWheelScale(up, 100, 0);
    expect(back).toBeCloseTo(1, 2);
    expect(computeWheelScale(STUDY_PDF_MAX_SCALE, -100, 0)).toBe(STUDY_PDF_MAX_SCALE);
    expect(computeWheelScale(STUDY_PDF_MIN_SCALE, 100, 0)).toBe(STUDY_PDF_MIN_SCALE);
  });

  it("searchPdfPages 跨页不区分大小写搜索并遵守上限", () => {
    const pages = new Map<number, string>([
      [2, "Second page mentions Attention twice: attention."],
      [1, "First page intro about attention mechanism."],
    ]);
    const hits = searchPdfPages(pages, "ATTENTION");
    expect(hits.map((h) => h.page)).toEqual([1, 2, 2]);
    expect(searchPdfPages(pages, "attention", 2)).toHaveLength(2);
    expect(searchPdfPages(pages, "   ")).toEqual([]);
  });

  it("resolvePdfAssetUrls 兼容 http 与 file 协议打包路径", () => {
    const dev = resolvePdfAssetUrls("http://localhost:5183/index.html");
    expect(dev.cMapUrl).toBe("http://localhost:5183/pdf-assets/cmaps/");
    expect(dev.standardFontDataUrl).toBe("http://localhost:5183/pdf-assets/standard_fonts/");
    expect(dev.cMapPacked).toBe(true);
    const prod = resolvePdfAssetUrls("file:///opt/visual-agent-shell/dist-renderer/index.html");
    expect(prod.cMapUrl).toBe("file:///opt/visual-agent-shell/dist-renderer/pdf-assets/cmaps/");
  });

  it("isSafePdfLinkUrl / navHistory / viewportRectToBox 外链安全与跳页返回栈", () => {
    expect(isSafePdfLinkUrl("https://arxiv.org/abs/1706.03762")).toBe(true);
    expect(isSafePdfLinkUrl("mailto:author@example.com")).toBe(true);
    expect(isSafePdfLinkUrl("javascript:alert(1)")).toBe(false);
    expect(isSafePdfLinkUrl("file:///etc/passwd")).toBe(false);
    expect(isSafePdfLinkUrl("")).toBe(false);

    let stack = pushNavHistory([], { page: 2, scrollTop: 400 });
    stack = pushNavHistory(stack, { page: 2, scrollTop: 402 }); // 去重
    expect(stack).toHaveLength(1);
    stack = pushNavHistory(stack, { page: 9, scrollTop: 1800 });
    const popped = popNavHistory(stack);
    expect(popped.entry).toEqual({ page: 9, scrollTop: 1800 });
    expect(popped.rest).toHaveLength(1);
    expect(popNavHistory([]).entry).toBeNull();

    expect(viewportRectToBox([100, 200, 20, 50])).toEqual({
      left: 20,
      top: 50,
      width: 80,
      height: 150,
    });
  });

  it("归一化高亮锚点编解码 + p{N}-b{i} layout bbox 解析", () => {
    const anchor = formatAnnotationAnchor(3, "Attention is all you need", [
      { x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.24 },
    ]);
    expect(anchor).toBe("p3@0.100,0.200,0.800,0.240:Attention is all you need");
    expect(parseAnnotationPage(anchor)).toBe(3);
    expect(parseAnnotationNormRects(anchor)).toEqual([{ x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.24 }]);
    expect(formatAnnotationAnchorLabel(anchor)).toBe("p3:Attention is all you need");

    const highlights = resolveAnnotationHighlights(
      [
        { anchor, note: "核心论点" },
        { anchor: "p2-b1:method", note: "来自版面块" },
      ],
      [
        {
          page: 2,
          anchor: "p2-b1",
          bbox: { x0: 60, y0: 100, x1: 540, y1: 200 },
          pageWidth: 600,
          pageHeight: 800,
        },
      ],
    );
    expect(highlights).toHaveLength(2);
    expect(highlights[1]?.rects[0]?.x0).toBeCloseTo(0.1, 3);
    expect(highlights[1]?.rects[0]?.y1).toBeCloseTo(0.25, 3);
  });

  it("双语 reflow 解析、译文解析与合并", () => {
    const md = `<!-- page 1 -->\n# Abstract\n\nWe propose a simple network.\n\n<!-- page 2 -->\nResults improve BLEU.\n\n## 批注\n\n### 批注 · \`p1:foo\`\n\nignore me`;
    const blocks = buildReflowBlocksFromMarkdown(md);
    expect(blocks.map((b) => b.id)).toEqual(["p1-b0", "p1-b1", "p2-b0"]);
    expect(blocks[0]?.kind).toBe("heading");

    const trJson = parseBilingualTranslationResponse(
      '```json\n[{"id":"p1-b1","translation":"我们提出一种简单网络。"}]\n```',
    );
    expect(trJson["p1-b1"]).toBe("我们提出一种简单网络。");
    const trLine = parseBilingualTranslationResponse("[p2-b0] 结果提升了 BLEU。");
    expect(trLine["p2-b0"]).toBe("结果提升了 BLEU。");

    const merged = mergeBilingualTranslations(blocks, { ...trJson, ...trLine });
    expect(merged[1]?.translation).toBe("我们提出一种简单网络。");
    expect(merged[2]?.translation).toBe("结果提升了 BLEU。");
    expect(buildBilingualTranslatePrompt(blocks)).toContain("p1-b0");
  });

  it("buildAnnotatedPdfExportHtml 生成转义安全的含高亮打印 HTML", () => {
    const html = buildAnnotatedPdfExportHtml({
      title: "Paper <script>alert(1)</script>",
      annotations: [{ anchor: "p1@0.100,0.200,0.500,0.250:quote", note: "Good <b>note</b>" }],
      highlights: [
        {
          id: "h1",
          page: 1,
          anchor: "p1@0.100,0.200,0.500,0.250:quote",
          note: "Good note",
          rects: [{ x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.25 }],
        },
      ],
      pageSnapshots: [{ page: 1, dataUrl: "data:image/png;base64,AA==", width: 600, height: 800 }],
      exportedAt: "2026-11-20 12:00:00",
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("hl-rect");
    expect(html).toContain("Page 1");
  });

  it("对象级暗黑/护眼颜色重映射（保留彩色色相并翻转明度）", () => {
    expect(mapPdfObjectColor("#000000", "light")).toBe("#000000");
    expect(mapPdfObjectColor("#000000", "dark")).toBe("#e4e6eb");
    expect(mapPdfObjectColor("#ffffff", "dark")).toBe("#181a1f");
    expect(mapPdfObjectColor("#ffffff", "sepia")).toBe("#f5efe2");
    expect(mapPdfObjectColor("#000000", "sepia")).toBe("#2b241b");
    const mappedBlue = mapPdfObjectColor("#1d4ed8", "dark");
    expect(mappedBlue).toMatch(/^#[0-9a-f]{6}$/);
    expect(mappedBlue).not.toBe("#1d4ed8");
    expect(buildPdfPageColors("light")).toBeUndefined();
    expect(buildPdfPageColors("dark")?.background).toBe("#181a1f");
  });

  it("多色一键高亮编码、解析、编辑、删除与筛选", () => {
    const anchor = formatAnnotationAnchor(
      4,
      "Scaling laws",
      [{ x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.24 }],
      "green",
    );
    expect(anchor).toContain("#g:");
    expect(parseAnnotationPage(anchor)).toBe(4);
    expect(parseAnnotationColor(anchor)).toBe("green");
    expect(parseAnnotationNormRects(anchor)).toHaveLength(1);
    expect(formatAnnotationAnchorLabel(anchor)).toBe("p4:Scaling laws");
    expect(parseAnnotationColor(withAnnotationColor(anchor, "pink"))).toBe("pink");
    expect(withAnnotationColor(anchor, "yellow")).not.toContain("#");

    const body = [
      "# Paper",
      "",
      "## 批注",
      "",
      `### 批注 · \`${anchor}\``,
      "",
      "> 2026-11-21T00:00:00Z",
      "",
      HIGHLIGHT_ONLY_MARKER,
      "",
      "### 批注 · `p5#b:Attention`",
      "",
      "> 2026-11-21T00:01:00Z",
      "",
      "重要公式推导",
      "",
    ].join("\n");

    const parsed = parseStudyAnnotations(body);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.highlightOnly).toBe(true);
    expect(parsed[0]?.note).toBe("");
    expect(parsed[0]?.color).toBe("green");
    expect(parsed[1]?.highlightOnly).toBe(false);
    expect(parsed[1]?.color).toBe("blue");

    expect(filterStudyAnnotations(parsed, { kind: "highlight", color: "all", query: "" })).toHaveLength(1);
    expect(filterStudyAnnotations(parsed, { kind: "all", color: "blue", query: "公式" })).toHaveLength(1);
    expect(formatAnnotationCopyText(parsed[0]!)).toBe("[p4:Scaling laws]");
    expect(formatAnnotationCopyText(parsed[1]!)).toBe("[p5:Attention]\n重要公式推导");

    const edited = updateStudyAnnotationInBody(body, 0, { note: "补充笔记", color: "pink" });
    const afterEdit = parseStudyAnnotations(edited);
    expect(afterEdit[0]?.highlightOnly).toBe(false);
    expect(afterEdit[0]?.note).toBe("补充笔记");
    expect(afterEdit[0]?.color).toBe("pink");

    const deleted = deleteStudyAnnotationInBody(edited, 0);
    const afterDel = parseStudyAnnotations(deleted);
    expect(afterDel).toHaveLength(1);
    expect(afterDel[0]?.note).toBe("重要公式推导");
  });

  it("toggleStudyBookmark 按页码有序增删书签", () => {
    let bms = toggleStudyBookmark([], 5, "Methods (p5)", 100);
    bms = toggleStudyBookmark(bms, 2, "Intro (p2)", 200);
    expect(bms.map((b) => b.page)).toEqual([2, 5]);
    bms = toggleStudyBookmark(bms, 5);
    expect(bms.map((b) => b.page)).toEqual([2]);
  });

  it("clampStudyLayoutPrefs、findReflowBlockForPage、groupReflowBlocksByPage 与划词翻译提示", () => {
    expect(
      clampStudyLayoutPrefs({
        leftWidth: 50,
        rightWidth: 999,
        leftCollapsed: true,
        parallelSplitPct: 90,
      }),
    ).toEqual({
      leftWidth: 150,
      rightWidth: 480,
      leftCollapsed: true,
      rightCollapsed: false,
      parallelSplitPct: 70,
    });
    const blocks = [
      { id: "p1-b0", page: 1, kind: "paragraph" as const, source: "A" },
      { id: "p3-b0", page: 3, kind: "heading" as const, source: "B" },
      { id: "p3-b1", page: 3, kind: "paragraph" as const, source: "C" },
    ];
    expect(findReflowBlockForPage(blocks, 3, "p3-b1")).toBe("p3-b1");
    expect(findReflowBlockForPage(blocks, 3, "p1-b0")).toBe("p3-b0");
    expect(findReflowBlockForPage(blocks, 2)).toBe("p1-b0");
    const grouped = groupReflowBlocksByPage(blocks);
    expect(grouped.map((g) => [g.page, g.blocks.length])).toEqual([
      [1, 1],
      [3, 2],
    ]);
    expect(buildSelectionTranslatePrompt("Attention is all you need", 2)).toContain("p2");
  });

  it("buildStudyAssistAttachment 自动组装当前文献上下文并安全截断", () => {
    const att = buildStudyAssistAttachment({
      title: "paper.pdf",
      filePath: "/papers/paper.pdf",
      docId: "paper-j1",
      currentPage: 3,
      bodyText: "A".repeat(1200),
      maxBodyChars: 600,
    });
    expect(att.path).toBe("/papers/paper.pdf");
    expect(att.content).toContain("paper.pdf");
    expect(att.content).toContain("paper-j1");
    expect(att.content).toContain("p3");
    expect(att.content).toContain("已截断至前 600 字符");

    const pending = buildStudyAssistAttachment({
      title: "pending.pdf",
      filePath: "/papers/pending.pdf",
      selectionText: "Theorem 1",
    });
    expect(pending.content).toContain("/papers/pending.pdf");
    expect(pending.content).toContain("Theorem 1");
  });

  it("sliceStudyAskTemplates 每三条分页并循环切换", () => {
    expect(STUDY_ASK_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    const p0 = sliceStudyAskTemplates(0, 3);
    expect(p0.items).toHaveLength(3);
    expect(p0.page).toBe(0);
    expect(p0.nextPage).toBe(1);

    const p1 = sliceStudyAskTemplates(p0.nextPage, 3);
    expect(p1.items).toHaveLength(3);
    expect(p1.items[0]).not.toBe(p0.items[0]);

    const wrap = sliceStudyAskTemplates(p0.totalPages, 3);
    expect(wrap.page).toBe(0);
    expect(wrap.items).toEqual(p0.items);
  });

  it("selectStudyReaderJobs 与 resolveStudyReaderDocId：多篇待确认/运行中研读任务并存时不串台、不触发 docId 乒乓死循环", () => {
    const jobs = [
      {
        id: "job-old-deepseek",
        kind: "study-paper",
        status: "waiting",
        phase: "awaiting_confirm",
        body: {
          paths: ["/papers/deepseek-v2.pdf"],
          sourceDocId: "paper-job-old-deepseek",
        },
      },
      {
        id: "job-new-infer",
        kind: "study-paper",
        status: "running",
        phase: "indexing",
        body: {
          paths: ["/papers/rh_szm_first_principles_llm_inference_review.pdf"],
        },
      },
    ];

    const selected = selectStudyReaderJobs(jobs, {
      jobIds: ["job-new-infer"],
      activePath: "/papers/rh_szm_first_principles_llm_inference_review.pdf",
      identifier: null,
    });
    expect(selected.map((j) => j.id)).toEqual(["job-new-infer"]);
    expect(resolveStudyReaderDocId(selected)).toBe("paper-job-new-infer");

    // 即使候选列表中同时存在多个已建索引任务，resolveStudyReaderDocId 也只确定性返回首个非空 docId
    expect(resolveStudyReaderDocId(jobs)).toBe("paper-job-old-deepseek");
  });

  it("助读上下文与提示词始终包含源文件与抽取正文的绝对路径，并清洗二进制控制字符", () => {
    const jobs = [
      {
        id: "job-infer",
        kind: "study-paper",
        status: "running",
        phase: "structuring",
        body: {
          paths: ["/home/user/Documents/ai-dev/ai-harness/seedwill-infer/docs/rh_szm_first_principles_llm_inference_review.pdf"],
          sourceMdPath: "/home/user/Documents/ai-dev/ai-harness/visual-agent-shell/.vca/learning/work/job-infer/source.md",
        },
      },
    ];
    // 即使 activePath 仅含文件名，也能从关联 job.body.paths 反查完整绝对路径
    const absPath = resolveStudyReaderFilePath(
      { activePath: "rh_szm_first_principles_llm_inference_review.pdf", paths: [] },
      jobs,
    );
    expect(absPath).toBe(
      "/home/user/Documents/ai-dev/ai-harness/seedwill-infer/docs/rh_szm_first_principles_llm_inference_review.pdf",
    );
    const mdPath = resolveStudyReaderSourceMdPath(jobs);
    expect(mdPath).toBe(
      "/home/user/Documents/ai-dev/ai-harness/visual-agent-shell/.vca/learning/work/job-infer/source.md",
    );

    const footer = formatStudyAssistPromptContext({
      title: "rh_szm_first_principles_llm_inference_review.pdf",
      filePath: absPath,
      sourceMdPath: mdPath,
      currentPage: 5,
    });
    expect(footer).toContain("源文件绝对路径：/home/user/Documents/ai-dev/ai-harness/seedwill-infer/docs/rh_szm_first_principles_llm_inference_review.pdf");
    expect(footer).toContain("抽取正文绝对路径：/home/user/Documents/ai-dev/ai-harness/visual-agent-shell/.vca/learning/work/job-infer/source.md");

    const upgraded = ensureStudyAssistPromptHasPath(
      "请总结核心结论\n\n（研读助读：请结合当前文献《rh_szm_first_principles_llm_inference_review.pdf》回答）",
      {
        title: "rh_szm_first_principles_llm_inference_review.pdf",
        filePath: absPath,
        sourceMdPath: mdPath,
        currentPage: 5,
      },
    );
    expect(footer).toContain("[p12]");
    expect(upgraded).toContain("源文件绝对路径：/home/user/Documents/ai-dev/ai-harness/seedwill-infer/docs/rh_szm_first_principles_llm_inference_review.pdf");
    expect(sanitizeStudyMarkdownText("A\u0000B\u0012C\nD")).toBe("ABC\nD");
  });
});

describe("PDF 缩放：量化 / 旧画布过渡比例 / 按文档持久化", () => {
  const store = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    store.clear();
    resetStudyKvForTests();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  });

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("quantizeStudyScale 量化到 1% 并夹紧范围，非法值回落 1", () => {
    expect(quantizeStudyScale(0.8372)).toBe(0.84);
    expect(quantizeStudyScale(0.1)).toBe(STUDY_PDF_MIN_SCALE);
    expect(quantizeStudyScale(9)).toBe(STUDY_PDF_MAX_SCALE);
    expect(quantizeStudyScale(Number.NaN)).toBe(1);
  });

  it("staleScaleRatio 为新旧倍率比；非法输入返回 1", () => {
    expect(staleScaleRatio(1.2, 0.8)).toBe(1.5);
    expect(staleScaleRatio(1, 1)).toBe(1);
    expect(staleScaleRatio(1, 0)).toBe(1);
  });

  it("每份 PDF 分别记住缩放；null 清除；未设置返回 null", () => {
    expect(readStudyScale("/a.pdf")).toBeNull();
    writeStudyScale("/a.pdf", 1.5);
    writeStudyScale("/b.pdf", 0.7);
    expect(readStudyScale("/a.pdf")).toBe(1.5);
    expect(readStudyScale("/b.pdf")).toBe(0.7);
    writeStudyScale("/a.pdf", null);
    expect(readStudyScale("/a.pdf")).toBeNull();
    expect(readStudyScale("/b.pdf")).toBe(0.7);
    writeStudyScale("/never.pdf", null);
    expect(readStudyScale("/never.pdf")).toBeNull();
  });

  it("记录超过 50 份时淘汰最久未用的", () => {
    const KEY = "vas.study-reader.scale.v1";
    for (let i = 0; i < 52; i += 1) {
      writeStudyScale(`/doc-${i}.pdf`, 1 + (i % 5) / 10);
      const raw = JSON.parse(studyKvGet(KEY)!) as Record<string, { at: number }>;
      raw[`/doc-${i}.pdf`]!.at = 1000 + i;
      studyKvSet(KEY, JSON.stringify(raw));
    }
    const map = JSON.parse(studyKvGet(KEY)!) as Record<string, unknown>;
    expect(Object.keys(map).length).toBeLessThanOrEqual(50);
    expect(readStudyScale("/doc-51.pdf")).not.toBeNull();
    expect(readStudyScale("/doc-0.pdf")).toBeNull();
  });

  it("损坏的存储不抛错", () => {
    studyKvSet("vas.study-reader.scale.v1", "{not json");
    expect(readStudyScale("/a.pdf")).toBeNull();
    expect(() => writeStudyScale("/a.pdf", 1.1)).not.toThrow();
  });
});

describe("createSettledWidthScheduler：拖动期间不适配，松手稳定后只适配一次", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("普通窗口缩放：稳定 120ms 后适配一次（连续变化合并）", () => {
    const apply = vi.fn();
    const s = createSettledWidthScheduler({ initialWidth: 800, apply });
    s.push(780);
    s.push(700);
    s.push(640);
    vi.advanceTimersByTime(119);
    expect(apply).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(640);
  });

  it("拖动（busy）期间与停顿都不适配；松手稳定后仅一次", () => {
    const apply = vi.fn();
    const s = createSettledWidthScheduler({ initialWidth: 800, apply });
    s.setBusy(true);
    s.push(700);
    vi.advanceTimersByTime(1000);
    s.push(600);
    vi.advanceTimersByTime(1000);
    expect(apply).not.toHaveBeenCalled();
    s.setBusy(false);
    vi.advanceTimersByTime(119);
    expect(apply).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(600);
  });

  it("恢复到原宽度（变化 <12px）不触发适配；非法宽度忽略", () => {
    const apply = vi.fn();
    const s = createSettledWidthScheduler({ initialWidth: 800, apply });
    s.setBusy(true);
    s.push(500);
    s.push(804);
    s.push(0);
    s.push(Number.NaN);
    s.setBusy(false);
    vi.advanceTimersByTime(500);
    expect(apply).not.toHaveBeenCalled();
  });

  it("cancel 清除待执行计时器（切换文档/卸载无残留）", () => {
    const apply = vi.fn();
    const s = createSettledWidthScheduler({ initialWidth: 800, apply });
    s.push(600);
    s.cancel();
    vi.advanceTimersByTime(500);
    expect(apply).not.toHaveBeenCalled();
  });
});
