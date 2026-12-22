// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { beginTurn, noteWrite, rewind, listCheckpoints, resetForTest } from "../src/main/checkpoints";

/** 真 git 仓库场景下的 checkpoint 回滚完整闭环演练（无 git 时跳过）。 */

const hasGit = (() => {
  try {
    execSync("git --version", { encoding: "utf8", stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
})();

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe.skipIf(!hasGit)("真仓库回滚演练", () => {
  let cwd: string;

  beforeAll(() => {
    resetForTest();
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vca-m3-git-"));
    tmpDirs.push(cwd);
    // 初始化 git 仓库
    execSync("git init -q && git config user.email test@test && git config user.name test", { cwd });
    fs.writeFileSync(path.join(cwd, "src.ts"), "const x = 1;");
    fs.writeFileSync(path.join(cwd, "README.md"), "# test");
    execSync("git add . && git commit -qm init", { cwd });
  });

  it("第 1 回合：agent 修改两文件（一有一无）→ 快照 → 回滚恢复", () => {
    beginTurn("m3", cwd, 1);
    noteWrite("m3", cwd, "src.ts");       // 已有文件 → snapshot
    noteWrite("m3", cwd, "new-file.ts");   // 新文件 → created

    // 模拟 agent 写入
    fs.writeFileSync(path.join(cwd, "src.ts"), "const x = 999;");
    fs.writeFileSync(path.join(cwd, "new-file.ts"), "created by agent");

    // 验证快照记录
    const turns = listCheckpoints("m3", cwd);
    expect(turns.length).toBe(1);
    const kinds = Object.fromEntries(turns[0].files.map((f) => [f.path, f.kind]));
    expect(kinds["src.ts"]).toBe("snapshot");
    expect(kinds["new-file.ts"]).toBe("created");

    // 回滚
    const r = rewind("m3", cwd, 1);
    expect(r.restored).toEqual(["src.ts"]);
    expect(r.deleted).toEqual(["new-file.ts"]);
    expect(fs.readFileSync(path.join(cwd, "src.ts"), "utf8")).toBe("const x = 1;");
    expect(fs.existsSync(path.join(cwd, "new-file.ts"))).toBe(false);

    // git 状态：src.ts 无 diff（恢复到写前内容），new-file.ts 已删；.vca/ 是壳的快照存储（正常未跟踪）
    const status = execSync("git status --porcelain", { cwd, encoding: "utf8" }).trim();
    expect(status).toBe("?? .vca/");
  });

  it("第 2 回合：多回合场景 → 回滚到第 1 回合末（第 2 回合前）", () => {
    beginTurn("m3", cwd, 2);
    noteWrite("m3", cwd, "src.ts");
    fs.writeFileSync(path.join(cwd, "src.ts"), "const x = 2;");
    beginTurn("m3", cwd, 3);
    noteWrite("m3", cwd, "src.ts");
    fs.writeFileSync(path.join(cwd, "src.ts"), "const x = 3;");

    // 回滚到第 2 回合前（恢复第 1 回合结束时 = 第 2 回合写前内容 x=1）
    const r = rewind("m3", cwd, 2);
    expect(r.restored).toEqual(["src.ts"]);
    expect(fs.readFileSync(path.join(cwd, "src.ts"), "utf8")).toBe("const x = 1;");
  });

  it("git 工作区在全部回滚后回到干净状态（仅 .vca/ 快照目录）", () => {
    const status = execSync("git status --porcelain", { cwd, encoding: "utf8" }).trim();
    expect(status).toBe("?? .vca/"); // 跟踪文件全干净，仅 .vca/（建议 .gitignore）
  });
});
