// @vitest-environment jsdom
/**
 * 资源授权编辑器测试。
 *
 * 组件的价值不在「渲染出复选框」，而在**它展示的判定与真实判定一致** ——
 * 所以这里直接把 `resolveEffectiveGrants` 的输出喂进组件，断言 UI 展示的
 * 「为什么不给」与判定层说的**逐字相同**。展示与判定漂移是最难发现的缺陷。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ResourceGrantEditor,
  routeGrantSave,
  type ResourceGrantScope,
} from "../src/renderer/components/ResourceGrantEditor";
import { resolveEffectiveGrants, type ResourceGrantLayer } from "../src/shared/resource-grants";
import { buildSessionCapsPatch } from "../src/renderer/resource-grant-caps";
import { RESOURCE_KINDS } from "../src/shared/resource-registry";

afterEach(cleanup);

const layer = (tier: ResourceGrantLayer["tier"], rules: ResourceGrantLayer["rules"]): ResourceGrantLayer => ({ tier, rules });

const ALLOW_ALL = [
  layer("global", {
    tool: { allow: ["tool://local/*"] },
    mcp: { allow: ["mcp://local/*", "mcp://peer-a/*"] },
  }),
];

describe("展示：四类 kind 一视同仁", () => {
  it("渲染四种 kind 的区块", () => {
    render(<ResourceGrantEditor scope="global" rules={{}} />);
    for (const k of RESOURCE_KINDS) {
      expect(screen.getByTestId(`resource-grant-kind-${k}`)).toBeTruthy();
    }
  });

  it("scope 进 data-testid 与标题（三处复用同一组件，只靠 scope 区分）", () => {
    for (const scope of ["global", "project", "session"] as ResourceGrantScope[]) {
      cleanup();
      render(<ResourceGrantEditor scope={scope} rules={{}} />);
      expect(screen.getByTestId(`resource-grant-editor-${scope}`)).toBeTruthy();
    }
  });
});

describe("展示：本层规则的回显", () => {
  it("已勾选的模式为 checked", () => {
    render(<ResourceGrantEditor scope="global" rules={{ mcp: { allow: ["mcp://local/*"] } }} />);
    expect((screen.getByTestId("resource-grant-allow-global-mcp-mcp://local/*") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("resource-grant-allow-global-mcp-mcp://peer-a/*") as HTMLInputElement).checked).toBe(false);
  });

  it("自定义模式（不在建议列表里）也回显", () => {
    render(<ResourceGrantEditor scope="project" rules={{ mcp: { allow: ["mcp://peer-a/db"] } }} />);
    expect((screen.getByTestId("resource-grant-allow-project-mcp-mcp://peer-a/db") as HTMLInputElement).checked).toBe(true);
  });

  it("无 allow 时显示空态", () => {
    render(<ResourceGrantEditor scope="session" rules={{}} />);
    expect(screen.getAllByText("未授予任何资源").length).toBeGreaterThan(0);
  });

  it("denyAll 时隐藏模式列表、显示锁定提示", () => {
    render(<ResourceGrantEditor scope="session" rules={{ mcp: { denyAll: true } }} />);
    expect(screen.getAllByText("该类资源已全禁，上层无法解除").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("resource-grant-allow-session-mcp-mcp://local/*")).toBeNull();
  });

  it("deny 列表回显", () => {
    render(<ResourceGrantEditor scope="global" rules={{ mcp: { deny: ["mcp://peer-a/*"] } }} />);
    expect(screen.getByTestId("resource-grant-deny-global-mcp")).toBeTruthy();
  });
});

describe("编辑：产出正确的规则", () => {
  it("勾选 → 产出 allow", () => {
    const onChange = vi.fn();
    render(<ResourceGrantEditor scope="global" rules={{}} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("resource-grant-allow-global-mcp-mcp://local/*"));
    expect(onChange).toHaveBeenCalledWith({ mcp: { allow: ["mcp://local/*"] } });
  });

  it("取消勾选 → 从 allow 移除；清空后整层变 undefined", () => {
    const onChange = vi.fn();
    render(<ResourceGrantEditor scope="global" rules={{ mcp: { allow: ["mcp://local/*"] } }} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("resource-grant-allow-global-mcp-mcp://local/*"));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("切 denyAll：开 → {denyAll:true}；关 → 该 kind 无规则（整层 undefined）", () => {
    const onChange = vi.fn();
    const { unmount } = render(<ResourceGrantEditor scope="session" rules={{ mcp: { allow: ["mcp://local/*"] } }} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("resource-grant-denyall-session-mcp"));
    expect(onChange).toHaveBeenCalledWith({ mcp: { allow: ["mcp://local/*"], denyAll: true } });
    unmount();

    const onChange2 = vi.fn();
    render(<ResourceGrantEditor scope="session" rules={{ mcp: { denyAll: true } }} onChange={onChange2} />);
    fireEvent.click(screen.getByTestId("resource-grant-denyall-session-mcp"));
    // 关掉后该 kind 回到「无规则」；若整层只有这一个 kind，则整层为 undefined
    expect(onChange2).toHaveBeenCalledWith(undefined);
  });

  it("改一个 kind 不影响其它 kind", () => {
    const onChange = vi.fn();
    render(<ResourceGrantEditor scope="global" rules={{ tool: { allow: ["tool://local/*"] } }} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("resource-grant-allow-global-mcp-mcp://local/*"));
    expect(onChange).toHaveBeenCalledWith({ tool: { allow: ["tool://local/*"] }, mcp: { allow: ["mcp://local/*"] } });
  });

  it("无 onChange / disabled 时不可交互（只读模式）", () => {
    const { unmount } = render(<ResourceGrantEditor scope="global" rules={{}} />);
    expect((screen.getByTestId("resource-grant-allow-global-mcp-mcp://local/*") as HTMLInputElement).disabled).toBe(true);
    unmount();
    render(<ResourceGrantEditor scope="global" rules={{}} onChange={vi.fn()} disabled />);
    expect((screen.getByTestId("resource-grant-allow-global-mcp-mcp://local/*") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("判定理由与判定层逐字一致（防展示漂移）", () => {
  it("denied:<tier> / not-in-managed-ceiling / not-granted 都被翻译且不泄露原始码", () => {
    const layers = [
      ...ALLOW_ALL,
      layer("project", { mcp: { deny: ["mcp://peer-a/postgres"] } }),
    ];
    const uris = ["mcp://peer-a/postgres", "mcp://peer-a/mysql", "tool://local/kb.search"];
    const eff = resolveEffectiveGrants(layers, { rules: { tool: { allow: ["tool://local/other"] } } }, uris);

    render(<ResourceGrantEditor scope="global" rules={{}} effective={eff} />);

    // 逐字核对：UI 文本必须来自 eff.reasons 同一个码
    expect(screen.getByTestId("resource-grant-reason-mcp://peer-a/postgres").textContent).toContain("项目层否决");
    expect(screen.getByTestId("resource-grant-reason-mcp://peer-a/mysql").textContent).toContain("已授权");
    expect(screen.getByTestId("resource-grant-reason-tool://local/kb.search").textContent).toContain("组织策略上限之外");

    // 原始 reason 码不应出现在界面上（那是内部实现细节）
    for (const raw of ["denied:project", "granted:global", "not-in-managed-ceiling", "not-granted"]) {
      expect(document.body.textContent).not.toContain(raw);
    }
  });

  it("未知 reason 码不崩，且 tier 前缀会被拆开显示", () => {
    const eff = { allowed: [], byKind: {} as never, reasons: new Map([["mcp://peer-a/x", "denied:someNewTier"]]) };
    render(<ResourceGrantEditor scope="global" rules={{}} effective={eff} />);
    expect(screen.getByTestId("resource-grant-reason-mcp://peer-a/x").textContent).toContain("被否决");
  });

  it("完全没有对应 reason 的 kind 不显示判定区", () => {
    const eff = resolveEffectiveGrants(ALLOW_ALL, null, ["mcp://local/fs"]);
    render(<ResourceGrantEditor scope="global" rules={{}} effective={eff} />);
    expect(screen.queryByTestId("resource-grant-reasons-global-agent")).toBeNull();
  });

  it("managedCapped 提示可见", () => {
    render(<ResourceGrantEditor scope="global" rules={{}} managedCapped />);
    expect(document.body.textContent).toContain("组织策略已对该类资源设上限");
  });
});

describe("routeGrantSave", () => {
  it("global → saveGlobal", () => {
    const g = vi.fn();
    const p = vi.fn();
    const s = vi.fn();
    const next = { mcp: { allow: ["mcp://local/*"] } };
    expect(routeGrantSave("global", next, { saveGlobal: g, saveProject: p, saveSession: s })).toBe(true);
    expect(g).toHaveBeenCalledWith(next);
    expect(p).not.toHaveBeenCalled();
  });

  it("project → saveProject", () => {
    const g = vi.fn();
    const p = vi.fn();
    expect(routeGrantSave("project", undefined, { saveGlobal: g, saveProject: p })).toBe(true);
    expect(p).toHaveBeenCalledWith(undefined);
  });

  it("session → saveSession 且需 sessionId", () => {
    const s = vi.fn();
    const next = { tool: { allow: ["tool://local/*"] } };
    expect(routeGrantSave("session", next, { saveSession: s, sessionId: "s1" })).toBe(true);
    expect(s).toHaveBeenCalledWith("s1", next);
    // 缺 sessionId → 不静默丢弃，返回 false 让调用方自己兜底
    expect(routeGrantSave("session", next, { saveSession: s })).toBe(false);
  });

  it("缺对应实现 → false（不静默丢弃）", () => {
    expect(routeGrantSave("global", undefined, {})).toBe(false);
  });
});
describe("buildSessionCapsPatch（防静默抹掉别人配置）", () => {
  it("只改 resources，保留同会话的 mcp/skills", () => {
    const patch = buildSessionCapsPatch({ s1: { mcp: ["a"], skills: ["/x"] } }, "s1", { tool: { allow: ["tool://local/*"] } });
    expect(patch.s1).toEqual({ mcp: ["a"], skills: ["/x"], resources: { tool: { allow: ["tool://local/*"] } } });
  });

  it("保留其它会话的完整条目", () => {
    const patch = buildSessionCapsPatch({ s1: { mcp: ["a"] }, s2: { skills: ["/y"] } }, "s1", undefined);
    expect(patch.s2).toEqual({ skills: ["/y"] });
    expect(patch.s1).toEqual({ mcp: ["a"] });
  });

  it("resources 清空 → 字段移除；caps 空 → 会话条目移除", () => {
    expect(buildSessionCapsPatch({ s1: { resources: { tool: { allow: ["tool://local/*"] } } } }, "s1", undefined)).toEqual({});
    expect(buildSessionCapsPatch({ s1: { mcp: ["a"], resources: { tool: { allow: ["tool://local/*"] } } } }, "s1", undefined)).toEqual({ s1: { mcp: ["a"] } });
  });

  it("新会话 / 缺 sessionId / 空快照", () => {
    expect(buildSessionCapsPatch({}, "s1", { tool: { allow: ["tool://local/*"] } })).toEqual({ s1: { resources: { tool: { allow: ["tool://local/*"] } } } });
    expect(buildSessionCapsPatch({}, "", { tool: { allow: ["tool://local/*"] } })).toEqual({});
    expect(buildSessionCapsPatch(undefined, "s1", undefined)).toEqual({});
  });

  it("不修改入参（不改原对象）", () => {
    const cur = { s1: { mcp: ["a"] } };
    const snapshot = JSON.stringify(cur);
    buildSessionCapsPatch(cur, "s1", { tool: { allow: ["tool://local/*"] } });
    expect(JSON.stringify(cur)).toBe(snapshot);
  });
});
