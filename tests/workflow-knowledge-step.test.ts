// @vitest-environment node
/**
 * `knowledge` 步骤（只读知识检索）契约测试。
 *
 * 三层：
 * 1. 引擎模型：类型枚举 / YAML 解析 / fail-loud 校验 / 能力清单；
 * 2. executor：query 变量替换、无 hook 明确报错、输出透传；
 * 3. Host 装配（retrieveForWorkflowStep）：CollabScope 过滤、remote fail-closed、
 *    未命中、limit/tags、字符硬顶、绝不写 KB。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  engineCapabilities,
  parseWorkflow,
  StepType,
  validateWorkflow,
} from "../resources/workflow-engine/engine/models.js";
import { createDesktopExecutor } from "../resources/workflow-engine/engine/executor.js";
import {
  chunkMarkdownText,
  KnowledgeStore,
  KNOWLEDGE_CONTEXT_TRUNCATED,
  knowledgeRoots,
} from "../src/main/knowledge-store";
import { retrieveForWorkflowStep } from "../src/main/workflow-knowledge";

function wf(step: string): string {
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: knowledge-test
spec:
  steps:
    - id: kb
      type: knowledge
${step}`;
}

describe("StepType.Knowledge", () => {
  it("枚举与能力清单认识 knowledge", () => {
    expect(StepType.Knowledge).toBe("knowledge");
    const caps = engineCapabilities();
    expect(caps.stepTypes).toContain("knowledge");
    expect(caps.features).toContain("knowledgeRetrieval");
  });

  it("YAML 往返保留 query / scope / limit / tags", async () => {
    const parsed = await parseWorkflow(wf(`      query: "{{ problem }} JWT"
      scope: [project, team]
      limit: 4
      tags: [auth, security]
`));
    const step = (parsed.spec as { steps: Record<string, unknown>[] }).steps[0]!;
    expect(step.query).toBe("{{ problem }} JWT");
    expect(step.scope).toEqual(["project", "team"]);
    expect(step.limit).toBe(4);
    expect(step.tags).toEqual(["auth", "security"]);
  });

  it("scope 单字符串与 all 均被保留", async () => {
    const parsed = await parseWorkflow(wf(`      query: token
      scope: all
`));
    const step = (parsed.spec as { steps: Record<string, unknown>[] }).steps[0]!;
    expect(step.scope).toBe("all");
  });

  const base = {
    apiVersion: "workflow-wise/v1",
    kind: "Workflow",
    metadata: { name: "k" },
  };
  const validate = (step: Record<string, unknown>) =>
    validateWorkflow({ ...base, spec: { steps: [{ id: "s1", type: "knowledge", ...step }] } });

  it("缺 query → error", () => {
    const res = validate({});
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /requires "query"/.test(e.message))).toBe(true);
  });

  it("空 query → error", () => {
    expect(validate({ query: "   " }).ok).toBe(false);
  });

  it("合法 query / scope / limit 通过", () => {
    expect(validate({ query: "jwt", scope: ["project", "team"], limit: 8 }).ok).toBe(true);
    expect(validate({ query: "jwt", scope: "remote" }).ok).toBe(true);
    expect(validate({ query: "jwt", scope: "all" }).ok).toBe(true);
  });

  it("非法 scope → error", () => {
    const res = validate({ query: "jwt", scope: "projet" });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => /scope must be/.test(e.message))).toBe(true);
  });

  it("scope 数组里混 all → error（all 只能单独使用）", () => {
    expect(validate({ query: "jwt", scope: ["project", "all"] }).ok).toBe(false);
  });

  it("limit 越界或非整数 → error", () => {
    expect(validate({ query: "jwt", limit: 0 }).ok).toBe(false);
    expect(validate({ query: "jwt", limit: 9 }).ok).toBe(false);
    expect(validate({ query: "jwt", limit: 2.5 }).ok).toBe(false);
  });
});

describe("executor 调度", () => {
  const runStep = async (step: Record<string, unknown>, hooks: Record<string, unknown>) => {
    const exec = createDesktopExecutor({ cwd: process.cwd(), hooks: hooks as never });
    exec.submit(
      "d1",
      { ...step, id: "s1", deps: [] },
      { params: { topic: "JWT" }, stepOutputs: { up: { text: "上游摘要" } }, env: {} },
    );
    for (let i = 0; i < 200; i += 1) {
      const st = (await exec.poll("d1")) as { status: string; result?: unknown; error?: string };
      if (st.status !== "running") {
        return { ok: st.status === "succeeded", result: st.result, error: st.error };
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("dispatch never settled");
  };

  it("无 runKnowledge hook → 明确报错（Host 负责检索）", async () => {
    const res = await runStep({ type: "knowledge", query: "jwt" }, {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain("knowledge");
    expect(res.error).toContain("Host");
  });

  it("query 在进 hook 前完成 {{ }} / $step.output 替换，其它字段原样透传", async () => {
    let seen: Record<string, unknown> | null = null;
    const res = await runStep(
      {
        type: "knowledge",
        query: "{{ topic }} / $up.output",
        scope: ["project", "team"],
        limit: 3,
        tags: ["auth"],
      },
      {
        runKnowledge: (step: unknown) => {
          seen = step as Record<string, unknown>;
          return { ok: true, output: { text: "hit" } };
        },
      },
    );
    expect(res.ok).toBe(true);
    expect(seen).toMatchObject({
      query: "JWT / 上游摘要",
      scope: ["project", "team"],
      limit: 3,
      tags: ["auth"],
    });
  });

  it("hook 输出原样进入 stepOutputs（含 miss/truncated）", async () => {
    const res = await runStep(
      { type: "knowledge", query: "jwt" },
      {
        runKnowledge: () => ({
          ok: true,
          output: { text: "", hits: [], count: 0, miss: true, truncated: false, scope: [] },
        }),
      },
    );
    expect(res.ok).toBe(true);
    expect(res.result).toEqual({
      text: "",
      hits: [],
      count: 0,
      miss: true,
      truncated: false,
      scope: [],
    });
  });

  it("hook 失败原样冒泡", async () => {
    const res = await runStep(
      { type: "knowledge", query: "jwt" },
      { runKnowledge: () => ({ ok: false, error: "kb down" }) },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBe("kb down");
  });
});

function tempStore(maxContextChars?: number): {
  root: string;
  cwd: string;
  store: KnowledgeStore;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-wf-kb-"));
  const cwd = path.join(root, "proj");
  fs.mkdirSync(cwd);
  return {
    root,
    cwd,
    store: new KnowledgeStore(knowledgeRoots(root, cwd), {
      ...(maxContextChars !== undefined ? { maxContextChars } : {}),
    }),
  };
}

function upsertDoc(
  store: KnowledgeStore,
  cwd: string,
  scope: "project" | "global",
  id: string,
  title: string,
  body: string,
  tags: string[] = [],
): void {
  store.upsertDocument(
    {
      id,
      scope,
      ...(scope === "project" ? { projectPath: cwd } : {}),
      title,
      sourcePath: `inline:${id}.md`,
      tags,
      mtime: Date.now(),
    },
    chunkMarkdownText(id, scope, body, {
      ...(scope === "project" ? { projectPath: cwd } : {}),
      tags,
    }),
  );
}

describe("retrieveForWorkflowStep", () => {
  it("步骤 scope 过滤 project/global，且步骤 scope 优先于 CollabScope", async () => {
    const { cwd, store } = tempStore();
    upsertDoc(store, cwd, "project", "p1", "Project JWT", "gateway jwt project token");
    upsertDoc(store, cwd, "global", "g1", "Global JWT", "gateway jwt global rotation");

    const project = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "project",
      collabKnowledge: "global",
      projectPath: cwd,
    });
    expect(project.hits.map((h) => h.docId)).toEqual(["p1"]);
    expect(project.scope).toEqual(["project"]);

    const global = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "global",
      projectPath: cwd,
    });
    expect(global.hits.map((h) => h.docId)).toEqual(["g1"]);
  });

  it("未声明步骤 scope 时遵循 CollabScope.knowledge（单层 / 多层）", async () => {
    const { cwd, store } = tempStore();
    upsertDoc(store, cwd, "project", "p1", "Project JWT", "gateway jwt");
    upsertDoc(store, cwd, "global", "g1", "Global JWT", "gateway jwt");

    const onlyProject = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      collabKnowledge: "project",
      projectPath: cwd,
    });
    expect(onlyProject.hits.map((h) => h.docId)).toEqual(["p1"]);

    const both = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      collabKnowledge: ["project", "global"],
      projectPath: cwd,
    });
    expect(both.hits.map((h) => h.docId).sort()).toEqual(["g1", "p1"]);
    expect(both.scope.sort()).toEqual(["global", "project"]);
  });

  it("remote / 未接线 team → ok 但空结果（fail-closed）", async () => {
    const { cwd, store } = tempStore();
    upsertDoc(store, cwd, "project", "p1", "Project JWT", "gateway jwt");

    const remote = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      collabKnowledge: "remote",
      projectPath: cwd,
    });
    expect(remote).toMatchObject({ ok: true, text: "", count: 0, miss: true, scope: [] });
    expect(remote.hits).toEqual([]);

    const team = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "team",
      projectPath: cwd,
    });
    expect(team).toMatchObject({ ok: true, text: "", miss: true });
    expect(team.hits).toEqual([]);
  });

  it("知识库故障 → 与咨询注入一致：步骤成功但空结果", async () => {
    const broken = {
      retrieveHybrid: async () => {
        throw new Error("boom");
      },
    } as unknown as KnowledgeStore;
    const res = await retrieveForWorkflowStep({
      store: broken,
      query: "gateway",
      stepScope: "project",
    });
    expect(res).toMatchObject({ ok: true, text: "", count: 0, miss: true, scope: ["project"] });
  });

  it("未命中：步骤成功、text 为空、miss=true，不臆造", async () => {
    const { cwd, store } = tempStore();
    upsertDoc(store, cwd, "project", "p1", "Project JWT", "gateway jwt");
    const res = await retrieveForWorkflowStep({
      store,
      query: "完全不存在的词",
      stepScope: "project",
      projectPath: cwd,
    });
    expect(res).toMatchObject({ ok: true, text: "", count: 0, miss: true, truncated: false });
  });

  it("tags 过滤与 limit 钳制（≤8）", async () => {
    const { cwd, store } = tempStore();
    for (let i = 0; i < 12; i += 1) {
      upsertDoc(store, cwd, "project", `d${i}`, `Doc ${i}`, `gateway jwt item ${i}`, [
        i % 2 === 0 ? "auth" : "billing",
      ]);
    }
    const auth = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "project",
      tags: ["auth"],
      projectPath: cwd,
    });
    expect(auth.count).toBe(6);
    expect(auth.hits.every((h) => Number(h.docId.slice(1)) % 2 === 0)).toBe(true);

    const capped = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "project",
      limit: 99,
      projectPath: cwd,
    });
    expect(capped.count).toBe(8);

    const two = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "project",
      limit: 2,
      projectPath: cwd,
    });
    expect(two.count).toBe(2);
  });

  it("字符硬顶与咨询注入同源（maxContextChars + 截断标记）", async () => {
    const maxChars = 120;
    const { cwd, store } = tempStore(maxChars);
    upsertDoc(store, cwd, "project", "p1", "Long", `gateway ${"very long token ".repeat(40)}`);
    const res = await retrieveForWorkflowStep({
      store,
      query: "gateway",
      stepScope: "project",
      projectPath: cwd,
    });
    expect(res.truncated).toBe(true);
    expect(res.text.endsWith(KNOWLEDGE_CONTEXT_TRUNCATED)).toBe(true);
    expect(res.text.length).toBeLessThanOrEqual(maxChars + 2 + KNOWLEDGE_CONTEXT_TRUNCATED.length);
  });

  it("绝不写 KB：index.json 与文档数保持不变", async () => {
    const { cwd, store } = tempStore();
    upsertDoc(store, cwd, "project", "p1", "Project JWT", "gateway jwt");
    // 预热索引（fts.json 属于检索缓存，不是知识文档）
    await retrieveForWorkflowStep({ store, query: "gateway", stepScope: "project", projectPath: cwd });
    const indexFile = path.join(cwd, ".vca", "kb", "index.json");
    const before = fs.readFileSync(indexFile, "utf8");

    for (let i = 0; i < 3; i += 1) {
      await retrieveForWorkflowStep({
        store,
        query: "gateway",
        stepScope: "project",
        tags: ["auth"],
        projectPath: cwd,
      });
    }
    expect(fs.readFileSync(indexFile, "utf8")).toBe(before);
    expect(store.listDocuments("project")).toHaveLength(1);
    expect(store.listDocuments("project")[0]?.id).toBe("p1");
  });
});

describe("本地化消息覆盖", () => {
  it("knowledge 步骤三条引擎错误有中文模板", async () => {
    const { localizeEngineIssue } = await import("../src/shared/workflow-engine-messages");
    expect(
      localizeEngineIssue({
        path: "spec.steps.s1.query",
        message: 'Knowledge step requires "query"',
      }).message,
    ).toContain("knowledge 步骤");
    expect(
      localizeEngineIssue({
        path: "spec.steps.s1.scope",
        message:
          "Knowledge step scope must be project, global, team, remote, or all (all only as a single string)",
      }).message,
    ).toContain("scope");
    expect(
      localizeEngineIssue({
        path: "spec.steps.s1.limit",
        message: "Knowledge step limit must be an integer between 1 and 8",
      }).message,
    ).toContain("limit");
  });
});
