// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WorkspaceSettings } from "../src/shared/settings";
import { WorkspaceManager, userDirtyEntries } from "../src/main/workspace-backend";

const tmpDirs: string[] = [];

function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=VAS Test", "-c", "user.email=vas@example.test", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function makeRepo(): string {
  const dir = tmp("vca-ws-repo-");
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "VAS Test");
  git(dir, "config", "user.email", "vas@example.test");
  fs.writeFileSync(path.join(dir, "readme.md"), "base\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

function workspaceSettings(overrides: Partial<WorkspaceSettings> = {}): WorkspaceSettings {
  return {
    maxArchives: 200,
    maxArchiveTotalMB: 500,
    maxCheckpointsPerSession: 50,
    maxCheckpointTotalMB: 200,
    autoPrune: true,
    trashRetentionDays: 30,
    remindIntervalHours: 24,
    backend: "passthrough",
    worktreeCleanup: "clean",
    ...overrides,
  };
}

function makeManager(userData: string, overrides: Partial<WorkspaceSettings> = {}): WorkspaceManager {
  return new WorkspaceManager({
    getSettings: () => ({ workspace: workspaceSettings(overrides) }),
    userDataDir: userData,
    log: () => {},
  });
}

describe("WorkspaceBackend / git-worktree", () => {
  it("默认 passthrough：cwd 不变且不写索引", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const mgr = makeManager(userData);
    const r = await mgr.prepare("s-1", project);
    expect(r.cwd).toBe(project);
    expect(r.info.backend).toBe("passthrough");
    expect(fs.existsSync(path.join(userData, "workspace-sessions.json"))).toBe(false);
  });

  it("两个会话拿到不同 worktree，改同一文件互不覆盖", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });

    const a = await mgr.prepare("s-a", repo);
    const b = await mgr.prepare("s-b", repo);
    expect(a.info.backend).toBe("git-worktree");
    expect(b.info.backend).toBe("git-worktree");
    expect(a.cwd).not.toBe(repo);
    expect(a.cwd).not.toBe(b.cwd);
    expect(a.info.branch).toBe("vas/s-a");

    fs.writeFileSync(path.join(a.cwd, "readme.md"), "from A\n");
    expect(fs.readFileSync(path.join(b.cwd, "readme.md"), "utf8")).toBe("base\n");
    expect(fs.readFileSync(path.join(repo, "readme.md"), "utf8")).toBe("base\n");
  });

  it("子目录会话保留相对路径", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    fs.mkdirSync(path.join(repo, "pkg", "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "pkg", "src", "a.ts"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "pkg");

    const mgr = makeManager(userData, { backend: "git-worktree" });
    const r = await mgr.prepare("s-sub", path.join(repo, "pkg", "src"));
    expect(r.cwd.endsWith(path.join("pkg", "src"))).toBe(true);
    expect(fs.existsSync(path.join(r.cwd, "a.ts"))).toBe(true);
  });

  it("非 git 项目降级 passthrough 并给出原因码", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-plain-");
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const r = await mgr.prepare("s-plain", project);
    expect(r.cwd).toBe(project);
    expect(r.info.backend).toBe("passthrough");
    expect(r.info.degraded?.requested).toBe("git-worktree");
    expect(r.info.degraded?.reason.code).toBe("not_a_git_repo");
  });

  it("关闭时只清理干净 worktree；有改动则保留", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });

    const clean = await mgr.prepare("s-clean", repo);
    const rel = await mgr.release("s-clean");
    expect(rel.removed).toBe(true);
    expect(fs.existsSync(clean.cwd)).toBe(false);

    const dirty = await mgr.prepare("s-dirty", repo);
    fs.writeFileSync(path.join(dirty.cwd, "readme.md"), "dirty\n");
    const kept = await mgr.release("s-dirty");
    expect(kept.removed).toBe(false);
    expect(kept.kept).toBe(true);
    expect(kept.reason?.code).toBe("worktree_dirty");
    expect(fs.existsSync(dirty.cwd)).toBe(true);
  });

  it("壳自己的 .vca 簿记不算用户改动", () => {
    const porcelain = [" M .vca/checkpoints/s1/1/a.ts", " M src/a.ts", "?? notes.md", "?? .vca/notes/x.md"].join("\n");
    expect(userDirtyEntries(porcelain)).toEqual([" M src/a.ts", "?? notes.md"]);
  });

  it("显式合并：提交 worktree 改动并合回主工作区", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const r = await mgr.prepare("s-merge", repo);
    fs.writeFileSync(path.join(r.cwd, "feature.txt"), "feature\n");
    fs.mkdirSync(path.join(r.cwd, ".vca", "checkpoints", "s-merge", "1"), { recursive: true });
    fs.writeFileSync(path.join(r.cwd, ".vca", "checkpoints", "s-merge", "1", "x.txt"), "snapshot\n");

    const merged = await mgr.merge("s-merge");
    expect(merged.ok).toBe(true);
    expect(merged.committed).toBe(true);
    expect(fs.readFileSync(path.join(repo, "feature.txt"), "utf8")).toBe("feature\n");
    expect(fs.existsSync(path.join(repo, ".vca"))).toBe(false); // 壳簿记不进用户分支
    expect(git(repo, "log", "-1", "--pretty=%s").trim()).toContain("s-merge");
  });

  it("主工作区 dirty 时拒绝合并，不制造混合冲突", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const r = await mgr.prepare("s-dirty-main", repo);
    fs.writeFileSync(path.join(r.cwd, "x.txt"), "x\n");
    fs.writeFileSync(path.join(repo, "readme.md"), "local edit\n");

    const merged = await mgr.merge("s-dirty-main");
    expect(merged.ok).toBe(false);
    expect(merged.errorCode).toBe("merge_main_dirty");
  });

  it("用上一会话的 worktree cwd 再开新会话时，映射回原始仓库", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const first = await mgr.prepare("s-first", repo);
    const second = await mgr.prepare("s-second", first.cwd);

    expect(second.info.backend).toBe("git-worktree");
    expect(second.info.requestedCwd).toBe(repo);
    expect(second.cwd).not.toContain("s-first");
    expect(second.cwd).toContain("s-second");
  });

  it("重启后索引仍可读（关闭时能识别旧 worktree）", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const m1 = makeManager(userData, { backend: "git-worktree" });
    const r = await m1.prepare("s-persist", repo);
    fs.writeFileSync(path.join(r.cwd, "persist.txt"), "p\n");

    const m2 = makeManager(userData, { backend: "git-worktree" });
    expect(m2.infoOf("s-persist")?.worktreePath).toBe(r.info.worktreePath);
    const rel = await m2.release("s-persist");
    expect(rel.kept).toBe(true);
  });
});

describe("WorkspaceBackend / layerfs", () => {
  it("未安装 layerfs 时降级 passthrough（可解释原因，不崩溃）", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: path.join(userData, "no-such-layerfs"), storePath: path.join(userData, "store.sqlite") },
        }),
      }),
      userDataDir: userData,
      log: () => {},
    });
    const r = await mgr.prepare("s-lf", project);
    expect(r.cwd).toBe(project);
    expect(r.info.backend).toBe("passthrough");
    expect(r.info.degraded?.reason.code).toBe("layerfs_unavailable");
  });

  it("storePath 未配置时不尝试创建，直接给配置原因", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const fakeBin = path.join(userData, "layerfs");
    fs.writeFileSync(fakeBin, "#!/bin/sh\necho 'layerfs 0.1.6'\n");
    fs.chmodSync(fakeBin, 0o755);
    const mgr = makeManager(userData, { backend: "layerfs", layerfs: { bin: fakeBin } });
    const r = await mgr.prepare("s-lf2", project);
    expect(r.info.degraded?.reason.code).toBe("layerfs_not_configured");
  });

  it("probe 报告各后端可用性", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const status = await mgr.probe(repo);
    expect(status.selected).toBe("git-worktree");
    expect(status.backends.find((b) => b.id === "passthrough")?.available).toBe(true);
    expect(status.backends.find((b) => b.id === "git-worktree")?.available).toBe(true);
    expect(status.gitRepo?.ok).toBe(true);
    expect(status.backends.find((b) => b.id === "layerfs")?.available).toBe(false);
  });
});

describe("WorkspaceBackend / 生命周期", () => {
  it("layerfs 生命周期按官方 CLI 命令序列执行", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    let storeExists = false;
    let queryCount = 0;
    const run = async (program: string, args: string[]) => {
      calls.push([program, ...args]);
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "db" && args[1] === "create") {
        storeExists = true;
        return { code: 0, stdout: "created\n", stderr: "" };
      }
      if (args[0] === "query") {
        queryCount += 1;
        // 首次查询没有目标 stack → 触发 init；init 后重查才拿到 head layer
        const name = queryCount === 1 ? "other" : "proj";
        return {
          code: 0,
          stdout:
            `[LayerStack(LayerStackRecord { id: LayerStackId(3101a160787d5a778d9b9cebeb98ed6e77), name: EntityName("${name}"), head_layer_id: LayerId(32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9) })]\n`,
          stderr: "",
        };
      }
      if (args[0] === "branch") {
        return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      }
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: "layerfs", storePath: path.join(userData, "store.sqlite"), layerstack: "proj" },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    // 让 store 显示为不存在（prepare 会调用 db create）
    expect(storeExists).toBe(false);
    const r = await mgr.prepare("s-lc", project);
    expect(r.info.backend).toBe("layerfs");
    expect(r.info.layerfs?.branchId).toBe("1101a16079743a7bae94046181806da4fc");
    expect(r.info.layerfs?.workspaceId).toBe("w:171aa90f8a3f243b3777a6693727647b");
    expect(calls.map((c) => c.slice(1).join(" "))).toContain("db create " + path.join(userData, "store.sqlite"));
    expect(calls.map((c) => c.slice(1).join(" "))).toContain("layerstack init --name proj " + project);
    expect(calls.map((c) => c.slice(1).join(" "))).toContain(
      "branch fork --name vas-s-lc --layer 32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9",
    );
    expect(
      calls.some(
        (c) => c[1] === "workspace" && c[2] === "create" && c.includes("--projection") && c.includes("materialize"),
      ),
    ).toBe(true);
  });

  it("LayerFS 实体名归一：大写/非法字符转小写安全名（EntityName 约束）", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    const run = async (_program: string, args: string[]) => {
      calls.push(args);
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "query") return { code: 0, stdout: "[]\n", stderr: "" };
      if (args[0] === "branch") return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: {
            bin: "layerfs",
            storePath: path.join(userData, "store.sqlite"),
            layerstack: "My.Proj_Name",
            projection: "fuse",
          },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const r = await mgr.prepare("s-name", project);
    expect(r.info.backend).toBe("layerfs");
    expect(calls.map((c) => c.join(" "))).toContain(
      "layerstack init --name my.proj_name " + project,
    );
    expect(
      calls.some(
        (c) => c[0] === "workspace" && c[1] === "create" && c.includes("--projection") && c.includes("fuse"),
      ),
    ).toBe(true);
  });
});

describe("SessionManager × WorkspaceBackend", () => {
  it("创建会话时把 meta.cwd / startOptions.cwd 切到后端目录，关闭时 release", async () => {
    const { SessionManager } = await import("../src/main/session-manager");
    const project = tmp("vca-ws-proj-");
    const workCwd = tmp("vca-ws-isolated-");
    const released: string[] = [];
    const prepared: Array<{ sessionId: string; cwd: string }> = [];
    const port = {
      prepare: async (sessionId: string, cwd: string) => {
        prepared.push({ sessionId, cwd });
        return {
          cwd: workCwd,
          info: {
            sessionId,
            backend: "git-worktree" as const,
            cwd: workCwd,
            requestedCwd: cwd,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        };
      },
      release: async (sessionId: string) => {
        released.push(sessionId);
        return { removed: true };
      },
    };
    const manager = new SessionManager(() => {}, undefined, undefined, undefined, port);
    const mock = path.resolve(import.meta.dirname, "..", "resources", "mock-agent.mjs");
    const rebuilt: string[] = [];
    const created = await manager.create({
      kernel: "opencode",
      cwd: project,
      startOptions: { kernel: "opencode", cwd: project, program: "node", args: [mock] },
      startOptionsForCwd: (cwd) => {
        rebuilt.push(cwd);
        return { kernel: "opencode", cwd, program: "node", args: [mock] };
      },
    });
    try {
      expect(prepared).toHaveLength(1);
      expect(prepared[0]!.cwd).toBe(project);
      expect(created.cwd).toBe(workCwd);
      expect(manager.cwdOf(created.sessionId)).toBe(workCwd);
      expect(created.workspace?.backend).toBe("git-worktree");
      // 自定义启动参数必须能按隔离后的 cwd 重建
      expect(rebuilt).toEqual([workCwd]);
    } finally {
      await manager.closeAll();
    }
    expect(released).toContain(created.sessionId);
  }, 20_000);
});

describe("LayerFS 只读可视化", () => {
  it("query 文本原样透传，不解析成结构体", async () => {
    const userData = tmp("vca-ws-ud-");
    const calls: string[][] = [];
    const run = async (_program: string, args: string[]) => {
      calls.push(args);
      return { code: 0, stdout: "branch-1  main\nbranch-2  vas-s-x\n", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: "layerfs", storePath: path.join(userData, "store.sqlite") },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const r = await mgr.layerfsQuery("branches");
    expect(r.ok).toBe(true);
    expect(r.text).toContain("vas-s-x");
    expect(calls).toEqual([
      ["context", "use", "--store", path.join(userData, "store.sqlite")],
      ["query", "branches"],
    ]);
  });

  it("未配置 Store 时给出明确原因，不执行命令", async () => {
    const userData = tmp("vca-ws-ud-");
    let called = 0;
    const mgr = new WorkspaceManager({
      getSettings: () => ({ workspace: workspaceSettings({ backend: "layerfs", layerfs: { bin: "layerfs" } }) }),
      userDataDir: userData,
      run: async () => {
        called += 1;
        return { code: 0, stdout: "", stderr: "" };
      },
      log: () => {},
    });
    const r = await mgr.layerfsQuery("status");
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("layerfs_not_configured");
    expect(called).toBe(0);
  });
});

describe("期4：工作流单步隔离", () => {
  it("prepareEphemeral 强制 worktree 且不写会话索引；release 清理干净树", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "passthrough", worktreeCleanup: "keep" });
    const r = await mgr.prepareEphemeral("wf-run1-step1-abc", repo);
    expect(r.backend).toBe("git-worktree");
    expect(r.cwd).not.toBe(repo);
    expect(fs.existsSync(path.join(userData, "workspace-sessions.json"))).toBe(false);

    const rel = await mgr.releaseEphemeral("wf-run1-step1-abc");
    expect(rel.removed).toBe(true);
    expect(fs.existsSync(r.cwd)).toBe(false);
  });

  it("非 git 项目降级 passthrough 并保留原因", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-plain-");
    const mgr = makeManager(userData);
    const r = await mgr.prepareEphemeral("wf-x", project);
    expect(r.backend).toBe("passthrough");
    expect(r.degraded?.reason.code).toBe("not_a_git_repo");
  });
});

describe("会话重启接管隔离树", () => {
  it("reuse=true 接管旧 worktree（保留未提交改动，旧会话 close 不删树）", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const first = await mgr.prepare("s-old", repo);
    fs.writeFileSync(path.join(first.cwd, "wip.txt"), "uncommitted\n");

    const second = await mgr.prepare("s-new", first.cwd, { reuse: true, fallbackCwd: repo });
    expect(second.cwd).toBe(first.cwd);
    expect(second.info.sessionId).toBe("s-new");
    expect(mgr.infoOf("s-old")).toBeUndefined();

    // 旧会话 close：条目已转移，release 不得删掉新会话的树
    const oldRel = await mgr.release("s-old");
    expect(oldRel.removed).toBe(false);
    expect(fs.existsSync(path.join(first.cwd, "wip.txt"))).toBe(true);

    const newRel = await mgr.release("s-new");
    expect(newRel.removed).toBe(false);
    expect(newRel.reason?.code).toBe("worktree_dirty");
  });

  it("reuse=false 时不会嵌套 worktree，而是在原仓库新建一棵", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const first = await mgr.prepare("s-a", repo);
    const second = await mgr.prepare("s-b", first.cwd);
    expect(second.info.requestedCwd).toBe(repo);
    expect(second.cwd).not.toBe(first.cwd);
    expect(second.cwd.startsWith(repo)).toBe(false);
  });

  it("旧树已被清理时用 fallback 回项目目录重建", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const first = await mgr.prepare("s-gone", repo);
    await mgr.release("s-gone"); // 干净树被删除，索引也清掉
    expect(fs.existsSync(first.cwd)).toBe(false);

    const second = await mgr.prepare("s-reopen", first.cwd, { reuse: true, fallbackCwd: repo });
    expect(second.info.backend).toBe("git-worktree");
    expect(second.info.requestedCwd).toBe(repo);
    expect(fs.existsSync(second.cwd)).toBe(true);
  });

  it("git 登记残留但目录被手动删掉时先 prune 再重建", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree" });
    const first = await mgr.prepare("s-stale", repo);
    fs.rmSync(first.cwd, { recursive: true, force: true });

    // 同 sessionId 再来一次（例如索引还在、用户手删了目录）
    const again = await mgr.prepare("s-stale", repo);
    expect(again.info.backend).toBe("git-worktree");
    expect(fs.existsSync(again.cwd)).toBe(true);
  });
});

describe("LayerFS 关闭语义", () => {
  it("workspace end 失败时不自动 --discard，保留登记以便重开", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    const run = async (_program: string, args: string[]) => {
      calls.push(args);
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "query") {
        return {
          code: 0,
          stdout:
            '[LayerStack(LayerStackRecord { id: LayerStackId(3101a160787d5a778d9b9cebeb98ed6e77), name: EntityName("proj"), head_layer_id: LayerId(32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9) })]\n',
          stderr: "",
        };
      }
      if (args[0] === "branch") {
        return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      }
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      if (args[0] === "workspace" && args[1] === "end") {
        return { code: 1, stdout: "", stderr: "Busy: active executions" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: "layerfs", storePath: path.join(userData, "store.sqlite"), layerstack: "proj" },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const prepared = await mgr.prepare("s-lf-end", project);
    expect(prepared.info.backend).toBe("layerfs");

    const rel = await mgr.release("s-lf-end");
    expect(rel.removed).toBe(false);
    expect(rel.kept).toBe(true);
    expect(rel.reason?.code).toBe("layerfs_command_failed");
    expect(calls.some((c) => c.includes("--discard"))).toBe(false);
    expect(mgr.infoOf("s-lf-end")?.layerfs?.workspaceId).toBe("w:171aa90f8a3f243b3777a6693727647b");
  });
});

describe("LayerFS 容器投影", () => {
  it("配置 container 且无 Docker → 降级 layerfs_docker_unavailable", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    const run = async (program: string, args: string[]) => {
      calls.push([program, ...args]);
      if (program === "docker" || args[0] === "info") {
        return { code: 1, stdout: "", stderr: "Cannot connect" };
      }
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "query") {
        return {
          code: 0,
          stdout:
            '[LayerStack(LayerStackRecord { id: LayerStackId(3101a160787d5a778d9b9cebeb98ed6e77), name: EntityName("proj"), head_layer_id: LayerId(32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9) })]\n',
          stderr: "",
        };
      }
      if (args[0] === "branch") return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      // 若错误地跑到 create，返回可解析 id，避免误判成 id_unparsed 掩盖 docker 闸
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: {
            bin: "layerfs",
            storePath: path.join(userData, "store.sqlite"),
            layerstack: "proj",
            container: "vas-agent",
          },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const r = await mgr.prepare("s-lf-docker", project);
    expect(calls.some((c) => c[0] === "docker" && c[1] === "info")).toBe(true);
    expect(r.info.backend).toBe("passthrough");
    expect(r.info.degraded?.reason.code).toBe("layerfs_docker_unavailable");
    expect(calls.some((c) => c.includes("--container"))).toBe(false);
  });

  it("配置 container 且 Docker 可用 → create 带 --container 与 fuse", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    const run = async (program: string, args: string[]) => {
      calls.push([program, ...args]);
      if (program === "docker") return { code: 0, stdout: "Containers: 0\n", stderr: "" };
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "query") {
        return {
          code: 0,
          stdout:
            '[LayerStack(LayerStackRecord { id: LayerStackId(3101a160787d5a778d9b9cebeb98ed6e77), name: EntityName("proj"), head_layer_id: LayerId(32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9) })]\n',
          stderr: "",
        };
      }
      if (args[0] === "branch") return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: {
            bin: "layerfs",
            storePath: path.join(userData, "store.sqlite"),
            layerstack: "proj",
            container: "vas-agent",
            projection: "materialize", // 应被容器路径强制为 fuse
          },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const r = await mgr.prepare("s-lf-ctr", project);
    expect(r.info.backend).toBe("layerfs");
    expect(r.info.layerfs?.projection).toBe("fuse");
    const create = calls.find((c) => c[1] === "workspace" && c[2] === "create");
    expect(create).toBeTruthy();
    expect(create).toEqual(expect.arrayContaining(["--container", "vas-agent", "--projection", "fuse"]));
    const atIdx = create!.indexOf("--at");
    expect(atIdx).toBeGreaterThan(0);
    expect(create![atIdx + 1]).toMatch(/^\/workspace\/[A-Za-z0-9._-]+$/);
    expect(r.info.layerfs?.mountPath).toMatch(/^\/workspace\//);
  });
});

describe("LayerFS conflicts / resolve / publish", () => {
  it("listConflicts / resolveConflict / publish 走官方 CLI 且不自动选边", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    const run = async (_program: string, args: string[]) => {
      calls.push(args);
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "query") {
        return {
          code: 0,
          stdout:
            '[LayerStack(LayerStackRecord { id: LayerStackId(3101a160787d5a778d9b9cebeb98ed6e77), name: EntityName("proj"), head_layer_id: LayerId(32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9) })]\n',
          stderr: "",
        };
      }
      if (args[0] === "branch") return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      if (args[0] === "workspace" && args[1] === "conflicts") {
        return { code: 0, stdout: "conflict-1 path=shared.txt\n", stderr: "" };
      }
      if (args[0] === "workspace" && args[1] === "resolve") {
        return { code: 0, stdout: "resolved\n", stderr: "" };
      }
      if (args[0] === "layerstack" && args[1] === "add") {
        return { code: 0, stdout: "Added { layer_id: LayerId(32aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) }\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: "layerfs", storePath: path.join(userData, "store.sqlite"), layerstack: "proj" },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const prepared = await mgr.prepare("s-lf-pub", project);
    expect(prepared.info.backend).toBe("layerfs");

    const listed = await mgr.listConflicts("s-lf-pub");
    expect(listed.ok).toBe(true);
    expect(listed.text).toContain("conflict-1");

    const resolved = await mgr.resolveConflict("s-lf-pub", "conflict-1", "working-tree");
    expect(resolved.ok).toBe(true);
    expect(
      calls.some(
        (c) =>
          c[0] === "workspace" &&
          c[1] === "resolve" &&
          c.includes("conflict-1") &&
          c.includes("--working-tree"),
      ),
    ).toBe(true);

    const published = await mgr.publish("s-lf-pub");
    expect(published.ok).toBe(true);
    expect(
      calls.some(
        (c) => c[0] === "layerstack" && c[1] === "add" && c[2] === "1101a16079743a7bae94046181806da4fc",
      ),
    ).toBe(true);
  });

  it("publish HeadMoved 如实失败（不自动选边）", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const run = async (_program: string, args: string[]) => {
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      if (args[0] === "query") {
        return {
          code: 0,
          stdout:
            '[LayerStack(LayerStackRecord { id: LayerStackId(3101a160787d5a778d9b9cebeb98ed6e77), name: EntityName("proj"), head_layer_id: LayerId(32629fe78b693a215eaf2ad42cc00f1eccc356f7cde5f6bf76084eece2f0d4c4e9) })]\n',
          stderr: "",
        };
      }
      if (args[0] === "branch") return { code: 0, stdout: "1101a16079743a7bae94046181806da4fc\n", stderr: "" };
      if (args[0] === "workspace" && args[1] === "create") {
        return { code: 0, stdout: "w:171aa90f8a3f243b3777a6693727647b\n", stderr: "" };
      }
      if (args[0] === "layerstack" && args[1] === "add") {
        return { code: 1, stdout: "", stderr: "HeadMoved { expected: …, actual: … }" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: "layerfs", storePath: path.join(userData, "store.sqlite"), layerstack: "proj" },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    await mgr.prepare("s-lf-head", project);
    const published = await mgr.publish("s-lf-head");
    expect(published.ok).toBe(false);
    expect(published.error?.code).toBe("layerfs_command_failed");
    expect(published.error?.detail).toContain("HeadMoved");
  });
});

describe("LayerFS Store 位置约束", () => {
  it("Store 放在项目目录内 → 拒绝并降级（官方要求 Store 在导入目录外）", async () => {
    const userData = tmp("vca-ws-ud-");
    const project = tmp("vca-ws-proj-");
    const calls: string[][] = [];
    const run = async (_program: string, args: string[]) => {
      calls.push(args);
      if (args[0] === "--version") return { code: 0, stdout: "layerfs 0.1.6\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    const mgr = new WorkspaceManager({
      getSettings: () => ({
        workspace: workspaceSettings({
          backend: "layerfs",
          layerfs: { bin: "layerfs", storePath: path.join(project, ".layerfs", "store.sqlite") },
        }),
      }),
      userDataDir: userData,
      run,
      log: () => {},
    });
    const r = await mgr.prepare("s-store-inside", project);
    expect(r.info.backend).toBe("passthrough");
    expect(r.info.degraded?.reason.code).toBe("layerfs_store_failed");
    expect(calls).toEqual([["--version"]]);
  });
});

describe("并行工作流步骤的 worktree 分配", () => {
  it("同一仓库并发 prepareEphemeral：全部成功且路径互异（仓库锁串行化）", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData);
    const ids = ["wf-r-s1", "wf-r-s2", "wf-r-s3", "wf-r-s4"];
    const results = await Promise.all(ids.map((id) => mgr.prepareEphemeral(id, repo)));
    expect(results.every((r) => r.backend === "git-worktree")).toBe(true);
    expect(new Set(results.map((r) => r.cwd)).size).toBe(4);
    for (const r of results) expect(fs.existsSync(r.cwd)).toBe(true);
    await Promise.all(ids.map((id) => mgr.releaseEphemeral(id)));
  });
});

describe("手工清理已关闭会话的隔离树", () => {
  it("cleanup 清理无改动树并移除登记；脏树保留登记", async () => {
    const userData = tmp("vca-ws-ud-");
    const repo = makeRepo();
    const mgr = makeManager(userData, { backend: "git-worktree", worktreeCleanup: "keep" });
    const clean = await mgr.prepare("s-cleanup-clean", repo);
    const dirty = await mgr.prepare("s-cleanup-dirty", repo);
    fs.writeFileSync(path.join(dirty.cwd, "wip.txt"), "wip\n");

    const r1 = await mgr.cleanup("s-cleanup-clean");
    expect(r1.removed).toBe(true);
    expect(fs.existsSync(clean.cwd)).toBe(false);
    expect(mgr.infoOf("s-cleanup-clean")).toBeUndefined();

    const r2 = await mgr.cleanup("s-cleanup-dirty");
    expect(r2.removed).toBe(false);
    expect(r2.kept).toBe(true);
    expect(r2.reason?.code).toBe("worktree_dirty");
    expect(mgr.infoOf("s-cleanup-dirty")).toBeDefined();
    expect(fs.existsSync(path.join(dirty.cwd, "wip.txt"))).toBe(true);
  });
});
