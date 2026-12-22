import { describe, expect, it } from "vitest";
import { continueMarkdownItem } from "../src/renderer/composer-markdown";

function atEnd(text: string) {
  return continueMarkdownItem(text, text.length, text.length);
}

describe("continueMarkdownItem", () => {
  it.each(["-", "*", "+"])("续排无序列表并保留标记 %s", (marker) => {
    const text = `${marker} first`;
    expect(atEnd(text)).toEqual({
      text: `${text}\n${marker} `,
      cursor: text.length + 1 + marker.length + 1,
    });
  });

  it("有序列表递增编号并保留缩进与分隔符", () => {
    expect(atEnd("  9) ninth")).toEqual({
      text: "  9) ninth\n  10) ",
      cursor: "  9) ninth\n  10) ".length,
    });
  });

  it("任务列表续排为未完成任务并保留缩进", () => {
    expect(atEnd("\t- [x] done")).toEqual({
      text: "\t- [x] done\n\t- [ ] ",
      cursor: "\t- [x] done\n\t- [ ] ".length,
    });
  });

  it("空任务项再按 Enter 退出列表", () => {
    const text = "before\n  - [ ] \nafter";
    const cursor = text.indexOf("\nafter");
    expect(continueMarkdownItem(text, cursor, cursor)).toEqual({
      text: "before\n  \nafter",
      cursor: "before\n  ".length,
    });
  });

  it("普通段落交给 textarea 默认换行", () => {
    expect(atEnd("plain paragraph")).toBeNull();
  });

  it("有选区时交给 textarea 默认替换行为", () => {
    expect(continueMarkdownItem("- selected", 2, 9)).toBeNull();
  });

  it("光标位于列表标记前时不接管", () => {
    expect(continueMarkdownItem("- item", 0, 0)).toBeNull();
  });
});
