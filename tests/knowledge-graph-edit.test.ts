// @vitest-environment node
/**
 * 图谱编辑：输入校验（共享纯函数）+ store 写入/删除/权限边界。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  countIncidentEdges,
  newGraphEdgeId,
  newGraphEntityId,
  removeEntityLocally,
  validateGraphEdgeInput,
  validateGraphEntityInput,
} from "../src/shared/knowledge-graph-edit";
import type { KnowledgeEdge, KnowledgeEntity } from "../src/shared/knowledge";
import { KnowledgeStore, knowledgeRoots } from "../src/main/knowledge-store";

function setup(): { root: string; cwd: string; store: KnowledgeStore } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-kb-gedit-"));
  const cwd = path.join(root, "proj");
  fs.mkdirSync(cwd);
  return { root, cwd, store: new KnowledgeStore(knowledgeRoots(root, cwd)) };
}

describe("graph edit validators", () => {
  it("accepts a valid entity and normalizes defaults", () => {
    expect(validateGraphEntityInput({ id: "ent-1", name: " Auth ", type: "module" })).toEqual({
      ok: true,
      value: { id: "ent-1", name: "Auth", type: "module" },
    });
    expect(validateGraphEntityInput({ name: "Auth" })).toEqual({
      ok: true,
      value: { name: "Auth", type: "other" },
    });
  });

  it("rejects invalid entity ids / names / oversized fields", () => {
    expect(validateGraphEntityInput({ id: "../x", name: "A" })).toMatchObject({
      ok: false,
      error: "entity-id-invalid",
    });
    expect(validateGraphEntityInput({ name: "   " })).toMatchObject({
      ok: false,
      error: "entity-name-required",
    });
    expect(validateGraphEntityInput({ name: "x".repeat(121) })).toMatchObject({
      ok: false,
      error: "entity-name-too-long",
    });
    expect(validateGraphEntityInput({ name: "A", type: "t".repeat(41) })).toMatchObject({
      ok: false,
      error: "entity-type-too-long",
    });
    expect(validateGraphEntityInput({ name: "A", summary: "s".repeat(501) })).toMatchObject({
      ok: false,
      error: "entity-summary-too-long",
    });
  });

  it("validates edges (safe rel string, endpoints, weight)", () => {
    expect(
      validateGraphEdgeInput({ id: "e1", fromId: "a", toId: "b", rel: "depends_on", weight: 2 }),
    ).toEqual({
      ok: true,
      value: { id: "e1", fromId: "a", toId: "b", rel: "depends_on", weight: 2 },
    });
    expect(validateGraphEdgeInput({ fromId: "", toId: "b", rel: "related_to" })).toMatchObject({
      ok: false,
      error: "edge-endpoint-invalid",
    });
    expect(validateGraphEdgeInput({ fromId: "a", toId: "b", rel: "相关" })).toMatchObject({
      ok: false,
      error: "edge-rel-invalid",
    });
    expect(validateGraphEdgeInput({ fromId: "a", toId: "b", rel: "9bad" })).toMatchObject({
      ok: false,
      error: "edge-rel-invalid",
    });
    expect(
      validateGraphEdgeInput({ fromId: "a", toId: "b", rel: "rel", weight: Number.NaN }),
    ).toMatchObject({ ok: false, error: "edge-weight-invalid" });
    expect(validateGraphEdgeInput({ id: "bad id", fromId: "a", toId: "b", rel: "rel" })).toMatchObject({
      ok: false,
      error: "edge-id-invalid",
    });
  });

  it("computes incident edges and removes them locally", () => {
    const entities: KnowledgeEntity[] = [
      { id: "a", type: "concept", name: "A", scope: "project" },
      { id: "b", type: "concept", name: "B", scope: "project" },
    ];
    const edges: KnowledgeEdge[] = [
      { id: "e1", fromId: "a", toId: "b", rel: "related_to" },
      { id: "e2", fromId: "b", toId: "a", rel: "depends_on" },
      { id: "e3", fromId: "b", toId: "b", rel: "related_to" },
    ];
    expect(countIncidentEdges(edges, "a")).toBe(2);
    const out = removeEntityLocally(entities, edges, "a");
    expect(out.entities.map((entity) => entity.id)).toEqual(["b"]);
    expect(out.edges.map((edge) => edge.id)).toEqual(["e3"]);
    expect(out.removedEdges).toBe(2);
  });

  it("generates safe ids", () => {
    expect(newGraphEntityId(1000)).toMatch(/^entity_[a-z0-9]+_[a-z0-9]+$/);
    expect(newGraphEdgeId(1000)).toMatch(/^edge_[a-z0-9]+_[a-z0-9]+$/);
  });
});

describe("KnowledgeStore graph writes", () => {
  it("writes global and project graphs to separate files", async () => {
    const { root, cwd, store } = setup();
    const g = await store.upsertGraphEntity("global", { id: "g1", name: "Global", type: "concept" });
    const p = await store.upsertGraphEntity("project", { id: "p1", name: "Project", type: "module" });
    expect(g.ok).toBe(true);
    expect(p.ok).toBe(true);

    const globalFile = path.join(root, "kb", "graph.json");
    const projectFile = path.join(cwd, ".vca", "kb", "graph.json");
    expect(JSON.parse(fs.readFileSync(globalFile, "utf8"))).toMatchObject({
      version: 1,
      entities: [{ id: "g1", name: "Global", scope: "global" }],
    });
    expect(JSON.parse(fs.readFileSync(projectFile, "utf8"))).toMatchObject({
      version: 1,
      entities: [{ id: "p1", name: "Project", scope: "project" }],
    });

    expect((await store.listGraph("global")).entities.map((entity) => entity.id)).toEqual(["g1"]);
    expect((await store.listGraph("project")).entities.map((entity) => entity.id)).toEqual(["p1"]);
    expect((await store.listGraph("all")).entities.map((entity) => entity.id).sort()).toEqual([
      "g1",
      "p1",
    ]);
  });

  it("updates entities, keeps/removes summary via attrs", async () => {
    const { store } = setup();
    await store.upsertGraphEntity("global", {
      id: "e1",
      name: "First",
      type: "concept",
      summary: "hello",
    });
    let entity = (await store.listGraph("global")).entities[0]!;
    expect(entity.attrs?.summary).toBe("hello");

    await store.upsertGraphEntity("global", { id: "e1", name: "Second", type: "service" });
    entity = (await store.listGraph("global")).entities[0]!;
    expect(entity.name).toBe("Second");
    expect(entity.type).toBe("service");
    // 未提供 summary 字段 → 保留旧值（部分更新语义）
    expect(entity.attrs?.summary).toBe("hello");

    await store.upsertGraphEntity("global", { id: "e1", name: "Second", summary: "" });
    entity = (await store.listGraph("global")).entities[0]!;
    expect(entity.attrs?.summary).toBeUndefined();
  });

  it("adds edges only when both endpoints exist; deletes edge/entity", async () => {
    const { store } = setup();
    await store.upsertGraphEntity("global", { id: "a", name: "A", type: "concept" });
    await store.upsertGraphEntity("global", { id: "b", name: "B", type: "concept" });

    const missing = await store.upsertGraphEdge("global", {
      fromId: "a",
      toId: "ghost",
      rel: "related_to",
    });
    expect(missing).toEqual({ ok: false, error: "edge-endpoint-missing" });

    const added = await store.upsertGraphEdge("global", {
      id: "e1",
      fromId: "a",
      toId: "b",
      rel: "depends_on",
      weight: 1,
    });
    expect(added.ok).toBe(true);
    expect((await store.listGraph("global")).edges.map((edge) => edge.id)).toEqual(["e1"]);

    const missingDelete = await store.deleteGraphEdge("global", "nope");
    expect(missingDelete).toEqual({ ok: false, error: "edge-not-found" });
    expect(await store.deleteGraphEdge("global", "e1")).toEqual({ ok: true });
    expect((await store.listGraph("global")).edges).toEqual([]);

    await store.upsertGraphEdge("global", { id: "e2", fromId: "a", toId: "b", rel: "mentions" });
    const removed = await store.deleteGraphEntity("global", "a");
    expect(removed).toMatchObject({ ok: true, removedEdges: 1 });
    const snapshot = await store.listGraph("global");
    expect(snapshot.entities.map((entity) => entity.id)).toEqual(["b"]);
    expect(snapshot.edges).toEqual([]);
    expect(await store.deleteGraphEntity("global", "a")).toEqual({
      ok: false,
      error: "entity-not-found",
    });
  });

  it("rejects team/remote writes and project writes without a project root", async () => {
    const { root, cwd, store } = setup();
    const teamStore = new KnowledgeStore(knowledgeRoots(root, cwd, "acme"));
    const team = await teamStore.upsertGraphEntity("team" as never, { name: "X" });
    expect(team.ok).toBe(false);
    if (!team.ok) expect(team.error).toMatch(/只读或未接线/);

    const remote = await store.deleteGraphEntity("remote" as never, "x");
    expect(remote.ok).toBe(false);
    if (!remote.ok) expect(remote.error).toMatch(/只读或未接线/);

    const noProject = new KnowledgeStore({ globalRoot: path.join(root, "kb2") });
    const project = await noProject.upsertGraphEntity("project", { name: "X" });
    expect(project).toEqual({ ok: false, error: "无项目知识库路径" });
  });

  it("uses backend validation errors for bad input", async () => {
    const { store } = setup();
    expect(await store.upsertGraphEntity("global", { name: "" })).toEqual({
      ok: false,
      error: "entity-name-required",
    });
    expect(
      await store.upsertGraphEdge("global", { fromId: "a", toId: "b", rel: "bad rel" }),
    ).toEqual({ ok: false, error: "edge-rel-invalid" });
  });
});
