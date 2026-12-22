// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from "vitest";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import { Dialog } from "../../src/renderer/components/ui/Dialog";
import { NavRail } from "../../src/renderer/components/NavRail";
import { StatusBar } from "../../src/renderer/components/StatusBar";
import { AboutUpdateSection } from "../../src/renderer/components/AboutUpdateSection";
import { ShortcutCenter } from "../../src/renderer/components/ShortcutCenter";
import { cycleLandmarkFocus } from "../../src/renderer/App";
import { saveCustomShortcuts } from "../../src/renderer/shortcuts";
import { useStore } from "../../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "../helpers";

beforeEach(() => {
  cleanup();
  saveCustomShortcuts({});
  useStore.setState({
    appVersion: "1.0.7",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    sessions: {},
    updateCheck: {
      status: "available",
      currentVersion: "1.0.7",
      latest: {
        product: "visual-agent-shell",
        version: "1.0.8",
        downloadUrl: "https://awf.seedwill.com/downloads/visual-agent-shell/",
        forceUpdate: false,
      },
    },
    updateSeenVersion: null,
  });
});

describe("UI a11y guardrails ", () => {
  it("Dialog exposes role=dialog, aria-modal=true and aria-labelledby", () => {
    render(
      <Dialog open title="测试弹窗" onClose={() => {}}>
        <button type="button">确定</button>
      </Dialog>,
    );
    const dlg = screen.getByRole("dialog");
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    const labelId = dlg.getAttribute("aria-labelledby");
    expect(labelId).toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toContain("测试弹窗");
  });

  it("NavRail buttons all have accessible names", () => {
    render(<NavRail canExpandSidebar />);
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThanOrEqual(7);
    for (const btn of buttons) {
      const name = (btn.getAttribute("aria-label") || btn.textContent || "").trim();
      expect(name.length).toBeGreaterThan(0);
    }
  });

  it("StatusBar update pill and AboutUpdateSection expose accessible controls", () => {
    render(
      <>
        <StatusBar />
        <AboutUpdateSection />
      </>,
    );
    const pill = screen.getByTestId("statusbar-update-pill");
    expect(pill.tagName).toBe("BUTTON");
    expect(pill.getAttribute("title")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3 }).textContent).toContain("1.0.8");
  });

  it("core stylesheets include prefers-reduced-motion, prefers-contrast, and forced-colors media rules", () => {
    const styleDir = path.resolve(__dirname, "../../src/renderer/styles");
    for (const file of ["layout.css", "modals.css", "chat.css", "extras.css"]) {
      const css = fs.readFileSync(path.join(styleDir, file), "utf8");
      expect(css, `${file} should handle prefers-reduced-motion`).toContain("prefers-reduced-motion: reduce");
    }
    const tokensCss = fs.readFileSync(path.join(styleDir, "tokens.css"), "utf8");
    const layoutCss = fs.readFileSync(path.join(styleDir, "layout.css"), "utf8");
    expect(tokensCss).toContain("prefers-contrast: more");
    expect(layoutCss).toContain("forced-colors: active");
  });

  it("ShortcutCenter records custom bindings, detects conflicts, and resets to defaults", () => {
    render(<ShortcutCenter />);
    expect(screen.getByTestId("shortcut-center")).toBeTruthy();

    // Start recording toggleDashboard and try conflicting mod+K (commandPalette)
    fireEvent.click(screen.getByTestId("shortcut-edit-toggleDashboard"));
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByTestId("shortcut-conflict").getAttribute("role")).toBe("alert");

    // Assign non-conflicting Ctrl+Shift+D
    fireEvent.keyDown(window, { key: "d", ctrlKey: true, shiftKey: true });
    expect(screen.queryByTestId("shortcut-conflict")).toBeNull();
    expect(screen.getByTestId("shortcut-kbd-toggleDashboard").textContent).toContain("D");

    // Reset all defaults restores original binding
    fireEvent.click(screen.getByTestId("shortcut-reset-all"));
    expect(screen.queryByTestId("shortcut-reset-all")).toBeNull();
  });

  it("cycleLandmarkFocus cycles forward (F6) and backward (Shift+F6) across visible landmarks", () => {
    const { container } = render(
      <div>
        <nav className="nav-rail">
          <button type="button" data-testid="lm-nav">Nav</button>
        </nav>
        <aside className="sidebar">
          <button type="button" data-testid="lm-side">Side</button>
        </aside>
        <main>
          <textarea data-testid="lm-main" />
        </main>
        <aside className="file-panel">
          <button type="button" data-testid="lm-right">Right</button>
        </aside>
      </div>,
    );
    expect(cycleLandmarkFocus(false, container)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("lm-nav"));
    expect(cycleLandmarkFocus(false, container)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("lm-side"));
    expect(cycleLandmarkFocus(false, container)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("lm-main"));
    expect(cycleLandmarkFocus(false, container)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("lm-right"));
    // Shift+F6 reverses back to main
    expect(cycleLandmarkFocus(true, container)).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("lm-main"));
  });
});
