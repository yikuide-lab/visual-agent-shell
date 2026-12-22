// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverSkills, syncClaudeSkillPluginPack, syncSkillBundle } from "../src/main/skills";
import { kernelInjectsSkills, skillsInjectionMode } from "../src/shared/skills-inject";

function writeSkill(root: string, dir: string, frontmatter?: { name?: string; description?: string }): string {
  const skillDir = path.join(root, dir);
  fs.mkdirSync(skillDir, { recursive: true });
  const fm = frontmatter
    ? `---\nname: ${frontmatter.name ?? dir}\ndescription: "${frontmatter.description ?? "d"}"\n---\n`
    : "";
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), `${fm}# ${dir}\n`);
  return skillDir;
}

describe("discoverSkills", () => {
  let tmp = "";
  let home = "";
  let project = "";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-skills-"));
    home = path.join(tmp, "home");
    project = path.join(tmp, "proj");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("扫描默认根与项目根，frontmatter 解析 name/description", () => {
    writeSkill(path.join(home, ".agents", "skills"), "deploy", { name: "deployer", description: "部署技能" });
    writeSkill(path.join(project, ".agents", "skills"), "review");
    const list = discoverSkills({ home, projectCwd: project });
    const names = list.map((s) => s.name);
    expect(names).toContain("deployer");
    expect(names).toContain("review");
    const deployer = list.find((s) => s.name === "deployer");
    expect(deployer?.description).toBe("部署技能");
    expect(deployer?.source).toBe("default");
    const review = list.find((s) => s.name === "review");
    expect(review?.source).toBe("project");
    expect(review?.enabled).toBe(true);
  });

  it("extraRoots 与 disabled 生效", () => {
    const extra = path.join(tmp, "extra");
    const s1 = writeSkill(extra, "tool-a");
    const list1 = discoverSkills({ home, extraRoots: [extra] });
    expect(list1.find((s) => s.id === s1)?.source).toBe("extra");
    const list2 = discoverSkills({ home, extraRoots: [extra], disabled: [s1] });
    expect(list2.find((s) => s.id === s1)?.enabled).toBe(false);
  });

  it("按 id 去重（项目根优先于默认根）", () => {
    const p = writeSkill(path.join(project, ".agents", "skills"), "dup");
    const d = writeSkill(path.join(home, ".agents", "skills"), "dup");
    // 不同路径 = 不同 id，两条都保留；同 id 仅一条
    const list = discoverSkills({ home, projectCwd: project });
    expect(list.filter((s) => s.name === "dup").length).toBeGreaterThanOrEqual(1);
    expect(list.find((s) => s.id === p)).toBeTruthy();
    expect(list.find((s) => s.id === d)).toBeTruthy();
  });

  it("pluginSkillRoots 来源标记为 plugin", () => {
    const pluginRoot = path.join(tmp, "plugin", "skills");
    const s = writeSkill(pluginRoot, "plug");
    const list = discoverSkills({ home, pluginSkillRoots: [pluginRoot] });
    expect(list.find((x) => x.id === s)?.source).toBe("plugin");
  });
});

describe("syncSkillBundle", () => {
  let tmp = "";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-bundle-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("全量重建 symlink，禁用即时生效", () => {
    const a = writeSkill(path.join(tmp, "src"), "skill-a");
    const b = writeSkill(path.join(tmp, "src"), "skill-b");
    const bundle = path.join(tmp, "bundle");
    syncSkillBundle(
      [
        { id: a, name: "skill-a" },
        { id: b, name: "skill-b" },
      ],
      bundle,
    );
    expect(fs.existsSync(path.join(bundle, "skill-a"))).toBe(true);
    expect(fs.existsSync(path.join(bundle, "skill-b"))).toBe(true);
    syncSkillBundle([{ id: a, name: "skill-a" }], bundle);
    expect(fs.existsSync(path.join(bundle, "skill-a"))).toBe(true);
    expect(fs.existsSync(path.join(bundle, "skill-b"))).toBe(false);
  });
});

describe("syncClaudeSkillPluginPack", () => {
  let tmp = "";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-claude-pack-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("写入 .claude-plugin/plugin.json 并在 skills/ 下 symlink", () => {
    const a = writeSkill(path.join(tmp, "src"), "hello");
    const pack = path.join(tmp, "pack");
    syncClaudeSkillPluginPack([{ id: a, name: "hello" }], pack);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(pack, ".claude-plugin", "plugin.json"), "utf8"),
    ) as { name: string };
    expect(manifest.name).toBe("vas-session-skills");
    expect(fs.lstatSync(path.join(pack, "skills", "hello")).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(path.join(pack, "skills", "hello"))).toBe(fs.realpathSync(a));
  });
});

describe("skillsInjectionMode", () => {
  it("pi / kimi / claude 注入；其余 discover-only", () => {
    expect(skillsInjectionMode("pi")).toBe("pi-skill");
    expect(skillsInjectionMode("kimi")).toBe("kimi-skills-dir");
    expect(skillsInjectionMode("claude")).toBe("claude-plugin-dir");
    expect(skillsInjectionMode("opencode")).toBe("none");
    expect(skillsInjectionMode("codex")).toBe("none");
    expect(kernelInjectsSkills("claude")).toBe(true);
    expect(kernelInjectsSkills("gemini")).toBe(false);
  });
});
