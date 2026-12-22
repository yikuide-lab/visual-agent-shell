import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendAnnotationBlock,
  buildHypothesisDraft,
  buildReadingCardDraft,
  buildSurveyDraft,
  extractArxivId,
  extractDoi,
  parsePaperStructure,
  parseScholarIdentifier,
  resolveScholarMeta,
} from "../src/main/learning-research";
import {
  createLearningPathsResolver,
  LearningJobService,
} from "../src/main/learning-jobs";
import { KnowledgeStore, knowledgeRoots } from "../src/main/knowledge-store";

const tempDirs: string[] = [];

function tempRoot(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("learning-research helpers", () => {
  it("parses DOI / arXiv identifiers", () => {
    expect(extractDoi("see https://doi.org/10.1000/xyz123 end")).toMatch(/^10\.1000\//);
    expect(extractArxivId("arXiv:2301.12345v2")).toBe("2301.12345");
    expect(parseScholarIdentifier("10.1234/abc.def").doi).toBe("10.1234/abc.def");
    expect(parseScholarIdentifier("https://arxiv.org/abs/2310.00001").arxivId).toBe("2310.00001");
  });

  it("structures markdown paper and builds reading card", () => {
    const text = `# Demo Paper

## Abstract

We propose a method for X.

## Introduction

Background on Y.

## Method

Details.
`;
    const structure = parsePaperStructure(text);
    expect(structure.title).toContain("Demo Paper");
    expect(structure.abstract).toMatch(/method for X/i);
    expect(structure.sections.length).toBeGreaterThanOrEqual(2);
    const card = buildReadingCardDraft(structure);
    expect(card).toContain("读后卡");
    expect(card).toContain("核心贡献");
  });

  it("builds survey / hypothesis drafts and appends annotations", () => {
    const survey = buildSurveyDraft("主题", [
      { title: "A", excerpt: "alpha" },
      { title: "B", excerpt: "beta" },
    ]);
    expect(survey).toContain("文献对照");
    expect(buildHypothesisDraft("H1", "inspire")).toContain("可检验假设");
    const next = appendAnnotationBlock("# Doc\n\nbody", {
      anchor: "s1-method",
      note: "关键假设存疑",
      at: "2026-01-01T00:00:00.000Z",
    });
    expect(next).toContain("## 批注");
    expect(next).toContain("`s1-method`");
  });

  it("resolveScholarMeta falls back locally when fetch fails", async () => {
    const meta = await resolveScholarMeta(
      { doi: "10.9999/missing", titleHint: "Local Title" },
      async () => {
        throw new Error("offline");
      },
    );
    expect(meta.source).toBe("local");
    expect(meta.title).toBe("Local Title");
    expect(meta.doi).toBe("10.9999/missing");
  });
});

describe("LearningJobService research kinds", () => {
  it("study-paper indexes source and awaits reading-card confirm", async () => {
    const root = tempRoot("vas-study-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    const src = path.join(root, "paper.md");
    fs.writeFileSync(
      src,
      `# Graph Transformers\n\n## Abstract\n\nA short abstract about graphs.\n\n## Method\n\nWe stack layers.\n`,
      "utf8",
    );

    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
      now: () => "2026-07-01T00:00:00.000Z",
      fetchImpl: async () => {
        throw new Error("no network in test");
      },
    });

    const enq = svc.enqueue({
      kind: "study-paper",
      scope: "project",
      projectPath: project,
      paths: [src],
    });
    expect(enq.ok).toBe(true);
    if (!enq.ok) return;

    for (let i = 0; i < 50; i += 1) {
      const job = svc.get(enq.job.id);
      if (job?.status === "waiting" || job?.status === "failed") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const waiting = svc.get(enq.job.id)!;
    expect(waiting.status).toBe("waiting");
    expect(waiting.phase).toBe("awaiting_confirm");
    expect(String(waiting.body.draft)).toContain("读后卡");
    expect(store.listDocuments("project").some((d) => d.category === "paper")).toBe(true);

    const confirmed = svc.confirmDistill(waiting.id, {
      draft: String(waiting.body.draft),
      title: String(waiting.body.title),
      target: "knowledge",
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.knowledgeDocId).toMatch(/^paper-card-/);
    expect(store.listDocuments("project").some((d) => d.tags.includes("reading-card"))).toBe(true);
  });

  it("study-paper 重试不覆盖已人工确认的修订稿（revision:confirmed）", async () => {
    const root = tempRoot("vas-study-rev-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    const src = path.join(root, "paper.md");
    fs.writeFileSync(src, `# Revised Paper\n\n## Abstract\n\nOriginal text.\n`, "utf8");
    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
      now: () => "2026-07-01T00:00:00.000Z",
      fetchImpl: async () => {
        throw new Error("no network in test");
      },
    });
    const waitDone = async (id: string): Promise<void> => {
      for (let i = 0; i < 80; i += 1) {
        const j = svc.get(id);
        if (j?.status === "waiting" || j?.status === "failed") return;
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    const enq = svc.enqueue({ kind: "study-paper", scope: "project", projectPath: project, paths: [src] });
    expect(enq.ok).toBe(true);
    if (!enq.ok) return;
    await waitDone(enq.job.id);
    const docId = `paper-${enq.job.id}`;
    const doc = store.listDocuments("project").find((d) => d.id === docId)!;
    expect(doc).toBeTruthy();

    // 人工确认的修订：改正文并打保护标记
    const revised = "# Revised Paper\n\n人工修订后的正文。\n";
    const tags = [...doc.tags, "revision:confirmed"];
    store.upsertDocument({ ...doc, tags, mtime: Date.now() }, [
      { id: `${docId}#0`, docId, scope: "project", projectPath: project, tags, text: revised, anchor: "s0" },
    ]);

    // 取消再重试 → 管线重跑
    svc.cancel(enq.job.id);
    expect(svc.retry(enq.job.id).ok).toBe(true);
    await waitDone(enq.job.id);

    expect(store.getDocumentText("project", docId)).toContain("人工修订后的正文");
    expect(store.listDocuments("project").find((d) => d.id === docId)!.tags).toContain("revision:confirmed");
  });

  it("annotates a document with anchor", () => {
    const root = tempRoot("vas-annot-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    store.upsertDocument(
      {
        id: "doc1",
        scope: "project",
        projectPath: project,
        title: "Paper",
        sourcePath: "inline:doc1.md",
        tags: ["paper"],
        mtime: Date.now(),
        category: "paper",
      },
      [
        {
          id: "doc1#0",
          docId: "doc1",
          scope: "project",
          projectPath: project,
          tags: ["paper"],
          text: "# Paper\n\nHello",
          anchor: "c0",
        },
      ],
    );

    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
    });
    const r = svc.annotateDocument({
      scope: "project",
      projectPath: project,
      docId: "doc1",
      anchor: "s1",
      note: "需要复现实验",
    });
    expect(r.ok).toBe(true);
    expect(store.getDocumentText("project", "doc1")).toContain("需要复现实验");
  });

  it("distill-survey awaits confirm from selected docs", async () => {
    const root = tempRoot("vas-survey-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    for (const id of ["p1", "p2"]) {
      store.upsertDocument(
        {
          id,
          scope: "project",
          projectPath: project,
          title: `Paper ${id}`,
          sourcePath: `inline:${id}.md`,
          tags: ["paper"],
          mtime: Date.now(),
        },
        [
          {
            id: `${id}#0`,
            docId: id,
            scope: "project",
            projectPath: project,
            tags: ["paper"],
            text: `Content of ${id}`,
          },
        ],
      );
    }

    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
    });
    const enq = svc.enqueue({
      kind: "distill-survey",
      scope: "project",
      projectPath: project,
      documentIds: ["p1", "p2"],
      title: "主题综述",
    });
    expect(enq.ok).toBe(true);
    if (!enq.ok) return;
    for (let i = 0; i < 40; i += 1) {
      const job = svc.get(enq.job.id);
      if (job?.status === "waiting" || job?.status === "failed") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const waiting = svc.get(enq.job.id)!;
    expect(waiting.status).toBe("waiting");
    expect(String(waiting.body.draft)).toContain("文献对照");
  });
});
