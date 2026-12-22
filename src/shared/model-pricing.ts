/**
 * 模型公开标价（$/1M tokens）—— 本地缓存与粗档推导。
 * 不作计费依据；仅供 UI 展示、同步与辅助设计成本上下文。
 */
import type { PriceTier, ProviderEntry, ProviderModelInfo, ProviderTemplate } from "./providers";
import { findProviderTemplate, isProviderModelEnabled } from "./providers";

export type ModelPricingSource = "sync" | "seed" | "user";

export interface ModelTokenPricing {
  /** USD / 1M input tokens */
  inputPer1M?: number;
  outputPer1M?: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
  currency?: "USD";
  syncedAt?: number;
  source?: ModelPricingSource;
}

/** 从公开价表解析出的一行（尚未绑定本地 model id）。 */
export interface ParsedModelRate {
  /** 价表上的显示名 / slug */
  name: string;
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
}

export type DesignCostBias = "cheap" | "balanced" | "ignore";

export const DESIGN_COST_BIASES: readonly DesignCostBias[] = ["cheap", "balanced", "ignore"];

export function isDesignCostBias(v: unknown): v is DesignCostBias {
  return v === "cheap" || v === "balanced" || v === "ignore";
}

export function resolveDesignCostBias(v: unknown): DesignCostBias {
  return isDesignCostBias(v) ? v : "balanced";
}

/** input $/1M → priceTier 阈值（可测常量）。 */
export const PRICE_TIER_INPUT_THRESHOLDS = {
  freeMax: 0,
  lowMax: 0.5,
  midMax: 3,
} as const;

export function priceTierFromRates(
  rates: Pick<ModelTokenPricing, "inputPer1M" | "outputPer1M">,
): PriceTier {
  const input = rates.inputPer1M;
  if (typeof input === "number" && Number.isFinite(input)) {
    if (input <= PRICE_TIER_INPUT_THRESHOLDS.freeMax) return "free";
    if (input <= PRICE_TIER_INPUT_THRESHOLDS.lowMax) return "low";
    if (input <= PRICE_TIER_INPUT_THRESHOLDS.midMax) return "mid";
    return "high";
  }
  const output = rates.outputPer1M;
  if (typeof output === "number" && Number.isFinite(output)) {
    if (output <= 0) return "free";
    if (output <= 2) return "low";
    if (output <= 10) return "mid";
    return "high";
  }
  return "mid";
}

/** 规范化模型 id / 价表名以便模糊匹配。 */
export function normalizeModelPriceKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[^/]+\//, "") // vendor/
    .replace(/[^a-z0-9]+/g, "");
}

/** 去掉数字后的家族键（容忍 haiku-4-5 vs Haiku 5.5）。 */
export function alphaModelPriceKey(raw: string): string {
  return normalizeModelPriceKey(raw).replace(/[0-9]+/g, "");
}

/**
 * 在候选 id 中找最佳匹配；返回本地 model id 或 undefined。
 * 评分：完全相等 > 互相包含 > 去数字家族相等/包含；同分取更短 id。
 */
export function matchModelIdToRate(
  localIds: readonly string[],
  rateName: string,
): string | undefined {
  const want = normalizeModelPriceKey(rateName);
  const wantAlpha = alphaModelPriceKey(rateName);
  if (!want || localIds.length === 0) return undefined;
  let best: { id: string; score: number } | undefined;
  for (const id of localIds) {
    const key = normalizeModelPriceKey(id);
    if (!key) continue;
    const alpha = alphaModelPriceKey(id);
    let score: number;
    if (key === want) score = 100;
    else if (key.includes(want) || want.includes(key)) {
      score = 70 + Math.min(key.length, want.length);
    } else if (wantAlpha.length >= 6 && alpha === wantAlpha) {
      score = 55;
    } else if (
      wantAlpha.length >= 6 &&
      alpha.length >= 6 &&
      (alpha.includes(wantAlpha) || wantAlpha.includes(alpha))
    ) {
      score = 40 + Math.min(alpha.length, wantAlpha.length);
    } else continue;
    if (!best || score > best.score || (score === best.score && id.length < best.id.length)) {
      best = { id, score };
    }
  }
  return best?.id;
}

export function formatUsdPer1M(n: number | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n <= 0) return "Free";
  if (n >= 10) return `$${n.toFixed(2)}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
  return `$${n.toPrecision(2)}`;
}

export function formatModelPricingBrief(p: ModelTokenPricing | undefined): string {
  if (!p) return "";
  const inn = formatUsdPer1M(p.inputPer1M);
  const out = formatUsdPer1M(p.outputPer1M);
  if (inn === "—" && out === "—") return "";
  return `in ${inn} / out ${out} per 1M`;
}

/** 将解析行应用到本地 models；回写 priceTier（不覆盖用户显式 priceTier 钉死——以 source===user 的 pricing 为准）。 */
export function applyParsedRatesToModels(
  models: Record<string, ProviderModelInfo>,
  rates: readonly ParsedModelRate[],
  opts: { syncedAt?: number; source?: ModelPricingSource; overwriteUser?: boolean } = {},
): { models: Record<string, ProviderModelInfo>; updated: string[]; unmatched: string[] } {
  const syncedAt = opts.syncedAt ?? Date.now();
  const source = opts.source ?? "sync";
  const localIds = Object.keys(models);
  const next: Record<string, ProviderModelInfo> = { ...models };
  const updated: string[] = [];
  const unmatched: string[] = [];
  const claimed = new Set<string>();

  for (const rate of rates) {
    const id = matchModelIdToRate(
      localIds.filter((x) => !claimed.has(x)),
      rate.name,
    );
    if (!id) {
      unmatched.push(rate.name);
      continue;
    }
    claimed.add(id);
    const prev = next[id] ?? {};
    if (!opts.overwriteUser && prev.pricing?.source === "user") continue;
    const pricing: ModelTokenPricing = {
      inputPer1M: rate.inputPer1M,
      outputPer1M: rate.outputPer1M,
      ...(typeof rate.cacheReadPer1M === "number" ? { cacheReadPer1M: rate.cacheReadPer1M } : {}),
      ...(typeof rate.cacheWritePer1M === "number" ? { cacheWritePer1M: rate.cacheWritePer1M } : {}),
      currency: "USD",
      syncedAt,
      source,
    };
    const tier = priceTierFromRates(pricing);
    next[id] = {
      ...prev,
      pricing,
      // 不覆盖用户钉死的 cls；priceTier 随公开价更新（user pricing 已跳过）
      priceTier: tier,
    };
    updated.push(id);
  }
  return { models: next, updated, unmatched };
}

export type PricingCatalogKind = "opencode-console" | "commandcode-goat" | "auto";

export function resolvePricingCatalog(
  entry: Pick<ProviderEntry, "templateId" | "options"> | undefined,
  template?: ProviderTemplate,
): {
  url: string;
  planFeeNote?: string;
  kind: PricingCatalogKind;
} | undefined {
  const tp = template ?? (entry?.templateId ? findProviderTemplate(entry.templateId) : undefined);
  const override = entry?.options?.pricingCatalogUrl?.trim() ?? "";
  const url =
    (override && /^https?:\/\/.+/i.test(override) ? override : undefined) ??
    tp?.pricingCatalogUrl?.trim();
  if (!url) return undefined;
  const tid = tp?.templateId ?? "";
  let kind: PricingCatalogKind = "auto";
  if (tid.startsWith("opencode-go") || tid.startsWith("opencode-")) kind = "opencode-console";
  else if (tid.startsWith("commandcode")) kind = "commandcode-goat";
  return {
    url,
    ...(tp?.planFeeNote?.trim() ? { planFeeNote: tp.planFeeNote.trim() } : {}),
    kind,
  };
}

/** 响应像登录墙 / 鉴权页时提示用户先登录或换公开镜像。 */
export function looksLikePricingAuthWall(text: string): boolean {
  const head = text.slice(0, 12_000);
  const lower = head.toLowerCase();
  const authHint =
    /sign[\s-]?in|log[\s-]?in|登录|登入|請先登入|请先登录|authenticate|auth0|oauth|access denied|unauthorized|401|403|需要登录|未登录/.test(
      lower,
    );
  if (!authHint) return false;
  const hasPriceSignal = /\$\s*\d/.test(head) || /\|\s*input\s*\|/i.test(head);
  return !hasPriceSignal;
}

/** 从 LLM 抽取结果解析单价行（JSON 数组或围栏）。 */
export function parseLlmPricingRates(text: string): ParsedModelRate[] {
  const raw = text.trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : raw).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    const arr = body.match(/\[[\s\S]*\]/);
    if (!arr) return [];
    try {
      parsed = JSON.parse(arr[0]!);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out: ParsedModelRate[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim() : typeof r.model === "string" ? r.model.trim() : "";
    if (!name) continue;
    const inputPer1M =
      typeof r.inputPer1M === "number"
        ? r.inputPer1M
        : typeof r.input === "number"
          ? r.input
          : parseUsdCell(String(r.inputPer1M ?? r.input ?? ""));
    const outputPer1M =
      typeof r.outputPer1M === "number"
        ? r.outputPer1M
        : typeof r.output === "number"
          ? r.output
          : parseUsdCell(String(r.outputPer1M ?? r.output ?? ""));
    if (typeof inputPer1M !== "number" || typeof outputPer1M !== "number") continue;
    if (!Number.isFinite(inputPer1M) || !Number.isFinite(outputPer1M) || inputPer1M < 0 || outputPer1M < 0)
      continue;
    const rate: ParsedModelRate = { name, inputPer1M, outputPer1M };
    const cacheRead =
      typeof r.cacheReadPer1M === "number"
        ? r.cacheReadPer1M
        : parseUsdCell(String(r.cacheReadPer1M ?? r.cacheRead ?? ""));
    const cacheWrite =
      typeof r.cacheWritePer1M === "number"
        ? r.cacheWritePer1M
        : parseUsdCell(String(r.cacheWritePer1M ?? r.cacheWrite ?? ""));
    if (typeof cacheRead === "number") rate.cacheReadPer1M = cacheRead;
    if (typeof cacheWrite === "number") rate.cacheWritePer1M = cacheWrite;
    out.push(rate);
  }
  return out;
}

export function buildPricingAssistPrompt(args: {
  modelIds: string[];
  catalogSnippet: string;
}): string {
  const ids = args.modelIds.slice(0, 80).join(", ");
  return `Extract model token prices (USD per 1M tokens) from the catalog page text below.
Return ONLY a JSON array, no markdown commentary. Each item:
{"name":"model display or id","inputPer1M":number,"outputPer1M":number,"cacheReadPer1M"?:number,"cacheWritePer1M"?:number}
Prefer matching these local model ids when possible: ${ids || "(none)"}
If the page is a login wall with no prices, return [].

Catalog text:
${args.catalogSnippet.slice(0, 14_000)}`;
}

/** 辅助设计：压缩本机启用模型价表（≤40 行）。 */
export function buildPricingContextLines(
  providers: Record<string, ProviderEntry> | undefined,
  limit = 40,
): string[] {
  if (!providers) return [];
  const lines: string[] = [];
  for (const entry of Object.values(providers)) {
    if (!entry?.enabled) continue;
    for (const [mid, info] of Object.entries(entry.models ?? {})) {
      if (!isProviderModelEnabled(info)) continue;
      const brief = formatModelPricingBrief(info.pricing);
      const tier = info.priceTier ?? "mid";
      lines.push(
        brief
          ? `${entry.id}/${mid}: tier=${tier}; ${brief}`
          : `${entry.id}/${mid}: tier=${tier}`,
      );
      if (lines.length >= limit) return lines;
    }
  }
  return lines;
}

export function designCostBiasInstruction(bias: DesignCostBias): string {
  switch (bias) {
    case "cheap":
      return [
        "Cost preference: CHEAP.",
        "Prefer fewer LLM steps and capabilities that typically bind to free/low-tier models.",
        "Avoid deliberative/high-cost paths unless the user explicitly needs them.",
        "Still never write physical provider/model ids into YAML.",
      ].join(" ");
    case "ignore":
      return [
        "Cost preference: IGNORE COST.",
        "Optimize for quality and clarity of the conceptual workflow only;",
        "do not prefer cheaper capabilities.",
        "Still never write physical provider/model ids into YAML.",
      ].join(" ");
    default:
      return [
        "Cost preference: BALANCED.",
        "Balance capability quality with typical cost; prefer mid-tier when either extreme is unnecessary.",
        "Still never write physical provider/model ids into YAML.",
      ].join(" ");
  }
}

/** 解析美元单元格：Free / $1.00 / — / Not listed。拒绝裸数字（避免把 score/上下文当单价）。 */
export function parseUsdCell(raw: string): number | undefined {
  const s = raw.trim();
  if (!s || s === "—" || s === "-" || /^not\s*listed$/i.test(s)) return undefined;
  if (/^free$/i.test(s)) return 0;
  if (!/^\$/.test(s) && !/usd/i.test(s)) return undefined;
  const m = s.replace(/,/g, "").match(/\$\s*([0-9]+(?:\.[0-9]+)?)/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * 通用 Markdown 表解析：找表头含 Input/Output 的表，按列索引抽价。
 * nameCol 默认第 0 列。
 */
export function parseMarkdownPricingTable(
  md: string,
  opts: {
    nameCol?: number;
    inputHeader?: RegExp;
    outputHeader?: RegExp;
    cacheReadHeader?: RegExp;
    cacheWriteHeader?: RegExp;
  } = {},
): ParsedModelRate[] {
  const nameCol = opts.nameCol ?? 0;
  const inputRe = opts.inputHeader ?? /^input$/i;
  const outputRe = opts.outputHeader ?? /^output$/i;
  const cacheReadRe = opts.cacheReadHeader ?? /cache\s*read/i;
  const cacheWriteRe = opts.cacheWriteHeader ?? /cache\s*write/i;

  const lines = md.split(/\r?\n/);
  const out: ParsedModelRate[] = [];
  let i = 0;
  while (i < lines.length) {
    const headerCells = splitMdRow(lines[i] ?? "");
    if (headerCells.length < 2) {
      i += 1;
      continue;
    }
    const inputIdx = headerCells.findIndex((c) => inputRe.test(c.trim()));
    const outputIdx = headerCells.findIndex((c) => outputRe.test(c.trim()));
    if (inputIdx < 0 || outputIdx < 0) {
      i += 1;
      continue;
    }
    const cacheReadIdx = headerCells.findIndex((c) => cacheReadRe.test(c.trim()));
    const cacheWriteIdx = headerCells.findIndex((c) => cacheWriteRe.test(c.trim()));
    // skip separator
    i += 1;
    if (i < lines.length && /^\|?\s*:?-{3,}/.test(lines[i] ?? "")) i += 1;
    while (i < lines.length) {
      const row = lines[i] ?? "";
      if (!row.includes("|")) break;
      const cells = splitMdRow(row);
      if (cells.length < 2) break;
      // 可能是另一张表的表头
      if (cells.some((c) => inputRe.test(c.trim()) && outputRe.test(c.trim()))) break;
      const nameRaw = stripMdLinks(cells[nameCol] ?? "").trim();
      if (!nameRaw || /^model$/i.test(nameRaw)) {
        i += 1;
        continue;
      }
      const inputPer1M = parseUsdCell(cells[inputIdx] ?? "");
      const outputPer1M = parseUsdCell(cells[outputIdx] ?? "");
      if (inputPer1M === undefined && outputPer1M === undefined) {
        i += 1;
        continue;
      }
      const rate: ParsedModelRate = {
        name: nameRaw.replace(/\s+/g, " ").slice(0, 120),
        inputPer1M: inputPer1M ?? 0,
        outputPer1M: outputPer1M ?? 0,
      };
      if (cacheReadIdx >= 0) {
        const v = parseUsdCell(cells[cacheReadIdx] ?? "");
        if (v !== undefined) rate.cacheReadPer1M = v;
      }
      if (cacheWriteIdx >= 0) {
        const v = parseUsdCell(cells[cacheWriteIdx] ?? "");
        if (v !== undefined) rate.cacheWritePer1M = v;
      }
      out.push(rate);
      i += 1;
    }
  }
  return out;
}

function splitMdRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  if (!trimmed.includes("|")) return [];
  return trimmed.split("|").map((c) => c.trim());
}

function stripMdLinks(s: string): string {
  // [text](url) → text；连续多个取第一个有意义的
  return s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/<[^>]+>/g, "").trim();
}

/** OpenCode console/models：表头 Model | Features | Input | Output | Cache read | Cache write */
export function parseOpenCodeConsoleModelsMd(md: string): ParsedModelRate[] {
  return parseMarkdownPricingTable(md, { nameCol: 0 });
}

/**
 * Command Code GOAT：表列较多，通常含 Input / Output（或类似单价列）。
 * 文档用 Free / $x.xx；取首个含 Input+Output 的表。
 */
export function parseCommandCodeGoatMd(md: string): ParsedModelRate[] {
  // GOAT 表可能把 Input/Output 标成裸价格列；先试标准头，再试含 $ 的宽表：
  // Model | ctx | score | Input | Output | Cache | …
  const standard = parseMarkdownPricingTable(md, { nameCol: 0 });
  if (standard.length > 0) return standard;
  // 某些版本表头无 "Input" 字样而用多列数字——回落：找含 Free/$ 单元格最多的表
  return parseGoatLooseTable(md);
}

function parseGoatLooseTable(md: string): ParsedModelRate[] {
  const lines = md.split(/\r?\n/);
  const out: ParsedModelRate[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = splitMdRow(lines[i] ?? "");
    if (cells.length < 4) continue;
    // 寻找像 "Claude Haiku" 开头且后续有 Free/$ 的数据行
    const name = stripMdLinks(cells[0] ?? "").trim();
    if (!name || name.length < 2) continue;
    const moneyIdx: number[] = [];
    for (let c = 1; c < cells.length; c++) {
      const v = parseUsdCell(cells[c] ?? "");
      if (v !== undefined) moneyIdx.push(c);
    }
    if (moneyIdx.length < 2) continue;
    // 启发式：前两个货币列为 input/output
    const inputPer1M = parseUsdCell(cells[moneyIdx[0]!] ?? "") ?? 0;
    const outputPer1M = parseUsdCell(cells[moneyIdx[1]!] ?? "") ?? 0;
    out.push({ name: name.replace(/\s+/g, " ").slice(0, 120), inputPer1M, outputPer1M });
  }
  return out;
}

/** 离线种子（fetch 失败时按模板 kind 回落）。 */
export const PRICING_SEED_OPENCODE: readonly ParsedModelRate[] = [
  { name: "Claude Haiku 5.5", inputPer1M: 0.1, outputPer1M: 0.5, cacheReadPer1M: 0.01, cacheWritePer1M: 0.125 },
  { name: "Claude Sonnet 5.5", inputPer1M: 2, outputPer1M: 10, cacheReadPer1M: 0.2, cacheWritePer1M: 2.5 },
  { name: "DeepSeek V4.1 Flash", inputPer1M: 0.3, outputPer1M: 1.2, cacheReadPer1M: 0.006 },
  { name: "GLM-5.3-Flash", inputPer1M: 0.1, outputPer1M: 0.4 },
  { name: "Kimi K3", inputPer1M: 0.6, outputPer1M: 2.5 },
  { name: "MiMo-V2.5-Pro", inputPer1M: 0.4, outputPer1M: 1.6 },
];

export const PRICING_SEED_COMMANDCODE: readonly ParsedModelRate[] = [
  { name: "Claude Haiku 5.5", inputPer1M: 0.1, outputPer1M: 0.5, cacheReadPer1M: 0.01, cacheWritePer1M: 0.125 },
  { name: "Claude Sonnet 5.5", inputPer1M: 2, outputPer1M: 10, cacheReadPer1M: 0.1, cacheWritePer1M: 2.5 },
  { name: "DeepSeek V4.1 Flash Fast", inputPer1M: 0.16, outputPer1M: 0.58, cacheReadPer1M: 0.016 },
  { name: "MiMo V2.6 Flash", inputPer1M: 0.14, outputPer1M: 0.28, cacheReadPer1M: 0.0028 },
  { name: "GPT-6 Luna", inputPer1M: 0.1, outputPer1M: 0.5, cacheReadPer1M: 0.01, cacheWritePer1M: 0.125 },
  { name: "Beam 1.0", inputPer1M: 0, outputPer1M: 0 },
];

export function seedRatesForKind(kind: PricingCatalogKind): readonly ParsedModelRate[] {
  if (kind === "commandcode-goat") return PRICING_SEED_COMMANDCODE;
  return PRICING_SEED_OPENCODE;
}

export function sanitizeModelTokenPricing(v: unknown): ModelTokenPricing | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const raw = v as Record<string, unknown>;
  const num = (x: unknown): number | undefined =>
    typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 1_000_000 ? x : undefined;
  const inputPer1M = num(raw.inputPer1M);
  const outputPer1M = num(raw.outputPer1M);
  const cacheReadPer1M = num(raw.cacheReadPer1M);
  const cacheWritePer1M = num(raw.cacheWritePer1M);
  if (
    inputPer1M === undefined &&
    outputPer1M === undefined &&
    cacheReadPer1M === undefined &&
    cacheWritePer1M === undefined
  ) {
    return undefined;
  }
  const out: ModelTokenPricing = {};
  if (inputPer1M !== undefined) out.inputPer1M = inputPer1M;
  if (outputPer1M !== undefined) out.outputPer1M = outputPer1M;
  if (cacheReadPer1M !== undefined) out.cacheReadPer1M = cacheReadPer1M;
  if (cacheWritePer1M !== undefined) out.cacheWritePer1M = cacheWritePer1M;
  if (raw.currency === "USD") out.currency = "USD";
  else if (inputPer1M !== undefined || outputPer1M !== undefined) out.currency = "USD";
  if (typeof raw.syncedAt === "number" && Number.isFinite(raw.syncedAt) && raw.syncedAt > 0) {
    out.syncedAt = Math.round(raw.syncedAt);
  }
  if (raw.source === "sync" || raw.source === "seed" || raw.source === "user") {
    out.source = raw.source;
  }
  return out;
}
