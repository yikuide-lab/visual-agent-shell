// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarkdownBubble } from "../src/renderer/components/ChatView";
import { useStore } from "../src/renderer/store";

const READER = { paths: ["/a.pdf"], jobIds: [], activePath: "/a.pdf", docId: null, identifier: null };

beforeEach(() => {
  useStore.setState({ studyReader: { ...READER }, studyHomeOpen: false });
});
afterEach(cleanup);

describe("助读回答引用点击", () => {
  it("studyCitations：引用渲染成链接，点击后切回研读并写入跳转请求", () => {
    const { container } = render(<MarkdownBubble text={"依据 [p12] 与 p3-b2。"} studyCitations />);
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]!.getAttribute("href")).toBe("#study-cite=p12");

    fireEvent.click(links[1]!);
    const st = useStore.getState();
    expect(st.studyHomeOpen).toBe(true);
    expect(st.studyReader.jump).toMatchObject({ page: 3, blockId: "p3-b2" });

    fireEvent.click(links[0]!);
    expect(useStore.getState().studyReader.jump).toMatchObject({ page: 12 });
    expect(useStore.getState().studyReader.jump?.blockId).toBeUndefined();
  });

  it("每次点击的 nonce 不同（同页重复点击也能再次触发）", () => {
    const { container } = render(<MarkdownBubble text="见 [p5]" studyCitations />);
    const a = container.querySelector("a")!;
    fireEvent.click(a);
    const n1 = useStore.getState().studyReader.jump!.nonce;
    fireEvent.click(a);
    expect(useStore.getState().studyReader.jump!.nonce).not.toBe(n1);
  });

  it("非助读会话：引用保持纯文本，不生成链接", () => {
    const { container } = render(<MarkdownBubble text="见 [p12]" />);
    expect(container.querySelector("a")).toBeNull();
    expect(screen.getByText(/\[p12\]/)).toBeTruthy();
  });

  it("没有研读上下文时点击不产生跳转", () => {
    useStore.setState({
      studyReader: { paths: [], jobIds: [], activePath: null, docId: null, identifier: null },
    });
    const { container } = render(<MarkdownBubble text="见 [p12]" studyCitations />);
    fireEvent.click(container.querySelector("a")!);
    expect(useStore.getState().studyReader.jump).toBeUndefined();
  });

  it("普通外链不受影响", () => {
    const { container } = render(<MarkdownBubble text="[官网](https://example.com) [p2]" studyCitations />);
    const [ext] = container.querySelectorAll("a");
    expect(ext!.getAttribute("href")).toBe("https://example.com");
    fireEvent.click(ext!);
    expect(useStore.getState().studyReader.jump).toBeUndefined();
  });
});
