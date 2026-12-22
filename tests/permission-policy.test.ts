import { describe, expect, it } from "vitest";
import { permissionRisk, resolvePermission } from "../src/shared/permission-policy";
import type { LatencyClass } from "../src/shared/providers";
import type { PermissionRequest } from "../src/shared/protocol";

/** 实时档 vs 深度档的权限策略必须分叉，且用户显式设定永远胜出。 */

function req(over: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: "p1",
    sessionId: "s1",
    title: "Read file.ts",
    options: [
      { optionId: "allow", name: "允许", kind: "allow_once" },
      { optionId: "reject", name: "拒绝", kind: "reject_once" },
    ],
    ...over,
  };
}

const readReq = req({ raw: { toolCall: { kind: "read" } } });
const writeReq = req({ raw: { toolCall: { kind: "edit" } } });

describe("permissionRisk：只读判定必须保守", () => {
  it("内核给的 kind 可判定", () => {
    for (const k of ["read", "search", "fetch", "think"]) {
      expect(permissionRisk(req({ raw: { toolCall: { kind: k } } })), k).toBe("read");
    }
    for (const k of ["edit", "delete", "execute", "other", "完全没见过的"]) {
      expect(permissionRisk(req({ raw: { toolCall: { kind: k } } })), k).toBe("write");
    }
  });

  it("拿不到 kind 时按标题启发式，识别不出按 write（宁可多问一次）", () => {
    expect(permissionRisk(req({ title: "Read src/a.ts" }))).toBe("read");
    expect(permissionRisk(req({ title: "grep TODO" }))).toBe("read");
    expect(permissionRisk(req({ title: "Write src/a.ts" }))).toBe("write");
    expect(permissionRisk(req({ title: "run npm test" }))).toBe("write");
    expect(permissionRisk(req({ title: "某个看不懂的操作" }))).toBe("write");
    expect(permissionRisk(req({ title: "" }))).toBe("write");
  });
});

describe("resolvePermission：用户显式三档最高优先，不因模型类别夺权", () => {
  const classes: Array<LatencyClass | undefined> = ["realtime", "balanced", "deliberative", undefined];
  it("auto-accept 全档放行（含写）", () => {
    for (const c of classes) {
      const d = resolvePermission("auto-accept", c, writeReq);
      expect(d.policy, String(c)).toBe("auto-accept");
      expect(d.autoDecide).toBe("allow");
    }
  });
  it("readonly 全档拒绝", () => {
    for (const c of classes) {
      expect(resolvePermission("readonly", c, readReq).autoDecide, String(c)).toBe("reject");
    }
  });
});

describe("resolvePermission：default 档按模型类别分叉", () => {
  it("实时响应档：只读自动放行，写/执行仍逐条确认", () => {
    const r = resolvePermission("default", "realtime", readReq);
    expect(r.policy).toBe("auto-read");
    expect(r.autoDecide).toBe("allow");
    const w = resolvePermission("default", "realtime", writeReq);
    expect(w.policy).toBe("prompt");
    expect(w.autoDecide).toBeUndefined();
  });

  it("深度思考档：全部交给人（无人值守窗口过长，自动放行太危险）", () => {
    for (const r of [readReq, writeReq]) {
      const d = resolvePermission("default", "deliberative", r);
      expect(d.policy).toBe("prompt");
      expect(d.autoDecide).toBeUndefined();
    }
  });

  it("均衡档与类别未知：保持现状逐条确认", () => {
    for (const c of ["balanced", undefined] as const) {
      expect(resolvePermission("default", c, readReq).policy, String(c)).toBe("prompt");
    }
  });

  it("每条决策都带可展示的理由（UI 要能解释为什么没弹窗）", () => {
    for (const c of ["realtime", "balanced", "deliberative"] as const) {
      expect(resolvePermission("default", c, readReq).reason.length, String(c)).toBeGreaterThan(0);
    }
  });
});