import { describe, expect, it } from "vitest";
import {
  buildLocalSkillDraft,
  buildSkillDistillPrompt,
  collectSessionResults,
  extractSkillDraft,
  slugifySkillName,
  turnOutputSummary,
} from "../src/renderer/results";
import { emptySession } from "../src/renderer/store";

/** 会话结果聚合与 Skill 蒸馏的纯函数（node 环境直测）。 */

function seedSession() {
  const s = emptySession("s1");
  s.meta = { ...s.meta, cwd: "/tmp/proj", title: "搭建落地页" };
  return s;
}

describe("collectSessionResults", () => {
  it("文件按路径合并：取最新 turnNo，曾 created 即标新建；htmlFiles 为 .html 子集", () => {
    const s = seedSession();
    s.checkpoints = [
      { turnNo: 1, ts: 1, files: [{ path: "src/a.ts", kind: "created" }, { path: "site.html", kind: "created" }] },
      { turnNo: 2, ts: 2, files: [{ path: "src/a.ts", kind: "snapshot" }, { path: "readme.md", kind: "touched" }] },
    ];
    const r = collectSessionResults(s);
    expect(r.files).toHaveLength(3);
    const a = r.files.find((f) => f.path === "src/a.ts");
    expect(a).toMatchObject({ kind: "created", turnNo: 2 });
    const rm = r.files.find((f) => f.path === "readme.md");
    expect(rm).toMatchObject({ kind: "touched", turnNo: 2 });
    expect(r.htmlFiles.map((f) => f.path)).toEqual(["site.html"]);
  });

  it("URL 提取：assistant 文本去重保序，本机地址置顶并标注 local", () => {
    const s = seedSession();
    s.items = [
      { kind: "user", text: "做个页面，http://example.com 不算（user 文本不提取）", ts: 1 },
      { kind: "assistant", text: "已启动 https://demo.example.com/app)，本地 http://localhost:3000/ 可看", ts: 2 },
      { kind: "assistant", text: "重复 http://localhost:3000/ 与 http://127.0.0.1:8080/x", ts: 3 },
    ];
    const r = collectSessionResults(s);
    expect(r.urls.map((u) => u.url)).toEqual([
      "http://localhost:3000/",
      "http://127.0.0.1:8080/x",
      "https://demo.example.com/app",
    ]);
    expect(r.urls[0].local).toBe(true);
    expect(r.urls[2].local).toBe(false);
  });
});

describe("turnOutputSummary", () => {
  it("只计最新回合的检查点文件 + 末条助手消息的链接", () => {
    const s = seedSession();
    s.checkpoints = [
      { turnNo: 1, ts: 1, files: [{ path: "a.ts", kind: "created" }] },
      { turnNo: 3, ts: 3, files: [{ path: "b.ts", kind: "snapshot" }, { path: "c.ts", kind: "touched" }] },
    ];
    s.items = [{ kind: "assistant", text: "见 http://localhost:3000/", ts: 4 }];
    expect(turnOutputSummary(s)).toEqual({ files: 2, urls: 1 });
    const empty = seedSession();
    expect(turnOutputSummary(empty)).toEqual({ files: 0, urls: 0 });
  });
});

describe("extractSkillDraft", () => {
  it("```markdown 围栏内的 frontmatter 文档被取出", () => {
    const text = "前言\n```markdown\n---\nname: foo\ndescription: bar\n---\n\n# 正文\n```\n后记";
    expect(extractSkillDraft(text)).toBe("---\nname: foo\ndescription: bar\n---\n\n# 正文");
  });

  it("无围栏但全文以 --- 开头：取全文", () => {
    const text = "---\nname: foo\n---\n\n内容";
    expect(extractSkillDraft(text)).toBe(text);
  });

  it("既无围栏也无 frontmatter：返回 null", () => {
    expect(extractSkillDraft("只是普通回复，没有草稿")).toBeNull();
    // 围栏内容不是 frontmatter 也不算
    expect(extractSkillDraft("```markdown\n# 没有 frontmatter\n```")).toBeNull();
  });
});

describe("slugifySkillName", () => {
  it("ASCII 标题转 slug；纯中文标题回落占位名", () => {
    expect(slugifySkillName("Fix Login Bug")).toBe("fix-login-bug");
    expect(slugifySkillName("搭建落地页")).toBe("session-skill");
    expect(slugifySkillName("  ")).toBe("session-skill");
  });
});

describe("buildSkillDistillPrompt / buildLocalSkillDraft", () => {
  it("蒸馏 prompt 带名称、产出清单，要求 ```markdown 围栏输出", () => {
    const s = seedSession();
    s.checkpoints = [{ turnNo: 1, ts: 1, files: [{ path: "site.html", kind: "created" }] }];
    const prompt = buildSkillDistillPrompt({
      title: s.meta.title,
      files: collectSessionResults(s).files,
      urls: [],
      scopeName: "landing-page",
    });
    expect(prompt).toContain("landing-page");
    expect(prompt).toContain("site.html");
    expect(prompt).toContain("```markdown");
  });

  it("本地兜底草稿：frontmatter 名 + 产出文件清单 + 任务要点", () => {
    const s = seedSession();
    s.checkpoints = [{ turnNo: 1, ts: 1, files: [{ path: "site.html", kind: "created" }] }];
    s.items = [{ kind: "user", text: "帮我做一个产品落地页", ts: 1 }];
    const draft = buildLocalSkillDraft(s, "landing-page");
    expect(draft.startsWith("---\nname: landing-page")).toBe(true);
    expect(draft).toContain("site.html");
    expect(draft).toContain("帮我做一个产品落地页");
    expect(draft).toContain("## 何时使用");
  });
});
