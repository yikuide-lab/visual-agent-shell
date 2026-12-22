import { describe, expect, it } from "vitest";
import { preflightWorkflow } from "../src/renderer/workflow-preflight";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import { rawReason, renderReasonParts } from "../src/shared/route-suggest";
import { translate } from "../src/renderer/i18n";

const valid = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
      prompt: do it
`;

describe("workflow preflight（CWF → PWF）", () => {
  it("合法 YAML + 能力已绑定 → 通过且无问题", () => {
    const wf = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [
        { capability: "coding", difficulty: "standard", models: ["acme/gpt-x"] },
      ],
    };
    const report = preflightWorkflow(valid, wf);
    expect(report.ok).toBe(true);
    expect(report.conceptOk).toBe(true);
    expect(report.physicalOk).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it("YAML 解析失败 → 概念阶段 error，物理阶段跳过", () => {
    const report = preflightWorkflow(":\n  -", defaultWorkflowSettings());
    expect(report.ok).toBe(false);
    expect(report.conceptOk).toBe(false);
    expect(report.physicalOk).toBe(false);
    expect(report.issues.every((i) => i.phase === "concept")).toBe(true);
  });

  it("引擎错误（deps 指向不存在的步骤）→ 概念 error 且带 stepId", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: act
      type: llm
      prompt: x
      deps: [ghost]
`;
    const report = preflightWorkflow(yaml, defaultWorkflowSettings());
    expect(report.ok).toBe(false);
    expect(report.conceptOk).toBe(false);
    expect(report.issues.some((i) => i.phase === "concept" && i.stepId === "act")).toBe(true);
  });

  it("依赖成环 → 概念 error", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: a
      type: llm
      prompt: x
      deps: [b]
    - id: b
      type: llm
      prompt: y
      deps: [a]
`;
    const report = preflightWorkflow(yaml, defaultWorkflowSettings());
    expect(report.ok).toBe(false);
    expect(report.conceptOk).toBe(false);
  });

  it("概念通过 + capability 未绑定 → 物理 error（带 stepId 与 capability）", () => {
    const report = preflightWorkflow(valid, defaultWorkflowSettings());
    expect(report.ok).toBe(false);
    expect(report.conceptOk).toBe(true);
    expect(report.physicalOk).toBe(false);
    const issue = report.issues.find((i) => i.phase === "physical");
    expect(issue?.stepId).toBe("plan");
    expect(issue?.message).toContain("coding");
    expect(issue?.severity).toBe("error");
  });

  it("step.role 命中同名能力绑定 → 通过", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: review
      type: llm
      role: reviewer
      prompt: look
`;
    const wf = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [
        {
          capability: "reviewer",
          difficulty: "standard",
          models: ["acme/gpt-x"],
        },
      ],
    };
    const report = preflightWorkflow(yaml, wf);
    expect(report.ok).toBe(true);
    expect(report.physicalOk).toBe(true);
  });

  it("写了 role 但只绑了默认能力 → warning 且不阻断", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: review
      type: llm
      role: reviewer
      prompt: look
`;
    const wf = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [
        { capability: "coding", difficulty: "standard", models: ["acme/gpt-x"] },
      ],
    };
    const report = preflightWorkflow(yaml, wf);
    expect(report.ok).toBe(true);
    expect(report.physicalOk).toBe(true);
    expect(report.issues.some((i) => i.severity === "warning" && i.message.includes("reviewer"))).toBe(true);
  });

  it("步骤钉死 model: provider/model（pinned-model）→ 不需要绑定", () => {
    const yaml = valid.replace("prompt: do it", "prompt: do it\n      model: acme/gpt-x");
    const report = preflightWorkflow(yaml, defaultWorkflowSettings());
    expect(report.ok).toBe(true);
    expect(report.physicalOk).toBe(true);
  });

  it("缺少 wfSettings（旧桥接）→ 仅概念校验", () => {
    const report = preflightWorkflow(valid);
    expect(report.ok).toBe(true);
    expect(report.conceptOk).toBe(true);
    expect(report.physicalOk).toBe(true);
  });

  it("非 LLM 步骤（script）不参与物理路由校验", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: build
      type: script
      run: echo hi
`;
    const report = preflightWorkflow(yaml, defaultWorkflowSettings());
    expect(report.ok).toBe(true);
  });
});

/** 物理阶段诊断文案必须可本地化（拼接串包 t() 命中不了词条）。 */
describe("预检诊断文案可本地化", () => {
  const HAN = /[一-鿿]/;

  /** 造一条「能力未绑定」的物理问题（无任何可用绑定）。 */
  function unboundIssue(role: string | undefined) {
    const step = role
      ? `      capability: writing\n      role: ${role}\n      prompt: hi\n`
      : "      capability: writing\n      prompt: hi\n";
    const report = preflightWorkflow(
      `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: demo
spec:
  steps:
    - id: plan
      type: llm
${step}`,
      defaultWorkflowSettings(),
    );
    return report.issues.find((i) => i.severity === "error");
  }

  it("未绑定角色：带结构化片段，且源语言恒等渲染 === message", () => {
    const issue = unboundIssue("planner")!;
    // head +「无」（或多条 boundPair）；列表内分隔走 REASON_SEPARATOR
    expect(issue.messageParts!.length).toBeGreaterThanOrEqual(2);
    expect(rawReason(issue.messageParts!)).toBe(issue.message);
    // role 优先于旧 capability；effectiveRole=planner
    expect(issue.message).toContain("planner");
  });

  it("仅写旧 capability：迁为 role，走带 role 模板", () => {
    const issue = unboundIssue(undefined)!;
    expect(rawReason(issue.messageParts!)).toBe(issue.message);
    expect(issue.message).toContain("writing");
  });

  it("译文语言渲染后不含中文，且保留角色等动态值", () => {
    const issue = unboundIssue("planner")!;
    // ja 合法使用汉字，故与项目既有口径一致：只对 fr/de/es/ko 断言无 CJK
    for (const lang of ["fr", "de", "es", "ko"] as const) {
      const text = renderReasonParts(issue.messageParts!, (x) => translate(lang, x));
      expect({ lang, han: HAN.test(text) }).toEqual({ lang, han: false });
      expect(text).toContain("planner");
    }
    // ja 仍须真本地化（与中文原文不同且保留动态值）
    const ja = renderReasonParts(issue.messageParts!, (x) => translate("ja", x));
    expect(ja).not.toBe(issue.message);
    expect(ja).toContain("planner");
  });

  it("概念阶段静态文案是合法 i18n 键（经 t() 可直接解析）", () => {
    const report = preflightWorkflow("", defaultWorkflowSettings());
    const empty = report.issues.find((i) => i.message === "YAML 为空")!;
    expect(empty).toBeTruthy();
    expect(translate("fr", empty.message)).not.toBe(empty.message);
    expect(HAN.test(translate("fr", empty.message))).toBe(false);
  });
});

describe("workflow preflight：资源节点", () => {
  const useYaml = (over: { operation?: string; grant?: boolean } = {}) => `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: use-demo
spec:
${over.grant === false ? "" : `  grants:
    - resource: "mcp://local/browser"\n`}  steps:
    - id: browse
      type: use
      resource: "mcp://local/browser"
      action: invoke${over.operation ? `\n      with:\n        operation: ${over.operation}` : ""}
`;

  it("use invoke 缺少 operation → 概念阶段 error", () => {
    const report = preflightWorkflow(useYaml(), defaultWorkflowSettings());
    expect(report.ok).toBe(false);
    const issue = report.issues.find((i) => i.path.endsWith("with.operation"));
    expect(issue?.severity).toBe("error");
    expect(issue?.stepId).toBe("browse");
  });

  it("资源未在 spec.grants 声明 → warning（不阻断）", () => {
    const report = preflightWorkflow(
      useYaml({ operation: "navigate", grant: false }),
      defaultWorkflowSettings(),
    );
    expect(report.ok).toBe(true);
    const issue = report.issues.find((i) => i.path.endsWith(".resource"));
    expect(issue?.severity).toBe("warning");
  });

  it("operation + grants 齐全 → 无资源类问题", () => {
    const report = preflightWorkflow(useYaml({ operation: "navigate" }), defaultWorkflowSettings());
    expect(report.ok).toBe(true);
    expect(report.issues.filter((i) => i.stepId === "browse")).toEqual([]);
  });
});

describe("workflow preflight：use 资源类型", () => {
  const wf = (resource: string, withBlock: string) => `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: use-kind
spec:
  grants:
    - resource: "${resource}"
  steps:
    - id: node
      type: use
      resource: "${resource}"
      action: invoke
${withBlock}
`;

  it("workflow / agent 资源允许 with.prompt，不再误报缺少 operation", () => {
    const r = preflightWorkflow(
      wf("workflow://local/summarize", "      with:\n        prompt: summarize\n"),
      defaultWorkflowSettings(),
    );
    expect(r.ok).toBe(true);
    expect(r.issues.filter((i) => i.stepId === "node")).toEqual([]);
  });

  it("tool / mcp 资源仍要求 operation", () => {
    const r = preflightWorkflow(
      wf("mcp://local/browser", "      with:\n        args: {}\n"),
      defaultWorkflowSettings(),
    );
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.path.endsWith("with.operation"))).toBe(true);
  });

  it("spec.grants 的通配声明覆盖具体 use 资源", () => {
    const yaml = `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: wildcard
spec:
  grants:
    - resource: "mcp://peer-a/*"
  steps:
    - id: facts
      type: use
      resource: "mcp://peer-a/postgres"
      action: invoke
      with:
        operation: query
`;
    const r = preflightWorkflow(yaml, defaultWorkflowSettings());
    expect(r.ok).toBe(true);
    expect(r.issues.some((i) => i.path.endsWith(".resource"))).toBe(false);
  });

  it("非法 resource URI 直接报概念错误", () => {
    const r = preflightWorkflow(
      wf("not-a-uri", "      with:\n        prompt: x\n"),
      defaultWorkflowSettings(),
    );
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.path.endsWith(".resource"))).toBe(true);
  });
});
