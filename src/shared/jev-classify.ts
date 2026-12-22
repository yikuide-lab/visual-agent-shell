/**
 * JEV 难度分类：解析 OpenAI 兼容模型返回的 easy|standard|hard。
 * 主进程调用 LLM；本模块仅做响应解析与 prompt，便于单测。
 */

import type { DifficultyTier } from "./workflow-settings";

export const JEV_CLASSIFY_SYSTEM = `You are a problem-difficulty classifier for an agent workflow router.
Classify the user problem into exactly one difficulty tier:
- easy: short Q&A, greetings, trivial edits, lookups
- standard: typical coding/analysis tasks with moderate scope
- hard: multi-file systems work, deep debugging, architecture, high ambiguity

Reply with ONLY a JSON object: {"difficulty":"easy"|"standard"|"hard"}
No markdown fences, no extra keys, no commentary.`;

/** 从模型文本中提取难度档；失败返回 null。 */
export function parseJevDifficultyResponse(text: string): DifficultyTier | null {
  const raw = typeof text === "string" ? text.trim() : "";
  if (!raw) return null;
  // 直接 JSON
  const direct = tryParseDifficultyJson(raw);
  if (direct) return direct;
  // 剥 markdown fence
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const fromFence = tryParseDifficultyJson(fenced[1].trim());
    if (fromFence) return fromFence;
  }
  // 抓取首个 {...}
  const brace = raw.match(/\{[\s\S]*\}/);
  if (brace?.[0]) {
    const fromBrace = tryParseDifficultyJson(brace[0]);
    if (fromBrace) return fromBrace;
  }
  // 裸词
  const lower = raw.toLowerCase();
  if (/\beasy\b/.test(lower)) return "easy";
  if (/\bhard\b/.test(lower)) return "hard";
  if (/\bstandard\b/.test(lower)) return "standard";
  return null;
}

function tryParseDifficultyJson(s: string): DifficultyTier | null {
  try {
    const v = JSON.parse(s) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const d = (v as Record<string, unknown>).difficulty;
    if (d === "easy" || d === "hard" || d === "standard") return d;
    return null;
  } catch {
    return null;
  }
}

export function buildJevClassifyPrompt(userText: string): string {
  const body = userText.trim().slice(0, 4000);
  return `${JEV_CLASSIFY_SYSTEM}\n\nUser problem:\n${body || "(empty)"}`;
}
