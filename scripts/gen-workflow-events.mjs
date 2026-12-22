#!/usr/bin/env node
/**
 * 机器生成契约：从 resources/workflow-events.mjs（事件注册表，单一事实来源）生成
 *   - schemas/workflow-events.schema.json   （JSON Schema，drift 校验与人读）
 *   - src/shared/workflow-events.d.ts       （protocol.ts 引用的线协议类型）
 *
 * 用法：
 *   node scripts/gen-workflow-events.mjs           重建两个产物
 *   node scripts/gen-workflow-events.mjs --check   只校验 drift：产物与注册表不一致时非零退出
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WORKFLOW_EVENTS_CONTRACT } from "../resources/workflow-events.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_PATH = path.join(ROOT, "schemas", "workflow-events.schema.json");
const DTS_PATH = path.join(ROOT, "src", "shared", "workflow-events.d.ts");

const HEADER =
  "AUTO-GENERATED from resources/workflow-events.mjs by scripts/gen-workflow-events.mjs." +
  " Do not edit by hand; rebuild: npm run gen:workflow-events (check drift: npm run check:workflow-events).";

/* ---------------- 字段 DSL → JSON Schema ---------------- */

function fieldToSchema(spec) {
  const out = {};
  if (spec.desc) out.description = spec.desc;
  if (spec.items) {
    out.type = "array";
    out.items = spec.ref && spec.ref === spec.items
      ? { $ref: `#/$defs/${spec.ref}` }
      : spec.items && WORKFLOW_EVENTS_CONTRACT.shapes[spec.items]
        ? { $ref: `#/$defs/${spec.items}` }
        : { type: spec.items };
    return out;
  }
  if (spec.ref) {
    out.$ref = `#/$defs/${spec.ref}`;
    return out;
  }
  if (spec.enum) {
    out.type = "string";
    out.enum = spec.enum;
    return out;
  }
  switch (spec.type) {
    case "string":
    case "number":
    case "boolean":
      out.type = spec.nullable ? [spec.type, "null"] : spec.type;
      return out;
    case "record":
      out.type = "object";
      return out;
    case "object":
      out.type = "object";
      if (spec.fields) {
        out.properties = fieldsToSchemaProperties(spec.fields);
        out.required = requiredFields(spec.fields);
      }
      return out;
    case "unknown":
      return out; // 任意 JSON 值
    default:
      throw new Error(`unknown field type: ${String(spec.type)}`);
  }
}

function fieldsToSchemaProperties(fields) {
  const properties = {};
  for (const [name, spec] of Object.entries(fields)) {
    properties[name] = fieldToSchema(spec);
  }
  return properties;
}

function requiredFields(fields) {
  return Object.entries(fields)
    .filter(([, spec]) => !spec.optional)
    .map(([name]) => name);
}

function eventToSchema(name, entry, { transcript }) {
  const properties = { type: { const: name } };
  if (transcript) {
    properties.ts = { type: "string", description: "ISO-8601 落盘时间（appendTranscriptEvent 自动补）" };
  }
  Object.assign(properties, fieldsToSchemaProperties(entry.fields ?? {}));
  const required = ["type", ...(transcript ? ["ts"] : []), ...requiredFields(entry.fields ?? {})];
  return {
    type: "object",
    ...(entry.desc ? { description: entry.desc } : {}),
    required,
    properties,
    // 事件自由形态：只钉已知字段，允许前向兼容的新增字段
    additionalProperties: true,
  };
}

export function buildWorkflowEventsSchema(contract = WORKFLOW_EVENTS_CONTRACT) {
  const $defs = {};
  $defs.WorkflowRunStatus = { type: "string", enum: contract.runStatuses };
  $defs.WorkflowStepStatus = { type: "string", enum: contract.stepStatuses };
  for (const [name, shape] of Object.entries(contract.shapes)) {
    $defs[name] = {
      type: "object",
      ...(shape.desc ? { description: shape.desc } : {}),
      required: requiredFields(shape.fields),
      properties: fieldsToSchemaProperties(shape.fields),
      additionalProperties: true,
    };
  }
  for (const [name, entry] of Object.entries(contract.agentEvents)) {
    $defs[`agentEvent.${name}`] = eventToSchema(name, entry, { transcript: false });
  }
  for (const [name, entry] of Object.entries(contract.transcriptEvents)) {
    $defs[`transcriptEvent.${name}`] = eventToSchema(name, entry, { transcript: true });
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://visual-agent-shell.local/schemas/workflow-events.schema.json",
    title: "VAS workflow kernel event contract (workflow-events/v1)",
    description:
      "Machine-generated from resources/workflow-events.mjs (single source of truth) by scripts/gen-workflow-events.mjs." +
      " Covers the workflow kernel's ACP agent/event notifications and the transcript JSONL records" +
      " (runs/<runId>.transcript.jsonl). Top-level validates either family: agent events carry no ts," +
      " transcript events always do. Rebuild: npm run gen:workflow-events; drift check: npm run check:workflow-events.",
    anyOf: [
      { $ref: "#/$defs/agentEvent" },
      { $ref: "#/$defs/transcriptEvent" },
    ],
    $defs: {
      ...$defs,
      agentEvent: {
        type: "object",
        description: "ACP agent/event 通知（无 ts 字段）",
        required: ["type"],
        anyOf: Object.keys(contract.agentEvents).map((name) => ({ $ref: `#/$defs/agentEvent.${name}` })),
      },
      transcriptEvent: {
        type: "object",
        description: "transcript JSONL 记录（appendTranscriptEvent 落盘，必带 ts）",
        required: ["type", "ts"],
        anyOf: Object.keys(contract.transcriptEvents).map((name) => ({ $ref: `#/$defs/transcriptEvent.${name}` })),
      },
    },
  };
}

/* ---------------- 字段 DSL → TypeScript ---------------- */

function tsFieldType(spec, indent = "") {
  let base;
  if (spec.items) {
    const elem = spec.ref ?? spec.items;
    base = `${elem}[]`;
  } else if (spec.ref) {
    base = spec.ref;
  } else if (spec.enum) {
    base = spec.enum.map((v) => JSON.stringify(v)).join(" | ");
  } else if (spec.type === "record") {
    base = "Record<string, unknown>";
  } else if (spec.type === "object" && spec.fields) {
    return tsInlineObject(spec.fields, indent);
  } else if (spec.type === "unknown") {
    base = "unknown";
  } else {
    base = spec.type; // string | number | boolean
  }
  return spec.nullable ? `${base} | null` : base;
}

function tsInlineObject(fields, indent = "") {
  const inner = Object.entries(fields)
    .map(([name, spec]) => {
      const comment = spec.desc ? `${indent}  /** ${spec.desc} */\n` : "";
      const opt = spec.optional ? "?" : "";
      return `${comment}${indent}  ${name}${opt}: ${tsFieldType(spec, `${indent}  `)};`;
    })
    .join("\n");
  return `{\n${inner}\n${indent}}`;
}

function tsEnum(name, values, desc) {
  const union = values.map((v) => JSON.stringify(v)).join(" | ");
  return `${desc ? `/** ${desc} */\n` : ""}export type ${name} = ${union};`;
}

export function buildWorkflowEventsDts(contract = WORKFLOW_EVENTS_CONTRACT) {
  const out = [`/** ${HEADER} */`, ""];
  out.push(tsEnum("WorkflowRunStatus", contract.runStatuses, "工作流 Run 状态（对齐 VAS 内嵌引擎 Coordinator；awaiting_input = 预算门等用户决议）"));
  out.push("");
  out.push(tsEnum("WorkflowStepStatus", contract.stepStatuses, "工作流步骤状态"));
  out.push("");
  for (const [name, shape] of Object.entries(contract.shapes)) {
    out.push(`${shape.desc ? `/** ${shape.desc} */\n` : ""}export interface ${name} ${tsInlineObject(shape.fields)}`);
    out.push("");
  }
  const agentMembers = Object.entries(contract.agentEvents).map(([name, entry]) => {
    const fields = tsInlineObject({ type: { type: "string", enum: [name] }, ...(entry.fields ?? {}) }, "  ");
    return `${entry.desc ? `  /** ${entry.desc} */\n` : ""}  | ${fields}`;
  });
  out.push(`/** 工作流内核经 ACP agent/event 推送的事件（含各内核共用的 notify）。 */\nexport type WorkflowAgentEvent =\n${agentMembers.join("\n")};`);
  out.push("");
  const transcriptMembers = Object.entries(contract.transcriptEvents).map(([name, entry]) => {
    const fields = tsInlineObject(
      {
        type: { type: "string", enum: [name] },
        ts: { type: "string", desc: "ISO-8601 落盘时间" },
        ...(entry.fields ?? {}),
      },
      "  ",
    );
    return `${entry.desc ? `  /** ${entry.desc} */\n` : ""}  | ${fields}`;
  });
  out.push(`/** 工作流 transcript JSONL 记录（appendTranscriptEvent 落盘）。 */\nexport type WorkflowTranscriptEvent =\n${transcriptMembers.join("\n")};`);
  out.push("");
  return out.join("\n");
}

/* ---------------- CLI：写盘 / drift 检查 ---------------- */

function main() {
  const check = process.argv.includes("--check");
  const schema = `${JSON.stringify(buildWorkflowEventsSchema(), null, 2)}\n`;
  const dts = buildWorkflowEventsDts();
  let drift = false;
  for (const [file, content] of [
    [SCHEMA_PATH, schema],
    [DTS_PATH, dts],
  ]) {
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (current === content) {
      console.log(`ok: ${path.relative(ROOT, file)} up to date`);
      continue;
    }
    if (check) {
      drift = true;
      console.error(
        `drift: ${path.relative(ROOT, file)} 与注册表不一致 —— 运行 npm run gen:workflow-events 重建`,
      );
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, "utf8");
      console.log(`written: ${path.relative(ROOT, file)}`);
    }
  }
  if (drift) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
