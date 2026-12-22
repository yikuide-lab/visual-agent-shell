import { describe, expect, it } from "vitest";
import { computeDogfood, turnsToCsv, type DogfoodSessionRecord } from "../src/shared/dogfood";
import type { TurnUsageRecord } from "../src/shared/usage-turns";

/** dogfood 指标集：分母为 0 时不谎报 0%；缺失字段写空串而非 0。 */

function turn(over: Partial<TurnUsageRecord> = {}): TurnUsageRecord {
  return { sessionId: "s1", turnNo: 1, providerId: "p", kernel: "kimi", recordedAt: 1000, ...over };
}

function sess(over: Partial<DogfoodSessionRecord> = {}): DogfoodSessionRecord {
  return { sessionId: "s1", kernel: "kimi", rewinds: 0, crashed: false, endedAt: 2000, ...over };
}

describe("computeDogfood：汇总", () => {
  it("回合/会话/工具/返工/崩溃 汇总正确", () => {
    const r = computeDogfood(
      [
        turn({ turnNo: 1, tools: 3, timing: { ttftMs: 100, totalMs: 1000 } }),
        turn({ turnNo: 2, tools: 2, timing: { ttftMs: 300, totalMs: 3000 } }),
      ],
      [sess({ rewinds: 1 }), sess({ sessionId: "s2", crashed: true })],
    );
    expect(r.totals.turns).toBe(2);
    expect(r.totals.sessions).toBe(2);
    expect(r.totals.tools).toBe(5);
    expect(r.totals.rewinds).toBe(1);
    expect(r.totals.crashedSessions).toBe(1);
    expect(r.totals.reworkRate).toBeCloseTo(0.5);
    expect(r.totals.crashRate).toBeCloseTo(0.5);
  });

  it("分母为 0 时不谎报 0%（undefined 而非 0）", () => {
    const r = computeDogfood([], []);
    expect(r.totals.reworkRate).toBeUndefined();
    expect(r.totals.crashRate).toBeUndefined();
    expect(r.byClass).toEqual({});
  });

  it("有回合但无会话 → 崩溃率 undefined（没测到 ≠ 0%）", () => {
    const r = computeDogfood([turn()], []);
    expect(r.totals.reworkRate).toBe(0);
    expect(r.totals.crashRate).toBeUndefined();
  });

  it("小样本给出提醒：p90 在 <20 回合时不稳定", () => {
    expect(computeDogfood([turn()], [sess()]).caveat).toMatch(/样本仅 1/);
    const many = Array.from({ length: 20 }, (_, i) => turn({ turnNo: i + 1 }));
    expect(computeDogfood(many, [sess()]).caveat).toBeUndefined();
  });
});

describe("computeDogfood：按模型类别分组（自动路由的输入）", () => {
  it("深度思考档的思考耗时与实时档的 TTFT 分开呈现", () => {
    const r = computeDogfood(
      [
        turn({ latencyClass: "realtime", timing: { ttftMs: 50, totalMs: 300 }, phaseAware: true }),
        turn({ latencyClass: "realtime", turnNo: 2, timing: { ttftMs: 90, totalMs: 500 }, phaseAware: true }),
        turn({ latencyClass: "deliberative", turnNo: 3, timing: { ttftMs: 900, thinkingMs: 8000, totalMs: 12000 }, phaseAware: true }),
      ],
      [sess()],
    );
    expect(Object.keys(r.byClass).sort()).toEqual(["deliberative", "realtime"]);
    expect(r.byClass.realtime.ttftP50).toBe(70);
    expect(r.byClass.deliberative.thinkingP50).toBe(8000);
    expect(r.byClass.deliberative.totalP50).toBe(12000);
  });

  it("未判定类别的回合归入 unknown 而不是被丢掉", () => {
    const r = computeDogfood([turn()], [sess()]);
    expect(Object.keys(r.byClass)).toEqual(["unknown"]);
  });
});

describe("turnsToCsv：缺失写空串，不写 0", () => {
  it("表头与行对齐", () => {
    const csv = turnsToCsv([
      turn({ model: "glm-5.3-flash", latencyClass: "realtime", tools: 2, timing: { ttftMs: 100, totalMs: 900 } }),
    ]);
    const [head, row] = csv.split("\n");
    expect(head.split(",").length).toBe(row.split(",").length);
    expect(row).toContain("glm-5.3-flash");
    expect(row).toContain("realtime");
  });

  it("未上报的 token 分项与思考时长为空串（不是 0）", () => {
    const row = turnsToCsv([turn({ timing: { ttftMs: 10 } })]).split("\n")[1];
    expect(row).toContain(",,");
    // thinkingMs 未发生 → 空
    expect(row.split(",")[14]).toBe("");
    expect(row.split(",")[9]).toBe("");
  });

  it("含分隔符/引号的字段被正确转义", () => {
    const csv = turnsToCsv([turn({ model: 'weird,"model"' })]);
    expect(csv).toContain('"weird,""model"""');
  });

  it("空记录只出表头", () => {
    expect(turnsToCsv([]).split("\n").length).toBe(1);
  });
});