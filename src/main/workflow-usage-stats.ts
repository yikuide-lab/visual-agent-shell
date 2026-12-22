/**
 * 扫描项目 .vca/workflow-state/runs/*.transcript.jsonl，聚合用量。
 */
import fs from "node:fs";
import path from "node:path";
import {
  aggregateWorkflowUsage,
  summarizeTranscriptRun,
  type TranscriptLikeEvent,
  type WorkflowUsageRow,
} from "../shared/workflow-usage-stats";

const SAFE_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\.transcript\.jsonl$/;
const MAX_FILES = 400;
const MAX_BYTES = 512 * 1024;

export function listWorkflowUsage(cwd: string): { ok: true; rows: WorkflowUsageRow[] } | { ok: false; error: string } {
  if (typeof cwd !== "string" || !cwd.trim()) return { ok: false, error: "无效的工作目录" };
  const absCwd = path.resolve(cwd);
  const dir = path.join(absCwd, ".vca", "workflow-state", "runs");
  if (!dir.startsWith(absCwd + path.sep) && dir !== absCwd) return { ok: false, error: "路径越界" };
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => SAFE_FILE.test(n)).slice(0, MAX_FILES);
  } catch {
    return { ok: true, rows: [] };
  }
  const runs = [];
  for (const n of names) {
    const file = path.join(dir, n);
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_BYTES) continue;
      const text = fs.readFileSync(file, "utf8");
      const events: TranscriptLikeEvent[] = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          events.push(JSON.parse(line) as TranscriptLikeEvent);
        } catch {
          /* skip */
        }
      }
      const run = summarizeTranscriptRun(events);
      if (run) runs.push(run);
    } catch {
      /* skip */
    }
  }
  return { ok: true, rows: aggregateWorkflowUsage(runs) };
}
