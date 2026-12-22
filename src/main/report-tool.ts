/**
 * 报告渲染进程内工具：`tool://local/report.render`。
 *
 * 复用随包脚本 `resources/workflow-report-doc.mjs`（Light 纸面 HTML），
 * 不把渲染逻辑复制进主进程；用 `ELECTRON_RUN_AS_NODE` 以 node 模式启动同一個 exe。
 * 输出路径必须落在项目目录内（assertInsideCwd）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertInsideCwd } from "./kernels/acp/fs-guard";

export const REPORT_TOOL_URI = "tool://local/report.render";
export const REPORT_TOOL_PATH = "report.render";

export interface ReportToolDeps {
  appRoot: string;
  isPackaged: boolean;
  resourcesPath: string;
  /** 当前步骤 cwd（优先于全局活动项目） */
  cwd?: () => string | undefined;
}

function reportScript(deps: ReportToolDeps): string {
  return deps.isPackaged
    ? path.join(deps.resourcesPath, "workflow-report-doc.mjs")
    : path.join(deps.appRoot, "resources", "workflow-report-doc.mjs");
}

function runReportScript(
  deps: ReportToolDeps,
  cwd: string,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [reportScript(deps), ...args], {
      cwd,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`报告渲染超时（${timeoutMs}ms）`));
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout = (stdout + String(chunk)).slice(-16_384);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-16_384);
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}

export function createReportInprocTools(
  deps: ReportToolDeps,
): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
  return {
    [REPORT_TOOL_PATH]: async (args) => {
      const base = deps.cwd?.()?.trim();
      if (!base) throw new Error("报告渲染缺少项目目录");
      const destRaw = typeof args.dest === "string" ? args.dest.trim() : "";
      if (!destRaw) throw new Error("报告渲染缺少 dest（输出路径）");
      const dest = assertInsideCwd(base, destRaw);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const markdown =
        typeof args.markdown === "string"
          ? args.markdown
          : typeof args.body === "string"
            ? args.body
            : "";
      const title = typeof args.title === "string" ? args.title.slice(0, 200) : "工作流报告";
      const question = typeof args.question === "string" ? args.question.slice(0, 4000) : "";
      const kicker = typeof args.kicker === "string" ? args.kicker.slice(0, 80) : "";
      // 正文走临时文件（--body-file / --question-file）而不是环境变量：
      // Windows 环境块约 32KB、Linux 单参数也有上限，长报告必须落盘传参。
      // 临时目录同样走 cwd jail：防 `.vca` 被 symlink 到项目外。
      const tmpRoot = assertInsideCwd(base, path.join(".vca", "tmp"));
      fs.mkdirSync(tmpRoot, { recursive: true });
      const tmpDir = fs.mkdtempSync(path.join(tmpRoot, "report-"));
      const bodyFile = path.join(tmpDir, "body.md");
      const questionFile = path.join(tmpDir, "question.md");
      try {
        fs.writeFileSync(bodyFile, markdown.slice(0, 400_000), "utf8");
        if (question) fs.writeFileSync(questionFile, question, "utf8");
        const cli = [
          "--title",
          title,
          "--dest",
          dest,
          "--body-file",
          bodyFile,
          ...(question ? ["--question-file", questionFile] : []),
          ...(kicker ? ["--kicker", kicker] : []),
        ];
        const result = await runReportScript(deps, base, cli, 60_000);
        if (result.code !== 0) {
          throw new Error(
            `报告渲染失败（exit ${String(result.code)}）：${result.stderr.trim().slice(0, 500) || "无错误输出"}`,
          );
        }
        const stat = fs.statSync(dest, { throwIfNoEntry: false });
        return {
          path: dest,
          relative: path.relative(base, dest),
          bytes: stat?.size ?? 0,
        };
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  };
}
