import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSkill } from "../src/main/skills";

/** createSkill（主进程）：会话蒸馏产物写入 .agents/skills/<name>/SKILL.md。 */

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-skill-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("createSkill", () => {
  it("project 范围写入 <cwd>/.agents/skills/<name>/SKILL.md", () => {
    const cwd = path.join(tmp, "proj");
    fs.mkdirSync(cwd, { recursive: true });
    const r = createSkill({ scope: "project", cwd, name: "my-skill", content: "---\nname: my-skill\n---\n", home: tmp });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(path.join(cwd, ".agents", "skills", "my-skill", "SKILL.md"));
    expect(fs.readFileSync(r.path!, "utf8")).toContain("name: my-skill");
  });

  it("global 范围写入 <home>/.agents/skills/<name>/SKILL.md", () => {
    const r = createSkill({ scope: "global", name: "g-skill", content: "x", home: tmp });
    expect(r.ok).toBe(true);
    expect(r.path).toBe(path.join(tmp, ".agents", "skills", "g-skill", "SKILL.md"));
  });

  it("非法名称拒绝（路径穿越/空/含分隔符）", () => {
    for (const name of ["../escape", "a/b", "", ".", "a b", "x".repeat(65)]) {
      const r = createSkill({ scope: "global", name, content: "x", home: tmp });
      expect(r.ok, `name=${JSON.stringify(name)}`).toBe(false);
    }
    expect(fs.existsSync(path.join(tmp, ".agents"))).toBe(false);
  });

  it("project 范围缺 cwd 报错", () => {
    const r = createSkill({ scope: "project", name: "ok-name", content: "x", home: tmp });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("项目目录");
  });

  it("同名已存在：报错不覆盖", () => {
    const first = createSkill({ scope: "global", name: "dup", content: "v1", home: tmp });
    expect(first.ok).toBe(true);
    const second = createSkill({ scope: "global", name: "dup", content: "v2", home: tmp });
    expect(second.ok).toBe(false);
    expect(second.error).toContain("已存在");
    expect(fs.readFileSync(first.path!, "utf8")).toBe("v1");
  });
});
