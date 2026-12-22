// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { AboutUpdateSection } from "../src/renderer/components/AboutUpdateSection";
import { NavRail } from "../src/renderer/components/NavRail";
import { StatusBar } from "../src/renderer/components/StatusBar";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  useStore.setState({
    updateCheck: null,
    updateLastCheckedAt: null,
    updateSeenVersion: null,
    appNotices: [],
    settingsOpen: false,
    settingsRequestedSection: null,
  });
});

function seed(awfProxy: DesktopBridge["awfProxy"]): void {
  useStore.setState({
    bridge: { awfProxy } as DesktopBridge,
    appVersion: "0.1.0",
    updateCheck: null,
    updateLastCheckedAt: null,
    updateSeenVersion: null,
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      awf: { baseUrl: "https://awf.seedwill.com", token: "" },
    },
  });
}

describe("AboutUpdateSection & unified update check", () => {
  it("shows current version, release date and checks for updates", async () => {
    const awfProxy = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: {
        product: "visual-agent-shell",
        version: "0.2.0",
        releasedAt: "2026-11-26T02:47:14Z",
        downloadUrl: "https://awf.seedwill.com/download",
        forceUpdate: false,
        changelog: "- 新功能",
      },
    }));
    seed(awfProxy);
    render(<AboutUpdateSection />);

    expect(screen.getByTestId("about-current-version").textContent).toContain("0.1.0");
    fireEvent.click(screen.getByTestId("about-check-update"));

    await waitFor(() => expect(screen.getByTestId("about-update-status").textContent).toMatch(/0\.2\.0/));
    expect(awfProxy).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringContaining("/api/desktop/releases/latest"),
        method: "GET",
      }),
    );
    expect(screen.getByTestId("about-release-date").textContent).toContain("2026-11-26");
    expect(screen.getByTestId("about-changelog").textContent).toContain("新功能");
    expect(screen.getByTestId("about-open-download")).toBeTruthy();
  });

  it("shows unavailable when platform returns 404", async () => {
    seed(vi.fn(async () => ({ ok: false, status: 404, error: "未发布" })));
    render(<AboutUpdateSection />);
    fireEvent.click(screen.getByTestId("about-check-update"));
    await waitFor(() =>
      expect(screen.getByTestId("about-update-status").textContent).toContain("尚未发布"),
    );
  });

  it("shares silent check result with NavRail badge, StatusBar pill and AboutUpdateSection, then clears dot once seen", async () => {
    seed(
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: {
          product: "visual-agent-shell",
          version: "1.0.6",
          releasedAt: "2026-11-26T02:47:14Z",
          downloadUrl: "https://awf.seedwill.com/downloads/visual-agent-shell/",
          forceUpdate: false,
          changelog: "- 研读工作区",
        },
      })),
    );
    const res = await useStore.getState().checkForUpdates({ silent: true });
    expect(res?.status).toBe("available");
    expect(useStore.getState().updateCheck?.latest?.version).toBe("1.0.6");

    const { rerender } = render(
      <>
        <NavRail />
        <StatusBar />
      </>,
    );

    expect(screen.getByTestId("nav-rail-update-badge")).toBeTruthy();
    expect(screen.getByTestId("sidebar-footer-settings").getAttribute("aria-label")).toContain("1.0.6");
    const pill = screen.getByTestId("statusbar-update-pill");
    expect(pill.textContent).toContain("v1.0.6");

    fireEvent.click(pill);
    expect(useStore.getState().settingsOpen).toBe(true);
    expect(useStore.getState().settingsRequestedSection).toBe("about");

    // 打开关于页后，非强制更新红点熄灭，状态栏胶囊保留，且显示上次检查时间
    rerender(
      <>
        <NavRail />
        <StatusBar />
        <AboutUpdateSection />
      </>,
    );
    await waitFor(() => expect(screen.queryByTestId("nav-rail-update-badge")).toBeNull());
    expect(screen.getByTestId("statusbar-update-pill")).toBeTruthy();
    expect(screen.getByTestId("about-changelog").textContent).toContain("研读工作区");
    expect(screen.getByTestId("about-last-checked")).toBeTruthy();
  });

  it("keeps badge visible for forced updates even after opening AboutUpdateSection", async () => {
    seed(
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: {
          product: "visual-agent-shell",
          version: "2.0.0",
          downloadUrl: "https://awf.seedwill.com/downloads/visual-agent-shell/",
          forceUpdate: true,
        },
      })),
    );
    await useStore.getState().checkForUpdates({ silent: true });
    render(
      <>
        <NavRail />
        <AboutUpdateSection />
      </>,
    );
    await waitFor(() => expect(useStore.getState().updateSeenVersion).toBe("2.0.0"));
    expect(screen.getByTestId("nav-rail-update-badge")).toBeTruthy();
  });

  it("deduplicates concurrent silent and manual update checks into a single request", async () => {
    let resolveReq!: (v: unknown) => void;
    const awfProxy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveReq = resolve;
        }),
    ) as unknown as DesktopBridge["awfProxy"];
    seed(awfProxy);

    const pSilent = useStore.getState().checkForUpdates({ silent: true });
    const pManual = useStore.getState().checkForUpdates({ silent: false });
    expect(useStore.getState().updateCheck?.status).toBe("checking");

    resolveReq({
      ok: true,
      status: 200,
      json: {
        product: "visual-agent-shell",
        version: "1.0.6",
        downloadUrl: "https://awf.seedwill.com/downloads/visual-agent-shell/",
        forceUpdate: false,
      },
    });
    const [r1, r2] = await Promise.all([pSilent, pManual]);
    expect(awfProxy).toHaveBeenCalledTimes(1);
    expect(r1?.status).toBe("available");
    expect(r2?.status).toBe("available");
  });

  it("swallows network failure during silent check without setting error state", async () => {
    seed(vi.fn(async () => ({ ok: false, status: 503, error: "offline" })));
    const res = await useStore.getState().checkForUpdates({ silent: true });
    expect(res).toBeNull();
    expect(useStore.getState().updateCheck).toBeNull();
  });
});
