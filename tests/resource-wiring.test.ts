// @vitest-environment node
/**
 * 接线守卫 —— 证明资源轨道**真的插上了电**。
 *
 * 这批用例存在的唯一理由：前面所有单元测试都证明「模块各自正确」，
 * 但完全无法证明「它们被生产路径调用了」。曾经出现过模块全部写好、
 * 零生产引用的状况（= 一堆通的线，没插头）。所以这里断言**引用关系**本身。
 *
 * 断言方式是读源码做静态检查 —— 因为真正的运行时链路需要 Electron，
 * 静态引用检查能在这个限制下抓住最常见的回归：有人删掉了注册那几行。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("接线：use 步骤 → 宿主 → 授权链", () => {
  it("主进程注册了资源宿主（否则 use 步骤必然 host request timeout）", () => {
    const index = read("src/main/index.ts");
    expect(index).toContain("setWorkflowResourceHost(");
    expect(index).toContain("buildResourceInvokeHost(");
  });

  it("adapter 把 host.resource 请求透传给宿主，且**不自己判权**", () => {
    const adapter = read("src/main/kernels/acp/adapter.ts");
    expect(adapter).toContain('case "host.resource"');
    expect(adapter).toContain("setWorkflowResourceHost");
    // 适配器里不该出现任何授权判定符号 —— 那是 resource-invoke 的职责
    expect(adapter).not.toMatch(/isResourceGrantAuthorized|resolveEffectiveGrants|evaluateResourceGrant/);
  });

  it("client 派发 host/resource/{invoke,discover}", () => {
    const client = read("src/main/kernels/acp/client.ts");
    expect(client).toContain('"host/resource/invoke"');
    expect(client).toContain('"host/resource/discover"');
  });

  it("内核发的方法名与 client 派发的一致（host/ 前缀，不是 resource/）", () => {
    const agent = read("resources/workflow-agent.mjs");
    const client = read("src/main/kernels/acp/client.ts");
    expect(agent).toContain('"host/resource/invoke"');
    expect(agent).toContain('"host/resource/discover"');
    expect(client).toContain('"host/resource/invoke"');
    // 旧写法若残留会静默变成 unknown 请求
    expect(agent).not.toContain('hostRequest("resource/invoke"');
  });

  it("授权判定只发生在 resource-invoke.ts 一处", () => {
    const invoke = read("src/main/resource-invoke.ts");
    expect(invoke).toContain("isResourceGrantAuthorized");
    // 其它生产文件都不得自行判权
    for (const f of ["src/main/resource-runtime.ts", "src/main/kernels/acp/adapter.ts"]) {
      const src = read(f);
      expect(src.includes("isResourceGrantAuthorized("), `${f} 不该自行判权`).toBe(false);
    }
  });

  it("引擎 use 步骤只转发，不判权", () => {
    const exec = read("resources/workflow-engine/engine/executor.js");
    expect(exec).toMatch(/case StepType\.Use:/);
    expect(exec).not.toMatch(/isResourceGrantAuthorized/);
  });
});

describe("接线：knowledge 步骤 → 宿主 → 只读检索", () => {
  it("主进程注册了 knowledge 宿主（否则 knowledge 步骤必然 host request timeout）", () => {
    const index = read("src/main/index.ts");
    expect(index).toContain("setWorkflowKnowledgeHost(");
    expect(index).toContain("retrieveForWorkflowStep(");
  });

  it("adapter 透传 host.knowledge，client 派发与内核方法名一致", () => {
    const adapter = read("src/main/kernels/acp/adapter.ts");
    const client = read("src/main/kernels/acp/client.ts");
    const agent = read("resources/workflow-agent.mjs");
    expect(adapter).toContain('case "host.knowledge"');
    expect(client).toContain('"host/knowledge/retrieve"');
    expect(agent).toContain('hostRequest("host/knowledge/retrieve"');
    expect(agent).toContain("runKnowledge:");
  });

  it("Host 实现只读：只调 retrieve，不写知识文档/图", () => {
    const kb = read("src/main/workflow-knowledge.ts");
    expect(kb).toContain("store.retrieveHybrid(");
    expect(kb).not.toMatch(/\.(upsertDocument|deleteDocument|upsertEntity|upsertEdge)\(/);
  });
});

describe("接线：dispatch=awf-executor → Host → AWF", () => {
  it("主进程注册了 AWF 任务宿主与取消钩子", () => {
    const index = read("src/main/index.ts");
    expect(index).toContain("setWorkflowAwfTaskHost(");
    expect(index).toContain("setWorkflowAwfCancelHost(");
    expect(index).toContain("dispatchAwfTask(");
  });

  it("adapter / client / 内核方法名一致", () => {
    const adapter = read("src/main/kernels/acp/adapter.ts");
    const client = read("src/main/kernels/acp/client.ts");
    const agent = read("resources/workflow-agent.mjs");
    expect(adapter).toContain('case "host.awf.task"');
    expect(adapter).toContain('case "host.awf.cancel"');
    expect(client).toContain('"host/awf/task"');
    expect(client).toContain('"host/awf/cancel"');
    expect(agent).toContain('hostRequest("host/awf/task"');
    expect(agent).toContain('hostRequest("host/awf/cancel"');
    expect(agent).toContain('step?.dispatch === "awf-executor"');
  });

  it("引擎声明/校验 dispatch，且执行器不自行跑远端逻辑", () => {
    const models = read("resources/workflow-engine/engine/models.js");
    expect(models).toContain("awf-executor");
    expect(models).toContain("awfDispatch");
    const exec = read("resources/workflow-engine/engine/executor.js");
    expect(exec).not.toContain("/api/executor-tasks");
  });
});

describe("接线：授权层真的被装配", () => {
  it("buildResourceGrantLayers 有生产调用方", () => {
    const runtime = read("src/main/resource-runtime.ts");
    expect(runtime).toContain("buildResourceGrantLayers(");
    const index = read("src/main/index.ts");
    expect(index).toContain("currentResourceGrantLayers");
  });

  it("preflight 拿到了授权层（第 4 参）", () => {
    const store = read("src/renderer/store.ts");
    expect(store).toContain("resourceGrantLayers(");
    expect(store).toMatch(/preflightWorkflow\(yaml, wfSettings, catalog, grants\)/);
  });

  it("拿不到授权状态时不假装通过（catch 里置 undefined，而不是空 layers）", () => {
    const store = read("src/renderer/store.ts");
    expect(store).toContain("grants = undefined;");
  });
});

describe("接线：发现端点真的挂上了", () => {
  it("ControlPlaneHttpServer 构造时传了发现 deps", () => {
    const index = read("src/main/index.ts");
    expect(index).toMatch(/new ControlPlaneHttpServer\(controlPlane, \{/);
    expect(index).toContain("builtinResourceDescriptors");
  });

  it("well-known 路由在鉴权之后（否则泄露本机能力）", () => {
    const cp = read("src/main/control-plane-http.ts");
    const authIdx = cp.indexOf("if (!this.auth(req))");
    const wellKnownIdx = cp.indexOf("isResourceDiscoveryPath(url.pathname)");
    expect(authIdx).toBeGreaterThan(-1);
    expect(wellKnownIdx).toBeGreaterThan(authIdx);
  });
});

describe("接线：打包资源白名单覆盖运行时引用图", () => {
  it("electron-builder extraResources 覆盖 resources 根级 .mjs 的所有相对引用（静态 import 缺一内核即起不来）", () => {
    const yml = read("electron-builder.yml");
    const included = new Set(
      [...yml.matchAll(/from: resources\/([a-zA-Z0-9._-]+\.mjs)/g)].map((m) => m[1]),
    );
    const needed = new Set<string>();
    for (const f of fs.readdirSync(path.join(ROOT, "resources"))) {
      if (!f.endsWith(".mjs")) continue;
      const src = fs.readFileSync(path.join(ROOT, "resources", f), "utf8");
      for (const m of src.matchAll(/(?:from |import )"\.\/([^"]+\.mjs)"/g)) needed.add(m[1]);
    }
    const missing = [...needed].filter((f) => !included.has(f)).sort();
    expect(missing, `extraResources 缺: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("接线：示例工作流用的语法引擎真的支持", () => {
  const demo = () => fs.readFileSync(path.join(ROOT, "resources/workflow-templates/resource-use-demo.yaml"), "utf8");

  it("不使用引擎不支持的 ${{ steps.x }} 写法", () => {
    const y = demo();
    expect(y).not.toContain("${{");
    expect(y).not.toContain("{{ steps.");
  });

  it("跨步引用用引擎支持的 {{ stepId.output }} / $stepId.output", () => {
    const y = demo();
    expect(y).toMatch(/\{\{ \w+\.output \}\}|\$\w+\.output/);
  });

  it("不声明引擎不消费的 outputs 字段（会让人误以为产物会落盘）", () => {
    expect(demo()).not.toMatch(/^\s*outputs:/m);
  });

  it("脚本步不 cat 上游 use 步骤的文件（use 输出在 stepOutputs 里，不在磁盘上）", () => {
    const y = demo();
    expect(y).not.toMatch(/cat \.vca\/out\/(background|facts)\.txt/);
  });
});

describe("反向校验：示例语法确实会被引擎替换", () => {
  it("prompt-subst 对示例里的写法生效", async () => {
    const { substWorkflowText } = await import("../resources/workflow-engine/engine/prompt-subst.js");
    const outs = { facts: { text: "营收表" } };
    expect(substWorkflowText("{{ facts.output }}", {}, outs)).toBe("营收表");
    expect(substWorkflowText("$facts.output", {}, outs)).toBe("营收表");
    // 曾经的错误写法：原样返回，宿主收到花括号字面量
    expect(substWorkflowText("${{ steps.facts }}", {}, outs)).toBe("${{ steps.facts }}");
  });
});