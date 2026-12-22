import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { WorkflowTemplate } from "../shared/ipc";
import { stripPhysicalModelsFromYaml } from "../shared/workflow-cdm";
import {
  allocateUserTemplateId,
  loadUserTemplates,
  removeUserTemplate,
  sanitizeTemplateId,
  writeUserTemplate,
  type UserWorkflowTemplate,
} from "./workflow-user-templates";

/**
 * 内置工作流模板（随包分发于 resources/workflow-templates/；历史上自 dsh examples 迁入）。
 * 「应用模板」把 YAML 复制到目标项目的 `.vca/workflows/<id>.yaml`，
 * workflow-agent 内核随后可按 workflowName 直接启动。
 */

export type { WorkflowTemplate };

const ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/i;

export function workflowTemplatesDir(appRoot: string, isPackaged: boolean, resourcesPath: string): string {
  return isPackaged
    ? path.join(resourcesPath, "workflow-templates")
    : path.join(appRoot, "resources", "workflow-templates");
}

export function listBuiltinWorkflowTemplates(
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
): WorkflowTemplate[] {
  const dir = workflowTemplatesDir(appRoot, isPackaged, resourcesPath);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"));
  } catch {
    return [];
  }
  const out: WorkflowTemplate[] = [];
  for (const n of names.sort()) {
    const id = n.replace(/\.(ya?ml)$/, "");
    try {
      out.push({
        id,
        yaml: fs.readFileSync(path.join(dir, n), "utf8"),
        builtin: true,
        name: id,
      });
    } catch {
      /* 跳过不可读文件 */
    }
  }
  return out;
}

/** 内置 + 用户模板。userData 缺省时只返回内置。 */
export function listWorkflowTemplates(
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
  userData?: string,
): WorkflowTemplate[] {
  const builtin = listBuiltinWorkflowTemplates(appRoot, isPackaged, resourcesPath);
  if (!userData) return builtin;
  const user = loadUserTemplates(userData).map((t) => ({
    id: t.id,
    yaml: t.yaml,
    builtin: false as const,
    name: t.name,
    description: t.description,
    sourceWorkflowName: t.sourceWorkflowName,
  }));
  return [...builtin, ...user];
}

export function applyWorkflowTemplate(
  id: string,
  cwd: string,
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
  userData?: string,
): { ok: boolean; path?: string; error?: string } {
  if (!ID_RE.test(id)) return { ok: false, error: "非法模板 id" };
  const templates = listWorkflowTemplates(appRoot, isPackaged, resourcesPath, userData);
  const tpl = templates.find((t) => t.id === id);
  if (!tpl) return { ok: false, error: `模板不存在: ${id}` };
  const destDir = path.join(cwd, ".vca", "workflows");
  try {
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, `${id}.yaml`);
    // 概念工作流不落盘物理 model；路由交给本机能力→模型绑定
    const cleaned = stripPhysicalModelsFromYaml(tpl.yaml).yaml;
    fs.writeFileSync(dest, cleaned, "utf8");
    return { ok: true, path: dest };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function inspectWorkflowYaml(yaml: string): { ok: true; name: string; title?: string; description?: string } | { ok: false; error: string } {
  let doc: unknown;
  try {
    doc = parseYaml(yaml);
  } catch (err) {
    return { ok: false, error: `YAML 解析失败：${String((err as Error)?.message ?? err)}` };
  }
  if (!isRecord(doc)) return { ok: false, error: "YAML 根必须是对象" };
  if (doc.apiVersion !== "workflow-wise/v1") return { ok: false, error: "apiVersion 必须是 workflow-wise/v1" };
  if (doc.kind !== "Workflow") return { ok: false, error: "kind 必须是 Workflow" };
  const meta = isRecord(doc.metadata) ? doc.metadata : null;
  const name = typeof meta?.name === "string" ? meta.name.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) return { ok: false, error: "metadata.name 非法" };
  const spec = isRecord(doc.spec) ? doc.spec : null;
  if (!Array.isArray(spec?.steps) || spec.steps.length === 0) return { ok: false, error: "spec.steps 不能为空" };
  return {
    ok: true,
    name,
    title: typeof meta?.title === "string" ? meta.title : undefined,
    description: typeof meta?.description === "string" ? meta.description : undefined,
  };
}

export async function saveUserWorkflowTemplate(input: {
  yaml: string;
  userData: string;
  appRoot: string;
  isPackaged: boolean;
  resourcesPath: string;
  name?: string;
  id?: string;
  description?: string;
  sourceWorkflowName?: string;
}): Promise<{ ok: boolean; template?: WorkflowTemplate; error?: string }> {
  const yaml = typeof input.yaml === "string" ? input.yaml.trim() : "";
  if (!yaml) return { ok: false, error: "YAML 为空" };
  try {
    const inspected = inspectWorkflowYaml(yaml);
    if (!inspected.ok) return inspected;
    const builtin = listBuiltinWorkflowTemplates(input.appRoot, input.isPackaged, input.resourcesPath);
    const builtinIds = new Set(builtin.map((t) => t.id));
    if (input.id && builtinIds.has(input.id)) {
      return { ok: false, error: `不能覆盖内置模板：${input.id}` };
    }
    const existing = loadUserTemplates(input.userData);
    const updating = input.id ? existing.find((t) => t.id === input.id) : undefined;
    const preferred = input.id?.trim() || inspected.name || input.name?.trim() || "user-template";
    const finalId = updating
      ? updating.id
      : allocateUserTemplateId(preferred, [...builtinIds, ...existing.map((t) => t.id)]);
    const record: UserWorkflowTemplate = {
      id: finalId,
      name: (input.name?.trim() || inspected.title || inspected.name || finalId).trim(),
      description: input.description?.trim() || inspected.description || "",
      yaml,
      builtin: false,
      updatedAt: new Date().toISOString(),
      ...(input.sourceWorkflowName?.trim()
        ? { sourceWorkflowName: input.sourceWorkflowName.trim() }
        : {}),
    };
    writeUserTemplate(input.userData, record);
    return {
      ok: true,
      template: {
        id: record.id,
        yaml: record.yaml,
        builtin: false,
        name: record.name,
        description: record.description,
        sourceWorkflowName: record.sourceWorkflowName,
      },
    };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}

export function deleteUserWorkflowTemplate(
  id: string,
  userData: string,
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
): { ok: boolean; error?: string } {
  const safe = sanitizeTemplateId(id);
  if (!safe) return { ok: false, error: "非法模板 id" };
  if (listBuiltinWorkflowTemplates(appRoot, isPackaged, resourcesPath).some((t) => t.id === safe)) {
    return { ok: false, error: `不能删除内置模板：${safe}` };
  }
  const removed = removeUserTemplate(userData, safe);
  return removed ? { ok: true } : { ok: false, error: "模板不存在" };
}
