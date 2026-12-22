import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  resolveTerminalName,
  openExternalTerminal,
  createConsoleManager,
  type ShellConsoleEvent,
} from "../src/main/shell-entry";

/**
 * shell-entry 单元测试：终端候选解析 / 外部终端目录校验 / 控制台
 * exec 事件流（stdout/exit/cd）。
 */

let userData = "";
let emptyPath = ""; // 空目录作 PATH：任何终端候选都不可见 → null 分支
beforeAll(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-shentry-"));
  emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "vca-emptypath-"));
});
afterAll(() => {
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(emptyPath, { recursive: true, force: true });
});

describe("shell-entry", () => {
  it("resolveTerminalName：PATH 无终端候选时返回 null", () => {
    expect(resolveTerminalName(emptyPath, "linux")).toBeNull();
  });

  it("resolveTerminalName：平台字面量分支", () => {
    expect(resolveTerminalName("", "win32")).toBe("win32-cmd");
    expect(resolveTerminalName("", "darwin")).toBe("darwin-terminal");
  });

  it("openExternalTerminal：目录不存在时返回错误（不抛异常）", () => {
    const r = openExternalTerminal(path.join(userData, "nope"), "linux", emptyPath);
    expect(r).toMatchObject({ ok: false });
  });

  it("openExternalTerminal：cwd 是文件时拒绝", () => {
    const file = path.join(userData, "f.txt");
    fs.writeFileSync(file, "x");
    const r = openExternalTerminal(file, "linux", emptyPath);
    expect(r).toMatchObject({ ok: false });
  });

  it("控制台：echo 命令事件流（stdout → exit 0）", async () => {
    const events: ShellConsoleEvent[] = [];
    const mgr = createConsoleManager((e) => events.push(e));
    const r = mgr.exec("s-t1", userData, "echo term-ok");
    expect(r).toEqual({ ok: true });
    expect(mgr.isRunning("s-t1")).toBe(true);
    await vi.waitFor(() => {
      expect(events.some((e) => e.kind === "exit")).toBe(true);
    });
    const out = events.filter((e) => e.kind === "stdout").map((e) => (e as { data: string }).data).join("");
    expect(out).toContain("term-ok");
    const exit = events.find((e) => e.kind === "exit") as { code: number | null };
    expect(exit.code).toBe(0);
    expect(mgr.isRunning("s-t1")).toBe(false);
  });

  it("控制台：失败命令退出码透传", async () => {
    const events: ShellConsoleEvent[] = [];
    const mgr = createConsoleManager((e) => events.push(e));
    mgr.exec("s-t2", userData, "exit 5");
    await vi.waitFor(() => {
      expect(events.some((e) => e.kind === "exit")).toBe(true);
    });
    const exit = events.find((e) => e.kind === "exit") as { code: number | null };
    expect(exit.code).toBe(5);
  });

  it("控制台：cd 本地处理并记忆 cwd（pwd 验证）", async () => {
    const events: ShellConsoleEvent[] = [];
    const mgr = createConsoleManager((e) => events.push(e));
    const sub = path.join(userData, "sub");
    fs.mkdirSync(sub, { recursive: true });
    expect(mgr.exec("s-t3", userData, "cd sub")).toEqual({ ok: true });
    expect(mgr.cwdOf("s-t3")).toBe(sub);
    // 后续命令在记忆 cwd 执行（pwd 为本地内建：有 stdout、无子进程 exit 事件）
    mgr.exec("s-t3", userData, "pwd");
    await vi.waitFor(() => {
      const out = events.filter((e) => e.kind === "stdout").map((e) => (e as { data: string }).data).join("");
      expect(out).toContain(sub);
    });
  });

  it("控制台：cd 不存在的目录报 stderr、cwd 不变", () => {
    const events: ShellConsoleEvent[] = [];
    const mgr = createConsoleManager((e) => events.push(e));
    mgr.exec("s-t4", userData, "cd /no/such/dir-xyz");
    expect(mgr.cwdOf("s-t4")).toBe(userData);
    expect(events.some((e) => e.kind === "stderr")).toBe(true);
  });

  it("控制台：运行中拒绝并发执行；kill 生效", async () => {
    const mgr = createConsoleManager(() => {});
    mgr.exec("s-t5", userData, "sleep 1");
    const r2 = mgr.exec("s-t5", userData, "echo nope");
    expect(r2).toMatchObject({ ok: false });
    expect(mgr.kill("s-t5")).toBe(true);
    expect(mgr.kill("s-none")).toBe(false);
    await vi.waitFor(() => {
      expect(mgr.isRunning("s-t5")).toBe(false);
    });
  });
});
