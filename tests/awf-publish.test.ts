import { describe, expect, it, vi } from "vitest";
import {
  hideCommunityShare,
  platformWorkflowName,
  publishWorkflowToCommunity,
  withdrawCommunityShare,
} from "../src/shared/awf-publish";

const YAML = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
  uid: d9d8566e-f269-4a0a-a85d-5f202340bf0b
spec:
  steps:
    - id: plan
      type: llm
      prompt: hi
`;

const YAML_NO_UID = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: hi
`;

describe("platformWorkflowName", () => {
  it("embeds uid short prefix after display name", () => {
    expect(platformWorkflowName("multi-llm-coder-opt", "d9d8566e-f269-4a0a-a85d-5f202340bf0b")).toBe(
      "multi-llm-coder-opt--d9d8566e",
    );
  });

  it("stays within 63 chars", () => {
    const long = "a".repeat(80);
    const n = platformWorkflowName(long, "d9d8566e-f269-4a0a-a85d-5f202340bf0b");
    expect(n.length).toBeLessThanOrEqual(63);
    expect(n.endsWith("--d9d8566e")).toBe(true);
  });
});

describe("publishWorkflowToCommunity", () => {
  it("rejects empty or non-DSL yaml", async () => {
    const req = vi.fn();
    expect((await publishWorkflowToCommunity(req, { name: "x", yamlText: "  " })).ok).toBe(false);
    expect((await publishWorkflowToCommunity(req, { name: "x", yamlText: "hello" })).ok).toBe(false);
    expect(req).not.toHaveBeenCalled();
  });

  it("creates with name--uid8 and keeps full uid in yaml", async () => {
    const req = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/workflows" && args.method === "POST") {
        const body = args.body as { name: string; yaml_text: string; title: string };
        expect(body.name).toBe("demo--d9d8566e");
        expect(body.title).toBe("Demo");
        expect(body.yaml_text).toContain("d9d8566e-f269-4a0a-a85d-5f202340bf0b");
        return { ok: true, json: { id: 42, name: body.name } };
      }
      if (args.path === "/api/workflows/42/publish") return { ok: true, json: { id: 42 } };
      if (args.path === "/api/community/shares") return { ok: true, json: { id: 7 } };
      return { ok: false, error: "unexpected" };
    });
    const r = await publishWorkflowToCommunity(req, { name: "demo", title: "Demo", yamlText: YAML });
    expect(r).toMatchObject({
      ok: true,
      workflowId: 42,
      shareId: 7,
      name: "demo--d9d8566e",
      uid: "d9d8566e-f269-4a0a-a85d-5f202340bf0b",
      uidAdded: false,
      provenanceAdded: false,
    });
    expect(req).toHaveBeenCalledTimes(3);
  });

  it("stamps publisher into yaml before upload", async () => {
    const req = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/workflows" && args.method === "POST") {
        const body = args.body as { yaml_text: string };
        expect(body.yaml_text).toContain("published_by");
        expect(body.yaml_text).toContain("alice@ex.com");
        return { ok: true, json: { id: 42 } };
      }
      if (args.path === "/api/workflows/42/publish") return { ok: true, json: { id: 42 } };
      if (args.path === "/api/community/shares") return { ok: true, json: { id: 7 } };
      return { ok: false, error: "unexpected" };
    });
    const r = await publishWorkflowToCommunity(req, {
      name: "demo",
      yamlText: YAML,
      publisher: { email: "alice@ex.com", displayName: "Alice" },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.provenanceAdded).toBe(true);
      expect(r.yamlText).toContain("alice@ex.com");
    }
  });

  it("adds uid when missing and returns yamlText for persist", async () => {
    const req = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/workflows" && args.method === "POST") {
        const body = args.body as { name: string; yaml_text: string };
        expect(body.yaml_text).toMatch(/uid:\s/);
        expect(body.name).toMatch(/^demo--[0-9a-fA-Z]{8}$/);
        return { ok: true, json: { id: 5 } };
      }
      if (String(args.path).endsWith("/publish")) return { ok: true };
      if (args.path === "/api/community/shares") return { ok: true, json: { id: 1 } };
      return { ok: false, error: "nope" };
    });
    const r = await publishWorkflowToCommunity(req, { name: "demo", yamlText: YAML_NO_UID });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.uidAdded).toBe(true);
      expect(r.yamlText).toContain(r.uid);
      expect(r.uid.length).toBeGreaterThanOrEqual(8);
    }
  });

  it("retries create on name clash then succeeds", async () => {
    let creates = 0;
    const req = vi.fn(async (args: { path: string; method?: string; body?: unknown }) => {
      if (args.path === "/api/workflows" && args.method === "POST") {
        creates += 1;
        if (creates === 1) return { ok: false, status: 400, error: "创建失败（名称重复？）" };
        return { ok: true, json: { id: 9 } };
      }
      if (String(args.path).endsWith("/publish")) return { ok: true };
      if (args.path === "/api/community/shares") return { ok: true, json: { id: 1 } };
      return { ok: false, error: "nope" };
    });
    const r = await publishWorkflowToCommunity(req, { name: "demo", yamlText: YAML });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.workflowId).toBe(9);
    expect(creates).toBe(2);
  });

  it("flags needsLogin on 401", async () => {
    const req = vi.fn(async () => ({ ok: false, status: 401, error: "无效令牌" }));
    const r = await publishWorkflowToCommunity(req, { name: "demo", yamlText: YAML });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.needsLogin).toBe(true);
  });

  it("still shares if publish freeze fails non-auth", async () => {
    const req = vi.fn(async (args: { path: string; method?: string }) => {
      if (args.path === "/api/workflows") return { ok: true, json: { id: 3 } };
      if (String(args.path).endsWith("/publish")) return { ok: false, status: 422, error: "委员会未通过" };
      if (args.path === "/api/community/shares") return { ok: true, json: { id: 11 } };
      return { ok: false };
    });
    const r = await publishWorkflowToCommunity(req, { name: "demo", yamlText: YAML });
    expect(r).toMatchObject({ ok: true, workflowId: 3, shareId: 11 });
  });
});

describe("hideCommunityShare / withdrawCommunityShare", () => {
  it("hides share via POST /hide", async () => {
    const req = vi.fn(async (args: { path: string; body?: unknown }) => {
      expect(args.path).toBe("/api/community/shares/7/hide");
      expect(args.body).toMatchObject({ hidden: true, hide_from_catalog: true });
      return { ok: true, json: { id: 7, hidden: true } };
    });
    const r = await hideCommunityShare(req, 7);
    expect(r).toEqual({ ok: true, shareId: 7, hidden: true });
  });

  it("withdraws share and flags forks untouched", async () => {
    const req = vi.fn(async () => ({ ok: true, json: { ok: true, forks_untouched: true } }));
    const r = await withdrawCommunityShare(req, 9);
    expect(r).toEqual({ ok: true, shareId: 9, forksUntouched: true });
  });

  it("marks expired withdraw", async () => {
    const req = vi.fn(async () => ({ ok: false, status: 403, error: "已超过撤回时限" }));
    const r = await withdrawCommunityShare(req, 9);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.expired).toBe(true);
  });
});
