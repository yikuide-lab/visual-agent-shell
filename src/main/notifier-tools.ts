/**
 * 通知器进程内工具：`tool://local/notify.email` / `notify.im`。
 *
 * v1 只走 HTTP(S) Webhook（不直连 SMTP）：地址、收件人、鉴权头都来自本机 settings，
 * 步骤 YAML 只能引用 `notifierId` 与正文 —— 避免把凭据/目标地址写进可分享的工作流。
 * 发送前再次校验 URL（本机中继允许 http://127.0.0.1，其余必须 https）。
 */
import type { ResourceDescriptor } from "../shared/resource-registry";
import type { NotifierEntry, Settings } from "../shared/settings";
import { resolveFetch } from "./network-proxy";

export const NOTIFIER_TOOL_URIS = {
  email: "tool://local/notify.email",
  im: "tool://local/notify.im",
} as const;

export const NOTIFIER_TOOL_PATHS = {
  email: "notify.email",
  im: "notify.im",
} as const;

function safeNotifierUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.username || u.password) return null;
    if (u.protocol === "https:") return u;
    if (u.protocol !== "http:") return null;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
      return u;
    }
    return null;
  } catch {
    return null;
  }
}

function enabledEntries(settings: Pick<Settings, "notifiers">, kind: NotifierEntry["kind"]): NotifierEntry[] {
  return (settings.notifiers?.entries ?? []).filter(
    (e) => e.enabled && e.kind === kind && safeNotifierUrl(e.url) !== null,
  );
}

/** 已配置且启用的通知器 → 资源清单（每种 kind 一条；步骤用 notifierId 选具体条目）。 */
export function notifierResourceDescriptors(settings: Pick<Settings, "notifiers">): ResourceDescriptor[] {
  const out: ResourceDescriptor[] = [];
  for (const kind of ["email", "im"] as const) {
    const entries = enabledEntries(settings, kind);
    if (entries.length === 0) continue;
    out.push({
      uri: NOTIFIER_TOOL_URIS[kind],
      kind: "tool",
      distance: "local",
      authority: "local",
      path: NOTIFIER_TOOL_PATHS[kind],
      title: NOTIFIER_TOOL_PATHS[kind],
      summary:
        kind === "email"
          ? `邮件通知（${entries.length} 个配置）`
          : `即时消息通知（${entries.length} 个配置）`,
      interfaces: [{ protocol: "inproc" }],
      operations: [{ name: "send", risk: "write" }],
      limits: { timeoutMs: 60_000 },
    });
  }
  return out;
}

/** builtin 授权层：只为已配置且启用的通知器授予工具。 */
export function notifierToolGrantUris(settings: Pick<Settings, "notifiers">): string[] {
  return notifierResourceDescriptors(settings).map((d) => d.uri);
}

function pickEntry(
  settings: Settings,
  kind: NotifierEntry["kind"],
  args: Record<string, unknown>,
): NotifierEntry {
  const entries = enabledEntries(settings, kind);
  if (entries.length === 0) {
    throw new Error(kind === "email" ? "未配置可用的邮件通知器" : "未配置可用的即时消息通知器");
  }
  const wanted = typeof args.notifierId === "string" ? args.notifierId.trim() : "";
  if (wanted) {
    const hit = entries.find((e) => e.id === wanted);
    if (!hit) throw new Error(`通知器「${wanted}」不存在或未启用`);
    return hit;
  }
  return entries[0]!;
}

function oneLine(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\r\n]+/g, " ").trim().slice(0, max) : "";
}

export function buildNotifierPayload(
  entry: NotifierEntry,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const text = typeof args.text === "string" ? args.text.trim().slice(0, 20_000) : "";
  const subject = oneLine(args.subject, 200);
  if (!text && !subject) throw new Error("通知正文不能为空");
  const to = oneLine(args.to, 512) || oneLine(entry.to, 512);
  if (entry.kind === "email" && !to) throw new Error("邮件通知缺少收件人（to 或通知器默认收件人）");
  switch (entry.provider) {
    case "slack":
      return { text: subject ? `*${subject}*\n${text}` : text };
    case "feishu":
      return { msg_type: "text", content: { text: subject ? `${subject}\n${text}` : text } };
    case "dingtalk":
      return { msgtype: "text", text: { content: subject ? `${subject}\n${text}` : text } };
    default:
      return {
        ...(to ? { to } : {}),
        ...(subject ? { subject } : {}),
        text,
      };
  }
}

async function send(
  settings: Settings,
  kind: NotifierEntry["kind"],
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const entry = pickEntry(settings, kind, args);
  const url = safeNotifierUrl(entry.url);
  if (!url) throw new Error("通知器 Webhook 地址非法（需 https，或本机 http 中继）");
  const payload = buildNotifierPayload(entry, args);
  const controller = new AbortController();
  const timeoutMs = Math.max(1000, Math.min(60_000, entry.timeoutMs ?? 15_000));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const fetchImpl = resolveFetch({ useProxy: false });
    const res = await fetchImpl(url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(entry.headers ?? {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error",
    });
    const body = (await res.text()).slice(0, 8192);
    if (!res.ok) {
      throw new Error(`通知器返回 HTTP ${res.status}${body ? `：${body.slice(0, 300)}` : ""}`);
    }
    // 不回显第三方响应正文，避免把 webhook 返回内容带进步骤输出/transcript。
    return { notifierId: entry.id, status: res.status };
  } catch (err) {
    if ((err as Error)?.name === "AbortError") {
      throw new Error(`通知器请求超时（${timeoutMs}ms）`, { cause: err });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function createNotifierInprocTools(
  getSettings: () => Settings,
): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
  return {
    [NOTIFIER_TOOL_PATHS.email]: (args) => send(getSettings(), "email", args),
    [NOTIFIER_TOOL_PATHS.im]: (args) => send(getSettings(), "im", args),
  };
}

/** 设置页「测试发送」：不走工作流，直接按条目配置发一条测试消息。 */
export async function testNotifier(
  settings: Settings,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const entry = settings.notifiers?.entries.find((e) => e.id === id);
  if (!entry) return { ok: false, error: "通知器不存在" };
  if (!entry.enabled) return { ok: false, error: "通知器已禁用" };
  try {
    await send(settings, entry.kind, {
      notifierId: id,
      subject: entry.kind === "email" ? "Visual Agent Shell 通知器测试" : "",
      text: "Visual Agent Shell 通知器测试消息。",
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) };
  }
}
