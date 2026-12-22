import { describe, expect, it } from "vitest";
import {
  buildCapabilityToolCatalog,
  filterCapabilityTools,
  groupCapabilityTools,
  toDragPayload,
  type CapabilityToolCatalogInput,
} from "../src/shared/capability-tool-catalog";

const input: CapabilityToolCatalogInput = {
  now: "2026-11-02T00:00:00.000Z",
  domains: [
    { id: "general", title: "通用" },
    { id: "software-dev", title: "软件开发" },
  ],
  models: [
    {
      providerId: "p1",
      providerName: "Provider One",
      modelId: "coder",
      route: "p1/coder",
      providerEnabled: true,
      modelEnabled: true,
      hasKey: true,
      capabilities: ["coding", "software-dev.review"],
      cls: "realtime",
    },
    {
      providerId: "p1",
      providerName: "Provider One",
      modelId: "writer",
      route: "p1/writer",
      providerEnabled: true,
      modelEnabled: true,
      hasKey: false,
      capabilities: ["writing"],
    },
    {
      providerId: "p2",
      providerName: "Provider Two",
      modelId: "off",
      route: "p2/off",
      providerEnabled: true,
      modelEnabled: false,
      hasKey: true,
      capabilities: ["general"],
    },
  ],
  routeGroups: [
    { id: "fast", label: "Fast Pool", candidates: ["p1/coder"], enabled: true },
    { id: "empty", candidates: [], enabled: true },
  ],
  mcpServers: [
    { name: "vas-browser", enabled: true, type: "stdio", origin: "builtin" },
    { name: "postgres", enabled: false, type: "remote", origin: "user" },
  ],
  skills: [
    {
      id: "/home/tester/.agents/skills/review",
      name: "review",
      description: "Review diffs",
      root: "/home/tester/.agents/skills",
      source: "default",
      enabled: true,
    },
  ],
  tools: [
    {
      id: "tool://local/web.search",
      title: "web.search",
      category: "工具",
      uri: "tool://local/web.search",
      operations: [{ name: "search", risk: "read" }],
      tags: ["检索"],
      domainIds: ["general", "software-dev"],
    },
    {
      id: "tool://local/notify.im",
      title: "notify.im",
      category: "通知",
      uri: "tool://local/notify.im",
      availability: "needs-config",
      reason: "not-configured",
    },
  ],
  resources: [
    {
      uri: "mcp://peer-a/postgres",
      kind: "mcp",
      distance: "remote",
      authority: "peer-a",
      path: "postgres",
      title: "peer-a postgres",
      operations: [{ name: "query", risk: "read" }],
    },
  ],
};

describe("capability tool catalog", () => {
  it("merges entries, keeps first on duplicate ids, and sorts by category", () => {
    const snap = buildCapabilityToolCatalog(input);
    expect(snap.generatedAt).toBe("2026-11-02T00:00:00.000Z");
    expect(snap.entries.find((e) => e.id === "p1/coder")?.kind).toBe("model");
    expect(snap.entries.filter((e) => e.id === "mcp://local/postgres")).toHaveLength(1);
    // 分类顺序：模型 → 连接器 → 技能 → 工具 → 通知
    const categories = groupCapabilityTools(snap.entries).map((g) => g.category);
    expect(categories).toEqual(["模型", "连接器", "技能", "工具", "通知"]);
  });

  it("marks model availability from provider/model/key", () => {
    const snap = buildCapabilityToolCatalog(input);
    const byId = new Map(snap.entries.map((e) => [e.id, e]));
    expect(byId.get("p1/coder")?.availability).toBe("ready");
    expect(byId.get("p1/writer")?.availability).toBe("needs-config");
    expect(byId.get("p1/writer")?.reason).toBe("missing-key");
    expect(byId.get("p2/off")?.availability).toBe("disabled");
    expect(byId.get("p2/off")?.reason).toBe("model-disabled");
  });

  it("derives model domains from capability tags", () => {
    const snap = buildCapabilityToolCatalog(input);
    const coder = snap.entries.find((e) => e.id === "p1/coder");
    expect(coder?.domainIds).toContain("software-dev");
    expect(coder?.domainIds).toContain("general");
    expect(snap.domains.find((d) => d.id === "software-dev")?.count).toBeGreaterThan(0);
  });

  it("route groups become model entries with group:<id> route", () => {
    const snap = buildCapabilityToolCatalog(input);
    const fast = snap.entries.find((e) => e.id === "group:fast");
    expect(fast?.modelRoute).toBe("group:fast");
    expect(fast?.availability).toBe("ready");
    const empty = snap.entries.find((e) => e.id === "group:empty");
    expect(empty?.availability).toBe("needs-config");
    expect(empty?.reason).toBe("empty-group");
  });

  it("maps MCP / skill / remote resources into categories and origins", () => {
    const snap = buildCapabilityToolCatalog(input);
    const byId = new Map(snap.entries.map((e) => [e.id, e]));
    expect(byId.get("mcp://local/vas-browser")?.category).toBe("连接器");
    expect(byId.get("mcp://local/vas-browser")?.origin).toBe("builtin");
    expect(byId.get("mcp://local/postgres")?.availability).toBe("disabled");
    expect(byId.get("/home/tester/.agents/skills/review")?.category).toBe("技能");
    expect(byId.get("mcp://peer-a/postgres")?.origin).toBe("remote");
    expect(byId.get("mcp://peer-a/postgres")?.operations?.[0]?.name).toBe("query");
  });

  it("filters by text, domain, kind and availability", () => {
    const snap = buildCapabilityToolCatalog(input);
    expect(filterCapabilityTools(snap.entries, { text: "writer" })).toHaveLength(1);
    expect(filterCapabilityTools(snap.entries, { domainId: "software-dev" }).length).toBeGreaterThan(0);
    expect(filterCapabilityTools(snap.entries, { kinds: ["skill"] })).toHaveLength(1);
    expect(
      filterCapabilityTools(snap.entries, { availability: "ready" }).every(
        (e) => e.availability === "ready",
      ),
    ).toBe(true);
    // 需配置但可修的工具在 usable 下保留
    expect(
      filterCapabilityTools(snap.entries, { availability: "usable", text: "notify" }),
    ).toHaveLength(1);
  });

  it("toDragPayload carries uri / modelRoute for the drop handler", () => {
    const snap = buildCapabilityToolCatalog(input);
    const model = snap.entries.find((e) => e.id === "p1/coder")!;
    expect(toDragPayload(model)).toMatchObject({
      kind: "model",
      modelRoute: "p1/coder",
      availability: "ready",
    });
    // 落点判定需要的字段必须随载荷一起走（否则会被误判为可放）
    expect(toDragPayload(model).tags).toContain("coding");
    const mcp = snap.entries.find((e) => e.id === "mcp://local/vas-browser")!;
    expect(toDragPayload(mcp).uri).toBe("mcp://local/vas-browser");
  });
});
