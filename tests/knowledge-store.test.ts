import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  chunkMarkdownText,
  KnowledgeStore,
  knowledgeRoots,
  newKnowledgeDocId,
} from "../src/main/knowledge-store";
import {
  buildKnowledgeConsultContext,
  mergeConsultContext,
  resolveConsultRetrieveScope,
} from "../src/main/knowledge-inject";
import { sanitizeKnowledge } from "../src/main/settings";

function tempStore(): { root: string; cwd: string; store: KnowledgeStore } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-mvp-"));
  const cwd = path.join(root, "proj");
  fs.mkdirSync(cwd);
  return { root, cwd, store: new KnowledgeStore(knowledgeRoots(root, cwd)) };
}

describe("KnowledgeStore MVP", () => {
  it("upsert / list / get / delete / retrieve", () => {
    const { store, cwd } = tempStore();
    const id = newKnowledgeDocId();
    const body = "# Auth\n\nJWT refresh flow.\n\n# API\n\nREST endpoints.";
    const chunks = chunkMarkdownText(id, "project", body, {
      projectPath: cwd,
      tags: ["auth"],
    });
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    store.upsertDocument(
      {
        id,
        scope: "project",
        projectPath: cwd,
        title: "Auth notes",
        sourcePath: `inline:${id}.md`,
        tags: ["auth"],
        mtime: Date.now(),
      },
      chunks,
    );
    expect(store.listDocuments("project")).toHaveLength(1);
    expect(store.getDocumentText("project", id)).toContain("JWT");
    const hit = store.retrieve({ query: "JWT", scope: "project" });
    expect(hit.hits.length).toBeGreaterThan(0);
    expect(store.retrieveContextForConsult({ query: "JWT", scope: "project" })).toContain("【知识库检索】");
    expect(store.deleteDocument("project", id)).toBe(true);
    expect(store.listDocuments("project")).toHaveLength(0);
  });

  it("global scope independent of project", () => {
    const { store } = tempStore();
    const id = "g1";
    store.upsertDocument(
      {
        id,
        scope: "global",
        title: "Personal",
        sourcePath: "inline:g1.md",
        tags: [],
        mtime: Date.now(),
      },
      chunkMarkdownText(id, "global", "personal snippet about widgets"),
    );
    expect(store.listDocuments("global")).toHaveLength(1);
    expect(store.listDocuments("project")).toHaveLength(0);
    expect(store.retrieve({ query: "widgets", scope: "global" }).hits.length).toBe(1);
  });
});

describe("KnowledgeStore team 只读缓存", () => {
  const pack = {
    documents: [
      {
        id: "team-doc-1",
        scope: "team",
        title: "Team widgets",
        sourcePath: "/etc/passwd",
        projectPath: "/home/someone/secret-project",
        tags: ["widgets"],
        mtime: 1,
        token: "top-secret",
      },
    ],
    chunks: [
      {
        id: "team-doc-1#0",
        docId: "team-doc-1",
        scope: "team",
        projectPath: "/home/someone/secret-project",
        tags: ["widgets"],
        text: "team widget deployment notes",
        cwd: "/home/someone/secret-project",
      },
    ],
    entities: [{ id: "e1", type: "concept", name: "Widget", scope: "team", attrs: { token: "x" } }],
    edges: [{ id: "edge1", fromId: "e1", toId: "e1", rel: "related_to", attrs: { apiKey: "x" } }],
    token: "top-secret",
    cwd: "/home/someone/secret-project",
  };

  it("无缓存 → 空命中；本地包拉取后只读命中；upsert 仍拒绝", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-team-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const packFile = path.join(root, "team-pack.json");
    fs.writeFileSync(packFile, JSON.stringify(pack), "utf8");
    const store = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"), {
      team: { teamId: "acme", localPath: packFile },
    });
    expect(store.retrieve({ query: "widgets", scope: "team" }).hits).toEqual([]);

    const refreshed = await store.refreshTeamCache();
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.documents).toBe(1);
    expect(refreshed.chunks).toBe(1);
    expect(refreshed.path).toBe(path.join(root, "kb-team", "acme"));

    const doc = store.listDocuments("team")[0]!;
    expect(doc.projectPath).toBeUndefined();
    expect(doc.sourcePath).toBe("inline:team-doc-1.md");
    expect(store.retrieve({ query: "widgets", scope: "team" }).hits.length).toBe(1);
    expect(
      store.retrieve({ query: "widgets", scope: "team", projectPath: cwd }).hits.length,
    ).toBe(1);

    expect(() =>
      store.upsertDocument(
        { id: "x", scope: "team", title: "x", sourcePath: "x", tags: [], mtime: 1 },
        [],
      ),
    ).toThrow(/只读或未接线/);

    const index = fs.readFileSync(path.join(root, "kb-team", "acme", "index.json"), "utf8");
    expect(index).not.toContain("/home/someone/secret-project");
    expect(index).not.toContain("/etc/passwd");
    expect(index).not.toContain("top-secret");
    expect(index).not.toContain('"projectPath"');
    const graph = fs.readFileSync(path.join(root, "kb-team", "acme", "graph.json"), "utf8");
    expect(graph).not.toContain("attrs");
    expect(graph).not.toContain("apiKey");
  });

  it("url + etag：304 保留缓存，If-None-Match 回传上次 ETag", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-etag-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const calls: Array<{ url: string; etag?: string; token?: string }> = [];
    let response: { status: number; etag?: string; body?: unknown } = {
      status: 200,
      etag: '"v1"',
      body: pack,
    };
    const store = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"), {
      team: {
        teamId: "acme",
        url: "https://team.example/kb.json",
        token: "tkn",
        fetch: async (input) => {
          calls.push(input);
          return response;
        },
      },
    });

    const first = await store.refreshTeamCache();
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.status).toBe("fetched");
    expect(calls[0]).toEqual({
      url: "https://team.example/kb.json",
      token: "tkn",
    });

    response = { status: 304, etag: '"v1"', body: undefined };
    const second = await store.refreshTeamCache();
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.status).toBe("not-modified");
      expect(second.etag).toBe('"v1"');
    }
    expect(calls[1]?.etag).toBe('"v1"');
    expect(store.retrieve({ query: "widgets", scope: "team" }).hits.length).toBe(1);
  });

  it("CollabScope.knowledge 含 team 时咨询可注入缓存内容", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-consult-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const packFile = path.join(root, "team-pack.json");
    fs.writeFileSync(packFile, JSON.stringify(pack), "utf8");
    const store = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"), {
      team: { teamId: "acme", localPath: packFile },
    });
    await store.refreshTeamCache();
    expect(
      buildKnowledgeConsultContext({
        store,
        query: "widget deployment",
        knowledge: { injectOnConsult: true, defaultScope: "project" },
        projectPath: cwd,
        collabKnowledge: "team",
      }),
    ).toContain("team widget deployment notes");
    expect(
      buildKnowledgeConsultContext({
        store,
        query: "widget deployment",
        knowledge: { injectOnConsult: true, defaultScope: "project" },
        projectPath: cwd,
        collabKnowledge: ["project", "team"],
      }),
    ).toContain("team widget deployment notes");
  });

  it("未配置来源 → notConfigured 且不联网、空命中", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-nosrc-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const store = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"));
    const r = await store.refreshTeamCache();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.notConfigured).toBe(true);
    expect(store.retrieve({ query: "widgets", scope: "team" }).hits).toEqual([]);
  });
});

describe("sanitizeKnowledge", () => {
  it("裁剪合法字段并丢弃非法值", () => {
    expect(sanitizeKnowledge(null)).toEqual({});
    expect(
      sanitizeKnowledge({
        injectOnConsult: false,
        defaultScope: "all",
        maxContextChars: 100_000,
        graphBackend: "json-adjacency",
        junk: 1,
      }),
    ).toEqual({
      injectOnConsult: false,
      defaultScope: "all",
      maxContextChars: 32_000,
      graphBackend: "json-adjacency",
    });
    expect(sanitizeKnowledge({ defaultScope: "nope" })).toEqual({});
  });

  it("teamPack 只保留合法来源字段", () => {
    expect(
      sanitizeKnowledge({
        teamPack: {
          teamId: "acme",
          url: "https://team.example/kb.json",
          localPath: "/tmp/team-pack.json",
          token: "tkn",
          junk: 1,
        },
      }),
    ).toEqual({
      teamPack: {
        teamId: "acme",
        url: "https://team.example/kb.json",
        localPath: "/tmp/team-pack.json",
        token: "tkn",
      },
    });
    expect(sanitizeKnowledge({ teamPack: { url: "file:///x", localPath: "relative" } })).toEqual({});
  });
});

describe("knowledge inject", () => {
  it("resolveConsultRetrieveScope: team 只读可检索，remote fail-closed", () => {
    expect(resolveConsultRetrieveScope({ defaultScope: "team" })).toBe("team");
    expect(resolveConsultRetrieveScope(null, "remote")).toBeNull();
    expect(resolveConsultRetrieveScope({ defaultScope: "project" })).toBe("project");
    expect(resolveConsultRetrieveScope({ defaultScope: "all" })).toBe("all");
  });

  it("resolveConsultRetrieveScope 尊重 CollabScope.knowledge 覆盖设置", () => {
    expect(resolveConsultRetrieveScope({ defaultScope: "project" }, "global")).toBe("global");
    expect(resolveConsultRetrieveScope({ defaultScope: "global" }, "project")).toBe("project");
    expect(resolveConsultRetrieveScope({ defaultScope: "project" }, "team")).toBe("team");
    expect(resolveConsultRetrieveScope({ defaultScope: "project" }, ["project", "global"])).toEqual([
      "project",
      "global",
    ]);
    expect(resolveConsultRetrieveScope({ defaultScope: "project" }, ["project", "team"])).toEqual([
      "project",
      "team",
    ]);
  });

  it("buildKnowledgeConsultContext 按 collabKnowledge 过滤检索层", () => {
    const { store, cwd } = tempStore();
    store.upsertDocument(
      {
        id: "proj-only",
        scope: "project",
        projectPath: cwd,
        title: "Project JWT",
        sourcePath: "inline:proj.md",
        tags: [],
        mtime: Date.now(),
      },
      chunkMarkdownText("proj-only", "project", "project-layer JWT secret rotation", {
        projectPath: cwd,
      }),
    );
    const viaProject = buildKnowledgeConsultContext({
      store,
      query: "JWT",
      knowledge: { injectOnConsult: true, defaultScope: "all" },
      projectPath: cwd,
      collabKnowledge: "project",
    });
    expect(viaProject).toContain("JWT");
    const viaTeam = buildKnowledgeConsultContext({
      store,
      query: "JWT",
      knowledge: { injectOnConsult: true, defaultScope: "project" },
      projectPath: cwd,
      collabKnowledge: "team",
    });
    expect(viaTeam).toBe("");
  });

  it("buildKnowledgeConsultContext 尊重开关与命中", () => {
    const { store, cwd } = tempStore();
    const id = "d1";
    store.upsertDocument(
      {
        id,
        scope: "project",
        projectPath: cwd,
        title: "Routing",
        sourcePath: "inline:d1.md",
        tags: [],
        mtime: Date.now(),
      },
      chunkMarkdownText(id, "project", "gateway route coerce helpers", { projectPath: cwd }),
    );
    expect(
      buildKnowledgeConsultContext({
        store,
        query: "gateway",
        knowledge: { injectOnConsult: false, defaultScope: "project" },
        projectPath: cwd,
      }),
    ).toBe("");
    const block = buildKnowledgeConsultContext({
      store,
      query: "gateway",
      knowledge: { injectOnConsult: true, defaultScope: "project" },
      projectPath: cwd,
    });
    expect(block).toContain("【知识库规则】");
    expect(block).toContain("gateway");
    expect(mergeConsultContext("scan facts", block)).toContain("scan facts");
    expect(mergeConsultContext("scan facts", block)).toContain("【知识库规则】");
  });
});

describe("document enabled / priority / category / domain", () => {
  it("skips disabled docs and boosts higher priority", () => {
    const { store, cwd } = tempStore();
    const body = "shared token about gateway refresh";
    store.upsertDocument(
      {
        id: "low",
        scope: "project",
        projectPath: cwd,
        title: "Low",
        sourcePath: "inline:low.md",
        tags: [],
        mtime: Date.now(),
        priority: 0,
        category: "api",
        domain: "backend",
      },
      chunkMarkdownText("low", "project", body, { projectPath: cwd }),
    );
    store.upsertDocument(
      {
        id: "high",
        scope: "project",
        projectPath: cwd,
        title: "High",
        sourcePath: "inline:high.md",
        tags: [],
        mtime: Date.now(),
        priority: 10,
        category: "api",
        domain: "backend",
      },
      chunkMarkdownText("high", "project", body, { projectPath: cwd }),
    );
    store.upsertDocument(
      {
        id: "off",
        scope: "project",
        projectPath: cwd,
        title: "Off",
        sourcePath: "inline:off.md",
        tags: [],
        mtime: Date.now(),
        enabled: false,
        category: "api",
        domain: "backend",
      },
      chunkMarkdownText("off", "project", body, { projectPath: cwd }),
    );

    const all = store.retrieve({ query: "gateway refresh", scope: "project" });
    expect(all.hits.every((h) => h.chunk.docId !== "off")).toBe(true);
    expect(all.hits[0]?.chunk.docId).toBe("high");

    const filtered = store.retrieve({
      query: "gateway",
      scope: "project",
      category: "api",
      domain: "backend",
    });
    expect(filtered.hits.length).toBeGreaterThan(0);
    expect(filtered.hits.every((h) => h.chunk.docId !== "off")).toBe(true);

    const missCat = store.retrieve({
      query: "gateway",
      scope: "project",
      category: "ops",
    });
    expect(missCat.hits).toHaveLength(0);
  });

  it("persists metadata round-trip in catalog", () => {
    const { store, cwd, root } = tempStore();
    store.upsertDocument(
      {
        id: "meta1",
        scope: "project",
        projectPath: cwd,
        title: "Meta",
        sourcePath: "inline:meta1.md",
        tags: ["x"],
        mtime: Date.now(),
        enabled: false,
        priority: 7,
        category: "security",
        domain: "infra",
      },
      chunkMarkdownText("meta1", "project", "secret rotation notes", { projectPath: cwd }),
    );
    const reloaded = new KnowledgeStore(knowledgeRoots(root, cwd));
    const doc = reloaded.listDocuments("project").find((d) => d.id === "meta1");
    expect(doc).toMatchObject({
      enabled: false,
      priority: 7,
      category: "security",
      domain: "infra",
    });
    expect(reloaded.retrieve({ query: "secret", scope: "project" }).hits).toHaveLength(0);
  });
});
