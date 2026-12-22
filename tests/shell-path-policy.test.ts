import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import {
  assertShellAccessiblePath,
  denyReasonForShellPath,
} from "../src/shared/shell-path-policy";

describe("shell-path-policy", () => {
  const home = "/home/tester";

  it("拒绝 ~/.ssh 与私钥文件名", () => {
    expect(denyReasonForShellPath(path.join(home, ".ssh", "id_rsa"), home)).toMatch(
      /敏感/,
    );
    expect(denyReasonForShellPath(path.join(home, "proj", "id_ed25519"), home)).toMatch(
      /敏感/,
    );
    expect(denyReasonForShellPath(path.join(home, ".aws", "credentials"), home)).toMatch(
      /敏感/,
    );
  });

  it("允许普通项目路径", () => {
    expect(denyReasonForShellPath(path.join(home, "code", "app", "README.md"), home)).toBeNull();
    expect(assertShellAccessiblePath(path.join(home, "code", "app"), home)).toEqual({
      ok: true,
      path: path.resolve(home, "code", "app"),
    });
  });

  it("默认 home 下拒绝 .ssh", () => {
    const ssh = path.join(os.homedir(), ".ssh", "config");
    expect(denyReasonForShellPath(ssh)).toMatch(/敏感/);
  });
});
