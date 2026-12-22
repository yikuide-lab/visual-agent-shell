// @vitest-environment node
import { describe, expect, it } from "vitest";
import { stripInjectedSkillArgs } from "../src/main/kernels/acp/adapter";

/** 注入参数降级重试——剥壳注入的 skills 参数，用户自定义参数不动。 */

describe("stripInjectedSkillArgs", () => {
  it("kimi：剥 --skills-dir 及其值，保留其余（含用户自定义）", () => {
    expect(
      stripInjectedSkillArgs("kimi", ["acp", "--skills-dir", "/tmp/bundle", "--model", "x"]),
    ).toEqual(["acp", "--model", "x"]);
  });

  it("pi：剥全部 --skill 对", () => {
    expect(
      stripInjectedSkillArgs("pi", ["--mode", "rpc", "--skill", "a", "--skill", "b", "--session", "s"]),
    ).toEqual(["--mode", "rpc", "--session", "s"]);
  });

  it("claude：剥 --plugin-dir 及其值", () => {
    expect(
      stripInjectedSkillArgs("claude", [
        "--model",
        "x",
        "--plugin-dir",
        "/tmp/claude-skills-plugin",
        "--effort",
        "high",
      ]),
    ).toEqual(["--model", "x", "--effort", "high"]);
  });

  it("无可剥参数时返回等长数组（重试判定用长度差）", () => {
    const args = ["acp", "--model", "x"];
    expect(stripInjectedSkillArgs("kimi", args)).toEqual(args);
    expect(stripInjectedSkillArgs("kimi", args).length).toBe(args.length);
  });
});
