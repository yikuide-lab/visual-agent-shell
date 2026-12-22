// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerShellIpc } from "../src/main/shell-ipc";
import { IPC } from "../src/shared/ipc";

type Handler = (event: unknown, args: never) => unknown;

function harness() {
  const handlers = new Map<string, Handler>();
  const registrar = {
    handle: vi.fn((channel: string, listener: Handler) => {
      handlers.set(channel, listener);
    }),
  };
  const systemShell = {
    openExternal: vi.fn(async () => undefined),
    openPath: vi.fn(async () => ""),
  };
  const openTerminal = vi.fn((cwd: string) => ({ ok: true, cwd }));
  registerShellIpc(registrar as never, systemShell as never, openTerminal as never);
  const call = (channel: string, args: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`missing handler ${channel}`);
    return handler(null, args as never);
  };
  return { call, systemShell, openTerminal };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("registerShellIpc", () => {
  it("拒绝危险或非法 URL scheme，仅保留 http/https/mailto（不含 file）", async () => {
    const { call, systemShell } = harness();
    expect(await call(IPC.shellOpenUrl, { url: "javascript:alert(1)" })).toMatchObject({
      ok: false,
      error: "不允许的协议",
    });
    expect(await call(IPC.shellOpenUrl, { url: "not a url" })).toMatchObject({
      ok: false,
      error: "无效的 URL",
    });
    expect(await call(IPC.shellOpenUrl, { url: "file:///tmp/report.md" })).toMatchObject({
      ok: false,
      error: "不允许的协议",
    });
    expect(systemShell.openExternal).not.toHaveBeenCalled();

    expect(await call(IPC.shellOpenUrl, { url: "https://example.com/report" })).toEqual({ ok: true });
    expect(await call(IPC.shellOpenUrl, { url: "mailto:a@b.c" })).toEqual({ ok: true });
    expect(systemShell.openExternal).toHaveBeenCalledTimes(2);
  });

  it("拒绝打开敏感绝对路径（~/.ssh）", async () => {
    const { call, systemShell } = harness();
    const ssh = path.join(os.homedir(), ".ssh");
    expect(await call(IPC.shellOpenPath, { path: ssh })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/敏感/),
    });
    expect(systemShell.openPath).not.toHaveBeenCalled();
  });

  it("目录与文件必须绝对存在且类型匹配", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-shell-ipc-"));
    dirs.push(dir);
    const file = path.join(dir, "report.md");
    fs.writeFileSync(file, "ok");
    const { call, systemShell } = harness();

    expect(await call(IPC.shellOpenPath, { path: "relative/path" })).toMatchObject({
      ok: false,
      error: "无效的路径",
    });
    expect(await call(IPC.shellOpenPath, { path: file })).toMatchObject({
      ok: false,
      error: "不是目录",
    });
    expect(await call(IPC.shellOpenFile, { path: dir })).toMatchObject({
      ok: false,
      error: "不是文件",
    });
    expect(await call(IPC.shellOpenPath, { path: dir })).toEqual({ ok: true });
    expect(await call(IPC.shellOpenFile, { path: file })).toEqual({ ok: true });
    expect(systemShell.openPath).toHaveBeenCalledTimes(2);
  });

  it("外部终端只接受非空 cwd", async () => {
    const { call, openTerminal } = harness();
    expect(await call(IPC.shellOpenExternal, { cwd: " " })).toMatchObject({ ok: false });
    expect(await call(IPC.shellOpenExternal, { cwd: "/tmp/proj" })).toEqual({
      ok: true,
      cwd: "/tmp/proj",
    });
    expect(openTerminal).toHaveBeenCalledWith("/tmp/proj");
  });
});
