import { describe, expect, it } from "vitest";
import {
  citationHref,
  linkifyStudyCitations,
  parseCitationHref,
  parseCitationToken,
} from "../src/shared/study-citation";

describe("parseCitationToken / href", () => {
  it("页与块锚点", () => {
    expect(parseCitationToken("p12")).toEqual({ page: 12 });
    expect(parseCitationToken("P3-b04")).toEqual({ page: 3, blockId: "p3-b4" });
    expect(parseCitationToken("p0")).toBeNull();
    expect(parseCitationToken("p12-x")).toBeNull();
    expect(parseCitationToken("foo")).toBeNull();
  });
  it("href 往返；非引用链接返回 null", () => {
    expect(parseCitationHref(citationHref({ page: 7, blockId: "p7-b2" }))).toEqual({ page: 7, blockId: "p7-b2" });
    expect(parseCitationHref("https://x.com")).toBeNull();
    expect(parseCitationHref("#study-cite=evil")).toBeNull();
    expect(parseCitationHref(null)).toBeNull();
  });
});

describe("linkifyStudyCitations", () => {
  it("括号页码（中英文写法）", () => {
    expect(linkifyStudyCitations("见 [p12] 与 [P.3]")).toBe("见 [p12](#study-cite=p12) 与 [P.3](#study-cite=p3)");
    expect(linkifyStudyCitations("详见[第 5 页]")).toBe("详见[第 5 页](#study-cite=p5)");
    expect(linkifyStudyCitations("【第7页】")).toBe("[第7页](#study-cite=p7)");
    expect(linkifyStudyCitations("(page 9)")).toBe("[page 9](#study-cite=p9)");
  });
  it("页码范围取首页", () => {
    expect(linkifyStudyCitations("[p12-14]")).toBe("[p12-14](#study-cite=p12)");
    expect(linkifyStudyCitations("[第3-5页]")).toBe("[第3-5页](#study-cite=p3)");
  });
  it("块锚点：裸写与带括号", () => {
    expect(linkifyStudyCitations("依据 p12-b4 所述")).toBe("依据 [p12-b4](#study-cite=p12-b4) 所述");
    expect(linkifyStudyCitations("依据 [p12-b4] 所述")).toBe("依据 [p12-b4](#study-cite=p12-b4) 所述");
  });
  it("不误伤：p-value / 普通 p5 / 单词内", () => {
    for (const s of ["the p-value is 0.05", "p5 是什么", "step12-b4x", "mp12-b4", "第5章"]) {
      expect(linkifyStudyCitations(s)).toBe(s);
    }
  });
  it("代码围栏与行内代码不动", () => {
    const md = "说明 [p3]\n\n```\n[p4] p5-b1\n```\n\n行内 `[p6]` 与 [p7]";
    expect(linkifyStudyCitations(md)).toBe(
      "说明 [p3](#study-cite=p3)\n\n```\n[p4] p5-b1\n```\n\n行内 `[p6]` 与 [p7](#study-cite=p7)",
    );
  });
  it("未闭合围栏：后续全部视为代码", () => {
    const md = "前 [p1]\n```\n[p2]";
    expect(linkifyStudyCitations(md)).toBe("前 [p1](#study-cite=p1)\n```\n[p2]");
  });
  it("已是 markdown 链接不重复处理", () => {
    expect(linkifyStudyCitations("[p12](https://x.com)")).toBe("[p12](https://x.com)");
    expect(linkifyStudyCitations("[p12-b4](https://x.com)")).toBe("[p12-b4](https://x.com)");
  });
  it("幂等", () => {
    const once = linkifyStudyCitations("见 [p12] 与 p3-b1 [第2页]");
    expect(linkifyStudyCitations(once)).toBe(once);
  });
  it("页码越界/非法不转换", () => {
    expect(linkifyStudyCitations("[p0]")).toBe("[p0]");
    expect(linkifyStudyCitations("[p123456]")).toBe("[p123456]");
  });
  it("无关文本快速返回原串", () => {
    expect(linkifyStudyCitations("")).toBe("");
    expect(linkifyStudyCitations("hello world")).toBe("hello world");
  });
});
