import type { CheckpointFileKind } from "../shared/ipc";
import type { SessionState } from "./store";

/**
 * 会话结果聚合（纯函数，可直测）：
 * - files：session.checkpoints 扁平化，同路径合并（最新 turnNo；曾 created 即展示为「新建」）
 * - urls：assistant 文本里的 http(s) 链接，去重保序，本机地址（localhost/127.0.0.1/0.0.0.0/[::1]）置顶
 * - htmlFiles：files 中 .html/.htm 子集（可 file:// 打开预览）
 */

export interface ResultFile {
  path: string;
  kind: CheckpointFileKind;
  turnNo: number;
}

export interface ResultUrl {
  url: string;
  /** 本地 dev server 地址（面板标「本地预览」并置顶） */
  local: boolean;
}

export interface SessionResults {
  files: ResultFile[];
  urls: ResultUrl[];
  htmlFiles: ResultFile[];
}

const URL_RE = /https?:\/\/[^\s)\]>"']+/g;
const LOCAL_URL_RE = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::|\/|$)/;
const HTML_RE = /\.html?$/i;

export function collectSessionResults(session: SessionState): SessionResults {
  const byPath = new Map<string, ResultFile>();
  for (const turn of session.checkpoints) {
    for (const f of turn.files) {
      const prev = byPath.get(f.path);
      byPath.set(f.path, {
        path: f.path,
        kind: prev?.kind === "created" || f.kind === "created" ? "created" : f.kind,
        turnNo: Math.max(prev?.turnNo ?? 0, turn.turnNo),
      });
    }
  }
  const files = [...byPath.values()];

  const seen = new Set<string>();
  const urls: ResultUrl[] = [];
  for (const item of session.items) {
    if (item.kind !== "assistant") continue;
    for (const m of item.text.matchAll(URL_RE)) {
      const url = m[0];
      if (seen.has(url)) continue;
      seen.add(url);
      urls.push({ url, local: LOCAL_URL_RE.test(url) });
    }
  }
  urls.sort((a, b) => Number(b.local) - Number(a.local));

  return { files, urls, htmlFiles: files.filter((f) => HTML_RE.test(f.path)) };
}

/** 本轮产出计数（turn.completed 提示用）：最新回合的检查点文件数 + 末条助手消息中的链接数。 */
export function turnOutputSummary(session: SessionState): { files: number; urls: number } {
  const latestTurn = session.checkpoints.reduce((m, c) => Math.max(m, c.turnNo), 0);
  const files =
    latestTurn > 0 ? (session.checkpoints.find((c) => c.turnNo === latestTurn)?.files.length ?? 0) : 0;
  const lastAssistant = [...session.items].reverse().find((it) => it.kind === "assistant");
  const urls = lastAssistant ? [...lastAssistant.text.matchAll(URL_RE)].length : 0;
  return { files, urls };
}

/** 会话标题 → Skill 目录名（ASCII 白名单；中文标题无可提取字符时回落占位名）。 */
export function slugifySkillName(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[-.]+/, "")
    .slice(0, 48);
  return slug || "session-skill";
}

/** Skill 蒸馏 prompt：要求内核把本会话经验总结为一个 SKILL.md（```markdown 围栏包裹）。 */
export function buildSkillDistillPrompt(input: {
  title: string;
  files: ResultFile[];
  urls: ResultUrl[];
  scopeName: string;
}): string {
  const lines: string[] = [
    "请把本次会话中可复用的经验蒸馏为一个 Agent Skill，输出一个完整的 SKILL.md 文件内容。",
    "",
    "要求：",
    `- YAML frontmatter 以 --- 包裹，包含 name: ${input.scopeName} 与一行 description（何时应触发该 Skill）；`,
    "- 正文包含：何时使用、操作步骤、注意事项（坑与规避）；",
    "- 全文用一个 ```markdown 代码围栏包裹输出，围栏外不要输出其他内容；",
    "- 只保留可复用的方法论，不要照抄对话记录。",
    "",
    `## 会话标题`,
    input.title,
  ];
  if (input.files.length > 0) {
    lines.push("", "## 产出文件");
    for (const f of input.files) lines.push(`- ${f.path}（${f.kind === "created" ? "新建" : "修改"}）`);
  }
  if (input.urls.length > 0) {
    lines.push("", "## 相关链接");
    for (const u of input.urls) lines.push(`- ${u.url}`);
  }
  return lines.join("\n");
}

/**
 * 从助手回复提取 SKILL.md 草稿：
 * 优先 ```markdown/```md 围栏内容；无围栏但全文以 frontmatter（---）开头则取全文；否则 null。
 */
export function extractSkillDraft(text: string): string | null {
  const fence = text.match(/```(?:markdown|md)[^\S\n]*\n([\s\S]*?)```/);
  if (fence && fence[1].trim().startsWith("---")) return fence[1].trim();
  const trimmed = text.trim();
  if (trimmed.startsWith("---")) return trimmed;
  return null;
}

/** 兜底本地草稿：会话已关闭/内核不可用时生成（含产出文件清单与对话要点占位）。 */
export function buildLocalSkillDraft(session: SessionState, name: string): string {
  const results = collectSessionResults(session);
  const userTurns = session.items.filter((it) => it.kind === "user").map((it) => it.text.trim());
  const lines: string[] = [
    "---",
    `name: ${name}`,
    `description: 从会话「${session.meta.title}」蒸馏的工作经验（本地模板，请补充完善）`,
    "---",
    "",
    `# ${session.meta.title}`,
    "",
    "## 何时使用",
    "",
    "（待补充：什么场景下应触发本 Skill）",
    "",
    "## 会话产出",
    "",
  ];
  if (results.files.length > 0) {
    for (const f of results.files) lines.push(`- ${f.path}（${f.kind === "created" ? "新建" : "修改"}）`);
  } else {
    lines.push("（无文件产出）");
  }
  lines.push("", "## 任务要点", "");
  for (const t of userTurns.slice(0, 10)) lines.push(`- ${t.split("\n")[0].slice(0, 120)}`);
  lines.push("", "## 步骤与注意事项", "", "（待补充）", "");
  return lines.join("\n");
}
