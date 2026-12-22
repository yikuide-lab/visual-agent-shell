/**
 * 机器级工作流设置读写：`<userData>/workflow/settings.json`。
 */
import fs from "node:fs";
import path from "node:path";
import type { ProviderEntry } from "../shared/providers";
import {
  defaultWorkflowSettings,
  normalizeWorkflowSettings,
  pruneUnavailableBindingModels,
  type WorkflowModelRoute,
  type WorkflowSettings,
} from "../shared/workflow-settings";

export function getWorkflowSettingsDir(userData: string): string {
  return path.join(userData, "workflow");
}

export function getWorkflowSettingsPath(userData: string): string {
  return path.join(getWorkflowSettingsDir(userData), "settings.json");
}

export function loadWorkflowSettings(userData: string): WorkflowSettings {
  const file = getWorkflowSettingsPath(userData);
  try {
    if (!fs.existsSync(file)) return defaultWorkflowSettings();
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return normalizeWorkflowSettings(raw);
  } catch {
    return defaultWorkflowSettings();
  }
}

/** 校验归一化后原子写入；返回落盘后的设置。 */
export function saveWorkflowSettings(userData: string, next: unknown): WorkflowSettings {
  const normalized = normalizeWorkflowSettings(next);
  const dir = getWorkflowSettingsDir(userData);
  fs.mkdirSync(dir, { recursive: true });
  const file = getWorkflowSettingsPath(userData);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* 非 Unix：忽略 */
  }
  return normalized;
}

/**
 * 从应用 providers 注册表展开 `providerId/modelId` 路由，供设置页绑定下拉。
 * 可选附带 settings.routeGroups → `group:<id>`（供绑定 failover 池）。
 * 仅列出 enabled 条目；无 models 时用 defaultModelId 或空。
 */
export function listWorkflowModelRoutes(
  providers: Record<string, ProviderEntry> | undefined,
  opts?: { routeGroups?: Array<{ id: string; label?: string; enabled?: boolean; candidates?: string[] }> },
): WorkflowModelRoute[] {
  const routes: WorkflowModelRoute[] = [];
  if (providers) {
    for (const entry of Object.values(providers)) {
      if (!entry?.enabled) continue;
      const modelIds = Object.keys(entry.models ?? {}).filter(
        (id) => entry.models[id]?.enabled !== false,
      );
      if (
        entry.defaultModelId &&
        entry.models[entry.defaultModelId]?.enabled !== false &&
        !modelIds.includes(entry.defaultModelId)
      ) {
        modelIds.unshift(entry.defaultModelId);
      }
      if (modelIds.length === 0) continue;
      for (const modelId of modelIds) {
        const value = `${entry.id}/${modelId}`;
        routes.push({
          value,
          label: `${entry.name} / ${modelId}`,
          providerId: entry.id,
          providerName: entry.name,
          modelId,
          kind: entry.kind,
          templateId: entry.templateId,
        });
      }
    }
  }
  for (const g of opts?.routeGroups ?? []) {
    if (g.enabled === false) continue;
    const id = typeof g.id === "string" ? g.id.trim().toLowerCase() : "";
    if (!id) continue;
    const value = `group:${id}`;
    const title = g.label?.trim() || id;
    const hint = (g.candidates ?? []).slice(0, 3).join(" → ");
    routes.push({
      value,
      label: hint ? `组 · ${title}（${hint}）` : `组 · ${title}`,
      providerId: "group",
      providerName: "路由组",
      modelId: id,
      kind: "openai-compatible",
    });
  }
  return routes.sort((a, b) => {
    const ag = a.value.startsWith("group:") ? 0 : 1;
    const bg = b.value.startsWith("group:") ? 0 : 1;
    if (ag !== bg) return ag - bg;
    return a.label.localeCompare(b.label, "zh");
  });
}

/**
 * 按当前 providers / routeGroups 剔除 workflow/settings.json 中的失效模型路由并落盘。
 * 套餐删模后残留绑定会导致运行视图仍展示已下线模型。
 */
export function pruneStaleWorkflowBindings(
  userData: string,
  providers: Record<string, ProviderEntry> | undefined,
  opts?: { routeGroups?: Array<{ id: string; label?: string; enabled?: boolean; candidates?: string[] }> },
): { settings: WorkflowSettings; removed: string[] } {
  const allowed = listWorkflowModelRoutes(providers, opts).map((r) => r.value);
  const current = loadWorkflowSettings(userData);
  const { settings, removed } = pruneUnavailableBindingModels(current, allowed);
  if (removed.length === 0) return { settings: current, removed };
  return { settings: saveWorkflowSettings(userData, settings), removed };
}
