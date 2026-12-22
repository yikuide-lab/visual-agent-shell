import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildKnowledgeGraphView,
  DEFAULT_GRAPH_MAX_NODES,
} from "../src/shared/knowledge-graph-view";
import type { KnowledgeEdge, KnowledgeEntity } from "../src/shared/knowledge";
import { KnowledgeStore, knowledgeRoots } from "../src/main/knowledge-store";

const entities: KnowledgeEntity[] = [
  { id: "a", type: "concept", name: "Alpha", scope: "project" },
  { id: "b", type: "module", name: "Beta", scope: "project" },
  { id: "c", type: "module", name: "Gamma", scope: "project" },
  { id: "d", type: "concept", name: "Delta", scope: "project" },
];

const edges: KnowledgeEdge[] = [
  { id: "e1", fromId: "a", toId: "b", rel: "related_to" },
  { id: "e2", fromId: "b", toId: "c", rel: "depends_on" },
  { id: "e3", fromId: "c", toId: "a", rel: "related_to" },
  { id: "e4", fromId: "a", toId: "d", rel: "mentions" },
  // 悬空边：端点不存在，必须被丢弃
  { id: "e5", fromId: "a", toId: "missing", rel: "mentions" },
];

describe("buildKnowledgeGraphView", () => {
  it("assembles nodes with degree and drops dangling edges", () => {
    const view = buildKnowledgeGraphView(entities, edges);
    expect(view.nodes.map((node) => node.id)).toEqual(["a", "b", "c", "d"]);
    expect(view.nodes[0]).toMatchObject({ id: "a", degree: 3 });
    expect(view.nodes.map((node) => node.degree)).toEqual([3, 2, 2, 1]);
    expect(view.edges.map((edge) => edge.id)).toEqual(["e1", "e2", "e3", "e4"]);
    expect(view.totalNodes).toBe(4);
    expect(view.totalEdges).toBe(4);
    expect(view.truncated).toBe(false);
    expect(view.types).toEqual(["concept", "module"]);
    expect(view.rels).toEqual(["depends_on", "mentions", "related_to"]);
  });

  it("filters by entity type, name query and relation", () => {
    const byType = buildKnowledgeGraphView(entities, edges, { type: "module" });
    expect(byType.nodes.map((node) => node.id)).toEqual(["b", "c"]);
    expect(byType.edges.map((edge) => edge.id)).toEqual(["e2"]);

    const byQuery = buildKnowledgeGraphView(entities, edges, { query: "gam" });
    expect(byQuery.nodes.map((node) => node.id)).toEqual(["c"]);
    expect(byQuery.edges).toEqual([]);

    const byRel = buildKnowledgeGraphView(entities, edges, { rel: "related_to" });
    expect(byRel.edges.map((edge) => edge.id)).toEqual(["e1", "e3"]);
    expect(byRel.nodes.map((node) => node.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("caps large graphs at maxNodes and reports truncation", () => {
    const view = buildKnowledgeGraphView(entities, edges, { maxNodes: 2 });
    expect(view.truncated).toBe(true);
    expect(view.nodes.map((node) => node.id)).toEqual(["a", "b"]);
    expect(view.edges.map((edge) => edge.id)).toEqual(["e1"]);
    expect(view.totalNodes).toBe(4);
    expect(view.totalEdges).toBe(4);
  });

  it("defaults the cap to 200 nodes", () => {
    const many: KnowledgeEntity[] = Array.from({ length: 250 }, (_, i) => ({
      id: `n${i}`,
      type: "concept",
      name: `Node ${String(i).padStart(3, "0")}`,
      scope: "project",
    }));
    const view = buildKnowledgeGraphView(many, []);
    expect(DEFAULT_GRAPH_MAX_NODES).toBe(200);
    expect(view.nodes).toHaveLength(200);
    expect(view.truncated).toBe(true);
    expect(view.totalNodes).toBe(250);
  });
});

describe("KnowledgeStore.listGraph", () => {
  it("returns only connected entities/edges and honors scope", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-graph-"));
    const cwd = path.join(root, "proj");
    fs.mkdirSync(cwd);
    const packFile = path.join(root, "team-pack.json");
    fs.writeFileSync(
      packFile,
      JSON.stringify({
        documents: [],
        chunks: [],
        entities: [
          { id: "t1", type: "service", name: "Team API", scope: "team" },
          { id: "t2", type: "service", name: "Team DB", scope: "team" },
        ],
        edges: [
          { id: "te1", fromId: "t1", toId: "t2", rel: "depends_on" },
          { id: "te2", fromId: "t1", toId: "ghost", rel: "depends_on" },
        ],
      }),
      "utf8",
    );
    const store = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"), {
      team: { teamId: "acme", localPath: packFile },
    });
    store.graphBackend.upsertEntity({ id: "p1", type: "module", name: "Core", scope: "project" });
    store.graphBackend.upsertEntity({ id: "p2", type: "module", name: "UI", scope: "project" });
    store.graphBackend.upsertEdge({ id: "pe1", fromId: "p1", toId: "p2", rel: "part_of" });
    // 指向不存在实体的边：快照应过滤
    store.graphBackend.upsertEdge({ id: "pe2", fromId: "p1", toId: "ghost", rel: "mentions" });

    const all = await store.listGraph("all");
    expect(all.entities.map((entity) => entity.id).sort()).toEqual(["p1", "p2"]);
    expect(all.edges.map((edge) => edge.id)).toEqual(["pe1"]);

    await store.refreshTeamCache();
    const withTeam = await store.listGraph("all");
    expect(withTeam.entities.map((entity) => entity.id).sort()).toEqual(["p1", "p2", "t1", "t2"]);
    expect(withTeam.edges.map((edge) => edge.id).sort()).toEqual(["pe1", "te1"]);

    const projectOnly = await store.listGraph("project");
    expect(projectOnly.entities.map((entity) => entity.id).sort()).toEqual(["p1", "p2"]);
    const teamOnly = await store.listGraph("team");
    expect(teamOnly.entities.map((entity) => entity.id).sort()).toEqual(["t1", "t2"]);
    expect(await store.listGraph("remote")).toEqual({ entities: [], edges: [] });
  });
});
