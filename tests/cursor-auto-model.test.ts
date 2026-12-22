// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  AcpKernelAdapter,
  isCursorAutoAlias,
  resolveCursorAutoModelId,
  resolveModelAlias,
} from "../src/main/kernels/acp/adapter";
import { fixtureAcpStart } from "./acp-fixture";
import type { AgentEvent } from "../src/shared/protocol";

/**
 * cursor 的 Auto 模型别名与回退（见 tests/fixtures 中 mock-agent 的 MOCK_ACP_CURSOR_AUTO 形态）。
 * 真 cursor-agent 的 ACP 线上值为 `default[]`（显示名 Auto）；`auto` 会被拒绝。
 */

const CWD = "/tmp";
const AUTO = "default[]";
const GROK = "grok-4.7[context=256k,reasoning_effort=high,fast=true]";
const COMPOSER = "composer-2.5[fast=true]";

const TABLE = [
  { id: AUTO, name: "Auto" },
  { id: GROK, name: "grok-4.7" },
  { id: COMPOSER, name: "composer-2.5" },
];

describe("纯函数：Cursor Auto 别名解析", () => {
  it("resolveCursorAutoModelId：按显示名 Auto 找到 default[]", () => {
    expect(resolveCursorAutoModelId(TABLE)).toBe(AUTO);
  });

  it("resolveCursorAutoModelId：无 Auto 显示名时回落到 default[] 值", () => {
    expect(resolveCursorAutoModelId([{ id: AUTO, name: "默认" }, { id: GROK }])).toBe(AUTO);
  });

  it("resolveCursorAutoModelId：表中无 Auto 时返回 undefined", () => {
    expect(resolveCursorAutoModelId([{ id: GROK, name: "grok-4.7" }])).toBeUndefined();
    expect(resolveCursorAutoModelId([])).toBeUndefined();
  });

  it("isCursorAutoAlias：仅 auto（忽略大小写与首尾空白）", () => {
    expect(isCursorAutoAlias("auto")).toBe(true);
    expect(isCursorAutoAlias(" Auto ")).toBe(true);
    expect(isCursorAutoAlias("automatic")).toBe(false);
    expect(isCursorAutoAlias(AUTO)).toBe(false);
  });

  it("resolveModelAlias：cursor 的 auto → 表内 default[]；其它内核与其它模型原样", () => {
    expect(resolveModelAlias("cursor", "auto", TABLE)).toBe(AUTO);
    expect(resolveModelAlias("cursor", GROK, TABLE)).toBe(GROK);
    expect(resolveModelAlias("opencode", "auto", TABLE)).toBe("auto");
    // 表未就绪：无法解析，原样返回（由 setModel 的回退/报错路径处理）
    expect(resolveModelAlias("cursor", "auto", [])).toBe("auto");
  });
});

describe("AcpKernelAdapter(cursor) ↔ mock-agent（Auto 别名与回退，端到端）", () => {
  let adapter: AcpKernelAdapter | undefined;
  let events: AgentEvent[] = [];

  async function start(env: Record<string, string>, model?: string): Promise<AcpKernelAdapter> {
    const a = new AcpKernelAdapter("cursor");
    adapter = a;
    events = [];
    a.onEvent((e) => events.push(e));
    await a.start(fixtureAcpStart(CWD, { env: { MOCK_ACP_CURSOR_AUTO: "1", ...env }, model }));
    return a;
  }

  function currentModel(): string | undefined {
    const cfg = [...events].reverse().find((e) => e.type === "session.config");
    return cfg?.type === "session.config" ? cfg.currentModel : undefined;
  }

  function warnings(): string[] {
    return events
      .filter((e): e is Extract<AgentEvent, { type: "notify" }> => e.type === "notify" && e.level === "warning")
      .map((e) => e.message);
  }

  beforeEach(() => {
    events = [];
  });

  afterEach(async () => {
    await adapter?.dispose();
    adapter = undefined;
  });

  it("启动时模型表含 Auto（default[]），且默认为 Auto", async () => {
    await start({});
    const cfg = events.find((e) => e.type === "session.config");
    expect(cfg?.type === "session.config" && cfg.models.map((m) => m.id)).toEqual([AUTO, GROK, COMPOSER]);
    expect(currentModel()).toBe(AUTO);
  });

  it("启动指定 auto 别名：解析为 default[]，不报警", async () => {
    await start({}, "auto");
    expect(currentModel()).toBe(AUTO);
    expect(warnings()).toEqual([]);
  });

  it("setModel('auto') 从其它模型切回 Auto（别名经解析后线上值正确）", async () => {
    const a = await start({}, GROK);
    expect(currentModel()).toBe(GROK);
    await a.setModel("auto");
    expect(currentModel()).toBe(AUTO);
    expect(warnings()).toEqual([]);
  });

  it("setModel 切到表内其它模型成功，不回退", async () => {
    const a = await start({});
    await a.setModel(COMPOSER);
    expect(currentModel()).toBe(COMPOSER);
    expect(warnings()).toEqual([]);
  });

  it("启动时指定表外模型：回退 Auto 并发 warning（不再静默保留内核默认）", async () => {
    await start({}, "no-such-model");
    expect(currentModel()).toBe(AUTO);
    expect(warnings().some((m) => m.includes("已回退到 Auto") && m.includes("no-such-model"))).toBe(true);
  });

  it("setModel 表外模型：回退 Auto 并发 warning，不抛错", async () => {
    const a = await start({});
    await expect(a.setModel("ghost/whatever")).resolves.toBeUndefined();
    expect(currentModel()).toBe(AUTO);
    expect(warnings().some((m) => m.includes("已回退到 Auto"))).toBe(true);
  });

  it("内核拒绝目标模型（模拟额度不足）：回退 Auto 并发 warning，错误信息保留原因", async () => {
    const a = await start({ MOCK_ACP_CURSOR_REJECT_MODEL: GROK });
    await a.setModel(GROK);
    expect(currentModel()).toBe(AUTO);
    expect(warnings().some((m) => m.includes("已回退到 Auto") && m.includes("quota exhausted"))).toBe(true);
  });

  it("Auto 本身被拒绝时不再回退（避免循环），错误上抛", async () => {
    const a = await start({ MOCK_ACP_CURSOR_REJECT_MODEL: AUTO });
    // 当前即 Auto，目标也是 Auto：内核拒绝时无可回退，必须上抛
    await expect(a.setModel("auto")).rejects.toThrow(/切换模型失败/);
  });
});
