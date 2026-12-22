import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNodeHostPlatform, resolveDefaultUserDataDir } from "../src/main/host-platform";
import { VasDaemonCore, type RpcNotificationFrame } from "../src/main/vas-daemon-core";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-daemon-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("HostPlatform & VasDaemonCore", () => {
  it("resolves VAS_USER_DATA override cleanly", () => {
    const custom = resolveDefaultUserDataDir("visual-agent-shell", { VAS_USER_DATA: "/tmp/vas-custom-dir" });
    expect(custom).toBe(path.resolve("/tmp/vas-custom-dir"));
  });

  it("handles daemon/ping, kernel/list, settings/get and mock session lifecycle", async () => {
    const userDataDir = makeTempDir();
    const projectRoot = path.resolve(__dirname, "..");
    const events: RpcNotificationFrame[] = [];
    const host = createNodeHostPlatform({
      userDataDir,
      appRoot: projectRoot,
      isPackaged: false,
    });
    const core = new VasDaemonCore(host, (note) => events.push(note));

    try {
      const ping = await core.handleRequest({ jsonrpc: "2.0", id: 1, method: "daemon/ping" });
      expect(ping.error).toBeUndefined();
      expect((ping.result as { ok: boolean; mode: string }).ok).toBe(true);
      expect((ping.result as { mode: string }).mode).toBe("vas-daemon-core");

      const kernels = await core.handleRequest({ jsonrpc: "2.0", id: 2, method: "kernel/list" });
      expect(kernels.error).toBeUndefined();
      const kernelList = kernels.result as Array<{ kernel: string; available: boolean }>;
      expect(kernelList.some((k) => k.kernel === "pi")).toBe(true);
      expect(kernelList.some((k) => k.kernel === "mock" && k.available)).toBe(true);

      const settings = await core.handleRequest({ jsonrpc: "2.0", id: 3, method: "settings/get" });
      expect(settings.error).toBeUndefined();
      expect(settings.result).toBeTruthy();

      const created = await core.handleRequest({
        jsonrpc: "2.0",
        id: 4,
        method: "session/create",
        params: { kernel: "mock", cwd: userDataDir },
      });
      expect(created.error).toBeUndefined();
      const sessionId = (created.result as { sessionId: string }).sessionId;
      expect(sessionId).toBeTruthy();

      const listed = await core.handleRequest({ jsonrpc: "2.0", id: 5, method: "session/list" });
      expect((listed.result as Array<{ sessionId: string }>).some((s) => s.sessionId === sessionId)).toBe(true);

      const permMode = await core.handleRequest({
        jsonrpc: "2.0",
        id: 6,
        method: "session/set_permission_mode",
        params: { sessionId, mode: "readonly" },
      });
      expect(permMode.error).toBeUndefined();
      expect((permMode.result as { mode: string }).mode).toBe("readonly");

      const closed = await core.handleRequest({
        jsonrpc: "2.0",
        id: 7,
        method: "session/close",
        params: { sessionId },
      });
      expect(closed.error).toBeUndefined();
      expect(events.length).toBeGreaterThan(0);
    } finally {
      await core.dispose();
    }
  });

  it("handles fs, notes, workflow, settings/set and cockpit/summary RPCs", async () => {
    const userDataDir = makeTempDir();
    const workDir = makeTempDir();
    fs.writeFileSync(path.join(workDir, "hello.txt"), "hello vas gpui", "utf8");
    fs.mkdirSync(path.join(workDir, ".vca", "workflows"), { recursive: true });
    fs.writeFileSync(
      path.join(workDir, ".vca", "workflows", "demo.yaml"),
      "apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: demo\n",
      "utf8",
    );

    const host = createNodeHostPlatform({
      userDataDir,
      appRoot: path.resolve(__dirname, ".."),
      isPackaged: false,
    });
    const core = new VasDaemonCore(host, () => {});

    try {
      const entries = await core.handleRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "fs/list_dir",
        params: { cwd: workDir },
      });
      expect(entries.error).toBeUndefined();
      expect((entries.result as Array<{ name: string }>).some((e) => e.name === "hello.txt")).toBe(true);

      const file = await core.handleRequest({
        jsonrpc: "2.0",
        id: 11,
        method: "fs/read_file",
        params: { cwd: workDir, relPath: "hello.txt" },
      });
      expect(file.error).toBeUndefined();
      expect((file.result as { content: string }).content).toBe("hello vas gpui");

      const writeRes = await core.handleRequest({
        jsonrpc: "2.0",
        id: 12,
        method: "notes/write",
        params: { cwd: workDir, name: "plan.md", content: "# GPUI Plan" },
      });
      expect(writeRes.error).toBeUndefined();

      const notes = await core.handleRequest({
        jsonrpc: "2.0",
        id: 13,
        method: "notes/list",
        params: { cwd: workDir },
      });
      expect((notes.result as Array<{ name: string }>).some((n) => n.name === "plan.md")).toBe(true);

      const noteBody = await core.handleRequest({
        jsonrpc: "2.0",
        id: 14,
        method: "notes/read",
        params: { cwd: workDir, name: "plan.md" },
      });
      expect((noteBody.result as { content: string }).content).toBe("# GPUI Plan");

      const wfList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 15,
        method: "workflow/list",
        params: { cwd: workDir },
      });
      expect((wfList.result as Array<{ name: string; scope: string }>).some((w) => w.name === "demo" && w.scope === "project")).toBe(true);

      const wfRead = await core.handleRequest({
        jsonrpc: "2.0",
        id: 16,
        method: "workflow/read",
        params: { cwd: workDir, scope: "project", name: "demo" },
      });
      expect((wfRead.result as { content: string }).content).toContain("name: demo");

      const cockpit = await core.handleRequest({
        jsonrpc: "2.0",
        id: 17,
        method: "cockpit/summary",
      });
      expect(cockpit.error).toBeUndefined();
      expect((cockpit.result as { cpuCount: number }).cpuCount).toBeGreaterThan(0);

      // Workflow write + templates
      const wfWrite = await core.handleRequest({
        jsonrpc: "2.0",
        id: 18,
        method: "workflow/write",
        params: {
          cwd: workDir,
          scope: "project",
          name: "edited",
          content: "apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: edited\n",
        },
      });
      expect(wfWrite.error).toBeUndefined();
      const wfTemplates = await core.handleRequest({
        jsonrpc: "2.0",
        id: 19,
        method: "workflow/templates",
      });
      expect(wfTemplates.error).toBeUndefined();
      expect(Array.isArray(wfTemplates.result)).toBe(true);

      // Knowledge CRUD + search
      const kbUpsert = await core.handleRequest({
        jsonrpc: "2.0",
        id: 20,
        method: "knowledge/upsert",
        params: {
          cwd: workDir,
          scope: "project",
          title: "GPUI 架构说明",
          content: "VAS GPUI 使用 Kuddev/gpui-component 并通过 vas-daemon 复用全部内核能力。",
        },
      });
      expect(kbUpsert.error).toBeUndefined();
      const docId = (kbUpsert.result as { id: string }).id;
      const kbList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 21,
        method: "knowledge/list",
        params: { cwd: workDir, scope: "project" },
      });
      expect((kbList.result as Array<{ id: string }>).some((d) => d.id === docId)).toBe(true);
      const kbSearch = await core.handleRequest({
        jsonrpc: "2.0",
        id: 22,
        method: "knowledge/search",
        params: { cwd: workDir, query: "gpui-component", scope: "project" },
      });
      expect(kbSearch.error).toBeUndefined();
      expect((kbSearch.result as { hits: unknown[] }).hits.length).toBeGreaterThan(0);
      const kbDel = await core.handleRequest({
        jsonrpc: "2.0",
        id: 23,
        method: "knowledge/delete",
        params: { cwd: workDir, scope: "project", id: docId },
      });
      expect((kbDel.result as { deleted: boolean }).deleted).toBe(true);

      // Study files scan
      fs.writeFileSync(path.join(workDir, "paper.md"), "# Study Paper", "utf8");
      const study = await core.handleRequest({
        jsonrpc: "2.0",
        id: 24,
        method: "study/list_files",
        params: { cwd: workDir },
      });
      expect(study.error).toBeUndefined();
      expect(
        (study.result as { files: Array<{ name: string }> }).files.some((f) => f.name === "paper.md"),
      ).toBe(true);

      // Built-in shell console
      const shellRes = await core.handleRequest({
        jsonrpc: "2.0",
        id: 25,
        method: "shell/exec",
        params: { consoleId: "test-term", cwd: workDir, command: "pwd" },
      });
      expect(shellRes.error).toBeUndefined();

      // Skills list & toggle
      fs.mkdirSync(path.join(workDir, ".agents", "skills", "demo-skill"), { recursive: true });
      fs.writeFileSync(
        path.join(workDir, ".agents", "skills", "demo-skill", "SKILL.md"),
        "---\nname: demo-skill\ndescription: test skill\n---\n# Demo\n",
        "utf8",
      );
      const skillsList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 26,
        method: "skills/list",
        params: { cwd: workDir },
      });
      expect(skillsList.error).toBeUndefined();
      const foundSkill = (skillsList.result as Array<{ id: string; name: string; enabled: boolean }>).find(
        (s) => s.name === "demo-skill",
      );
      expect(foundSkill?.enabled).toBe(true);

      const toggled = await core.handleRequest({
        jsonrpc: "2.0",
        id: 27,
        method: "skills/toggle",
        params: { cwd: workDir, id: foundSkill!.id, enabled: false },
      });
      expect(toggled.error).toBeUndefined();
      const afterToggle = (toggled.result as Array<{ id: string; enabled: boolean }>).find(
        (s) => s.id === foundSkill!.id,
      );
      expect(afterToggle?.enabled).toBe(false);

      // Theme persistence & Checkpoints list
      const themeSet = await core.handleRequest({
        jsonrpc: "2.0",
        id: 28,
        method: "settings/set",
        params: { ui: { theme: "breeze" } },
      });
      expect(themeSet.error).toBeUndefined();
      expect((themeSet.result as { ui?: { theme?: string } }).ui?.theme).toBe("breeze");

      const cpList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 29,
        method: "checkpoints/list",
        params: { sessionId: "s-demo", cwd: workDir },
      });
      expect(cpList.error).toBeUndefined();
      expect(Array.isArray(cpList.result)).toBe(true);

      // Delete archive (non-existent returns ok or handled cleanly)
      const delArch = await core.handleRequest({
        jsonrpc: "2.0",
        id: 30,
        method: "session/delete_archive",
        params: { sessionId: "non-existent-session" },
      });
      expect(delArch.error).toBeUndefined();

      // Study note persistence
      const savedNote = await core.handleRequest({
        jsonrpc: "2.0",
        id: 31,
        method: "study/save_note",
        params: { relPath: "README.md", note: "关键研读要点" },
      });
      expect(savedNote.error).toBeUndefined();
      const loadedNote = await core.handleRequest({
        jsonrpc: "2.0",
        id: 32,
        method: "study/get_note",
        params: { relPath: "README.md" },
      });
      expect(loadedNote.error).toBeUndefined();
      expect((loadedNote.result as { note?: string }).note).toBe("关键研读要点");

      // RPCs: git/diff, session/raw_log, workspace/stats, trash/list, audit/recent, workflow/copy_to_project & delete
      const gitDiff = await core.handleRequest({
        jsonrpc: "2.0",
        id: 33,
        method: "git/diff",
        params: { cwd: workDir },
      });
      expect(gitDiff.error).toBeUndefined();
      expect(typeof (gitDiff.result as { diff?: string }).diff).toBe("string");

      const rawLog = await core.handleRequest({
        jsonrpc: "2.0",
        id: 34,
        method: "session/raw_log",
        params: { sessionId: "non-existent-session" },
      });
      expect(rawLog.error).toBeUndefined();
      expect(Array.isArray((rawLog.result as { lines?: unknown[] }).lines)).toBe(true);

      const wsStats = await core.handleRequest({
        jsonrpc: "2.0",
        id: 35,
        method: "workspace/stats",
      });
      expect(wsStats.error).toBeUndefined();
      expect(wsStats.result).toBeTruthy();

      const trashList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 36,
        method: "trash/list",
      });
      expect(trashList.error).toBeUndefined();
      expect(Array.isArray(trashList.result)).toBe(true);

      const auditRecent = await core.handleRequest({
        jsonrpc: "2.0",
        id: 37,
        method: "audit/recent",
        params: { limit: 20 },
      });
      expect(auditRecent.error).toBeUndefined();
      expect(Array.isArray(auditRecent.result)).toBe(true);

      const wfGlobalWrite = await core.handleRequest({
        jsonrpc: "2.0",
        id: 38,
        method: "workflow/write",
        params: {
          cwd: workDir,
          scope: "global",
          name: "shared-flow",
          content: "apiVersion: workflow-wise/v1\nkind: Workflow\nmetadata:\n  name: shared-flow\n",
        },
      });
      expect(wfGlobalWrite.error).toBeUndefined();

      const wfCopy = await core.handleRequest({
        jsonrpc: "2.0",
        id: 39,
        method: "workflow/copy_to_project",
        params: { cwd: workDir, name: "shared-flow" },
      });
      expect(wfCopy.error).toBeUndefined();

      const wfDel = await core.handleRequest({
        jsonrpc: "2.0",
        id: 40,
        method: "workflow/delete",
        params: { cwd: workDir, scope: "project", name: "shared-flow" },
      });
      expect(wfDel.error).toBeUndefined();

      // Automation CRUD
      const autoSave = await core.handleRequest({
        jsonrpc: "2.0",
        id: 41,
        method: "automation/save",
        params: {
          rule: {
            name: "测试巡检",
            cwd: workDir,
            prompt: "检查项目状态",
            schedule: { kind: "manual" },
            enabled: true,
          },
        },
      });
      expect(autoSave.error).toBeUndefined();
      const savedRules = (autoSave.result as { rules: Array<{ id: string; name: string }> }).rules;
      expect(savedRules.some((r) => r.name === "测试巡检")).toBe(true);
      const autoDel = await core.handleRequest({
        jsonrpc: "2.0",
        id: 42,
        method: "automation/delete",
        params: { id: savedRules[0].id },
      });
      expect(autoDel.error).toBeUndefined();

      // VAS Agent personas & history
      const personas = await core.handleRequest({
        jsonrpc: "2.0",
        id: 43,
        method: "vas_agent/list_personas",
      });
      expect(personas.error).toBeUndefined();
      expect((personas.result as { personas: unknown[] }).personas.length).toBeGreaterThan(0);

      const vaHist = await core.handleRequest({
        jsonrpc: "2.0",
        id: 44,
        method: "vas_agent/history",
        params: { mode: "chat" },
      });
      expect(vaHist.error).toBeUndefined();

      // Worktree list
      const wtList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 45,
        method: "worktree/list",
        params: { cwd: workDir },
      });
      expect(wtList.error).toBeUndefined();
      expect(Array.isArray(wtList.result)).toBe(true);

      // Plugins list & Skill create
      const pluginsList = await core.handleRequest({
        jsonrpc: "2.0",
        id: 46,
        method: "plugins/list",
      });
      expect(pluginsList.error).toBeUndefined();
      expect(Array.isArray(pluginsList.result)).toBe(true);

      const skillCreate = await core.handleRequest({
        jsonrpc: "2.0",
        id: 47,
        method: "skills/create",
        params: { cwd: workDir, name: "quick-check", description: "快速巡检技能" },
      });
      expect(skillCreate.error).toBeUndefined();
      expect((skillCreate.result as { ok: boolean }).ok).toBe(true);

      // Knowledge stats
      const kbStats = await core.handleRequest({
        jsonrpc: "2.0",
        id: 48,
        method: "knowledge/stats",
        params: { cwd: workDir },
      });
      expect(kbStats.error).toBeUndefined();
      expect(typeof (kbStats.result as { totalDocs: number }).totalDocs).toBe("number");

      // Study bookmarks & translate fallback
      const bmSave = await core.handleRequest({
        jsonrpc: "2.0",
        id: 49,
        method: "study/save_bookmarks",
        params: {
          relPath: "paper.md",
          bookmarks: [{ id: "bm-1", location: "p.3", label: "核心结论" }],
        },
      });
      expect(bmSave.error).toBeUndefined();
      const bmGet = await core.handleRequest({
        jsonrpc: "2.0",
        id: 50,
        method: "study/get_bookmarks",
        params: { relPath: "paper.md" },
      });
      expect((bmGet.result as { bookmarks: Array<{ label: string }> }).bookmarks[0]?.label).toBe("核心结论");

      // Cockpit issues scan
      const issuesRes = await core.handleRequest({
        jsonrpc: "2.0",
        id: 51,
        method: "cockpit/issues",
        params: { cwd: workDir },
      });
      expect(issuesRes.error).toBeUndefined();
      expect(Array.isArray((issuesRes.result as { issues: unknown[] }).issues)).toBe(true);
    } finally {
      await core.dispose();
    }
  });
});
