import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { effectivePath, resolveProgramInPath } from "./kernels/login-path";

/**
 * 项目任务查询（驾驶舱「项目任务管控」数据源）。
 *
 * 受控 bd 查询——全应用唯一的 bd spawn 点（仿 launch-kernel 安全模式）：
 * 程序名字面量 "bd" + 固定参数 ["list", "--json"]，shell:false，5s 超时，
 * 输出上限 2MB。只读查询，不进入内核 AllowedProgram 白名单（security.md）。
 * 另以纯 fs 读 .beads/interactions.jsonl 尾部作「最近动态」流。
 */

export interface BdIssueInfo {
  id: string;
  title: string;
  status: string;
  priority: number;
  owner?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface BdInteractionInfo {
  ts: string;
  actor: string;
  issueId: string;
  field: string;
  from?: string;
  to?: string;
}

export interface ProjectIssuesResult {
  ok: boolean;
  error?: string;
  projectDir?: string;
  issues: BdIssueInfo[];
  interactions: BdInteractionInfo[];
}

const OUTPUT_CAP = 2 * 1024 * 1024;

export function queryProjectIssues(cwd: string): Promise<ProjectIssuesResult> {
  return new Promise((resolve) => {
    const finish = (r: ProjectIssuesResult): void => resolve(r);
    if (!cwd || !fs.existsSync(path.join(cwd, ".beads"))) {
      finish({ ok: false, error: "该项目目录没有 .beads/（在项目里 bd init 后可用任务管控）", issues: [], interactions: [] });
      return;
    }

    // GUI 环境 PATH 可能缺 ~/.local/bin：经 login-path 解析 bd 绝对路径
    const bdPath = resolveProgramInPath("bd", effectivePath(), { platform: process.platform });
    if (!bdPath) {
      finish({ ok: false, error: "未找到 bd CLI（安装 beads 后可用任务管控）", issues: [], interactions: [] });
      return;
    }

    let done = false;
    let out = "";
    let err = "";
    const settle = (r: ProjectIssuesResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      finish(r);
    };

    const child = spawn(bdPath, ["list", "--json"], {
      cwd,
      shell: false,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      settle({ ok: false, error: "bd 查询超时（5s）", projectDir: cwd, issues: [], interactions: readInteractions(cwd) });
    }, 5000);

    child.stdout.on("data", (c: Buffer) => {
      if (out.length < OUTPUT_CAP) out += String(c);
    });
    child.stderr.on("data", (c: Buffer) => {
      if (err.length < 4000) err += String(c);
    });
    child.on("error", (e) => {
      settle({ ok: false, error: `bd 启动失败: ${e.message}`, projectDir: cwd, issues: [], interactions: readInteractions(cwd) });
    });
    child.on("close", (code) => {
      if (code !== 0) {
        settle({ ok: false, error: `bd 退出码 ${code ?? "?"}${err ? `：${err.slice(0, 200)}` : ""}`, projectDir: cwd, issues: [], interactions: readInteractions(cwd) });
        return;
      }
      settle({ ok: true, projectDir: cwd, issues: parseBdIssues(out), interactions: readInteractions(cwd) });
    });
  });
}

/** bd list --json → BdIssueInfo[]（字段容错映射）。 */
export function parseBdIssues(raw: string): BdIssueInfo[] {
  try {
    const data = JSON.parse(raw) as unknown;
    const list = Array.isArray(data) ? data : [];
    const out: BdIssueInfo[] = [];
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const r = item as Record<string, unknown>;
      const id = typeof r.id === "string" ? r.id : "";
      if (!id) continue;
      out.push({
        id,
        title: typeof r.title === "string" ? r.title : id,
        status: typeof r.status === "string" ? r.status : "unknown",
        priority: typeof r.priority === "number" ? r.priority : 2,
        owner: typeof r.owner === "string" ? r.owner : undefined,
        createdAt: typeof r.created_at === "string" ? r.created_at : undefined,
        updatedAt: typeof r.updated_at === "string" ? r.updated_at : undefined,
      });
      if (out.length >= 200) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** interactions.jsonl 尾读上限：日志无界增长时驾驶舱挂载不拖主进程。 */
const INTERACTIONS_TAIL_BYTES = 256 * 1024;

/** .beads/interactions.jsonl 尾部（最近动态流，纯 fs）。 */
export function readInteractions(cwd: string, limit = 12): BdInteractionInfo[] {
  try {
    // 只读文件尾部（对齐整行），不再无界全量读
    const file = path.join(cwd, ".beads", "interactions.jsonl");
    const st = fs.statSync(file);
    let raw: string;
    if (st.size > INTERACTIONS_TAIL_BYTES) {
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(INTERACTIONS_TAIL_BYTES);
        fs.readSync(fd, buf, 0, INTERACTIONS_TAIL_BYTES, st.size - INTERACTIONS_TAIL_BYTES);
        raw = buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
      raw = raw.slice(raw.indexOf("\n") + 1); // 丢弃可能截断的首行
    } else {
      raw = fs.readFileSync(file, "utf8");
    }
    const lines = raw.split("\n").filter(Boolean).slice(-limit);
    const out: BdInteractionInfo[] = [];
    for (const line of lines) {
      try {
        const r = JSON.parse(line) as {
          created_at?: string; actor?: string; issue_id?: string;
          extra?: { field?: string; old_value?: string; new_value?: string };
        };
        if (!r.issue_id) continue;
        out.push({
          ts: r.created_at ?? "",
          actor: r.actor ?? "?",
          issueId: r.issue_id,
          field: r.extra?.field ?? "",
          from: r.extra?.old_value,
          to: r.extra?.new_value,
        });
      } catch {
        // 损坏行跳过
      }
    }
    return out.reverse();
  } catch {
    return [];
  }
}
