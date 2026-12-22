// @vitest-environment node
import { describe, expect, it } from "vitest";
import { sanitizeSettingsPatch } from "../src/main/settings";
import {
  normalizeWorkspaceBackend,
  normalizeWorktreeCleanup,
  workspaceProjectPath,
} from "../src/shared/workspace";

describe("workspace 设置 sanitize（会话工作区后端）", () => {
  it("缺省 backend=passthrough，非法值回落默认", () => {
    const out = sanitizeSettingsPatch({ workspace: {} });
    expect(out.workspace?.backend).toBe("passthrough");
    expect(out.workspace?.worktreeCleanup).toBe("clean");
    expect(normalizeWorkspaceBackend("sandbox")).toBe("passthrough");
    expect(normalizeWorktreeCleanup("whatever")).toBe("clean");
    expect(normalizeWorktreeCleanup("keep")).toBe("keep");
  });

  it("保留合法后端与清理策略", () => {
    const out = sanitizeSettingsPatch({
      workspace: { backend: "git-worktree", worktreeCleanup: "keep" },
    });
    expect(out.workspace?.backend).toBe("git-worktree");
    expect(out.workspace?.worktreeCleanup).toBe("keep");
  });

  it("worktreeRoot / layerfs 路径只接受绝对路径，字符串裁剪长度", () => {
    const rel = sanitizeSettingsPatch({
      workspace: { worktreeRoot: "relative/path", layerfs: { storePath: "relative/store.sqlite" } },
    });
    expect(rel.workspace?.worktreeRoot).toBeUndefined();
    expect(rel.workspace?.layerfs?.storePath).toBeUndefined();

    const abs = sanitizeSettingsPatch({
      workspace: {
        worktreeRoot: "/tmp/vca-worktrees",
        layerfs: {
          bin: " /opt/layerfs ",
          storePath: "/tmp/vca/store.sqlite",
          layerstack: "demo",
          baseLayer: "layer-1",
          mountRoot: "/tmp/vca/mounts",
          projection: "materialize",
        },
      },
    });
    expect(abs.workspace?.worktreeRoot).toBe("/tmp/vca-worktrees");
    expect(abs.workspace?.layerfs).toEqual({
      bin: "/opt/layerfs",
      storePath: "/tmp/vca/store.sqlite",
      layerstack: "demo",
      baseLayer: "layer-1",
      mountRoot: "/tmp/vca/mounts",
      projection: "materialize",
    });
  });

  it("非法 projection 被丢弃", () => {
    const out = sanitizeSettingsPatch({
      workspace: { layerfs: { projection: "overlay" } },
    });
    expect(out.workspace?.layerfs).toBeUndefined();
  });

  it("项目归属：隔离会话仍归原始项目", () => {
    expect(workspaceProjectPath({ cwd: "/worktrees/x/s1", workspace: { requestedCwd: "/proj" } })).toBe("/proj");
    expect(workspaceProjectPath({ cwd: "/proj" })).toBe("/proj");
  });
});
