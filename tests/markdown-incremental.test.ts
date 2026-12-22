// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  renderMarkdown,
  renderMarkdownStreaming,
  type MarkdownStreamCache,
} from "../src/renderer/markdown";

/**
 * 流式增量渲染：块级缓存 + 尾部重渲。
 * 规则：
 * - 已闭合单元（含完整围栏代码块）渲染结果稳定，可跨 tick 复用；
 * - 尾部单元（最后一个，或未闭合围栏区）每 tick 重渲；
 * - 普通文本（无松散列表等跨块耦合）下，增量输出与全文渲染一致；
 * - 流式期间追加不回改前缀缓存内容（缓存命中不重渲染）。
 */

function newCache(): MarkdownStreamCache {
  return { units: [], htmls: [] };
}

/** 模拟逐块追加的流（每次追加一个片段），返回最终 html 与缓存 */
function streamIncremental(chunks: string[]): { html: string; cache: MarkdownStreamCache } {
  const cache = newCache();
  let text = "";
  let html = "";
  for (const chunk of chunks) {
    text += chunk;
    html = renderMarkdownStreaming(text, cache);
  }
  return { html, cache };
}

describe("renderMarkdownStreaming 增量渲染", () => {
  it("段落/标题/列表：逐段追加的增量输出与全文渲染一致", () => {
    const chunks = [
      "# 标题\n\n",
      "第一段文字。\n\n",
      "- 项目 A\n- 项目 B\n\n",
      "第二段**加粗**与 `code`。\n",
    ];
    const { html } = streamIncremental(chunks);
    const full = renderMarkdown(chunks.join(""));
    expect(html).toBe(full);
  });

  it("已闭合围栏代码块：闭合后转入缓存，前缀 html 不再变化", () => {
    const cache = newCache();
    const text1 = "前置段落。\n\n```ts\nconst a = 1;\n```\n\n";
    const html1 = renderMarkdownStreaming(text1, cache);
    expect(html1).toContain("<pre");
    // 尾部空块让"段落 + 已闭合围栏"都转入稳定缓存
    expect(cache.htmls.length).toBe(2);
    const prefixHtmls = [...cache.htmls];

    // 追加新段落：前缀缓存原样复用（引用与内容都不变）
    const html2 = renderMarkdownStreaming(text1 + "之后一段。", cache);
    expect(cache.htmls[0]).toBe(prefixHtmls[0]);
    expect(cache.htmls[1]).toBe(prefixHtmls[1]);

    // 增量与全文渲染一致（闭合代码块归属稳定单元）
    expect(html2).toBe(renderMarkdown(text1 + "之后一段。"));
  });

  it("未闭合围栏：块内容进入尾部，闭合后增量结果收敛为全文渲染", () => {
    const cache = newCache();
    const before = "说明：\n\n";
    let text = before + "```ts\nconst x = 1;\n";
    renderMarkdownStreaming(text, cache);
    // 未闭合围栏仍在尾部：不进入缓存
    expect(cache.units.join("")).not.toContain("const x");

    text = before + "```ts\nconst x = 1;\nconst y = 2;\n```\n\n";
    let html = renderMarkdownStreaming(text, cache);
    // 闭合后：增量输出与全文渲染一致
    expect(html).toBe(renderMarkdown(text));

    // 再追加正文，前缀（含代码块）保持缓存
    text += "收尾段落。";
    html = renderMarkdownStreaming(text, cache);
    expect(html).toBe(renderMarkdown(text));
  });

  it("围栏内空行不拆单元：块内空行段不会被漏出为正文", () => {
    const cache = newCache();
    const text = "```\nline1\n\nline2\n```\n\n尾巴。";
    const inc = renderMarkdownStreaming(text, cache);
    const full = renderMarkdown(text);
    expect(inc).toBe(full);
    expect(inc).toContain("line1");
    expect(inc).toContain("line2");
  });

  it("列表项内的缩进围栏（4 空格）含空行：整体成一个单元，增量与全文一致", () => {
    const chunks = [
      "步骤：\n\n",
      "1. 运行：\n\n    ```bash\n    a\n\n    b\n    ```\n\n",
      "完成。",
    ];
    const { html } = streamIncremental(chunks);
    const full = renderMarkdown(chunks.join(""));
    expect(html).toBe(full);
    expect(html).toContain("a");
    expect(html).toContain("b");
  });

  it("文本回退/改写：缓存失配后截断重渲，输出仍正确", () => {
    const cache = newCache();
    renderMarkdownStreaming("AAA\n\nBBB\n\nCCC", cache);
    // 模拟重写（如回滚后重放）：前两段改掉
    const html = renderMarkdownStreaming("XXX\n\nYYY\n\nCCC", cache);
    expect(html).toBe(renderMarkdown("XXX\n\nYYY\n\nCCC"));
  });

  it("无空行的单块文本：退化为尾部全量重渲，输出正确", () => {
    const cache = newCache();
    const html = renderMarkdownStreaming("一行还在增长的文字", cache);
    expect(html).toBe(renderMarkdown("一行还在增长的文字"));
  });

  it("空文本：输出为空", () => {
    const cache = newCache();
    expect(renderMarkdownStreaming("", cache)).toBe("");
  });
});
