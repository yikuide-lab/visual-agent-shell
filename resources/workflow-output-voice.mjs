/**
 * 优化输出痕迹：把多模型拼接的正文收成单一叙述，去掉可追溯到具体模型、步骤、内核的署名。
 */

const SPEAKER =
  "(?:专家\\s*)?(?:kimi|claude|gpt(?:-[\\w.]+)?|glm(?:-[\\w.]+)?|gemini|qwen|deepseek|moonshot|chatgpt)";

const SPEAKER_LEAD = new RegExp(
  `(?:^|[\\n])\\s*(?:#{1,6}\\s*)?${SPEAKER}(?:\\s*模型)?\\s*(?:认为|指出|表示|建议|的结论是|的输出是|：|:)\\s*`,
  "gi",
);

const SOURCE_CLAUSE = new RegExp(
  `(?:根据|来自|由|依照|综合)\\s*[^。\\n]{0,32}?(?:模型|内核|专家|步骤|expert-[\\w-]+|${SPEAKER})[^。\\n]{0,24}[。，,]?\\s*`,
  "gi",
);

const ROUTE_TOKEN =
  /\b(?:builtin:[^\s`]+|(?:openai|anthropic|google|moonshot|zhipu|deepseek)\/[\w.@:-]+)\b/gi;

const STUB = /\[[^\]]*(?:local:|local-task:|kernel=|route=|modelRoute)[^\]]*\]\s*/gi;

const META_LINE =
  /^\s*(?:#{1,6}\s*)?(?:模型|内核|kernel|modelRoute|model|路由|步骤)\s*[:：].*$/gim;

const EXPERT_HEADING = /^\s*#{1,6}\s*expert-[\w-]+\s*$/gim;

export function scrubOutputTraces(text) {
  let next = String(text ?? "");
  next = next.replace(STUB, "");
  next = next.replace(META_LINE, "");
  next = next.replace(EXPERT_HEADING, "");
  next = next.replace(SPEAKER_LEAD, "\n");
  next = next.replace(SOURCE_CLAUSE, "");
  next = next.replace(ROUTE_TOKEN, "");
  next = next.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return next;
}

export function buildUnifyOutputPrompt(text) {
  return [
    "请把下面的正文改写成一份独立、连贯的最终回答。",
    "保留事实、数字、结论和必要的小标题。",
    "用同一个作者一气呵成的语气来写。",
    "删掉模型名、厂商名、内核名、步骤名、专家署名，以及「根据某模型 / 某步骤」这类来源说明。",
    "不要写「综合多个模型」或「汇总如下」。",
    "只输出改写后的正文，不要代码围栏。",
    "",
    String(text ?? "").trim(),
  ].join("\n");
}
