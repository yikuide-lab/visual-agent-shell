import { useMemo, useState } from "react";
import { BarChart3, Radar } from "lucide-react";
import { useTranslation } from "../i18n";

/**
 * Harness 各维度对比图（纯 SVG，零依赖）。
 *
 * 8 维度评分表（截至 2026-09）。
 * 两种视图：雷达图（多工具叠加）+ 柱状图（单维度并排）。
 */

export interface HarnessScores {
  ctx: number;        // 上下文工程
  session: number;    // 会话/断点恢复
  rollback: number;   // 回滚/检查点
  perm: number;       // 权限与沙箱
  orch: number;       // 编排/子代理
  ext: number;        // 扩展性(hooks/skills)
  eco: number;        // 生态/社区
  priv: number;       // 隐私透明度
}

export interface HarnessTool {
  name: string;
  color: string;
  scores: HarnessScores;
}

/** 8 个维度的中文标签与键名。 */
export const DIMENSIONS: { key: keyof HarnessScores; label: string }[] = [
  { key: "ctx", label: "上下文工程" },
  { key: "session", label: "会话恢复" },
  { key: "rollback", label: "回滚/检查点" },
  { key: "perm", label: "权限/沙箱" },
  { key: "orch", label: "编排/子代理" },
  { key: "ext", label: "扩展性" },
  { key: "eco", label: "生态/社区" },
  { key: "priv", label: "隐私透明" },
];

/**
 * 评分数据汇总各工具的维度表现与 Visual Agent Shell 的实现情况。
 *
 * 读法提醒：**八个维度的加权和不是一个有意义的数字**。
 * Claude Code 是单内核深度打磨，VAS 是多内核协议层，用同一把尺子量两种东西，
 * 平均分掩盖的是结构差异而非差距。正确的读法是两条独立问题：
 *   1) 单内核深度打磨离标杆还差多少 → 看雷达左侧维度；
 *   2) 多内核协议层产生了哪些单内核拿不到的杠杆，
 *      雷达图里没有对应维度（那正是它无处可画的原因）。
 * 生态维度同理：可发布性是一次性动作，不该混进能力分里长期计分。
 */
export const HARNESS_DATA: Record<string, HarnessScores> = {
  "Claude Code": { ctx: 4.5, session: 4.5, rollback: 5, perm: 4.5, orch: 5, ext: 5, eco: 5, priv: 3.5 },
  // 生态侧包含 AWF 市场、社区发布溯源、协作循环和本机执行节点。
  // rollback 为 4.5：文件回滚已覆盖，plan 级回滚可一并退回计划摘录。
  "Visual Agent Shell": { ctx: 4.5, session: 4.5, rollback: 4.5, perm: 4.5, orch: 4.5, ext: 4.5, eco: 3, priv: 5 },
  "Qoder": { ctx: 4.5, session: 2.5, rollback: 2.5, perm: 3, orch: 3.5, ext: 2.5, eco: 3, priv: 3 },
  "Codex CLI": { ctx: 4, session: 3.5, rollback: 3.5, perm: 5, orch: 3, ext: 3.5, eco: 4, priv: 4 },
  "Cursor": { ctx: 4, session: 2.5, rollback: 3, perm: 3, orch: 3, ext: 3, eco: 4.5, priv: 3.5 },
  "Gemini CLI": { ctx: 3.5, session: 2.5, rollback: 1.5, perm: 3, orch: 3, ext: 3, eco: 4, priv: 3.5 },
  "Trae/CodeBuddy": { ctx: 3.5, session: 2.5, rollback: 2.5, perm: 3, orch: 3, ext: 2.5, eco: 3.5, priv: 3 },
};

/** 工具颜色。 */
export const TOOL_COLORS: Record<string, string> = {
  "Claude Code": "#4d8dff",
  "Visual Agent Shell": "#22c55e",
  "Qoder": "#ef4444",
  "Codex CLI": "#8b5cf6",
  "Cursor": "#06b6d4",
  "Gemini CLI": "#64748b",
  "Trae/CodeBuddy": "#ec4899",
};

const SIZE = 360;
const CENTER = SIZE / 2;
const RADIUS = 130;
const MAX_SCORE = 5;

/** 计算第 i 个维度的轴端点坐标。 */
function axisPoint(i: number, score: number): { x: number; y: number } {
  const angle = (Math.PI * 2 * i) / DIMENSIONS.length - Math.PI / 2;
  const r = (score / MAX_SCORE) * RADIUS;
  return { x: CENTER + r * Math.cos(angle), y: CENTER + r * Math.sin(angle) };
}

/** 生成多边形路径。 */
function polygonPath(scores: HarnessScores): string {
  return DIMENSIONS.map((d, i) => {
    const p = axisPoint(i, scores[d.key]);
    return `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(" ") + " Z";
}

/** 轴标签位置（外侧）。 */
function labelPos(i: number): { x: number; y: number } {
  const angle = (Math.PI * 2 * i) / DIMENSIONS.length - Math.PI / 2;
  const r = RADIUS + 28;
  return { x: CENTER + r * Math.cos(angle), y: CENTER + r * Math.sin(angle) };
}

// ============================================================
// 雷达图
// ============================================================

export function ComparisonRadar({ tools }: { tools: HarnessTool[] }) {
  const t = useTranslation();
  if (tools.length === 0) return null;
  return (
    <div className="comparison-radar-wrap">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="comparison-radar"
        role="img"
        aria-label={t("各维度雷达图")}
      >
        {/* 网格：5 层同心多边形 */}
        {[1, 2, 3, 4, 5].map((level) => {
          const fake = {} as HarnessScores;
          for (const d of DIMENSIONS) fake[d.key] = level as never;
          return (
            <polygon
              key={level}
              points={polygonPath(fake).replace(/M|L|Z/g, "").trim().split(" ").map((pt) => pt.replace(",", " ")).join(" ")}
              fill="none"
              stroke="var(--border-soft)"
              strokeWidth={level === 5 ? 1.2 : 0.5}
            />
          );
        })}
        {/* 轴线 */}
        {DIMENSIONS.map((_, i) => {
          const p = axisPoint(i, MAX_SCORE);
          return (
            <line
              key={i}
              x1={CENTER} y1={CENTER}
              x2={p.x} y2={p.y}
              stroke="var(--border-soft)"
              strokeWidth={0.5}
            />
          );
        })}
        {/* 各工具数据层 */}
        {tools.map((t) => (
          <g key={t.name}>
            <polygon
              points={polygonPath(t.scores).replace(/M|L|Z/g, "").trim().split(" ").map((pt) => pt.replace(",", " ")).join(" ")}
              fill={t.color}
              fillOpacity={0.12}
              stroke={t.color}
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
            {/* 顶点标注分值 */}
            {DIMENSIONS.map((d, i) => {
              const p = axisPoint(i, t.scores[d.key]);
              return (
                <circle key={d.key} cx={p.x} cy={p.y} r={2.5} fill={t.color} />
              );
            })}
          </g>
        ))}
        {/* 轴标签 */}
        {DIMENSIONS.map((d, i) => {
          const pos = labelPos(i);
          return (
            <text
              key={d.key}
              x={pos.x}
              y={pos.y}
              textAnchor="middle"
              dominantBaseline="central"
              className="radar-label"
            >
              {t(d.label)}
            </text>
          );
        })}
      </svg>
      {/* 图例 */}
      <div className="comparison-legend">
        {tools.map((t) => (
          <span key={t.name} className="comparison-legend-item">
            <span className="comparison-legend-dot" style={{ background: t.color }} />
            {t.name}
          </span>
        ))}
      </div>
    </div>
  );
}

// ============================================================
// 柱状图（单维度并排）
// ============================================================

export function ComparisonBars({
  tools,
  dimension,
}: {
  tools: HarnessTool[];
  dimension: keyof HarnessScores;
}) {
  const t = useTranslation();
  const dimLabel = t(DIMENSIONS.find((d) => d.key === dimension)?.label ?? dimension);
  const barHeight = 22;
  const barGap = 8;
  const labelWidth = 100;
  const chartWidth = 260;
  const svgHeight = tools.length * (barHeight + barGap) + 30;
  return (
    <div className="comparison-bars-wrap">
      <div className="comparison-bars-title">{dimLabel}</div>
      <svg viewBox={`0 0 ${labelWidth + chartWidth + 30} ${svgHeight}`} className="comparison-bars" role="img" aria-label={t("{0}对比").replace("{0}", String(dimLabel))}>
        {/* 刻度线 */}
        {[0, 1, 2, 3, 4, 5].map((v) => {
          const x = labelWidth + (v / MAX_SCORE) * chartWidth;
          return (
            <g key={v}>
              <line x1={x} y1={20} x2={x} y2={svgHeight - 5} stroke="var(--border-soft)" strokeWidth={0.5} />
              <text x={x} y={14} textAnchor="middle" className="bar-scale">{v}</text>
            </g>
          );
        })}
        {/* 各工具条 */}
        {tools.map((t, i) => {
          const y = 25 + i * (barHeight + barGap);
          const w = (t.scores[dimension] / MAX_SCORE) * chartWidth;
          return (
            <g key={t.name}>
              <text x={labelWidth - 8} y={y + barHeight / 2} textAnchor="end" dominantBaseline="central" className="bar-label">
                {t.name}
              </text>
              <rect x={labelWidth} y={y} width={chartWidth} height={barHeight} rx={4} fill="var(--bg-2)" />
              <rect x={labelWidth} y={y} width={Math.max(w, 2)} height={barHeight} rx={4} fill={t.color} fillOpacity={0.85} />
              <text x={labelWidth + Math.max(w, 2) + 6} y={y + barHeight / 2} dominantBaseline="central" className="bar-value">
                {t.scores[dimension]}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ============================================================
// 主容器：工具选择 + 视图切换
// ============================================================

const ALL_TOOL_NAMES = Object.keys(HARNESS_DATA);
const DEFAULT_SELECTED = ["Claude Code", "Visual Agent Shell", "Qoder"];

export function ComparisonPanel() {
  const t = useTranslation();
  const [selected, setSelected] = useState<string[]>(DEFAULT_SELECTED);
  const [view, setView] = useState<"radar" | "bars">("radar");
  const [barDim, setBarDim] = useState<keyof HarnessScores>("rollback");

  const tools = useMemo(
    () =>
      selected
        .filter((n) => HARNESS_DATA[n])
        .map((n) => ({ name: n, color: TOOL_COLORS[n] ?? "#888", scores: HARNESS_DATA[n] })),
    [selected],
  );

  const toggle = (name: string): void => {
    setSelected((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : prev.length < 5 ? [...prev, name] : prev,
    );
  };

  return (
    <div className="comparison-panel">
      <div className="comparison-controls">
        <div className="comparison-toggles">
          {ALL_TOOL_NAMES.map((n) => (
            <button
              key={n}
              className={`comparison-toggle ${selected.includes(n) ? "active" : ""}`}
              style={selected.includes(n) ? { borderColor: TOOL_COLORS[n] } : undefined}
              onClick={() => toggle(n)}
            >
              <span className="comparison-legend-dot" style={{ background: TOOL_COLORS[n] ?? "#888" }} />
              {n}
            </button>
          ))}
        </div>
        <div className="comparison-view-switch">
          <button
            type="button"
            className={`btn btn-ghost btn-icon ${view === "radar" ? "active" : ""}`}
            aria-pressed={view === "radar"}
            onClick={() => setView("radar")}
            title={t("雷达图")}
          >
            <Radar size={14} />
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon ${view === "bars" ? "active" : ""}`}
            aria-pressed={view === "bars"}
            onClick={() => setView("bars")}
            title={t("柱状图")}
          >
            <BarChart3 size={14} />
          </button>
          {view === "bars" && (
            <select
              className="select"
              value={barDim}
              onChange={(e) => setBarDim(e.target.value as keyof HarnessScores)}
            >
              {DIMENSIONS.map((d) => (
                <option key={d.key} value={d.key}>{d.label}</option>
              ))}
            </select>
          )}
        </div>
      </div>
      {view === "radar" ? (
        <ComparisonRadar tools={tools} />
      ) : (
        <ComparisonBars tools={tools} dimension={barDim} />
      )}
    </div>
  );
}
