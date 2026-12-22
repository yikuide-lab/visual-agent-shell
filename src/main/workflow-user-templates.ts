import fs from "node:fs";
import path from "node:path";

export interface UserWorkflowTemplate {
  id: string;
  name: string;
  description: string;
  yaml: string;
  builtin: false;
  updatedAt: string;
  sourceWorkflowName?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function sanitizeTemplateId(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 64);
}

export function userTemplatesDir(userData: string): string {
  return path.join(userData, "workflow-user-templates");
}

function templatePath(userData: string, id: string): string {
  return path.join(userTemplatesDir(userData), `${id}.json`);
}

export function allocateUserTemplateId(preferred: string, existingIds: Iterable<string>): string {
  const base = sanitizeTemplateId(preferred) || `template-${Date.now().toString(36)}`;
  const taken = new Set(existingIds);
  if (!taken.has(base)) return base;
  let index = 2;
  let candidate = `${base}-${index}`;
  while (taken.has(candidate)) {
    index += 1;
    candidate = `${base}-${index}`;
  }
  return candidate;
}

export function normalizeUserTemplate(raw: unknown): UserWorkflowTemplate | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? sanitizeTemplateId(raw.id) : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const yaml = typeof raw.yaml === "string" ? raw.yaml : "";
  if (!id || !name || !yaml.trim()) return null;
  return {
    id,
    name,
    description: typeof raw.description === "string" ? raw.description.trim() : "",
    yaml,
    builtin: false,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    ...(typeof raw.sourceWorkflowName === "string" && raw.sourceWorkflowName.trim()
      ? { sourceWorkflowName: raw.sourceWorkflowName.trim() }
      : {}),
  };
}

export function loadUserTemplates(userData: string): UserWorkflowTemplate[] {
  const dir = userTemplatesDir(userData);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: UserWorkflowTemplate[] = [];
  for (const n of names) {
    try {
      const parsed = normalizeUserTemplate(JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")));
      if (parsed) out.push(parsed);
    } catch {
      /* skip corrupt */
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export function writeUserTemplate(userData: string, template: UserWorkflowTemplate): UserWorkflowTemplate {
  const dir = userTemplatesDir(userData);
  fs.mkdirSync(dir, { recursive: true });
  const dest = templatePath(userData, template.id);
  const tmp = `${dest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(template, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, dest);
  return template;
}

export function removeUserTemplate(userData: string, id: string): boolean {
  const safeId = sanitizeTemplateId(id);
  if (!safeId || safeId.includes("..")) return false;
  const dest = templatePath(userData, safeId);
  if (!dest.startsWith(path.resolve(userTemplatesDir(userData)))) return false;
  try {
    fs.rmSync(dest);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}
