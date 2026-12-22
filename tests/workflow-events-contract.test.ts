// @vitest-environment node
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildWorkflowEventsDts,
  buildWorkflowEventsSchema,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore 生成脚本（JS，无类型声明）
} from "../scripts/gen-workflow-events.mjs";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore 事件注册表（JS，无类型声明）
import { WORKFLOW_EVENTS_CONTRACT } from "../resources/workflow-events.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AGENT_SOURCE = fs.readFileSync(path.join(ROOT, "resources", "workflow-agent.mjs"), "utf8");

interface ContractEntry {
  computed?: boolean;
  fields?: Record<string, unknown>;
}

/** 静态扫描内核源码里 appendTranscriptEvent / agentEvent 的事件字面量（type 恒为首个字段）。 */
function scanEmittedEvents(): { transcript: string[]; agent: string[] } {
  const transcript = new Set<string>();
  const agent = new Set<string>();
  // `[^)]*` 不跨调用边界：type 为三元拼接（hook.deny/hook.apply、run.abort/run.fail 等
  // computed 条目）的调用不会被误吞到下一个调用的字面量
  for (const m of AGENT_SOURCE.matchAll(/appendTranscriptEvent\([^)]*?\{\s*type:\s*"([^"]+)"/g)) {
    transcript.add(m[1]!);
  }
  for (const m of AGENT_SOURCE.matchAll(/agentEvent\(\{\s*type:\s*"([^"]+)"/g)) {
    agent.add(m[1]!);
  }
  return { transcript: [...transcript].sort(), agent: [...agent].sort() };
}

describe("workflow-events 机器生成契约", () => {
  it("生成产物与注册表一致（drift 守卫；不一致时跑 npm run gen:workflow-events）", () => {
    const schema = `${JSON.stringify(buildWorkflowEventsSchema(), null, 2)}\n`;
    const dts = buildWorkflowEventsDts();
    const onDiskSchema = fs.readFileSync(path.join(ROOT, "schemas", "workflow-events.schema.json"), "utf8");
    const onDiskDts = fs.readFileSync(path.join(ROOT, "src", "shared", "workflow-events.d.ts"), "utf8");
    expect(onDiskSchema).toBe(schema);
    expect(onDiskDts).toBe(dts);
  });

  it("注册表与内核源码互相钉死：扫描到的事件全部登记，无 dead 条目", () => {
    const scanned = scanEmittedEvents();
    const contract = WORKFLOW_EVENTS_CONTRACT as {
      agentEvents: Record<string, ContractEntry>;
      transcriptEvents: Record<string, ContractEntry>;
    };
    // 源码发出 → 注册表必须覆盖
    for (const name of scanned.transcript) {
      expect(contract.transcriptEvents, `transcript 事件未登记: ${name}`).toHaveProperty(name);
    }
    for (const name of scanned.agent) {
      expect(contract.agentEvents, `agentEvent 未登记: ${name}`).toHaveProperty(name);
    }
    // 注册表 → 源码可达；computed（代码拼接事件名）条目扫描不到，但必须有标记
    for (const [name, entry] of Object.entries(contract.transcriptEvents)) {
      if (scanned.transcript.includes(name)) {
        expect(entry.computed, `${name} 可在源码扫描到，不应标 computed`).toBeFalsy();
      } else {
        expect(entry.computed, `${name} 在源码扫描不到且未标 computed（dead 条目？）`).toBe(true);
      }
    }
    for (const [name, entry] of Object.entries(contract.agentEvents)) {
      expect(scanned.agent, `agentEvent 注册但内核未发: ${name}`).toContain(name);
      expect(entry.computed).toBeFalsy();
    }
  });

  it("schema 覆盖全部事件名并含 4.2/4.3 归因与预算字段", () => {
    const schema = buildWorkflowEventsSchema() as {
      $defs: Record<string, { properties?: Record<string, unknown>; required?: string[] }>;
    };
    const defs = schema.$defs;
    for (const name of Object.keys(WORKFLOW_EVENTS_CONTRACT.transcriptEvents)) {
      expect(defs).toHaveProperty(`transcriptEvent.${name}`);
    }
    for (const name of Object.keys(WORKFLOW_EVENTS_CONTRACT.agentEvents)) {
      expect(defs).toHaveProperty(`agentEvent.${name}`);
    }
    // 4.2 归因字段
    const submit = defs["transcriptEvent.dispatch.submit"]!;
    expect(submit.required).toEqual(
      expect.arrayContaining(["type", "ts", "stepId", "dispatchId"]),
    );
    expect(submit.properties).toHaveProperty("model");
    expect(submit.properties).toHaveProperty("provider");
    // 4.3 预算事件带已用量/上限
    const exceeded = defs["transcriptEvent.budget.exceeded"]!;
    expect(exceeded.properties).toHaveProperty("data");
    // supervisor.route 的 effort/reason
    const route = JSON.stringify(defs["transcriptEvent.supervisor.route"]);
    expect(route).toContain("effort");
    expect(route).toContain("reason");
  });

  it("d.ts 导出 protocol.ts 消费的类型且 awaiting_input 在 Run 状态中", () => {
    const dts = buildWorkflowEventsDts() as string;
    expect(dts).toContain("export type WorkflowAgentEvent");
    expect(dts).toContain("export type WorkflowTranscriptEvent");
    expect(dts).toContain('"awaiting_input"');
    expect(dts).toContain('type: "workflow.collab.peer.bound"');
    // protocol.ts 已改为引用生成产物（双份手写定义不再漂移）
    const protocol = fs.readFileSync(path.join(ROOT, "src", "shared", "protocol.ts"), "utf8");
    expect(protocol).toContain('from "./workflow-events"');
    expect(protocol).toContain("| WorkflowAgentEvent");
  });
});
