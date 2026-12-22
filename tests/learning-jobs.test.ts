import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLearningPathsResolver,
  LearningJobService,
} from "../src/main/learning-jobs";
import { chunkTextForKnowledge, extractLearningSource } from "../src/main/learning-extract";
import { KnowledgeStore, knowledgeRoots } from "../src/main/knowledge-store";
import {
  pickPrimaryLearningJob,
  recoverLearningJobs,
  type LearningJob,
} from "../src/shared/learning";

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

function baseJob(partial: Partial<LearningJob> & Pick<LearningJob, "id" | "status" | "phase">): LearningJob {
  return {
    kind: "ingest",
    scope: "project",
    unitsDone: 0,
    unitsTotal: 1,
    body: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

describe("learning shared state machine", () => {
  it("recoverLearningJobs remaps running → queued", () => {
    const jobs = recoverLearningJobs([
      baseJob({ id: "a", status: "running", phase: "extracting" }),
      baseJob({ id: "b", status: "waiting", phase: "awaiting_confirm" }),
      baseJob({ id: "c", status: "complete", phase: "ready" }),
    ]);
    expect(jobs[0]!.status).toBe("queued");
    expect(jobs[0]!.phase).toBe("queued");
    expect(jobs[1]!.status).toBe("waiting");
    expect(jobs[2]!.status).toBe("complete");
  });

  it("pickPrimaryLearningJob prefers running over queued/failed", () => {
    const primary = pickPrimaryLearningJob([
      baseJob({ id: "q", status: "queued", phase: "queued", updatedAt: "2026-01-01T00:00:02.000Z" }),
      baseJob({ id: "r", status: "running", phase: "indexing", updatedAt: "2026-01-01T00:00:01.000Z" }),
      baseJob({
        id: "f",
        status: "failed",
        phase: "extracting",
        error: "boom",
        updatedAt: "2026-01-01T00:00:03.000Z",
      }),
    ]);
    expect(primary?.id).toBe("r");
  });
});

describe("learning-extract", () => {
  it("extracts md / txt / html", async () => {
    const dir = tempRoot("vas-learn-extract-");
    const md = path.join(dir, "note.md");
    const txt = path.join(dir, "plain.txt");
    const html = path.join(dir, "page.html");
    fs.writeFileSync(md, "# Hello\n\nworld token-alpha", "utf8");
    fs.writeFileSync(txt, "plain token-beta", "utf8");
    fs.writeFileSync(html, "<html><body><h1>Title</h1><p>token-gamma</p></body></html>", "utf8");

    const a = await extractLearningSource(md);
    const b = await extractLearningSource(txt);
    const c = await extractLearningSource(html);
    expect(a.ok && a.text).toContain("token-alpha");
    expect(b.ok && b.text).toContain("token-beta");
    expect(c.ok && c.text).toContain("token-gamma");
    expect(chunkTextForKnowledge("x".repeat(5000)).length).toBeGreaterThan(1);
  });
});

describe("LearningJobService ingest", () => {
  it("staging → publish atomically and upserts KB", async () => {
    const root = tempRoot("vas-learn-job-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });

    const src = path.join(root, "guide.md");
    fs.writeFileSync(src, "# Guide\n\nunique-ingest-marker XYZ", "utf8");

    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    const changes: LearningJob[][] = [];
    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
      onChange: (jobs) => changes.push(jobs),
      now: () => "2026-06-01T12:00:00.000Z",
    });

    const enq = svc.enqueue({
      kind: "ingest",
      scope: "project",
      projectPath: project,
      paths: [src],
    });
    expect(enq.ok).toBe(true);
    if (!enq.ok) return;

    // 单 worker 异步 pump：轮询至完成
    for (let i = 0; i < 40; i += 1) {
      const job = svc.get(enq.job.id);
      if (job?.status === "complete" || job?.status === "failed") break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const done = svc.get(enq.job.id)!;
    expect(done.status).toBe("complete");
    expect(done.phase).toBe("ready");
    const published = path.join(project, ".vca", "learning", "published", done.id);
    expect(fs.existsSync(published)).toBe(true);
    expect(fs.existsSync(path.join(published, "manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(project, ".vca", "learning", "work", done.id))).toBe(false);

    const docs = store.listDocuments("project");
    expect(docs.length).toBeGreaterThanOrEqual(1);
    const hit = store.retrieve({ query: "unique-ingest-marker", scope: "project" });
    expect(hit.hits.length).toBeGreaterThan(0);
  });

  it("bootstrap recovers interrupted running jobs", async () => {
    const root = tempRoot("vas-learn-recover-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    const learningRoot = path.join(project, ".vca", "learning");
    fs.mkdirSync(learningRoot, { recursive: true });

    const stuck: LearningJob = baseJob({
      id: "learn-stuck-1",
      status: "running",
      phase: "extracting",
      scope: "project",
      projectPath: project,
      body: { paths: [path.join(root, "missing.md")] },
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    fs.writeFileSync(
      path.join(learningRoot, "jobs.json"),
      JSON.stringify({ version: 1, jobs: [stuck] }, null, 2),
      "utf8",
    );

    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
    });
    svc.bootstrap([{ scope: "project", projectPath: project }]);
    // recover 把 running→queued 后 pump 会立刻续跑；缺文件最终应 failed（不得永久卡在 running）
    let job = svc.get("learn-stuck-1");
    for (let i = 0; i < 40; i += 1) {
      job = svc.get("learn-stuck-1");
      if (job && job.status !== "running" && job.status !== "queued") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(job).toBeTruthy();
    expect(job!.status).toBe("failed");
  });

  it("distill-lesson waits for confirm then writes KB", async () => {
    const root = tempRoot("vas-learn-distill-");
    const project = path.join(root, "proj");
    const userData = path.join(root, "user");
    fs.mkdirSync(project, { recursive: true });
    const store = new KnowledgeStore(knowledgeRoots(userData, project));
    const svc = new LearningJobService({
      paths: createLearningPathsResolver(path.join(userData, "learning")),
      openKnowledgeStore: () => store,
      now: () => "2026-06-02T08:00:00.000Z",
    });

    const enq = svc.enqueue({
      kind: "distill-lesson",
      scope: "project",
      projectPath: project,
      title: "测试教训",
      excerpt: "踩坑：忘记确认写入",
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
    expect(waiting.phase).toBe("awaiting_confirm");
    expect(String(waiting.body.draft)).toContain("踩坑");

    const confirmed = svc.confirmDistill(waiting.id, {
      draft: "# 测试教训\n\n## 规避\n\n先确认再写入\n",
      title: "测试教训",
      target: "knowledge",
    });
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.job.phase).toBe("published");
    expect(store.listDocuments("project").some((d) => d.tags.includes("lesson"))).toBe(true);
  });
});
