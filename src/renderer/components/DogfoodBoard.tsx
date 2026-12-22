import { useEffect, useState } from "react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import type { DogfoodReport } from "../../shared/dogfood";

/**
 * dogfood 指标面板。
 *
 * 把「自评」换成「本机真实使用数据」：TTFT / 思考时长 / 工具调用 / 返工率 / 崩溃率。
 * 同时是自动路由「先建议、不自动」的开关依据——没有数据就自动换模型，
 * 是在赌用户的信任。
 *
 * 隐私：数据全在本机，无遥测、无网络外发；导出只能由用户显式点，且只写本地文件。
 */

function fmtMs(ms?: number): string {
  if (ms == null) return "?";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}

function fmtPct(v?: number): string {
  return v == null ? "?" : `${(v * 100).toFixed(1)}%`;
}

const CLASS_LABEL: Record<string, string> = {
  realtime: "实时响应",
  balanced: "均衡",
  deliberative: "深度思考",
  unknown: "未判定",
};

export function DogfoodBoard() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [report, setReport] = useState<DogfoodReport | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 防御：bridge 未就绪或通道缺失（老 preload / 测试桩）时静默空态，
  // 不能让一个只读的面板把整个驾驶舱拖崩。
  const load = (): void => {
    if (typeof bridge?.dogfoodReport !== "function") {
      setReport(null);
      return;
    }
    void bridge
      .dogfoodReport()
      .then(({ report: r }) => setReport(r))
      .catch(() => setReport(null));
  };

  useEffect(load, [bridge]);

  const exportAs = (format: "csv" | "json"): void => {
    if (typeof bridge?.dogfoodExport !== "function") return;
    setBusy(true);
    void bridge
      .dogfoodExport({ format })
      .then((r) => setNote(r.ok ? (r.path ?? t("已导出")) : (r.error ?? t("导出失败"))))
      .catch(() => setNote(t("导出失败")))
      .finally(() => setBusy(false));
  };

  if (!report) return <p className="cockpit-empty">{t("本机指标不可用。")}</p>;
  if (report.totals.turns === 0) {
    return <p className="cockpit-empty">{t("尚无本机回合数据（完成一个回合后出现）。")}</p>;
  }

  return (
    <div className="dogfood-board">
      <p className="dogfood-summary">
        {t("回合 {turns} · 会话 {sessions} · 工具调用 {tools} · 返工率 {rework} · 崩溃率 {crash}").replace(
          "{turns}",
          String(report.totals.turns),
        )
          .replace("{sessions}", String(report.totals.sessions))
          .replace("{tools}", String(report.totals.tools))
          .replace("{rework}", fmtPct(report.totals.reworkRate))
          .replace("{crash}", fmtPct(report.totals.crashRate))}
      </p>
      <table className="dogfood-table">
        <thead>
          <tr>
            <th>{t("模型类别")}</th>
            <th>{t("本机回合数")}</th>
            <th>{t("首字 p50")}</th>
            <th>{t("首字 p90")}</th>
            <th>{t("思考 p50")}</th>
            <th>{t("回合 p50")}</th>
            <th>{t("回合 p90")}</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(report.byClass).map(([cls, s]) => (
            <tr key={cls}>
              <td>{CLASS_LABEL[cls] ?? cls}</td>
              <td>{s.turns}</td>
              <td>{fmtMs(s.ttftP50)}</td>
              <td>{fmtMs(s.ttftP90)}</td>
              <td>{fmtMs(s.thinkingP50)}</td>
              <td>{fmtMs(s.totalP50)}</td>
              <td>{fmtMs(s.totalP90)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.caveat && <p className="dogfood-caveat">{report.caveat}</p>}
      <p className="dogfood-actions">
        <button className="btn btn-ghost" disabled={busy} onClick={() => exportAs("csv")}>
          {t("导出 CSV")}
        </button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => exportAs("json")}>
          {t("导出 JSON")}
        </button>
        <button className="btn btn-ghost" onClick={load}>
          {t("重新统计")}
        </button>
        {note && <span className="dogfood-note">{note}</span>}
      </p>
      <p className="dogfood-privacy">{t("数据仅存本机，无遥测、不外发；导出只写本地文件。")}</p>
    </div>
  );
}