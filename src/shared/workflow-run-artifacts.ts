/**
 * 从工作流步骤输出 / shared 提取可打开的文件、网址，以及可展示的 JSON 结构。
 */

export type WorkflowArtifactKind = "file" | "url" | "json";

export interface WorkflowArtifact {
  kind: WorkflowArtifactKind;
  /** 文件相对/绝对路径，或 http(s) URL */
  value: string;
  /** 来源：步骤 id 或 shared 键 */
  source: string;
  /** JSON 对象（kind=json） */
  data?: unknown;
}

const URL_RE = /https?:\/\/[^\s)\]>"']+/g;
const LOCAL_URL_RE = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::|\/|$)/i;
const FILE_EXT_RE =
  /\.(?:md|txt|html?|ya?ml|json|csv|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|css|scss|less|xml|toml|ini|sh|bash|zsh|sql|png|jpe?g|gif|webp|svg|pdf|xlsx?|docx?|zip)$/i;
const PATH_IN_TEXT_RE =
  /(?:^|[\s"'`(=:[])((?:\.{1,2}\/|\/)?(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8})/g;
const FILE_KEY_RE = /^(path|file|filepath|file_path|filename|output_path|out|dest|html|markdown|report_path)$/i;
const URL_KEY_RE = /^(url|href|link|uri|website|preview|homepage)$/i;
const FILES_KEY_RE = /^(files|paths|artifacts|outputs)$/i;
const MAX = 40;

export function isLocalPreviewUrl(url: string): boolean {
  return LOCAL_URL_RE.test(url);
}

export function looksLikeUrl(s: string): boolean {
  return /^https?:\/\/\S+$/i.test(s.trim());
}

export function looksLikeFilePath(s: string): boolean {
  const t = s.trim().replace(/^['"`]|['"`]$/g, "");
  if (!t || t.length > 240 || t.includes("://") || t.includes("\n")) return false;
  if (t.startsWith("<") || t.startsWith("{")) return false;
  if (FILE_EXT_RE.test(t)) return true;
  return /^(?:\.{1,2}\/|\/|[A-Za-z]:[\\/])/.test(t) && t.includes("/") && !t.endsWith("/");
}

function pushUnique(out: WorkflowArtifact[], item: WorkflowArtifact): void {
  if (out.length >= MAX) return;
  if (out.some((x) => x.kind === item.kind && x.value === item.value)) return;
  out.push(item);
}

function walkJson(value: unknown, source: string, out: WorkflowArtifact[], depth = 0): void {
  if (out.length >= MAX || depth > 5 || value == null) return;
  if (typeof value === "string") {
    const t = value.trim();
    if (looksLikeUrl(t)) pushUnique(out, { kind: "url", value: t, source });
    else if (looksLikeFilePath(t)) pushUnique(out, { kind: "file", value: t, source });
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 30)) walkJson(item, source, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  const rec = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(rec)) {
    if (FILE_KEY_RE.test(k) && typeof v === "string" && looksLikeFilePath(v)) {
      pushUnique(out, { kind: "file", value: v.trim(), source });
    } else if (URL_KEY_RE.test(k) && typeof v === "string" && looksLikeUrl(v)) {
      pushUnique(out, { kind: "url", value: v.trim(), source });
    } else if (FILES_KEY_RE.test(k)) {
      walkJson(v, source, out, depth + 1);
    } else {
      walkJson(v, source, out, depth + 1);
    }
  }
}

function harvestText(text: string, source: string, out: WorkflowArtifact[]): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      walkJson(parsed, source, out);
      if (parsed && typeof parsed === "object") {
        pushUnique(out, { kind: "json", value: source, source, data: parsed });
      }
      return;
    } catch {
      /* fall through to regex harvest */
    }
  }
  for (const m of trimmed.matchAll(URL_RE)) {
    pushUnique(out, { kind: "url", value: m[0], source });
  }
  for (const m of trimmed.matchAll(PATH_IN_TEXT_RE)) {
    const p = m[1];
    if (looksLikeFilePath(p)) pushUnique(out, { kind: "file", value: p, source });
  }
}

export function extractWorkflowArtifacts(input: {
  steps: Record<string, { output?: string; status?: string }>;
  order: string[];
  shared: Record<string, unknown>;
}): WorkflowArtifact[] {
  const out: WorkflowArtifact[] = [];
  for (const id of input.order) {
    const output = input.steps[id]?.output;
    if (typeof output === "string") harvestText(output, id, out);
  }
  for (const [key, val] of Object.entries(input.shared)) {
    if (key === "vision_append" && typeof val === "string") {
      harvestText(val, "shared", out);
      continue;
    }
    if (typeof val === "string") harvestText(val, `shared.${key}`, out);
    else walkJson(val, `shared.${key}`, out);
  }
  return out;
}
