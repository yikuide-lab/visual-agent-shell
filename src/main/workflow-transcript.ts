/**
 * 工作流 Run transcript 读取（JSONL，落在项目 .vca/workflow-state/）。
 */
import fs from "node:fs";
import path from "node:path";

const SAFE_RUN_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export interface TranscriptLine {
  raw: string;
  parsed?: unknown;
}

export function transcriptPath(cwd: string, runId: string): string {
  return path.join(cwd, ".vca", "workflow-state", "runs", `${runId}.transcript.jsonl`);
}

/**
 * 读取 transcript 尾部最多 limit 行（默认 200）。
 * runId / cwd 必须合法；路径限制在 cwd 下。
 */
export function readWorkflowTranscript(
  cwd: string,
  runId: string,
  limit = 200,
): { ok: true; lines: TranscriptLine[]; path: string } | { ok: false; error: string } {
  if (typeof cwd !== "string" || !cwd.trim()) return { ok: false, error: "无效的工作目录" };
  if (typeof runId !== "string" || !SAFE_RUN_ID.test(runId)) return { ok: false, error: "无效的 runId" };
  const absCwd = path.resolve(cwd);
  const file = path.resolve(transcriptPath(absCwd, runId));
  if (!file.startsWith(absCwd + path.sep) && file !== absCwd) {
    return { ok: false, error: "路径越界" };
  }
  if (!fs.existsSync(file)) return { ok: false, error: "transcript 不存在" };
  try {
    const text = fs.readFileSync(file, "utf8");
    const all = text.split("\n").filter((l) => l.trim().length > 0);
    const slice = all.slice(Math.max(0, all.length - Math.max(1, Math.min(2000, limit))));
    const lines: TranscriptLine[] = slice.map((raw) => {
      try {
        return { raw, parsed: JSON.parse(raw) };
      } catch {
        return { raw };
      }
    });
    return { ok: true, lines, path: file };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}
