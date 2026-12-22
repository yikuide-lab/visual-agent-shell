// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type PackagingConfig = {
  productName: string;
  artifactName: string;
  linux: { desktop: { Name: string } };
  mac: { extendInfo: { CFBundleDisplayName: string } };
  win: { target: string[] };
  nsis: { artifactName: string; shortcutName: string; uninstallDisplayName: string };
};

const config = parse(
  readFileSync(resolve(__dirname, "../electron-builder.yml"), "utf8"),
) as PackagingConfig;

describe("打包命名", () => {
  it("安装标识与产物文件名不含空格", () => {
    expect(config.productName).toBe("visual-agent-shell");
    expect(config.productName).not.toMatch(/\s/);
    expect(config.artifactName).not.toMatch(/\s/);
    expect(config.nsis.artifactName).not.toMatch(/\s/);
    expect(config.nsis.artifactName).toContain("${ext}");
  });

  it("界面展示名可保留空格", () => {
    expect(config.linux.desktop.Name).toBe("Visual Agent Shell");
    expect(config.mac.extendInfo.CFBundleDisplayName).toBe("Visual Agent Shell");
    expect(config.nsis.shortcutName).toBe("Visual Agent Shell");
    expect(config.nsis.uninstallDisplayName).toContain("Visual Agent Shell");
  });
});
