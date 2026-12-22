import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lookupPiSessionFile } from "../src/main/kernels/pi/session-storage";
import { isPiStartupExitError, isMissingPiSessionError } from "../src/main/kernels/pi/adapter";

/** 观测案例：归档里有 id、磁盘上无文件（pi 从未持久化）。 */
const ID = "01a105f4-7ec5-76f0-b34a-9a2ec9437193";

let tmp: string;
let home: string;
let cwd: string;

function touch(file: string, content = "{}\n"): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sess-lookup-"));
  home = path.join(tmp, "home");
  cwd = path.join(tmp, "proj");
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("lookupPiSessionFile（pi 恢复前置校验）", () => {
  it("默认布局 <agentDir>/sessions/<cwd分组>/<ts>_<id>.jsonl → found", () => {
    const file = touch(
      path.join(home, ".pi", "agent", "sessions", "--tmp-proj--", `2026-10-04T08-09-21-474Z_${ID}.jsonl`),
    );
    expect(lookupPiSessionFile(ID, { cwd, home })).toEqual({ status: "found", file });
  });

  it("文件不存在（pi 未持久化的空会话） → missing", () => {
    expect(lookupPiSessionFile(ID, { cwd, home })).toEqual({ status: "missing" });
  });

  it("PI_CODING_AGENT_SESSION_DIR 环境覆盖 → 在覆盖目录命中", () => {
    const dir = path.join(tmp, "sess-dir");
    const file = touch(path.join(dir, "g1", `2026-10-04T00-00-00-000Z_${ID}.jsonl`));
    const res = lookupPiSessionFile(ID, { cwd, home, env: { PI_CODING_AGENT_SESSION_DIR: dir } });
    expect(res).toEqual({ status: "found", file });
  });

  it("PI_CODING_AGENT_DIR 覆盖 agent 目录 → sessions 跟随（mcp 白名单会话场景）", () => {
    const agentDir = path.join(tmp, "overlay", "pi-agent");
    const file = touch(path.join(agentDir, "sessions", "g", `${ID}.jsonl`));
    const res = lookupPiSessionFile(ID, { cwd, home, env: { PI_CODING_AGENT_DIR: agentDir } });
    expect(res).toEqual({ status: "found", file });
  });

  it("全局 settings.json 的 sessionDir 覆盖（含 ~ 展开） → 命中", () => {
    touch(path.join(home, ".pi", "agent", "settings.json"), JSON.stringify({ sessionDir: "~/custom-sessions" }));
    const file = touch(path.join(home, "custom-sessions", "g", `2026-01-01T00-00-00-000Z_${ID}.jsonl`));
    const res = lookupPiSessionFile(ID, { cwd, home, env: { HOME: home } });
    expect(res).toEqual({ status: "found", file });
  });

  it("项目 .pi/settings.json 的 sessionDir → 命中", () => {
    const dir = path.join(cwd, "pi-sessions");
    touch(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir: dir }));
    const file = touch(path.join(dir, `${ID}.jsonl`));
    expect(lookupPiSessionFile(ID, { cwd, home })).toEqual({ status: "found", file });
  });

  it("用户 args 的 --session-dir= 计入候选", () => {
    const dir = path.join(tmp, "user-args-sess");
    const file = touch(path.join(dir, `${ID}.jsonl`));
    const res = lookupPiSessionFile(ID, { cwd, home, extraArgs: ["--verbose", `--session-dir=${dir}`] });
    expect(res).toEqual({ status: "found", file });
  });

  it("settings 损坏 → unknown（不误判 missing，交给 spawn 后降级）", () => {
    touch(path.join(home, ".pi", "agent", "settings.json"), "{ not json");
    expect(lookupPiSessionFile(ID, { cwd, home }).status).toBe("unknown");
  });

  it("settings 损坏但别处命中 → 仍 found（命中优先）", () => {
    touch(path.join(home, ".pi", "agent", "settings.json"), "{ not json");
    const file = touch(path.join(home, ".pi", "agent", "sessions", "g", `${ID}.jsonl`));
    expect(lookupPiSessionFile(ID, { cwd, home })).toEqual({ status: "found", file });
  });

  it("路径形态的 --session 参数 → 直接判存在性", () => {
    const file = touch(path.join(tmp, "direct.jsonl"));
    expect(lookupPiSessionFile(file, { cwd, home })).toEqual({ status: "found", file });
    expect(lookupPiSessionFile(path.join(tmp, "absent.jsonl"), { cwd, home })).toEqual({ status: "missing" });
  });
});

describe("isPiStartupExitError（恢复场景可降级的启动即退出）", () => {
  it("识别 start() 抛出的两种形态", () => {
    expect(isPiStartupExitError("pi 进程启动后立即退出")).toBe(true);
    expect(isPiStartupExitError(new Error("pi 进程启动后立即退出：No session found matching 'x'"))).toBe(true);
    expect(isPiStartupExitError("pi 握手失败（进程已退出）：...")).toBe(true);
    expect(isPiStartupExitError("pi 命令超时: get_state")).toBe(false);
    expect(isPiStartupExitError("")).toBe(false);
  });

  it("与 isMissingPiSessionError 分工：后者只认会话缺失文案", () => {
    expect(isMissingPiSessionError("pi 进程启动后立即退出")).toBe(false);
    expect(isMissingPiSessionError("pi 进程启动后立即退出：No session found matching 'x'")).toBe(true);
  });
});
