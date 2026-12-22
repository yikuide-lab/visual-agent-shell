// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildLoopSummary,
  LOOP_SUMMARY_SCHEMA,
  LOOP_SUMMARY_VERSION,
  parseLoopSummary,
  parseLoopSummaryJson,
  serializeLoopSummary,
} from "../src/shared/loop-summary";
import {
  buildLoopSummaryForLoop,
  executeCollabOp,
  exportLoopSummaryText,
  importLoopSummaryText,
  readImportedLoopSummary,
} from "../src/main/workflow-collab";

const SECRET = "TOP-SECRET-TOKEN";
const HOME = "/home/someone/private-project";

const input = {
  loop: {
    loopId: "loop-a",
    workflowName: "ship collab",
    status: "running" as const,
    createdAt: "2026-10-01T00:00:00.000Z",
    adminJid: "admin@desktop.local/control",
    token: SECRET,
    apiKey: SECRET,
    cwd: HOME,
    env: { SECRET },
    collabScope: {
      visibility: "project" as const,
      claim: "roster" as const,
      patch: "roster-writer" as const,
      knowledge: ["project", "team"] as const,
      token: SECRET,
      cwd: HOME,
    },
  },
  roster: {
    updatedAt: "2026-10-01T01:00:00.000Z",
    members: [
      {
        slot: "s1",
        role: "coder",
        lifecycle: "active" as const,
        jid: "peer@desktop.local/bot",
        show: "ONLINE" as const,
        joinedAt: "2026-10-01T00:30:00.000Z",
        token: SECRET,
        cwd: HOME,
      },
    ],
  },
  plan: {
    rootGoal: "ship collab",
    subtasks: [
      {
        id: "t1",
        title: "write tests",
        dependsOn: ["t0"],
        preferredRole: "coder",
        assignToJid: "peer@desktop.local/bot",
        cwd: HOME,
      },
    ],
  },
  health: {
    at: "2026-10-01T02:00:00.000Z",
    healthScore: 72,
    findings: [{ code: "peer_offline", detail: "peer paused", severity: "warn" as const, cwd: HOME }],
    actions: [{ type: "nudge_rejoin" as const, jid: "peer@desktop.local/bot", reason: "rejoin" }],
  },
};

describe("loop summary whitelist", () => {
  it("build 只输出 roster/plan/health 白名单字段", () => {
    const summary = buildLoopSummary(input as never);
    expect(summary.schema).toBe(LOOP_SUMMARY_SCHEMA);
    expect(summary.version).toBe(LOOP_SUMMARY_VERSION);
    expect(summary.loop).toMatchObject({
      loopId: "loop-a",
      workflowName: "ship collab",
      status: "running",
      adminJid: "admin@desktop.local/control",
    });
    expect(summary.roster.members[0]).toEqual({
      slot: "s1",
      role: "coder",
      lifecycle: "active",
      jid: "peer@desktop.local/bot",
      show: "ONLINE",
      joinedAt: "2026-10-01T00:30:00.000Z",
    });
    expect(summary.plan?.subtasks[0]).toEqual({
      id: "t1",
      title: "write tests",
      dependsOn: ["t0"],
      preferredRole: "coder",
      assignToJid: "peer@desktop.local/bot",
    });
    expect(summary.health?.findings[0]).toEqual({
      code: "peer_offline",
      detail: "peer paused",
      severity: "warn",
    });

    const text = serializeLoopSummary(summary);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(HOME);
    expect(text).not.toContain('"token"');
    expect(text).not.toContain('"apiKey"');
    expect(text).not.toContain('"cwd"');
    expect(text).not.toContain('"env"');
  });

  it("import 重建白名单：未知/敏感字段被剥离", () => {
    const summary = buildLoopSummary(input as never);
    const raw = JSON.parse(serializeLoopSummary(summary)) as Record<string, unknown>;
    raw.token = SECRET;
    raw.cwd = HOME;
    raw.documents = [{ path: `${HOME}/secret.md`, body: SECRET }];
    (raw.loop as Record<string, unknown>).apiKey = SECRET;
    (raw.loop as Record<string, unknown>).cwd = HOME;
    (raw.roster as Record<string, unknown>).members = [
      {
        ...((raw.roster as { members: unknown[] }).members[0] as object),
        token: SECRET,
        cwd: HOME,
        files: [`${HOME}/a.md`],
      },
    ];

    const parsed = parseLoopSummary(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const text = serializeLoopSummary(parsed.summary);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(HOME);
    expect(text).not.toContain('"files"');
    expect(parsed.summary.roster.members[0]!.slot).toBe("s1");
  });

  it("版本 / schema 不匹配时拒绝导入", () => {
    const summary = buildLoopSummary(input as never);
    expect(parseLoopSummary({ ...summary, schema: "other" })).toEqual({
      ok: false,
      error: "不是 VAS loop 摘要文件",
    });
    expect(parseLoopSummary({ ...summary, version: 99 })).toEqual({
      ok: false,
      error: "不支持的摘要版本：99",
    });
    expect(parseLoopSummaryJson("{")).toEqual({ ok: false, error: "摘要 JSON 解析失败" });
  });
});

describe("loop summary export / import roundtrip", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const newUserData = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-loop-summary-"));
    dirs.push(dir);
    return dir;
  };

  it("本机 loop → JSON → 另一台机器导入为只读视图", async () => {
    const source = newUserData();
    await executeCollabOp(source, { op: "loop.start", loopId: "loop-a", workflowName: "ship" });
    await executeCollabOp(source, {
      op: "membership.join",
      loopId: "loop-a",
      jid: "peer@desktop.local/bot",
      slot: "s1",
      role: "coder",
    });
    await executeCollabOp(source, {
      op: "peer.pause",
      loopId: "loop-a",
      jid: "peer@desktop.local/bot",
    });
    await executeCollabOp(source, { op: "plan.evaluate", loopId: "loop-a", hint: "ship it" });
    await executeCollabOp(source, { op: "healer.evaluate", loopId: "loop-a" });

    const local = buildLoopSummaryForLoop(source, "loop-a");
    expect(local?.roster.members[0]?.jid).toBe("peer@desktop.local/bot");
    expect(local?.plan?.subtasks.length).toBeGreaterThan(0);
    expect(local?.health?.healthScore).toBeLessThan(100);

    const text = exportLoopSummaryText(source, "loop-a");
    expect(text).toBeTruthy();

    const target = newUserData();
    const imported = importLoopSummaryText(target, text!);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.conflict).toBe(false);
    expect(imported.readOnly).toBe(true);

    expect(readImportedLoopSummary(target, "loop-a")).toEqual(imported.summary);
    expect(buildLoopSummaryForLoop(target, "loop-a")).toEqual(imported.summary);
    // 只读副本不会生成本机 loop/roster，因此 loop.get 仍应失败
    const got = await executeCollabOp(target, { op: "loop.get", loopId: "loop-a" });
    expect(got.ok).toBe(false);
  });

  it("loopId 冲突：保留本机 loop，导入只写只读副本", async () => {
    const source = newUserData();
    await executeCollabOp(source, { op: "loop.start", loopId: "loop-a", workflowName: "remote" });
    const text = exportLoopSummaryText(source, "loop-a")!;

    const target = newUserData();
    await executeCollabOp(target, { op: "loop.start", loopId: "loop-a", workflowName: "local" });
    const imported = importLoopSummaryText(target, text);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.conflict).toBe(true);
    expect(imported.summary.loop.workflowName).toBe("remote");

    const got = await executeCollabOp(target, { op: "loop.get", loopId: "loop-a" });
    expect(got.ok).toBe(true);
    expect(got.loop?.workflowName).toBe("local");
    expect(readImportedLoopSummary(target, "loop-a")?.loop.workflowName).toBe("remote");
  });

  it("非法 loopId / 非法 JSON 不落盘", () => {
    const target = newUserData();
    expect(importLoopSummaryText(target, "not json")).toEqual({
      ok: false,
      error: "摘要 JSON 解析失败",
    });
    const bad = importLoopSummaryText(
      target,
      JSON.stringify({
        schema: LOOP_SUMMARY_SCHEMA,
        version: LOOP_SUMMARY_VERSION,
        loop: { loopId: "../escape", workflowName: "x", status: "running", createdAt: "2026-01-01T00:00:00Z" },
      }),
    );
    expect(bad.ok).toBe(false);
    expect(fs.existsSync(path.join(target, "workflow", "collab"))).toBe(false);
  });
});
