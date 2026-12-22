// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Dialog } from "../src/renderer/components/ui/Dialog";
import { ConfirmHost, requestConfirm } from "../src/renderer/components/ui/ConfirmHost";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

afterEach(() => {
  cleanup();
});

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="open-trigger" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Test Dialog"
        testId="test-dialog"
        footer={
          <>
            <button type="button" data-testid="btn-first">First</button>
            <button type="button" data-testid="btn-last" onClick={() => setOpen(false)}>Last</button>
          </>
        }
      >
        <p>Dialog content</p>
      </Dialog>
    </div>
  );
}

describe("<Dialog> 可访问性与焦点陷阱", () => {
  it("打开时焦点移入弹窗；Tab/Shift+Tab 在弹窗内循环；Esc 关闭后焦点归还触发按钮", () => {
    render(<DialogHarness />);
    const trigger = screen.getByTestId("open-trigger");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const dialog = screen.getByTestId("test-dialog");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();

    const first = screen.getByTestId("btn-first");
    const last = screen.getByTestId("btn-last");
    expect(document.activeElement).toBe(first);

    // Shift+Tab 从首个元素循环到末个元素
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);

    // Tab 从末个元素循环回首个元素
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    // Esc 关闭弹窗，焦点归还触发按钮
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("test-dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("ConfirmHost + requestConfirm", () => {
  it("确认返回 true，取消或 Esc 返回 false", async () => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "en" } },
    });
    render(<ConfirmHost />);

    const p1 = requestConfirm({ message: "Archive session?", danger: true });
    await waitFor(() => expect(screen.getByTestId("vas-confirm-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("vas-confirm-ok"));
    expect(await p1).toBe(true);

    const p2 = requestConfirm({ message: "Delete item?" });
    await waitFor(() => expect(screen.getByTestId("vas-confirm-dialog")).toBeTruthy());
    fireEvent.click(screen.getByTestId("vas-confirm-cancel"));
    expect(await p2).toBe(false);

    const p3 = requestConfirm("Proceed?");
    await waitFor(() => expect(screen.getByTestId("vas-confirm-dialog")).toBeTruthy());
    fireEvent.keyDown(window, { key: "Escape" });
    expect(await p3).toBe(false);
  });
});
