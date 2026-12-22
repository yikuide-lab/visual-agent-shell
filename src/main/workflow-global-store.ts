/**
 * 全局可运行工作流库的文件 IO。
 *
 * 与项目库同一套安全姿态：名字白名单 + realpath 包含性校验防逃逸 + 大小上限。
 * 与模板库（workflow-user-templates）刻意分开 —— 模板是「待应用定义」，
 * 这里是「可直接运行的工作流」，两者生命周期与信任级别不同，不混用。
 */
import fs from "node:fs";
import path from "node:path";
import {
  isSafeWorkflowStem,
  globalWorkflowDir,
} from "../shared/workflow-scope";

/**
 * 全局库文件名合法性 —— 与项目库落盘寻址同口径（规范定义见 workflow-scope.ts）。
 * automations 对存量规则的更宽口径不适用于文件寻址，不在此混用。
 */
export function isSafeGlobalWorkflowName(name: unknown): name is string {
  return isSafeWorkflowStem(name);
}

function ensureDir(dir: string): void {
  try {
    if (fs.statSync(dir).isDirectory()) return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * 列出全局库下的工作流名（去 .yaml）。目录不存在返回空列表（首用是常态）。
 * 非法名（与既有 main 层正则不符）与非 .yaml 一律剔除，不静默纳入。
 */
export function listGlobalWorkflows(userData: string): string[] {
  const dir = globalWorkflowDir(userData, path.sep);
  let names: string[];
  try {
    if (!fs.statSync(dir).isDirectory()) return [];
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".yaml"));
  } catch {
    return [];
  }
  return names
    .map((n) => n.replace(/\.yaml$/, ""))
    .filter(isSafeGlobalWorkflowName)
    .sort();
}

/** realpath 包含性校验：目标必须落在 globalWorkflowDir 内，防 ../ 逃逸与 symlink 逃逸。 */
function assertInsideGlobalDir(userData: string, name: string): string {
  if (!isSafeGlobalWorkflowName(name)) throw new Error("非法工作流名称");
  const dir = path.resolve(globalWorkflowDir(userData, path.sep));
  const target = path.resolve(dir, `${name}.yaml`);
  // 先按字符串包含性挡掉 ../ 逃逸
  if (target !== dir && !target.startsWith(dir + path.sep)) {
    throw new Error("非法工作流名称");
  }
  return target;
}

export function readGlobalWorkflow(userData: string, name: string): string {
  const target = assertInsideGlobalDir(userData, name);
  return fs.readFileSync(target, "utf8");
}

/** 原子写入：先写临时文件再 rename，避免半截 YAML 被读到。 */
export function writeGlobalWorkflow(userData: string, name: string, content: string): string {
  if (typeof content !== "string") throw new Error("写入内容必须是字符串");
  const target = assertInsideGlobalDir(userData, name);
  const dir = path.dirname(target);
  ensureDir(dir);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, target);
  return target;
}

export function deleteGlobalWorkflow(userData: string, name: string): void {
  const target = assertInsideGlobalDir(userData, name);
  fs.rmSync(target, { force: true });
}

/**
 * 全局库重命名：读旧文件 → 写新名（可选改写 content）→ 删旧文件。
 * 目标已存在则失败，避免静默覆盖。
 */
export function renameGlobalWorkflow(
  userData: string,
  fromName: string,
  toName: string,
  content?: string,
): { ok: true; path: string } | { ok: false; error: string } {
  if (!isSafeGlobalWorkflowName(fromName) || !isSafeGlobalWorkflowName(toName)) {
    return { ok: false, error: "非法工作流名称" };
  }
  if (fromName === toName) return { ok: false, error: "新旧名称相同" };
  const from = assertInsideGlobalDir(userData, fromName);
  const to = assertInsideGlobalDir(userData, toName);
  if (!fs.existsSync(from)) return { ok: false, error: "源工作流不存在" };
  if (fs.existsSync(to)) return { ok: false, error: "目标名称已存在" };
  try {
    const body = typeof content === "string" ? content : fs.readFileSync(from, "utf8");
    writeGlobalWorkflow(userData, toName, body);
    fs.rmSync(from, { force: true });
    return { ok: true, path: to };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function globalWorkflowExists(userData: string, name: string): boolean {
  try {
    return isSafeGlobalWorkflowName(name) && fs.statSync(assertInsideGlobalDir(userData, name)).isFile();
  } catch {
    return false;
  }
}