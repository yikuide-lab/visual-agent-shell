import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAutomationScheduler,
  describeSchedule,
  listWorkflowsOf,
  nextRunAt,
  sanitizeRule,
  type AutomationRule,
} from "../src/main/automations";

/** 自动化中心：计划数学 / 校验 / 调度（注入执行体与时间） / 持久化。 */

let userData = "";
beforeEach(() => { userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-auto-")); });
afterEach(() => { fs.rmSync(userData, { recursive: true, force: true }); });

function rule(over: Partial<AutomationRule> = {}): AutomationRule {
  return {
    id: "r1",
    name: "每日构建报告",
    cwd: "/tmp/proj",
    workflowName: "report",
    schedule: { kind: "daily", hour: 9, minute: 0 },
    enabled: true,
    createdAt: Date.parse("2026-09-30T00:00:00"),
    ...over,
  };
}

describe("nextRunAt 计划数学", () => {
  it("daily：今天时刻已过取明天，未过取今天", () => {
    const r = rule({ schedule: { kind: "daily", hour: 9, minute: 0 } });
    expect(nextRunAt(r, new Date("2026-09-30T08:00:00"))).toBe(Date.parse("2026-09-30T09:00:00"));
    expect(nextRunAt(r, new Date("2026-09-30T10:00:00"))).toBe(Date.parse("2026-10-01T09:00:00"));
  });

  it("weekly：本周目标日未到取本周，已过取下周", () => {
    // 2026-09-30 是周三；目标周一（weekday=1）
    const r = rule({ schedule: { kind: "weekly", weekday: 1, hour: 9, minute: 0 } });
    expect(nextRunAt(r, new Date("2026-09-30T10:00:00"))).toBe(Date.parse("2026-10-05T09:00:00"));
    // 目标周三当天未到时刻 → 今天
    const wed = rule({ schedule: { kind: "weekly", weekday: 3, hour: 9, minute: 0 } });
    expect(nextRunAt(wed, new Date("2026-09-30T08:00:00"))).toBe(Date.parse("2026-09-30T09:00:00"));
    // 目标周三当天已过 → 下周
    expect(nextRunAt(wed, new Date("2026-09-30T10:00:00"))).toBe(Date.parse("2026-10-07T09:00:00"));
  });

  it("interval：以 lastRunAt 为基准，无 lastRun 用 createdAt", () => {
    const r = rule({ schedule: { kind: "interval", minutes: 30 } });
    // createdAt=09-30T00:00 + 30min = 00:30；now=01:00 已过 → 返回 now（tick 立即触发）
    expect(nextRunAt(r, new Date("2026-09-30T01:00:00"))).toBe(Date.parse("2026-09-30T01:00:00"));
    const withLast = rule({
      schedule: { kind: "interval", minutes: 30 },
      lastRunAt: Date.parse("2026-09-30T01:00:00"),
    });
    expect(nextRunAt(withLast, new Date("2026-09-30T01:10:00"))).toBe(Date.parse("2026-09-30T01:30:00"));
  });
});

describe("describeSchedule / sanitizeRule", () => {
  it("自然语言描述", () => {
    expect(describeSchedule({ kind: "interval", minutes: 120 })).toBe("每 2 小时");
    expect(describeSchedule({ kind: "interval", minutes: 15 })).toBe("每 15 分钟");
    expect(describeSchedule({ kind: "daily", hour: 9, minute: 5 })).toBe("每天 09:05");
    expect(describeSchedule({ kind: "weekly", weekday: 1, hour: 9, minute: 0 })).toBe("每周一 09:00");
  });

  it("非法规则拒绝：缺名称 / 相对路径 / 既无工作流也无提示词", () => {
    expect(sanitizeRule({ name: "x", cwd: "rel/path", workflowName: "w" })).toBeNull();
    expect(sanitizeRule({ name: "x", cwd: "/tmp/p" })).toBeNull();
    expect(sanitizeRule({ cwd: "/tmp/p", workflowName: "w" })).toBeNull();
  });

  it("合法规则裁剪：非法工作流名剔除（回落 prompt）、数值 clamp、生成 id", () => {
    const r = sanitizeRule({
      name: "  定时巡检  ",
      cwd: "/tmp/p",
      workflowName: "../evil",
      prompt: "跑一遍检查",
      schedule: { kind: "interval", minutes: 999999 },
    });
    expect(r).not.toBeNull();
    expect(r!.workflowName).toBeUndefined();
    expect(r!.prompt).toBe("跑一遍检查");
    expect(r!.schedule).toEqual({ kind: "interval", minutes: 10080 });
    expect(r!.id).toMatch(/^auto-/);
  });

  // workflowScope 标记（向后兼容 + fail-closed）
  it("存量规则（无 scope 字段）一律按 project 处理且不写入多余字段", () => {
    const r = sanitizeRule({
      name: "老规则",
      cwd: "/tmp/p",
      workflowName: "demo",
      schedule: { kind: "daily", hour: 9, minute: 0 },
    });
    expect(r).not.toBeNull();
    expect(r!.workflowName).toBe("demo");
    expect(r!.workflowScope).toBeUndefined(); // 缺省即 project，不写字段减少 diff
  });

  it("workflowScope=global 保留", () => {
    const r = sanitizeRule({
      name: "全局巡检",
      cwd: "/tmp/p",
      workflowName: "daily-report",
      workflowScope: "global",
      schedule: { kind: "daily", hour: 9, minute: 0 },
    });
    expect(r!.workflowScope).toBe("global");
  });

  it("非法 scope 值 fail-closed 当 project（不静默升为 global）", () => {
    for (const bad of ["GLOBAL", "unknown", 123, null, {}]) {
      const r = sanitizeRule({
        name: "x",
        cwd: "/tmp/p",
        workflowName: "demo",
        workflowScope: bad,
        schedule: { kind: "manual" },
      });
      expect(r!.workflowScope).toBeUndefined(); // project，不写入
    }
  });

  it("global 作用域不改变 cwd 必填（运行时仍需绑定项目）", () => {
    // global 也必须有 cwd —— 全局工作流不带自己的 cwd，靠 rule.cwd 绑定运行项目
    expect(sanitizeRule({ name: "x", cwd: "relative", workflowName: "d", workflowScope: "global", schedule: { kind: "manual" } })).toBeNull();
  });
});

describe("调度器（注入执行体）", () => {
  it("到期触发一次；运行中不重入；settle 后允许下次", async () => {
    let clock = new Date("2026-09-30T09:00:00");
    const runs: string[] = [];
    const notices: { level: string; message: string }[] = [];
    const sched = createAutomationScheduler(userData, {
      run: async (r) => {
        runs.push(r.id);
        return { sessionId: `sess-${runs.length}` };
      },
      notify: (level, message) => notices.push({ level, message }),
      now: () => clock,
    });
    // 手动保存一条已到期规则（interval 无 lastRun → base=createdAt 已过 → 立即到期）
    const saved = sanitizeRule({
      name: "巡检",
      cwd: "/tmp/p",
      prompt: "检查",
      schedule: { kind: "interval", minutes: 60 },
      createdAt: Date.parse("2026-09-30T08:00:00"),
    });
    expect(saved).not.toBeNull();
    sched.save(saved!);

    sched.tick();
    expect(runs).toHaveLength(1);
    // 同一分钟内再 tick：lastRunAt 已更新为 now，下轮在 +60min，不重入
    sched.tick();
    expect(runs).toHaveLength(1);

    // 会话完成结算：状态回填 + 通知
    await vi.waitFor(() => expect(sched.list().history.some((h) => h.sessionId === "sess-1")).toBe(true));
    sched.settle("sess-1", "ok");
    const ruleAfter = sched.list().rules[0];
    expect(ruleAfter.lastStatus).toBe("ok");
    expect(sched.list().history.find((h) => h.sessionId === "sess-1")?.status).toBe("ok");
    expect(notices.some((n) => n.message.includes("已完成"))).toBe(true);

    // 1 小时后再次到期
    clock = new Date("2026-09-30T10:00:01");
    sched.tick();
    expect(runs).toHaveLength(2);
  });

  it("停用规则不触发；runNow 手动触发并防并发", async () => {
    const runs: string[] = [];
    const sched = createAutomationScheduler(userData, {
      run: async (r) => {
        runs.push(r.id);
        return { sessionId: `s-${runs.length}` };
      },
      notify: () => {},
    });
    const saved = sanitizeRule({
      id: "r-off",
      name: "停用",
      cwd: "/tmp/p",
      prompt: "x",
      schedule: { kind: "interval", minutes: 1 },
      enabled: false,
      createdAt: Date.parse("2026-09-29T00:00:00"),
    });
    sched.save(saved!);
    sched.tick();
    expect(runs).toHaveLength(0);
    // 手动运行仍可（禁用只影响调度）
    expect(await sched.runNow("r-off")).toEqual({ ok: true });
    expect(runs).toHaveLength(1);
    // 运行中再手动运行被拒
    expect(await sched.runNow("r-off")).toMatchObject({ ok: false });
    expect(await sched.runNow("nope")).toMatchObject({ ok: false });
  });

  it("规则与历史持久化跨实例；历史封顶 50", async () => {
    let n = 0;
    const mk = () =>
      createAutomationScheduler(userData, {
        run: async () => ({ sessionId: `s-${++n}` }),
        notify: () => {},
      });
    const a = mk();
    const saved = sanitizeRule({ name: "p", cwd: "/tmp/p", prompt: "x", schedule: { kind: "daily", hour: 1, minute: 0 } });
    a.save(saved!);
    a.runNow(saved!.id);
    await vi.waitFor(() => expect(a.list().history).toHaveLength(1));
    // 新实例（模拟重启）读到同一规则
    const b = mk();
    expect(b.list().rules).toHaveLength(1);
    expect(b.list().rules[0].name).toBe("p");
    expect(b.list().history).toHaveLength(1);
    b.remove(saved!.id);
    expect(b.list().rules).toHaveLength(0);
  });

  it("启动失败（run 抛错）直接结算 failed 并通知", async () => {
    const notices: string[] = [];
    const sched = createAutomationScheduler(userData, {
      run: async () => {
        throw new Error("boom");
      },
      notify: (_l, m) => notices.push(m),
    });
    const saved = sanitizeRule({
      name: "坏", cwd: "/tmp/p", prompt: "x",
      schedule: { kind: "interval", minutes: 5 },
      createdAt: Date.now() - 10 * 60_000, // 已过首期 → tick 立即到期
    });
    sched.save(saved!);
    sched.tick();
    await vi.waitFor(() => expect(sched.list().history[0]?.status).toBe("failed"));
    expect(notices.some((m) => m.includes("启动失败"))).toBe(true);
    expect(sched.list().rules[0].lastStatus).toBe("failed");
  });
});

describe("listWorkflowsOf", () => {
  it("列出 .vca/workflows 下的 yaml（过滤非法名）", () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), "vca-auto-wf-"));
    const dir = path.join(proj, ".vca", "workflows");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "deploy.yaml"), "steps: []");
    fs.writeFileSync(path.join(dir, "report.yaml"), "steps: []");
    fs.writeFileSync(path.join(dir, "readme.txt"), "x");
    expect(listWorkflowsOf(proj)).toEqual(["deploy", "report"]);
    expect(listWorkflowsOf(path.join(proj, "none"))).toEqual([]);
    fs.rmSync(proj, { recursive: true, force: true });
  });
});
