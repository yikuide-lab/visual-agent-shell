import { describe, expect, it } from "vitest";
import {
  GLOBAL_WORKFLOW_DIR,
  shadowedGlobalNames,
  globalWorkflowDir,
  globalWorkflowPath,
  mergeWorkflowLists,
  filterRunnableWorkflows,
  pickEffectiveRef,
  pickRefByScope,
  projectWorkflowPath,
  resolveWorkflowPath,
  isValidWorkflowName,
  isSafeWorkflowStem,
  WORKFLOW_NAME_RE,
  type WorkflowRef,
} from "../src/shared/workflow-scope";

/**
 * 作用域寻址与合并。
 *
 * 产品确认的三条设计：运行时绑定项目 cwd / 同名项目优先+分区标注 / 寻址用判别联合。
 * 重点回归「同名不静默丢弃全局那份」—— 用户可能就想跑全局版本。
 */

const UD = "/userData";
const CWD = "/proj";

describe("寻址：project / global 落到不同库", () => {
  it("project 走 <cwd>/.vca/workflows（与既有路径逐字一致，零回归）", () => {
    expect(projectWorkflowPath(CWD, "demo")).toBe("/proj/.vca/workflows/demo.yaml");
  });

  it("global 走 <userData>/workflow-global（可运行库，与模板库不是同一个）", () => {
    expect(GLOBAL_WORKFLOW_DIR).toBe("workflow-global");
    expect(globalWorkflowPath(UD, "demo")).toBe("/userData/workflow-global/demo.yaml");
    expect(globalWorkflowDir(UD)).toBe("/userData/workflow-global");
  });

  it("resolveWorkflowPath 按 scope 分派", () => {
    const ctx = { cwd: CWD, userData: UD };
    expect(resolveWorkflowPath({ scope: "project", name: "a", cwd: CWD }, ctx)).toBe(
      "/proj/.vca/workflows/a.yaml",
    );
    expect(resolveWorkflowPath({ scope: "global", name: "a" }, ctx)).toBe(
      "/userData/workflow-global/a.yaml",
    );
  });

  it("global 引用不需要 cwd —— 这正是「运行时绑定项目」的对偶面", () => {
    const ctx = { userData: UD };
    expect(resolveWorkflowPath({ scope: "global", name: "a" }, ctx)).toBe(
      "/userData/workflow-global/a.yaml",
    );
  });

  it("project 引用缺 cwd → null（无从寻址就说不，绝不猜一个库）", () => {
    const ref: WorkflowRef = { scope: "project", name: "a", cwd: "" };
    expect(resolveWorkflowPath(ref, { userData: UD })).toBeNull();
    // ctx.cwd 可兜底（有活动项目时）
    expect(resolveWorkflowPath(ref, { cwd: CWD, userData: UD })).toBe(
      "/proj/.vca/workflows/a.yaml",
    );
  });
});

describe("合并列表：项目优先，但全局那份不丢", () => {
  it("两库独有条目各自 effective", () => {
    const merged = mergeWorkflowLists(["p1"], ["g1"], CWD);
    expect(merged).toEqual([
      { name: "g1", scope: "global", effective: true, shadowed: false, enabled: true },
      { name: "p1", scope: "project", cwd: CWD, effective: true, shadowed: false, enabled: true },
    ]);
  });

  it("filterRunnableWorkflows 跳过 disabled，缺省视为可跑", () => {
    const rows = [
      { name: "a", enabled: true },
      { name: "b", enabled: false },
      { name: "c" },
    ];
    expect(filterRunnableWorkflows(rows).map((r) => r.name)).toEqual(["a", "c"]);
  });

  it("同名：project 生效、global 被遮蔽但**仍在列表里**（可显式选全局那份）", () => {
    const merged = mergeWorkflowLists(["dup"], ["dup"], CWD);
    expect(merged).toHaveLength(1); // 名字去重
    const dup = merged[0];
    expect(dup.scope).toBe("project"); // 项目优先
    expect(dup.effective).toBe(true);
    expect(dup.shadowed).toBe(true); // 标注：全局那份被遮蔽
  });

  it("同名时 UI 可按 scope 取到被遮蔽的全局条目（不静默丢弃）", () => {
    const projectNames = ["dup"], globalNames = ["dup"];
    const merged = mergeWorkflowLists(projectNames, globalNames, CWD);
    expect(pickRefByScope(merged, "dup", "project")).toEqual({
      scope: "project", name: "dup", cwd: CWD,
    });
    // 被遮蔽的全局条目不在 merged 行里，但凭全局名单仍可达
    expect(pickRefByScope(merged, "dup", "global")).toBeNull();
    expect(pickRefByScope(merged, "dup", "global", globalNames)).toEqual({
      scope: "global", name: "dup",
    });
  });

  it("shadowedGlobalNames 报出被遮蔽的全局条目", () => {
    expect(shadowedGlobalNames(["dup", "p"], ["dup", "g1"])).toEqual(["dup"]);
    expect(shadowedGlobalNames([], ["g1"])).toEqual([]);
  });

  it("同名冲突被记录在 project 条目上，global 独有条目照常出现", () => {
    const merged = mergeWorkflowLists(["dup"], ["dup", "solo"], CWD);
    const globals = merged.filter((w) => w.scope === "global");
    expect(globals.map((w) => w.name)).toEqual(["solo"]);
    expect(merged.find((w) => w.name === "dup")?.shadowed).toBe(true);
  });

  it("结果按名排序（UI 列表稳定）", () => {
    const merged = mergeWorkflowLists(["b", "a"], ["c"], CWD);
    expect(merged.map((w) => w.name)).toEqual(["a", "b", "c"]);
  });

  it("空库 → 空列表", () => {
    expect(mergeWorkflowLists([], [], CWD)).toEqual([]);
  });
});

describe("取生效引用", () => {
  it("默认运行项：同名取项目那份", () => {
    const merged = mergeWorkflowLists(["dup"], ["dup"], CWD);
    expect(pickEffectiveRef(merged, "dup")).toEqual({ scope: "project", name: "dup", cwd: CWD });
  });

  it("项目没有该名 → 回落到全局", () => {
    const merged = mergeWorkflowLists([], ["solo"], CWD);
    expect(pickEffectiveRef(merged, "solo")).toEqual({ scope: "global", name: "solo" });
  });

  it("两库都没有 → null（不硬凑）", () => {
    expect(pickEffectiveRef([], "nope")).toBeNull();
    expect(pickRefByScope(mergeWorkflowLists(["a"], [], CWD), "nope", "global")).toBeNull();
  });
});
describe("文件名口径统一", () => {
  it("AWF 导入的 safeStem 产物必须能通过校验（否则导入成功却打不开）", () => {
    // awf.ts writeImportedYaml: fileStem.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64)
    const stem = "my.community-workflow.v2";
    expect(stem.replace(/[^A-Za-z0-9._-]/g, "_")).toBe(stem);
    expect(isValidWorkflowName(stem)).toBe(true);
    expect(isSafeWorkflowStem(stem)).toBe(true);
  });

  it("含点号/大写/长名的合法文件名被接受", () => {
    for (const ok of ["my.wf", "My_WF-2", "a".repeat(121)]) {
      expect(WORKFLOW_NAME_RE.test(ok)).toBe(true);
    }
  });

  it("穿越/隐藏/非法字符一律拒绝（纵深：正则 + isSafeWorkflowStem 双层）", () => {
    for (const bad of ["../evil", "a/b", "a\\b", ".hidden", "..", ".", "_x", "中文", "a b", "a".repeat(122), ""]) {
      expect(isSafeWorkflowStem(bad)).toBe(false);
    }
    // 含 NUL
    expect(isSafeWorkflowStem("a\0b")).toBe(false);
  });
});
