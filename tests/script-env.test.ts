// @vitest-environment node
import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { sanitizeScriptEnv, redactedScriptEnvKeys } from "../resources/workflow-engine/engine/script-env.js";

/**
 * script 步骤的凭据环境变量收敛。
 *
 * 纵深防御，不是沙箱：script 步骤本就是 `bash -c <正文>` 任意代码执行。
 * 这里保证的是「凭据不随环境变量被动外泄」，真正的开关是 scriptPolicy=deny。
 */

describe("script 步骤环境收敛", () => {
  it("剥离常见凭据变量（API_KEY/TOKEN/SECRET/PASSWORD 等）", () => {
    const env = sanitizeScriptEnv({
      PATH: "/usr/bin",
      HOME: "/home/u",
      ANTHROPIC_API_KEY: "sk-ant-secret",
      OPENAI_API_KEY: "sk-oai",
      GITHUB_TOKEN: "ghp_x",
      AWS_SECRET_ACCESS_KEY: "wJalr",
      DB_PASSWORD: "hunter2",
      MY_CREDENTIAL: "c",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/u");
    for (const k of [
      "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN",
      "AWS_SECRET_ACCESS_KEY", "DB_PASSWORD", "MY_CREDENTIAL",
    ]) {
      expect(env[k]).toBeUndefined();
    }
  });

  it("保留运行所需的常规环境变量（PATH/HOME/LANG/代理等）", () => {
    const env = sanitizeScriptEnv({
      PATH: "/usr/bin", HOME: "/home/u", LANG: "zh_CN.UTF-8",
      HTTP_PROXY: "http://proxy:8080", NODE_ENV: "production",
      TEMP_DIR: "/tmp", WORKSPACE_ROOT: "/proj",
    });
    expect(env).toEqual({
      PATH: "/usr/bin", HOME: "/home/u", LANG: "zh_CN.UTF-8",
      HTTP_PROXY: "http://proxy:8080", NODE_ENV: "production",
      TEMP_DIR: "/tmp", WORKSPACE_ROOT: "/proj",
    });
  });

  it("大小写不敏感地命中后缀", () => {
    const env = sanitizeScriptEnv({ my_api_key: "x", My_Token: "y", DB_SECRET: "z" });
    expect(env).toEqual({});
  });

  it("显式声明的 step.env 优先保留（用户在 YAML 里主动写的就是有意暴露）", () => {
    const env = sanitizeScriptEnv({ API_KEY: "from-parent" }, { API_KEY: "explicit" });
    expect(env.API_KEY).toBe("explicit");
  });

  it("不修改入参", () => {
    const base = { API_KEY: "x", PATH: "/bin" };
    sanitizeScriptEnv(base, {});
    expect(base.API_KEY).toBe("x");
  });

  it("空输入不炸", () => {
    expect(sanitizeScriptEnv(undefined, undefined)).toEqual({});
    expect(sanitizeScriptEnv({}, null)).toEqual({});
  });

  it("redactedScriptEnvKeys 只报名字不报值（避免二次泄漏）", () => {
    const names = redactedScriptEnvKeys({ ANTHROPIC_API_KEY: "sk-x", PATH: "/bin", DB_PASSWORD: "p" });
    expect(names).toEqual(["ANTHROPIC_API_KEY", "DB_PASSWORD"]);
  });

  it("不过度剥离：TOKENIZERS_PARALLELISM 之类是数据不是凭据", () => {
    const env = sanitizeScriptEnv({ TOKENIZERS_PARALLELISM: "false" });
    expect(env.TOKENIZERS_PARALLELISM).toBe("false");
  });
});