// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseBdIssues, readInteractions } from "../src/main/task-query";

/** 数据层：bd list --json 容错解析 + interactions 尾读。 */

const tmpDirs: string[] = [];
function mkProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-bd-"));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("parseBdIssues", () => {
  it("标准字段映射 + 容错（坏行/缺 id 跳过、上限截断）", () => {
    const raw = JSON.stringify([
      { id: "task-1", title: "任务一", status: "open", priority: 1, owner: "a", created_at: "2026-09-28T10:00:00Z", updated_at: "2026-09-28T11:00:00Z" },
      { id: "task-2", status: "in-progress" }, // 缺 title/priority → 兜底
      { title: "无 id" }, // 跳过
      "not-an-object", // 跳过
    ]);
    const out = parseBdIssues(raw);
    expect(out.length).toBe(2);
    expect(out[0]).toMatchObject({ id: "task-1", title: "任务一", status: "open", priority: 1 });
    expect(out[1]).toMatchObject({ id: "task-2", title: "task-2", priority: 2 });
  });

  it("非法 JSON 返回空数组", () => {
    expect(parseBdIssues("not-json")).toEqual([]);
  });
});

describe("readInteractions", () => {
  it("读 .beads/interactions.jsonl 尾部并倒序", () => {
    const cwd = mkProject();
    fs.mkdirSync(path.join(cwd, ".beads"));
    fs.writeFileSync(
      path.join(cwd, ".beads", "interactions.jsonl"),
      [
        JSON.stringify({ created_at: "2026-09-28T01:00:00Z", actor: "甲", issue_id: "i-1", extra: { field: "status", old_value: "open", new_value: "closed" } }),
        "{broken",
        JSON.stringify({ created_at: "2026-09-28T02:00:00Z", actor: "乙", issue_id: "i-2", extra: { field: "priority", old_value: "2", new_value: "1" } }),
      ].join("\n") + "\n",
    );
    const out = readInteractions(cwd);
    expect(out.length).toBe(2);
    expect(out[0]).toMatchObject({ actor: "乙", issueId: "i-2", field: "priority", from: "2", to: "1" });
  });

  it("无文件返回空", () => {
    expect(readInteractions(mkProject())).toEqual([]);
  });
});
