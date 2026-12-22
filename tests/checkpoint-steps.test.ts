// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  beginTurn,
  listCheckpoints,
  noteToolTouched,
  noteWrite,
  resetForTest,
  MAX_STEPS_PER_TURN,
} from "../src/main/checkpoints";

const tmpDirs: string[] = [];
function mkProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-cpstep-"));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
beforeEach(() => resetForTest());

describe("检查点工具步簿记（期 2）", () => {
  it("noteWrite 带 toolCallId 时把写集挂到工具步上", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "old");
    beginTurn("s-step", cwd, 1);
    noteWrite("s-step", cwd, "a.ts", { id: "tool-1", name: "Edit", kind: "edit" });

    const turns = listCheckpoints("s-step", cwd);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.files).toEqual([{ path: "a.ts", kind: "snapshot" }]);
    expect(turns[0]!.steps).toEqual([
      { id: "tool-1", name: "Edit", kind: "edit", ts: expect.any(Number), files: [{ path: "a.ts", kind: "snapshot" }] },
    ]);
  });

  it("同一文件被两个工具步触碰：写前快照只保留首份，两步都记写集", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "old");
    beginTurn("s-two", cwd, 1);
    noteWrite("s-two", cwd, "a.ts", { id: "tool-1", name: "Edit" });
    fs.writeFileSync(path.join(cwd, "a.ts"), "changed");
    noteWrite("s-two", cwd, "a.ts", { id: "tool-2", name: "Edit" });

    const turn = listCheckpoints("s-two", cwd)[0]!;
    expect(turn.files).toEqual([{ path: "a.ts", kind: "snapshot" }]);
    expect(turn.steps?.map((s) => s.id)).toEqual(["tool-1", "tool-2"]);
    expect(fs.readFileSync(path.join(cwd, ".vca", "checkpoints", "s-two", "1", "a.ts"), "utf8")).toBe("old");
  });

  it("拿不到 toolCallId 时退回回合级写集，不伪造工具步", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "b.ts"), "b");
    beginTurn("s-noid", cwd, 1);
    noteWrite("s-noid", cwd, "b.ts");
    noteToolTouched("s-noid", cwd, "c.ts", { name: "Bash" });

    const turn = listCheckpoints("s-noid", cwd)[0]!;
    expect(turn.files.length).toBe(2);
    expect(turn.steps).toBeUndefined();
  });

  it("touched 登记同样带工具步（诚实标注不可恢复）", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "big.bin"), "x");
    beginTurn("s-touch", cwd, 1);
    noteToolTouched("s-touch", cwd, "big.bin", { id: "tool-bash", name: "Bash", kind: "execute" });
    const turn = listCheckpoints("s-touch", cwd)[0]!;
    expect(turn.files).toEqual([{ path: "big.bin", kind: "touched" }]);
    expect(turn.steps?.[0]?.files).toEqual([{ path: "big.bin", kind: "touched" }]);
  });

  it("工具步数有上限，超限后不再膨胀 manifest", () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "f.txt"), "x");
    beginTurn("s-cap", cwd, 1);
    for (let i = 0; i < MAX_STEPS_PER_TURN + 5; i += 1) {
      noteWrite("s-cap", cwd, "f.txt", { id: `tool-${i}` });
    }
    const turn = listCheckpoints("s-cap", cwd)[0]!;
    expect(turn.steps?.length).toBe(MAX_STEPS_PER_TURN);
  });

  it("manifest 重新加载后工具步仍在（落盘格式兼容）", async () => {
    const cwd = mkProject();
    fs.writeFileSync(path.join(cwd, "a.ts"), "old");
    beginTurn("s-persist", cwd, 1);
    noteWrite("s-persist", cwd, "a.ts", { id: "tool-p", name: "Edit" });
    // 等防抖落盘
    await new Promise((r) => setTimeout(r, 350));
    resetForTest();
    const reloaded = listCheckpoints("s-persist", cwd);
    expect(reloaded[0]!.steps?.[0]?.id).toBe("tool-p");
  });
});
