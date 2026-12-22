import { describe, expect, it } from "vitest";
import { extractFileRefs, isBinaryPath } from "../src/renderer/file-refs";

/** 工具输出文本中的文件路径提取（工具卡片「双击打开」链接）。 */

describe("extractFileRefs", () => {
  const cwd = "/home/u/proj";

  it("绝对路径：在 cwd 内时给出相对路径", () => {
    const refs = extractFileRefs("已写入 /home/u/proj/out/report.md 完成", cwd);
    expect(refs).toEqual([{ abs: "/home/u/proj/out/report.md", rel: "out/report.md" }]);
  });

  it("相对路径：按 cwd 解析为绝对路径", () => {
    const refs = extractFileRefs("created src/main/ok.ts", cwd);
    expect(refs).toEqual([{ abs: "/home/u/proj/src/main/ok.ts", rel: "src/main/ok.ts" }]);
  });

  it("cwd 外的绝对路径：rel 为 null（走系统默认应用打开）", () => {
    const refs = extractFileRefs("see /etc/nginx/nginx.conf", cwd);
    expect(refs).toEqual([{ abs: "/etc/nginx/nginx.conf", rel: null }]);
  });

  it("URL 不误判为路径", () => {
    expect(extractFileRefs("见 http://example.com/a/b.png 与 https://x.io/y.md", cwd)).toEqual([]);
  });

  it("无扩展名或单段路径不匹配", () => {
    expect(extractFileRefs("在 /tmp 下完成; README 无需处理", cwd)).toEqual([]);
  });

  it("去重并保持出现顺序，最多 8 个", () => {
    const text = Array.from({ length: 12 }, (_, i) => `wrote /home/u/proj/f${i}.md`).join("; ");
    const dup = `${text}; wrote /home/u/proj/f0.md`;
    const refs = extractFileRefs(dup, cwd);
    expect(refs).toHaveLength(8);
    expect(refs[0].rel).toBe("f0.md");
    expect(refs[7].rel).toBe("f7.md");
  });
});

describe("isBinaryPath", () => {
  it("已知二进制扩展名", () => {
    expect(isBinaryPath("/a/b/图.PNG")).toBe(true);
    expect(isBinaryPath("x/app.AppImage")).toBe(true);
  });
  it("文本或无扩展名", () => {
    expect(isBinaryPath("a/b.md")).toBe(false);
    expect(isBinaryPath("a/Makefile")).toBe(false);
  });
});
