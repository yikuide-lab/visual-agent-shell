/**
 * 从公开价表 URL 同步模型单价到 ProviderEntry.models.*.pricing。
 */
import type { ProviderEntry } from "../shared/providers";
import { findProviderTemplate } from "../shared/providers";
import {
  applyParsedRatesToModels,
  buildPricingAssistPrompt,
  looksLikePricingAuthWall,
  parseCommandCodeGoatMd,
  parseLlmPricingRates,
  parseOpenCodeConsoleModelsMd,
  resolvePricingCatalog,
  seedRatesForKind,
  type ParsedModelRate,
  type PricingCatalogKind,
} from "../shared/model-pricing";
import { resolveFetch } from "./network-proxy";

export type SyncProviderPricingResult =
  | {
      ok: true;
      providerId: string;
      updated: string[];
      unmatched: string[];
      fetchedAt: number;
      source: "sync" | "seed" | "llm";
      url: string;
      models: ProviderEntry["models"];
      note?: string;
    }
  | { ok: false; error: string };

async function fetchCatalogText(
  url: string,
  useProxy: boolean,
): Promise<{ ok: true; text: string; status: number } | { ok: false; error: string; status?: number }> {
  try {
    const fetchImpl = resolveFetch({ useProxy });
    const res = await fetchImpl(url, {
      headers: {
        accept: "text/markdown, text/plain, text/html;q=0.8, */*;q=0.5",
        "user-agent": "visual-agent-shell/0.1.0 (pricing-sync)",
      },
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      const loginHint =
        res.status === 401 || res.status === 403
          ? "（可能需登录后访问；请在浏览器登录该价表页，或改填公开镜像 URL）"
          : "";
      return { ok: false, error: `价表请求失败 HTTP ${res.status}${loginHint}`, status: res.status };
    }
    const text = await res.text();
    if (!text.trim()) return { ok: false, error: "价表响应为空", status: res.status };
    return { ok: true, text, status: res.status };
  } catch (err) {
    return { ok: false, error: `价表请求异常：${String((err as Error)?.message ?? err)}` };
  }
}

export function parsePricingCatalog(kind: PricingCatalogKind, md: string): ParsedModelRate[] {
  if (kind === "opencode-console") return parseOpenCodeConsoleModelsMd(md);
  if (kind === "commandcode-goat") return parseCommandCodeGoatMd(md);
  const a = parseOpenCodeConsoleModelsMd(md);
  const b = parseCommandCodeGoatMd(md);
  return a.length >= b.length ? a : b;
}

export type PricingLlmAssist = (
  prompt: string,
) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;

/**
 * 同步单个套餐价格：优先拉取 catalog URL；失败或解析为空则可选 LLM 辅助，再回落种子。
 * 不写 settings——调用方把返回的 models 合并进条目后落盘。
 */
export async function syncProviderPricing(
  entry: ProviderEntry,
  opts: {
    useProxy?: boolean;
    allowSeedFallback?: boolean;
    /** 覆盖条目/模板上的价表 URL */
    catalogUrlOverride?: string;
    useLlmAssist?: boolean;
    /** 即使规则已抽出单价也强制走 LLM 并优先采用其结果 */
    forceLlmAssist?: boolean;
    llmAssist?: PricingLlmAssist;
  } = {},
): Promise<SyncProviderPricingResult> {
  const baseCatalog = resolvePricingCatalog(entry, findProviderTemplate(entry.templateId ?? ""));
  const override = opts.catalogUrlOverride?.trim();
  const url =
    (override && /^https?:\/\/.+/i.test(override) ? override : undefined) ?? baseCatalog?.url;
  if (!url) {
    return {
      ok: false,
      error: "请填写价表页面 URL（公开页或登录后可访问的镜像），再同步",
    };
  }
  const kind: PricingCatalogKind = baseCatalog?.kind ?? "auto";
  const seedKind =
    kind === "commandcode-goat" || kind === "opencode-console" ? kind : undefined;
  const allowSeed = opts.allowSeedFallback !== false && !!seedKind;
  const fetchedAt = Date.now();
  let rates: ParsedModelRate[] = [];
  let source: "sync" | "seed" | "llm" = "sync";
  let note: string | undefined;

  const fetched = await fetchCatalogText(url, opts.useProxy === true || entry.useProxy === true);
  const authWallHint =
    "价表页疑似需登录（未解析到单价）。请在浏览器登录后改用公开镜像 URL，或开启 AI 辅助解析";

  if (fetched.ok) {
    const authWall = looksLikePricingAuthWall(fetched.text);
    rates = parsePricingCatalog(kind, fetched.text);
    const tryLlm =
      !!opts.llmAssist &&
      (opts.forceLlmAssist === true || (opts.useLlmAssist === true && rates.length === 0));
    if (tryLlm && opts.llmAssist) {
      const assist = await opts.llmAssist(
        buildPricingAssistPrompt({
          modelIds: Object.keys(entry.models ?? {}),
          catalogSnippet: fetched.text,
        }),
      );
      if (assist.ok) {
        const llmRates = parseLlmPricingRates(assist.text);
        if (llmRates.length > 0) {
          rates = llmRates;
          source = "llm";
          note = opts.forceLlmAssist ? "已强制 AI 重抽价表" : "已用 AI 辅助解析价表";
        } else if (rates.length === 0) {
          note = authWall
            ? `${authWallHint}；AI 辅助也未抽出单价`
            : "价表已拉取但规则与 AI 均未解析到单价行";
        } else {
          // 强制 AI 失败但规则有结果：保留规则，注明
          note = "AI 重抽未抽出单价，已保留规则解析结果";
        }
      } else if (rates.length === 0) {
        note = authWall
          ? `${authWallHint}；AI 辅助失败：${assist.error}`
          : `规则解析为空；AI 辅助失败：${assist.error}`;
      } else {
        note = `AI 重抽失败（${assist.error}），已保留规则解析结果`;
      }
    } else if (rates.length === 0) {
      note = authWall ? authWallHint : "价表已拉取但未解析到单价行";
      if (allowSeed && seedKind) {
        rates = [...seedRatesForKind(seedKind)];
        source = "seed";
        note = `${note}；已回落离线种子`;
      }
    }
    // 规则解析成功：不附带登录墙误报 note
  } else if (opts.useLlmAssist && opts.llmAssist) {
    note = fetched.error;
    // 拉取失败时无法 LLM；仅保留错误
  } else if (allowSeed && seedKind) {
    rates = [...seedRatesForKind(seedKind)];
    source = "seed";
    note = `${fetched.error}；已回落离线种子`;
  } else {
    return { ok: false, error: fetched.error };
  }

  if (rates.length === 0) {
    const hint =
      note?.includes("登录") || note?.includes("login")
        ? note
        : `${note ?? "无可用价表数据"}。可填写正确价表 URL，或开启 AI 辅助解析`;
    return { ok: false, error: hint };
  }

  const applied = applyParsedRatesToModels(entry.models ?? {}, rates, {
    syncedAt: fetchedAt,
    source: source === "llm" ? "sync" : source,
  });

  return {
    ok: true,
    providerId: entry.id,
    updated: applied.updated,
    unmatched: applied.unmatched,
    fetchedAt,
    source,
    url,
    models: applied.models,
    ...(note ? { note } : {}),
  };
}
