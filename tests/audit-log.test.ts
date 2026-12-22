// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendAudit, initAuditLog, readRecentAudit } from "../src/main/audit-log";

const tmpDirs: string[] = [];
function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-audit-"));
  tmpDirs.push(dir);
  return path.join(dir, "audit-log.jsonl");
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  initAuditLog(tmpFile());
});

describe("audit-log（权限审计）", () => {
  it("未初始化时静默停用", () => {
    initAuditLog(path.join(os.tmpdir(), "nonexistent-dir-xyz", "audit.jsonl"));
    // initAuditLog 只登记路径；写入失败 fail-open，不抛错
    expect(() =>
      appendAudit({ ts: 1, kind: "permission.requested", sessionId: "s", title: "t" }),
    ).not.toThrow();
  });

  it("追加与读取（时间倒序，跳过损坏行）", () => {
    const file = tmpFile();
    initAuditLog(file);
    appendAudit({ ts: 1, kind: "permission.requested", sessionId: "s1", title: "编辑 a.ts", detail: "允许 / 拒绝" });
    appendAudit({ ts: 2, kind: "permission.resolved", sessionId: "s1", title: "acp:1", detail: "allow_once" });
    fs.appendFileSync(file, "{broken line\n");
    appendAudit({ ts: 3, kind: "permission.requested", sessionId: "s2", title: "执行命令" });

    const entries = readRecentAudit(10);
    expect(entries.length).toBe(3);
    expect(entries[0]).toMatchObject({ ts: 3, title: "执行命令" });
    expect(entries[1]).toMatchObject({ kind: "permission.resolved", detail: "allow_once" });
    expect(entries[2]).toMatchObject({ sessionId: "s1", title: "编辑 a.ts" });
    expect(readRecentAudit(2).length).toBe(2);
  });

  it("插件生命周期 kind 可追加与读取", () => {
    const file = tmpFile();
    initAuditLog(file);
    appendAudit({
      ts: 10,
      kind: "plugin.installed",
      sessionId: "settings",
      title: "demo-plugin",
      detail: "v1.0.0 skills=1 mcp=0",
    });
    appendAudit({ ts: 11, kind: "plugin.disabled", sessionId: "settings", title: "demo-plugin", detail: "disabled" });
    appendAudit({ ts: 12, kind: "plugin.uninstalled", sessionId: "settings", title: "demo-plugin" });
    const entries = readRecentAudit(10);
    expect(entries.map((e) => e.kind)).toEqual([
      "plugin.uninstalled",
      "plugin.disabled",
      "plugin.installed",
    ]);
  });

  it("超限时滚动保留后半段", () => {
    const file = tmpFile();
    initAuditLog(file);
    // 触发按大小滚动（阈值 256KB）：每条 ~120B，3000 条 > 360KB，跨阈值时行数 >2000
    for (let i = 0; i < 3000; i++) {
      appendAudit({
        ts: i,
        kind: "permission.requested",
        sessionId: "s-roll",
        title: `padding-padding-padding-padding-padding-${i}`,
      });
    }
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    // 滚动发生在跨过大小阈值且行数 >2000 时：之后继续追加不再触发（未再超限）
    expect(lines.length).toBeLessThan(2000);
    // 保留的是最新段
    const first = JSON.parse(lines[0]) as { ts: number };
    expect(first.ts).toBeGreaterThan(1000);
  });
});
