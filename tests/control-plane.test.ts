import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ControlPlane } from "../src/main/control-plane";
import { createDefaultMorph } from "../src/shared/shell-morph";

describe("ControlPlane", () => {
  it("持久化 morph 镜像与表面配置", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-"));
    const a = new ControlPlane(dir);
    const morph = createDefaultMorph("sess-1", "demo.yaml");
    a.upsertMorph(morph);
    a.applyConfig({ api: { enabled: true, port: 3921, token: "tok" }, mcp: { enabled: true }, agent: { enabled: true } });

    const b = new ControlPlane(dir);
    expect(b.getMorph("sess-1")?.templateId).toBe("demo.yaml");
    expect(b.snapshot().config.api.enabled).toBe(true);
    expect(b.snapshot().config.mcp.enabled).toBe(true);
    expect(b.surfaceStatuses().some((s) => s.kind === "api" && s.enabled)).toBe(true);
  });

  it("arm 入队命令", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-"));
    const plane = new ControlPlane(dir);
    const cmd = plane.arm("s1", "designer");
    expect(cmd.op).toBe("arm");
    expect(cmd.module).toBe("designer");
    expect(plane.snapshot().pendingCommands).toHaveLength(1);
    plane.ackCommand(cmd.id);
    expect(plane.snapshot().pendingCommands).toHaveLength(0);
  });

  it("MCP/Agent running 依赖 API runtime，detail 标明 adapter ready / waiting API", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-"));
    const plane = new ControlPlane(dir);
    plane.applyConfig({
      api: { enabled: true, port: 3922, token: "t" },
      mcp: { enabled: true },
      agent: { enabled: true },
    });
    const mcpOff = plane.surfaceStatuses().find((s) => s.kind === "mcp");
    const agentOff = plane.surfaceStatuses().find((s) => s.kind === "agent");
    expect(mcpOff?.running).toBe(false);
    expect(agentOff?.running).toBe(false);
    expect(mcpOff?.detail).toContain("waiting API");
    expect(agentOff?.detail).toContain("waiting API");
    plane.setApiRuntime(true, "http://127.0.0.1:3922");
    const mcpOn = plane.surfaceStatuses().find((s) => s.kind === "mcp");
    const agentOn = plane.surfaceStatuses().find((s) => s.kind === "agent");
    expect(mcpOn?.running).toBe(true);
    expect(agentOn?.running).toBe(true);
    expect(mcpOn?.detail).toContain("adapter ready");
    expect(agentOn?.detail).toContain("adapter ready");
  });

  it("setFocus / applyPatch / applyTemplate / setPolicy 入队", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-"));
    const plane = new ControlPlane(dir);
    expect(plane.setFocus("s1", "library").op).toBe("setFocus");
    expect(plane.applyTemplate("s1", "demo.yaml").op).toBe("applyTemplate");
    const patch = plane.applyPatch("s1", { modules: ["chat", "library"], focus: "library" });
    expect(patch.op).toBe("applyPatch");
    const policy = plane.setPolicy("s1", { permissionMode: "readonly" }, "test");
    expect(policy.op).toBe("setPolicy");
    expect(policy.policy?.permissionMode).toBe("readonly");
    expect(plane.snapshot().pendingCommands.length).toBe(4);
  });

  it("setPolicy 拒绝非法 permissionMode", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-"));
    const plane = new ControlPlane(dir);
    expect(() => plane.setPolicy("s1", { permissionMode: "nope" as never })).toThrow(/permissionMode/);
  });

  it("autoRestart 配置默认开且可落盘", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-cp-"));
    const a = new ControlPlane(dir);
    expect(a.snapshot().config.autoRestart.enabled).toBe(true);
    a.applyConfig({ autoRestart: { enabled: false, intervalMs: 8000 } });
    const b = new ControlPlane(dir);
    expect(b.snapshot().config.autoRestart.enabled).toBe(false);
    expect(b.snapshot().config.autoRestart.intervalMs).toBe(8000);
  });
});
