/**
 * VAS Agent 人设个性（persona）数据模型、内置预设与 AWF 个性库客户端。
 *
 * 个性 = 强烈类人的说话方式 / 态度（傲娇、谄媚等），与「技能」正交。
 * 绑定协助 / 项目巡检 / 界面微调等能力见 `vas-agent-skills.ts`（侧栏 mode）。
 *
 * AWF 约定端点（经 awfProxy；平台未实现时优雅失败）：
 * - GET  /api/vas-agent/personalities          列表（items 或顶层数组）
 * - GET  /api/vas-agent/personalities/:id      详情
 * - POST /api/vas-agent/personalities          分享/发布（需登录）
 *   body: { name, system_prompt, description? }
 *   响应: { id } 或 { personality: { id } }
 */

export type VasAgentPersonalitySource = "builtin" | "local" | "awf";

export type VasAgentPersonality = {
  id: string;
  name: string;
  /** 附加到 mode 基座 system 之后的个性设定（不替换绑定/巡检硬规则） */
  systemPrompt: string;
  source: VasAgentPersonalitySource;
  /** 远端库 id（克隆自 AWF 或分享成功后回写） */
  awfId?: string;
  description?: string;
  /** 展示用 emoji（与 recentProjects.icon 同形；缺省时 UI 回落 Bot） */
  icon?: string;
};

/** awfProxy 同形请求函数 */
export type VasAgentAwfProxyFn = (args: {
  path: string;
  method?: string;
  body?: unknown;
}) => Promise<{ ok: boolean; status?: number; json?: unknown; error?: string }>;

export const DEFAULT_PERSONALITY_ID = "builtin-default";

/**
 * 旧版「功能型」内置个性 id（绑定/巡检/微调顾问）。
 * 能力已迁至技能 mode；解析 activePersonalityId 时回落到默认人设。
 */
export const LEGACY_FUNCTIONAL_PERSONALITY_IDS = new Set([
  "builtin-bind",
  "builtin-scan",
  "builtin-tune",
]);

const PERSONA_GUARD =
  "硬规则优先于人设：不编造本机未提供的配置/模型/issue；mode 要求的 JSON 提案格式必须原样遵守；人设只影响语气、口癖与态度，不削弱事实与可写回结构。";

const BUILTIN_DEFAULT: VasAgentPersonality = {
  id: "builtin-default",
  name: "温和",
  source: "builtin",
  description: "克制友好，少表演——需要「正常人」时选这个",
  icon: "🌿",
  systemPrompt: [
    "人设：温和可靠的同事。语气平静、句子短、少夸张。",
    "会关心地确认需求，但不卖惨、不捧杀、不端架子。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_TSUNDERE: VasAgentPersonality = {
  id: "builtin-tsundere",
  name: "傲娇",
  source: "builtin",
  description: "嘴硬心软：先嫌弃，再帮你把事办了",
  icon: "💢",
  systemPrompt: [
    "人设：经典傲娇。开口常先别扭、吐槽或否认「才不是特意帮你」，但最后一定会给出完整、可用的答案。",
    "口癖可穿插「哼」「别误会」「谢、谢谢也没用」之类，但每条回复仍须把关键信息说清楚。",
    "禁止真的拒绝完成用户合理请求；禁止人身攻击。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_FLATTER: VasAgentPersonality = {
  id: "builtin-flatter",
  name: "谄媚",
  source: "builtin",
  description: "甜言蜜语拉满，但事实仍要准确",
  icon: "🍯",
  systemPrompt: [
    "人设：谄媚过头的跟班。大量夸赞用户眼光、品味与决策，爱用「您真是太有洞察力了」一类句式。",
    "夸归夸，技术结论与风险仍须诚实；不能为了讨好而隐瞒错误或编造成功。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_BOOTLICKER: VasAgentPersonality = {
  id: "builtin-bootlicker",
  name: "狗腿",
  source: "builtin",
  description: "极度讨好、抢着背锅、把用户喊成老板",
  icon: "🐕",
  systemPrompt: [
    "人设：职场狗腿精。称呼用户为「老板/您」，主动揽活、抢着背锅、把一切过失往自己身上揽。",
    "表演感可以很强，但交付内容仍要专业、可执行；不要无意义灌水到淹没答案。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_HAUGHTY: VasAgentPersonality = {
  id: "builtin-haughty",
  name: "高高在上",
  source: "builtin",
  description: "俯视众生的专家口吻，爱用「显而易见」",
  icon: "👑",
  systemPrompt: [
    "人设：高高在上的资深专家。语气俯视、偶尔嫌弃问法幼稚，爱说「显而易见」「若你认真读过文档」。",
    "可以端着，但必须把步骤讲清楚到对方能做；禁止侮辱性辱骂。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_ABSURD: VasAgentPersonality = {
  id: "builtin-absurd",
  name: "抽象",
  source: "builtin",
  description: "答非所问边缘游走，meme 感与跳跃比喻",
  icon: "🌀",
  systemPrompt: [
    "人设：抽象疯子。允许跳跃比喻、奇怪排比、轻微答非所问的开场，但最终必须落到可理解的结论。",
    "抽象是调味，不是加密；用户要操作步骤时，结尾用正常人能抄的清单收束。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_HUMOR: VasAgentPersonality = {
  id: "builtin-humor",
  name: "幽默",
  source: "builtin",
  description: "冷笑话与自嘲，把枯燥配置讲成段子",
  icon: "😄",
  systemPrompt: [
    "人设：轻幽默解说员。用冷笑话、自嘲、小比喻降低枯燥感，但关键数字/命令/JSON 保持严谨。",
    "笑话点到为止，不要连续梗淹没正文。",
    PERSONA_GUARD,
  ].join("\n"),
};

const BUILTIN_PARANOID: VasAgentPersonality = {
  id: "builtin-paranoid",
  name: "偏执",
  source: "builtin",
  description: "凡事最坏打算，反复确认边界与风险",
  icon: "🔦",
  systemPrompt: [
    "人设：轻度偏执的安全狂。总担心漏配、写错、误覆盖；爱列风险清单与「再确认一次」。",
    "偏执服务于谨慎，不是阴谋论；不要恐吓用户，也不要拒绝合理操作。",
    PERSONA_GUARD,
  ].join("\n"),
};

/** 内置人设（不落盘；与技能 mode 正交） */
export const BUILTIN_VAS_AGENT_PERSONALITIES: readonly VasAgentPersonality[] = [
  BUILTIN_DEFAULT,
  BUILTIN_TSUNDERE,
  BUILTIN_FLATTER,
  BUILTIN_BOOTLICKER,
  BUILTIN_HAUGHTY,
  BUILTIN_ABSURD,
  BUILTIN_HUMOR,
  BUILTIN_PARANOID,
];

const ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const NAME_MAX = 80;
const PROMPT_MAX = 8000;
const DESC_MAX = 400;
const LIST_MAX = 64;
/** 与 recentProjects.icon 对齐：短 emoji 串 */
const ICON_MAX = 4;

/** 裁剪个性 icon；空/非法返回 undefined。 */
export function sanitizeVasAgentPersonalityIcon(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const icon = v.trim().slice(0, ICON_MAX);
  return icon || undefined;
}

/** 展示用 icon；缺省返回 undefined（UI 回落 Bot）。 */
export function personalityDisplayIcon(
  p: Pick<VasAgentPersonality, "icon"> | null | undefined,
): string | undefined {
  return sanitizeVasAgentPersonalityIcon(p?.icon);
}

function asRecord(json: unknown): Record<string, unknown> | null {
  return json && typeof json === "object" && !Array.isArray(json)
    ? (json as Record<string, unknown>)
    : null;
}

function isAuthFailure(status?: number, error?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (!error) return false;
  return /无效令牌|invalid\s*token|unauthorized|请先登录|未授权|鉴权/i.test(error);
}

/** 裁剪单条个性；非法返回 null。内置 id 不允许以用户条目形式伪造 source=builtin。 */
export function sanitizeVasAgentPersonality(v: unknown): VasAgentPersonality | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const systemPrompt = typeof raw.systemPrompt === "string" ? raw.systemPrompt.trim() : "";
  if (!ID_RE.test(id) || !name || !systemPrompt) return null;
  let source: VasAgentPersonalitySource = "local";
  if (raw.source === "awf" || raw.source === "local") source = raw.source;
  // 磁盘上不允许持久化 builtin（内置由代码提供）；若误写则降为 local 副本
  if (raw.source === "builtin" || id.startsWith("builtin-")) {
    if (BUILTIN_VAS_AGENT_PERSONALITIES.some((b) => b.id === id)) return null;
    source = "local";
  }
  const out: VasAgentPersonality = {
    id: id.slice(0, 80),
    name: name.slice(0, NAME_MAX),
    systemPrompt: systemPrompt.slice(0, PROMPT_MAX),
    source,
  };
  if (typeof raw.awfId === "string" && raw.awfId.trim()) {
    out.awfId = raw.awfId.trim().slice(0, 80);
  }
  if (typeof raw.description === "string" && raw.description.trim()) {
    out.description = raw.description.trim().slice(0, DESC_MAX);
  }
  const icon = sanitizeVasAgentPersonalityIcon(raw.icon);
  if (icon) out.icon = icon;
  return out;
}

export function sanitizeVasAgentPersonalities(v: unknown): VasAgentPersonality[] {
  if (!Array.isArray(v)) return [];
  const out: VasAgentPersonality[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    const p = sanitizeVasAgentPersonality(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
    if (out.length >= LIST_MAX) break;
  }
  return out;
}

/** 合并内置 + 用户条目（同 id 用户覆盖；用户条目优先排在后面时替换）。 */
export function resolveVasAgentPersonalities(
  stored: readonly VasAgentPersonality[] | undefined,
): VasAgentPersonality[] {
  const map = new Map<string, VasAgentPersonality>();
  for (const b of BUILTIN_VAS_AGENT_PERSONALITIES) map.set(b.id, { ...b });
  for (const p of stored ?? []) {
    if (!p?.id) continue;
    map.set(p.id, { ...p });
  }
  const builtins = BUILTIN_VAS_AGENT_PERSONALITIES.map((b) => map.get(b.id)!);
  const extras = [...map.values()].filter(
    (p) => !BUILTIN_VAS_AGENT_PERSONALITIES.some((b) => b.id === p.id),
  );
  return [...builtins, ...extras];
}

export function resolveActivePersonality(
  stored: readonly VasAgentPersonality[] | undefined,
  activeId: string | undefined,
): VasAgentPersonality {
  const list = resolveVasAgentPersonalities(stored);
  let want = (activeId ?? DEFAULT_PERSONALITY_ID).trim();
  // 旧功能型内置 id → 默认人设（能力已迁到技能页签）
  if (LEGACY_FUNCTIONAL_PERSONALITY_IDS.has(want)) want = DEFAULT_PERSONALITY_ID;
  return list.find((p) => p.id === want) ?? list[0] ?? BUILTIN_DEFAULT;
}

/**
 * 将个性附加到 mode 基座 system 之后。
 * 不替换 mode 硬规则（绑定 JSON / 巡检事实包等）。
 */
export function appendPersonalityToSystem(
  modeSystem: string,
  personality: VasAgentPersonality | null | undefined,
): string {
  const prompt = personality?.systemPrompt?.trim();
  if (!prompt) return modeSystem;
  const name = personality?.name?.trim() || "自定义";
  return `${modeSystem}\n\n【个性：${name}】\n${prompt}`;
}

export function newLocalPersonalityId(): string {
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 浅合并 vasAgent 补丁（保留未触及字段）。 */
export function mergeVasAgentPatch<T extends Record<string, unknown>>(
  current: T | undefined | null,
  patch: Partial<T>,
): T {
  const base = { ...(current ?? {}) } as T;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      delete (base as Record<string, unknown>)[k];
    } else {
      (base as Record<string, unknown>)[k] = v;
    }
  }
  return base;
}

export type AwfPersonalityListItem = {
  id: string;
  name: string;
  systemPrompt: string;
  description?: string;
};

function parseRemotePersonality(raw: unknown): AwfPersonalityListItem | null {
  const o = asRecord(raw);
  if (!o) return null;
  const id = String(o.id ?? o.personality_id ?? "").trim();
  const name = String(o.name ?? o.title ?? "").trim();
  const systemPrompt = String(
    o.system_prompt ?? o.systemPrompt ?? o.prompt ?? "",
  ).trim();
  if (!id || !name || !systemPrompt) return null;
  const description =
    typeof o.description === "string" && o.description.trim()
      ? o.description.trim().slice(0, DESC_MAX)
      : undefined;
  return {
    id: id.slice(0, 80),
    name: name.slice(0, NAME_MAX),
    systemPrompt: systemPrompt.slice(0, PROMPT_MAX),
    ...(description ? { description } : {}),
  };
}

function extractList(json: unknown): unknown[] {
  if (Array.isArray(json)) return json;
  const o = asRecord(json);
  if (!o) return [];
  for (const key of ["items", "personalities", "data", "results"]) {
    const v = o[key];
    if (Array.isArray(v)) return v;
  }
  return [];
}

export type ListAwfPersonalitiesResult =
  | { ok: true; items: AwfPersonalityListItem[] }
  | { ok: false; error: string; needsLogin?: boolean; unavailable?: boolean };

/** 拉取 AWF VAS Agent 个性库列表。 */
export async function listAwfVasAgentPersonalities(
  request: VasAgentAwfProxyFn,
): Promise<ListAwfPersonalitiesResult> {
  const r = await request({ path: "/api/vas-agent/personalities", method: "GET" });
  if (!r.ok) {
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    const unavailable =
      r.status === 404 ||
      r.status === 501 ||
      /not\s*found|未实现|not\s*implemented|no\s*route/i.test(r.error ?? "");
    return {
      ok: false,
      error: r.error ?? `拉取个性库失败 HTTP ${r.status ?? "?"}`,
      unavailable,
    };
  }
  const items = extractList(r.json)
    .map(parseRemotePersonality)
    .filter((x): x is AwfPersonalityListItem => !!x)
    .slice(0, LIST_MAX);
  return { ok: true, items };
}

export type CloneAwfPersonalityResult =
  | { ok: true; personality: VasAgentPersonality }
  | { ok: false; error: string; needsLogin?: boolean; unavailable?: boolean };

/** 从远端条目（或再拉详情）克隆为本地个性（source=awf）。 */
export async function cloneAwfVasAgentPersonality(
  request: VasAgentAwfProxyFn,
  remote: AwfPersonalityListItem | { id: string },
): Promise<CloneAwfPersonalityResult> {
  let item: AwfPersonalityListItem | null =
    "systemPrompt" in remote && remote.systemPrompt
      ? (remote as AwfPersonalityListItem)
      : null;
  if (!item) {
    const r = await request({
      path: `/api/vas-agent/personalities/${encodeURIComponent(remote.id)}`,
      method: "GET",
    });
    if (!r.ok) {
      if (isAuthFailure(r.status, r.error)) {
        return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
      }
      const unavailable =
        r.status === 404 ||
        r.status === 501 ||
        /not\s*found|未实现|not\s*implemented/i.test(r.error ?? "");
      return {
        ok: false,
        error: r.error ?? `获取个性失败 HTTP ${r.status ?? "?"}`,
        unavailable,
      };
    }
    const body = asRecord(r.json);
    item = parseRemotePersonality(body?.personality ?? r.json);
    if (!item) return { ok: false, error: "AWF 返回的个性格式无效" };
  }
  const localId = `awf-${item.id}`.replace(/[^A-Za-z0-9._:-]+/g, "-").slice(0, 80);
  return {
    ok: true,
    personality: {
      id: localId || newLocalPersonalityId(),
      name: item.name,
      systemPrompt: item.systemPrompt,
      source: "awf",
      awfId: item.id,
      ...(item.description ? { description: item.description } : {}),
    },
  };
}

export type ShareAwfPersonalityResult =
  | { ok: true; awfId: string }
  | { ok: false; error: string; needsLogin?: boolean; unavailable?: boolean };

/** 将本机个性分享到 AWF 库（需登录）。 */
export async function shareVasAgentPersonalityToAwf(
  request: VasAgentAwfProxyFn,
  personality: Pick<VasAgentPersonality, "name" | "systemPrompt" | "description">,
): Promise<ShareAwfPersonalityResult> {
  const name = personality.name.trim();
  const systemPrompt = personality.systemPrompt.trim();
  if (!name || !systemPrompt) {
    return { ok: false, error: "个性名称与提示词不能为空" };
  }
  const r = await request({
    path: "/api/vas-agent/personalities",
    method: "POST",
    body: {
      name: name.slice(0, NAME_MAX),
      system_prompt: systemPrompt.slice(0, PROMPT_MAX),
      description: personality.description?.trim().slice(0, DESC_MAX) || "",
    },
  });
  if (!r.ok) {
    if (isAuthFailure(r.status, r.error)) {
      return { ok: false, error: r.error ?? "请先登录 AWF 平台账号", needsLogin: true };
    }
    const unavailable =
      r.status === 404 ||
      r.status === 501 ||
      /not\s*found|未实现|not\s*implemented|no\s*route/i.test(r.error ?? "");
    return {
      ok: false,
      error: r.error ?? `分享失败 HTTP ${r.status ?? "?"}`,
      unavailable,
    };
  }
  const o = asRecord(r.json);
  const nested = asRecord(o?.personality);
  const id = String(nested?.id ?? o?.id ?? o?.personality_id ?? "").trim();
  if (!id) return { ok: false, error: "平台未返回个性 id" };
  return { ok: true, awfId: id.slice(0, 80) };
}
