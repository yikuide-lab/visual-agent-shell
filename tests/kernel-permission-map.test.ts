// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  AGY_READONLY_SETTINGS_JSON,
  injectAgyReadonlyLaunchArgs,
  mapAcpModeForPermission,
} from "../src/shared/kernel-permission-map";

describe("mapAcpModeForPermission", () => {
  it("cursor 只读优先 ask，其次 plan", () => {
    expect(mapAcpModeForPermission("cursor", "readonly", ["agent", "plan", "ask"])).toBe("ask");
    expect(mapAcpModeForPermission("cursor", "readonly", ["agent", "plan"])).toBe("plan");
    expect(mapAcpModeForPermission("cursor", "default", ["agent", "ask"])).toBe("agent");
    expect(mapAcpModeForPermission("cursor", "auto-accept", ["agent"])).toBe("agent");
  });

  it("agy 只读不映射 plan；auto-accept → accept-edits", () => {
    expect(mapAcpModeForPermission("agy", "readonly", ["default", "plan", "auto"])).toBeUndefined();
    expect(mapAcpModeForPermission("agy", "auto-accept", ["default", "accept-edits"])).toBe(
      "accept-edits",
    );
    expect(mapAcpModeForPermission("agy", "default", ["default"])).toBe("default");
  });
});

describe("injectAgyReadonlyLaunchArgs", () => {
  it("在 acp 前注入 --settings deny，并去掉 skip-permissions", () => {
    const r = injectAgyReadonlyLaunchArgs([
      "acp",
      "--sandbox",
      "--dangerously-skip-permissions",
    ]);
    expect(r.strippedSkipPermissions).toBe(true);
    expect(r.args).toEqual([
      "--settings",
      AGY_READONLY_SETTINGS_JSON,
      "acp",
      "--sandbox",
    ]);
    expect(r.args.join(" ")).toContain('"deny"');
  });

  it("替换已有 --settings，并保证在 acp 之前", () => {
    const r = injectAgyReadonlyLaunchArgs([
      "--settings",
      '{"permissions":{"deny":[]}}',
      "acp",
    ]);
    expect(r.args[0]).toBe("--settings");
    expect(r.args[1]).toBe(AGY_READONLY_SETTINGS_JSON);
    expect(r.args[2]).toBe("acp");
    expect(r.strippedSkipPermissions).toBe(false);
  });
});
