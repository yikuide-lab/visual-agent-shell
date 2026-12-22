import { describe, expect, it } from "vitest";
import {
  evaluateResourceGrant,
  isResourceGrantAuthorized,
  resolveEffectiveGrants,
  type ManagedGrantPolicy,
  type ResourceGrantLayer,
} from "../src/shared/resource-grants";
import { RESOURCE_KINDS } from "../src/shared/resource-registry";

const POSTGRES = "mcp://peer-a/postgres";
const PEER_ALL = "mcp://peer-a/*";
const LOCAL_FS = "mcp://local/fs";

/** 层序由低到高；`order` 记下层名，方便断言归因到哪一层。 */
function layer(tier: ResourceGrantLayer["tier"], rules: ResourceGrantLayer["rules"]): ResourceGrantLayer {
  return { tier, rules };
}

describe("evaluateResourceGrant — allow 并集", () => {
  it("多层 allow 取并集：项目/会话显式加的不因全局没列而消失", () => {
    const layers = [
      layer("global", { mcp: { allow: [LOCAL_FS] } }),
      layer("project", { mcp: { allow: [POSTGRES] } }),
      layer("session", { tool: { allow: ["tool://local/kb.search"] } }),
    ];
    expect(evaluateResourceGrant(LOCAL_FS, layers).grantedBy).toBe("global");
    expect(evaluateResourceGrant(POSTGRES, layers).grantedBy).toBe("project");
    expect(evaluateResourceGrant("tool://local/kb.search", layers).grantedBy).toBe("session");
  });

  it("归因取层序最靠后（最具体）的那一层", () => {
    const layers = [layer("global", { mcp: { allow: [POSTGRES] } }), layer("project", { mcp: { allow: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).grantedBy).toBe("project");
  });

  it("无人授予则否，理由 not-granted", () => {
    const layers = [layer("global", { mcp: { allow: [LOCAL_FS] } })];
    const d = evaluateResourceGrant(POSTGRES, layers);
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("not-granted");
  });

  it("无任何层 = 全部拒绝", () => {
    expect(evaluateResourceGrant(POSTGRES, []).allowed).toBe(false);
  });

  it("前缀通配在授权侧同样受段边界约束", () => {
    const layers = [layer("global", { mcp: { allow: [PEER_ALL] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).allowed).toBe(true);
    expect(evaluateResourceGrant("mcp://peer-a-evil/x", layers).allowed).toBe(false);
  });
});

describe("evaluateResourceGrant — deny 不可上抬", () => {
  it("低层 deny 命中，上层显式 allow 也无效", () => {
    const layers = [
      layer("global", { mcp: { deny: [POSTGRES] } }),
      layer("project", { mcp: { allow: [POSTGRES] } }),
      layer("session", { mcp: { allow: [POSTGRES] } }),
    ];
    const d = evaluateResourceGrant(POSTGRES, layers);
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("denied:global");
  });

  it("run 层 deny 同样生效并优先于其自身 allow", () => {
    const layers = [layer("run", { mcp: { allow: [POSTGRES], deny: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).reason).toBe("denied:run");
  });

  it("denyAll 跨层不可上抬", () => {
    const layers = [
      layer("global", { mcp: { denyAll: true } }),
      layer("session", { mcp: { allow: [POSTGRES, LOCAL_FS] } }),
    ];
    const d = evaluateResourceGrant(POSTGRES, layers);
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("deny-all:global");
  });

  it("denyAll 只封该 kind，不波及其它 kind", () => {
    const layers = [layer("session", { mcp: { denyAll: true } })];
    expect(evaluateResourceGrant(POSTGRES, layers).allowed).toBe(false);
    expect(evaluateResourceGrant("tool://local/kb.search", layers).allowed).toBe(false);
    expect(isResourceGrantAuthorized("workflow://local/other", layers)).toBe(false);

    const withTool = [layer("session", { mcp: { denyAll: true }, tool: { allow: ["tool://local/kb.search"] } })];
    expect(evaluateResourceGrant(POSTGRES, withTool).allowed).toBe(false);
    expect(evaluateResourceGrant("tool://local/kb.search", withTool).allowed).toBe(true);
  });

  it("denyAllFrom 归因到层序最靠前的那一层", () => {
    const layers = [layer("global", { mcp: { denyAll: true } }), layer("session", { mcp: { denyAll: true } })];
    expect(resolveEffectiveGrants(layers).byKind.mcp.denyAllFrom).toBe("global");
  });

  it("通配 deny 生效", () => {
    const layers = [layer("global", { mcp: { deny: [PEER_ALL] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).allowed).toBe(false);
  });
});

describe("evaluateResourceGrant — managed 硬天花板", () => {
  it("managed 允许列表之外一律否", () => {
    const layers = [layer("session", { mcp: { allow: [POSTGRES, LOCAL_FS] } })];
    const managed: ManagedGrantPolicy = { rules: { mcp: { allow: [LOCAL_FS] } } };
    expect(evaluateResourceGrant(POSTGRES, layers, managed).allowed).toBe(false);
    expect(evaluateResourceGrant(POSTGRES, layers, managed).reason).toBe("not-in-managed-ceiling");
    expect(evaluateResourceGrant(LOCAL_FS, layers, managed).allowed).toBe(true);
  });

  it("managed 可用通配收窄", () => {
    const layers = [layer("session", { mcp: { allow: [POSTGRES, LOCAL_FS] } })];
    const managed: ManagedGrantPolicy = { rules: { mcp: { allow: [PEER_ALL] } } };
    expect(evaluateResourceGrant(POSTGRES, layers, managed).allowed).toBe(true);
    expect(evaluateResourceGrant(LOCAL_FS, layers, managed).allowed).toBe(false);
  });

  it("managed 某 kind 无规则 = 不额外限制（天花板只降不升）", () => {
    const layers = [layer("session", { mcp: { allow: [POSTGRES] } })];
    const managed: ManagedGrantPolicy = { rules: { tool: { allow: ["tool://local/kb.search"] } } };
    expect(evaluateResourceGrant(POSTGRES, layers, managed).allowed).toBe(true);
  });

  it("managed denyAll / deny 生效", () => {
    const layers = [layer("session", { mcp: { allow: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers, { rules: { mcp: { denyAll: true } } }).reason).toBe(
      "managed-denied",
    );
    expect(evaluateResourceGrant(POSTGRES, layers, { rules: { mcp: { deny: [POSTGRES] } } }).reason).toBe(
      "managed-denied",
    );
  });

  it("managed 读失败 = 整体 deny，且优先于一切层", () => {
    const layers = [layer("builtin", { mcp: { allow: [LOCAL_FS] } }), layer("session", { mcp: { allow: [POSTGRES] } })];
    const d = evaluateResourceGrant(LOCAL_FS, layers, { readFailed: true });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("managed-policy-unreadable");
  });

  it("managed = null 表示无策略，不限制", () => {
    const layers = [layer("session", { mcp: { allow: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers, null).allowed).toBe(true);
  });

  it("managed 该 kind 有规则但 allow 缺省 = 全部否决", () => {
    const layers = [layer("session", { mcp: { allow: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers, { rules: { mcp: {} } }).allowed).toBe(false);
  });
});

describe("evaluateResourceGrant — fail-closed 兜底", () => {
  it("URI 非法一律否", () => {
    const layers = [layer("global", { mcp: { allow: ["*"] } })];
    for (const bad of ["", "shell://local/rm", "garbage", "mcp://local/../x", "mcp://local"]) {
      const d = evaluateResourceGrant(bad, layers);
      expect(d.allowed).toBe(false);
      expect(d.reason).toBe("malformed-uri");
    }
  });

  it("层数据里的脏模式不炸判定，只是不命中", () => {
    const layers = [layer("global", { mcp: { allow: ["", "   ", 123 as unknown as string, POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).allowed).toBe(true);
    expect(evaluateResourceGrant(LOCAL_FS, layers).allowed).toBe(false);
  });

  it("裸 * 授权不生效（防一键放开全部远端）", () => {
    const layers = [layer("global", { mcp: { allow: ["*"] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).allowed).toBe(false);
  });
});

describe("run 层只能收窄，不能自我授权", () => {
  it("run 的 allow 单独授予不了任何东西", () => {
    const layers = [layer("run", { mcp: { allow: [POSTGRES] } })];
    const d = evaluateResourceGrant(POSTGRES, layers);
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("not-granted");
  });

  it("run 不能把下层没收过的 URI 变可用", () => {
    const layers = [layer("global", { mcp: { allow: [LOCAL_FS] } }), layer("run", { mcp: { allow: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).allowed).toBe(false);
    expect(evaluateResourceGrant(LOCAL_FS, layers).grantedBy).toBe("global");
  });

  it("run 的 deny / denyAll 生效（允许工作流自我收窄）", () => {
    expect(
      evaluateResourceGrant(LOCAL_FS, [layer("global", { mcp: { allow: [LOCAL_FS] } }), layer("run", { mcp: { deny: [LOCAL_FS] } })])
        .reason,
    ).toBe("denied:run");
    expect(
      evaluateResourceGrant(LOCAL_FS, [layer("global", { mcp: { allow: [LOCAL_FS] } }), layer("run", { mcp: { denyAll: true } })])
        .reason,
    ).toBe("deny-all:run");
  });

  it("run 的 allow 不影响归因：已授权的仍归到真正的授予层", () => {
    const layers = [layer("project", { mcp: { allow: [POSTGRES] } }), layer("run", { mcp: { allow: [POSTGRES] } })];
    expect(evaluateResourceGrant(POSTGRES, layers).grantedBy).toBe("project");
  });
});

describe("resolveEffectiveGrants", () => {
  const layers: ResourceGrantLayer[] = [
    layer("builtin", { tool: { allow: ["tool://local/kb.search"] } }),
    layer("global", { mcp: { allow: [LOCAL_FS] } }),
    layer("project", { mcp: { allow: [POSTGRES] } }),
    layer("session", { agent: { allow: ["agent://local/reviewer"] } }),
  ];

  it("筛出 allowed 并逐条给出 reasons", () => {
    const eff = resolveEffectiveGrants(layers, null, [
      "tool://local/kb.search",
      LOCAL_FS,
      POSTGRES,
      "agent://local/reviewer",
      "mcp://local/never-granted",
    ]);
    expect(eff.allowed).toEqual([
      "tool://local/kb.search",
      LOCAL_FS,
      POSTGRES,
      "agent://local/reviewer",
    ]);
    expect(eff.reasons.get("mcp://local/never-granted")).toBe("not-granted");
    expect(eff.reasons.get("tool://local/kb.search")).toBe("granted:builtin");
  });

  it("候选去重保序", () => {
    const eff = resolveEffectiveGrants(layers, null, [LOCAL_FS, LOCAL_FS, POSTGRES, LOCAL_FS]);
    expect(eff.allowed).toEqual([LOCAL_FS, POSTGRES]);
  });

  it("四类 kind 的状态快照齐全，缺省为未授权", () => {
    const eff = resolveEffectiveGrants(layers);
    for (const kind of RESOURCE_KINDS) {
      expect(eff.byKind[kind].kind).toBe(kind);
      expect(eff.byKind[kind].denyAllFrom).toBeUndefined();
      expect(eff.byKind[kind].managedCapped).toBe(false);
    }
    expect(eff.byKind.tool.allow).toEqual(["tool://local/kb.search"]);
    expect(eff.byKind.workflow.allow).toEqual([]);
    expect(eff.allowed).toEqual([]);
    expect(eff.reasons.size).toBe(0);
  });

  it("managedCapped 标记置位", () => {
    const eff = resolveEffectiveGrants(layers, { rules: { mcp: { allow: [LOCAL_FS] } } });
    expect(eff.byKind.mcp.managedCapped).toBe(true);
    expect(eff.byKind.tool.managedCapped).toBe(false);
  });

  it("managed 规则并入 byKind 快照便于 UI 展示", () => {
    const eff = resolveEffectiveGrants(layers, { rules: { mcp: { allow: [PEER_ALL], deny: ["mcp://peer-a/tmp"] } } });
    expect(eff.byKind.mcp.allow).toEqual([LOCAL_FS, POSTGRES, PEER_ALL]);
    expect(eff.byKind.mcp.deny).toEqual(["mcp://peer-a/tmp"]);
  });
});

describe("SessionCaps 三态映射", () => {
  it("字段缺省 = 无意见，[] = 全禁，非空 = 授予", () => {
    // 缺省：session 层对该 kind 根本不出声，于是沿用 global 的判定
    expect(evaluateResourceGrant(LOCAL_FS, [layer("global", { mcp: { allow: [LOCAL_FS] } }), layer("session", {})]).allowed).toBe(true);
    // []：该 kind 全禁
    expect(evaluateResourceGrant(LOCAL_FS, [layer("global", { mcp: { allow: [LOCAL_FS] } }), layer("session", { mcp: { denyAll: true } })]).allowed).toBe(false);
    // 非空：授予这些（且不隐式否决其它层的授予 —— 这是与 SessionCaps 的唯一语义差异）
    const eff = resolveEffectiveGrants(
      [layer("global", { mcp: { allow: [LOCAL_FS] } }), layer("session", { mcp: { allow: [POSTGRES] } })],
      null,
      [LOCAL_FS, POSTGRES],
    );
    expect(eff.allowed).toEqual([LOCAL_FS, POSTGRES]);
  });
});