import { describe, expect, it } from "vitest";
import {
  compareVersions,
  evaluateUpdate,
  isUpdateAvailable,
  parseDesktopRelease,
  desktopReleasePath,
  VAS_UPDATE_PRODUCT,
} from "../src/shared/update-check";

describe("update-check semver", () => {
  it("compares dotted versions", () => {
    expect(compareVersions("0.2.0", "0.1.0")).toBe(1);
    expect(compareVersions("0.1.0", "0.2.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.0")).toBe(1);
  });

  it("detects available updates", () => {
    expect(isUpdateAvailable("0.1.0", "0.2.0")).toBe(true);
    expect(isUpdateAvailable("0.2.0", "0.2.0")).toBe(false);
    expect(isUpdateAvailable("0.3.0", "0.2.0")).toBe(false);
  });

  it("evaluateUpdate respects force and minSupported", () => {
    const base = {
      product: VAS_UPDATE_PRODUCT,
      version: "0.2.0",
      downloadUrl: "https://awf.seedwill.com/download",
      forceUpdate: false,
    };
    expect(evaluateUpdate("0.1.0", base)).toBe("available");
    expect(evaluateUpdate("0.2.0", base)).toBe("up-to-date");
    expect(evaluateUpdate("0.1.0", { ...base, forceUpdate: true })).toBe("forced");
    expect(evaluateUpdate("0.1.0", { ...base, minSupportedVersion: "0.1.5" })).toBe("forced");
  });
});

describe("update-check parse", () => {
  it("parses valid manifest", () => {
    const m = parseDesktopRelease({
      product: "visual-agent-shell",
      version: "0.2.0",
      downloadUrl: "https://example.com/vas.deb",
      forceUpdate: true,
      changelog: "fix",
    });
    expect(m?.version).toBe("0.2.0");
    expect(m?.forceUpdate).toBe(true);
    expect(m?.changelog).toBe("fix");
  });

  it("rejects missing or unsafe urls", () => {
    expect(parseDesktopRelease({ version: "1.0.0" })).toBeNull();
    expect(parseDesktopRelease({ version: "1.0.0", downloadUrl: "ftp://x" })).toBeNull();
    expect(parseDesktopRelease(null)).toBeNull();
  });

  it("builds release path", () => {
    expect(desktopReleasePath()).toBe(
      `/api/desktop/releases/latest?product=${encodeURIComponent(VAS_UPDATE_PRODUCT)}`,
    );
  });
});
