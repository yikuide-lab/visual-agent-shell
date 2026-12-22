import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  getAspBridgeStatus,
  pollCollabInbox,
  sendCollabEnvelope,
  setAspBridgeMode,
  type CollabPayload,
} from "./collab-asp/host";
import { evaluateHealWithLlm, evaluateTaskPlanWithLlm, heuristicHealEvaluate } from "./collab-llm";
import type { WorkflowLlmRoute } from "./workflow-llm";
import {
  actorMayClaim,
  actorMayPatch,
  DEFAULT_COLLAB_SCOPE,
  parseCollabScope,
  validateCollabScope,
  type CollabScope,
} from "../shared/collab-scope";
import {
  DEFAULT_COLLAB_ACTOR_JID,
  WORKFLOW_COLLAB_OPS,
  type CollabHealPlan,
  type CollabLoop,
  type CollabRoster,
  type CollabTaskPlan,
  type WorkflowCollabOp,
  type WorkflowCollabRequest,
  type WorkflowCollabResult,
} from "../shared/workflow-collab";
import {
  buildLoopSummary,
  parseLoopSummary,
  parseLoopSummaryJson,
  serializeLoopSummary,
  type LoopSummary,
} from "../shared/loop-summary";

export { heuristicHealEvaluate };

const LOOP_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SLOT_RE = /^[A-Za-z0-9._-]{1,32}$/;
const JID_RE = /^[^@\s/]+@[^@\s/]+(?:\/[^\s]+)?$/;
const NAME_MAX = 80;

function isoNow(): string {
  return new Date().toISOString();
}

function collabRoot(userData: string): string {
  return path.join(userData, "workflow", "collab");
}

function loopDir(userData: string, loopId: string): string {
  return path.join(collabRoot(userData), loopId);
}

function readJson<T>(file: string): T | null {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function parseLoopId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return LOOP_ID_RE.test(id) ? id : null;
}

function parseJid(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const jid = raw.trim();
  return JID_RE.test(jid) && jid.length <= 160 ? jid : null;
}

function parseSlot(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const slot = raw.trim();
  return SLOT_RE.test(slot) ? slot : null;
}

function isOp(raw: unknown): raw is WorkflowCollabOp {
  return typeof raw === "string" && (WORKFLOW_COLLAB_OPS as readonly string[]).includes(raw);
}

function loadLoop(userData: string, loopId: string): CollabLoop | null {
  return readJson<CollabLoop>(path.join(loopDir(userData, loopId), "loop.json"));
}

/** 只读加载 loop（咨询注入 / taskref 解析 CollabScope.knowledge）。 */
export function readCollabLoop(userData: string, loopId: string): CollabLoop | null {
  const id = parseLoopId(loopId);
  if (!id) return null;
  return loadLoop(userData, id);
}

function loadRoster(userData: string, loopId: string): CollabRoster | null {
  return readJson<CollabRoster>(path.join(loopDir(userData, loopId), "roster.json"));
}

function saveLoop(userData: string, loop: CollabLoop): void {
  writeJson(path.join(loopDir(userData, loop.loopId), "loop.json"), loop);
}

function saveRoster(userData: string, roster: CollabRoster): void {
  writeJson(path.join(loopDir(userData, roster.loopId), "roster.json"), roster);
}

function saveHeal(userData: string, loopId: string, plan: CollabHealPlan | null): void {
  writeJson(path.join(loopDir(userData, loopId), "heal.json"), plan);
}

function loadHeal(userData: string, loopId: string): CollabHealPlan | null {
  return readJson<CollabHealPlan>(path.join(loopDir(userData, loopId), "heal.json"));
}

function savePlan(userData: string, loopId: string, plan: CollabTaskPlan | null): void {
  writeJson(path.join(loopDir(userData, loopId), "plan.json"), plan);
}

function loadPlan(userData: string, loopId: string): CollabTaskPlan | null {
  return readJson<CollabTaskPlan>(path.join(loopDir(userData, loopId), "plan.json"));
}

function defaultPlan(loopId: string, workflowName: string): CollabTaskPlan {
  return { loopId, rootGoal: workflowName, subtasks: [] };
}

function loopScope(loop: CollabLoop): CollabScope {
  return loop.collabScope ? parseCollabScope(loop.collabScope) : DEFAULT_COLLAB_SCOPE;
}

function activeRosterJids(roster: CollabRoster): string[] {
  return roster.members
    .filter((m) => m.lifecycle === "active" && typeof m.jid === "string")
    .map((m) => m.jid!);
}

function actorCtx(
  loop: CollabLoop,
  roster: CollabRoster | null,
  actorJid: string | null,
): {
  actorJid?: string;
  adminJid?: string;
  activeRosterJids?: string[];
  isRosterWriter?: boolean;
} {
  const jid = actorJid ?? undefined;
  const active = roster ? activeRosterJids(roster) : [];
  const member = roster?.members.find((m) => m.jid === jid && m.lifecycle === "active");
  const role = member?.role?.toLowerCase() ?? "";
  const isRosterWriter =
    !!jid &&
    (role.includes("writer") || role.includes("admin") || role === "lead" || role === "owner");
  return {
    actorJid: jid,
    adminJid: loop.adminJid,
    activeRosterJids: active,
    isRosterWriter,
  };
}

function inviteMember(roster: CollabRoster, slot: string, role: string): CollabRoster | string {
  const members = [...roster.members];
  const now = isoNow();
  const idx = members.findIndex((m) => m.slot === slot);
  if (idx < 0) {
    members.push({ slot, role, lifecycle: "vacant" });
    return { ...roster, members, updatedAt: now };
  }
  const existing = members[idx]!;
  if (existing.lifecycle === "active" && existing.jid) {
    return `槽位 ${slot} 已被 ${existing.jid} 占用`;
  }
  members[idx] = {
    ...existing,
    slot,
    role,
    lifecycle: "vacant",
    jid: undefined,
    show: undefined,
    lastSeenAt: undefined,
    joinedAt: undefined,
    leftAt: undefined,
    paused: false,
  };
  return { ...roster, members, updatedAt: now };
}

function joinMember(roster: CollabRoster, jid: string, slot: string, role?: string): CollabRoster | string {
  const members = [...roster.members];
  const bySlot = members.findIndex((m) => m.slot === slot);
  const now = isoNow();
  if (bySlot < 0) {
    members.push({
      jid,
      slot,
      ...(role ? { role } : {}),
      lifecycle: "active",
      show: "ONLINE",
      joinedAt: now,
      lastSeenAt: now,
    });
    return { ...roster, members, updatedAt: now };
  }
  const existing = members[bySlot]!;
  if (existing.lifecycle === "active" && existing.jid && existing.jid !== jid) {
    return `槽位 ${slot} 已被 ${existing.jid} 占用`;
  }
  members[bySlot] = {
    ...existing,
    jid,
    slot,
    ...(role ? { role } : {}),
    lifecycle: "active",
    show: "ONLINE",
    joinedAt: now,
    lastSeenAt: now,
    leftAt: undefined,
    paused: false,
  };
  return { ...roster, members, updatedAt: now };
}

function leaveMember(roster: CollabRoster, jid: string): CollabRoster | string {
  const members = [...roster.members];
  const idx = members.findIndex((m) => m.jid === jid && m.lifecycle === "active");
  if (idx < 0) return `未找到在线成员 ${jid}`;
  const now = isoNow();
  const current = members[idx]!;
  members[idx] = { ...current, lifecycle: "left", show: "OFFLINE", leftAt: now };
  return { ...roster, members, updatedAt: now };
}

function setMemberShow(
  roster: CollabRoster,
  jid: string,
  show: "ONLINE" | "OFFLINE",
  paused?: boolean,
): CollabRoster | string {
  const members = [...roster.members];
  const idx = members.findIndex((m) => m.jid === jid && m.lifecycle === "active");
  if (idx < 0) return `未找到在线成员 ${jid}`;
  const now = isoNow();
  members[idx] = {
    ...members[idx]!,
    show,
    lastSeenAt: now,
    ...(paused !== undefined ? { paused } : {}),
  };
  return { ...roster, members, updatedAt: now };
}

function parsePayload(raw: WorkflowCollabRequest): CollabPayload | string {
  if (raw.payload && typeof raw.payload === "object" && "kind" in raw.payload) {
    return raw.payload;
  }
  const body = typeof raw.body === "string" ? raw.body : typeof raw.hint === "string" ? raw.hint : "ping";
  return { kind: "message", body };
}

function applyHealActions(roster: CollabRoster, plan: CollabHealPlan): { roster: CollabRoster; events: WorkflowCollabResult["events"] } {
  let next = roster;
  const events: NonNullable<WorkflowCollabResult["events"]> = [];
  const at = isoNow();
  for (const action of plan.actions) {
    if (action.type === "invite" && action.slot) {
      const invited = inviteMember(next, action.slot, action.role?.trim() || "peer");
      if (typeof invited !== "string") {
        next = invited;
        events.push({ type: "member.invited", at, slot: action.slot });
      }
    } else if (action.type === "isolate" && action.jid) {
      const paused = setMemberShow(next, action.jid, "OFFLINE", true);
      if (typeof paused !== "string") {
        next = paused;
        events.push({ type: "member.paused", at, jid: action.jid });
      }
    } else if (action.type === "nudge_rejoin") {
      events.push({ type: "heal.nudge", at, jid: action.jid, slot: action.slot });
    } else if (action.type === "escalate_admin") {
      events.push({ type: "heal.escalate", at, jid: action.jid });
    }
  }
  return { roster: next, events };
}

export async function executeCollabOp(
  userData: string,
  raw: WorkflowCollabRequest,
  opts: { llmRoutes?: Record<string, WorkflowLlmRoute> } = {},
): Promise<WorkflowCollabResult> {
  if (!isOp(raw.op)) return { ok: false, error: "未知协作操作" };

  if (raw.op === "asp.status") {
    return { ok: true, asp: getAspBridgeStatus() };
  }

  if (raw.op === "asp.setMode") {
    const mode = raw.aspMode;
    if (mode !== "in-process" && mode !== "disconnected" && mode !== "external") {
      return { ok: false, error: "aspMode 须为 in-process / disconnected / external" };
    }
    const status = setAspBridgeMode(mode, raw.aspEndpoint);
    if ("error" in status) return { ok: false, error: status.error };
    return { ok: true, asp: status };
  }

  if (raw.op === "bus.send") {
    const from_jid = parseJid(raw.from_jid) ?? parseJid(raw.actorJid) ?? DEFAULT_COLLAB_ACTOR_JID;
    const to_jid = parseJid(raw.to_jid);
    if (!to_jid) return { ok: false, error: "to_jid 必填且格式合法" };
    const payload = parsePayload(raw);
    if (typeof payload === "string") return { ok: false, error: payload };
    const envelope = sendCollabEnvelope({ from_jid, to_jid, payload });
    return { ok: true, envelope, asp: getAspBridgeStatus() };
  }

  if (raw.op === "bus.poll") {
    const afterId = typeof raw.afterId === "string" && raw.afterId.trim() ? raw.afterId.trim() : undefined;
    return { ok: true, envelopes: pollCollabInbox(afterId), asp: getAspBridgeStatus() };
  }

  if (raw.op === "loop.list") {
    const root = collabRoot(userData);
    if (!fs.existsSync(root)) return { ok: true, loops: [] };
    const loops: Array<Pick<CollabLoop, "loopId" | "workflowName" | "status">> = [];
    for (const name of fs.readdirSync(root)) {
      if (!LOOP_ID_RE.test(name)) continue;
      const loop = loadLoop(userData, name);
      if (loop) loops.push({ loopId: loop.loopId, workflowName: loop.workflowName, status: loop.status });
    }
    return { ok: true, loops };
  }

  if (raw.op === "loop.start") {
    const name =
      typeof raw.workflowName === "string" && raw.workflowName.trim()
        ? raw.workflowName.trim().slice(0, NAME_MAX)
        : "untitled";
    const requestedRaw = typeof raw.loopId === "string" ? raw.loopId.trim() : "";
    let loopId: string;
    if (requestedRaw) {
      const parsed = parseLoopId(requestedRaw);
      if (!parsed) return { ok: false, error: "非法 loopId" };
      loopId = parsed;
    } else {
      loopId = randomUUID().slice(0, 8);
    }
    if (loadLoop(userData, loopId)) return { ok: false, error: "loop 已存在" };
    const now = isoNow();
    const adminJid = parseJid(raw.actorJid) ?? DEFAULT_COLLAB_ACTOR_JID;
    const scope = raw.collabScope !== undefined ? parseCollabScope(raw.collabScope) : undefined;
    const loop: CollabLoop = {
      loopId,
      workflowName: name,
      status: "running",
      createdAt: now,
      adminJid,
      ...(scope ? { collabScope: scope } : {}),
    };
    const roster: CollabRoster = { loopId, members: [], updatedAt: now };
    saveLoop(userData, loop);
    saveRoster(userData, roster);
    saveHeal(userData, loopId, null);
    savePlan(userData, loopId, defaultPlan(loopId, name));
    return { ok: true, loop, roster, healPlan: null, plan: defaultPlan(loopId, name) };
  }

  const loopId = parseLoopId(raw.loopId);
  if (!loopId) return { ok: false, error: "非法 loopId" };
  const loop = loadLoop(userData, loopId);
  if (!loop) return { ok: false, error: "loop 不存在" };

  if (raw.op === "loop.get") {
    return { ok: true, loop, roster: loadRoster(userData, loopId) ?? undefined };
  }

  if (raw.op === "loop.updateScope") {
    // 作用域决定 claim/patch 策略，仅 loop 管理员可改（fail-closed）
    const actor = parseJid(raw.actorJid) ?? parseJid(loop.adminJid);
    if (!actor || !loop.adminJid || actor !== loop.adminJid) {
      return { ok: false, error: "仅 loop 管理员可编辑协作范围" };
    }
    // null / undefined = 清除显式声明：回到「未声明」开放兼容，而非写默认值
    if (raw.collabScope === null || raw.collabScope === undefined) {
      const { collabScope: _removed, ...rest } = loop;
      saveLoop(userData, rest);
      return { ok: true, loop: rest };
    }
    const invalid = validateCollabScope(raw.collabScope);
    if (invalid) return { ok: false, error: invalid };
    const next: CollabLoop = { ...loop, collabScope: parseCollabScope(raw.collabScope) };
    saveLoop(userData, next);
    return { ok: true, loop: next };
  }

  if (raw.op === "loop.close") {
    if (loop.status === "closed") return { ok: true, loop };
    const closed: CollabLoop = { ...loop, status: "closed", closedAt: isoNow() };
    saveLoop(userData, closed);
    return { ok: true, loop: closed };
  }

  if (raw.op === "roster.get") {
    const roster = loadRoster(userData, loopId);
    if (!roster) return { ok: false, error: "名册不存在" };
    return { ok: true, loop, roster };
  }

  if (raw.op === "healer.pending") {
    return { ok: true, loop, healPlan: loadHeal(userData, loopId) };
  }

  if (raw.op === "plan.get") {
    return { ok: true, loop, plan: loadPlan(userData, loopId) };
  }

  if (loop.status === "closed") return { ok: false, error: "loop 已关闭", loop };

  const roster = loadRoster(userData, loopId);
  if (!roster) return { ok: false, error: "名册不存在" };

  if (raw.op === "healer.evaluate") {
    const { plan, source } = await evaluateHealWithLlm(roster, opts.llmRoutes);
    saveHeal(userData, loopId, plan);
    return { ok: true, loop, roster, healPlan: plan, source };
  }

  if (raw.op === "healer.apply") {
    const pending = loadHeal(userData, loopId);
    if (!pending) return { ok: false, error: "没有待应用的 heal plan" };
    const applied = applyHealActions(roster, pending);
    saveRoster(userData, applied.roster);
    return { ok: true, loop, roster: applied.roster, healPlan: pending, events: applied.events };
  }

  if (raw.op === "plan.evaluate") {
    if (loop.collabScope) {
      const scope = loopScope(loop);
      const actor = parseJid(raw.actorJid) ?? parseJid(loop.adminJid);
      if (!actorMayPatch(scope, actorCtx(loop, roster, actor))) {
        return { ok: false, error: "CollabScope 禁止改 plan（patch 策略）", loop, roster };
      }
    }
    const hint =
      typeof raw.hint === "string" && raw.hint.trim()
        ? raw.hint.trim()
        : loop.workflowName;
    const { plan, source } = await evaluateTaskPlanWithLlm(loopId, hint, opts.llmRoutes);
    savePlan(userData, loopId, plan);
    return { ok: true, loop, plan, source };
  }

  if (raw.op === "membership.invite") {
    const slot = parseSlot(raw.slot);
    const role = typeof raw.role === "string" && raw.role.trim() ? raw.role.trim().slice(0, 32) : "";
    if (!slot || !role) return { ok: false, error: "slot 与 role 必填且格式合法" };
    const next = inviteMember(roster, slot, role);
    if (typeof next === "string") return { ok: false, error: next };
    saveRoster(userData, next);
    return {
      ok: true,
      loop,
      roster: next,
      events: [{ type: "member.invited", at: next.updatedAt, slot }],
    };
  }

  if (raw.op === "membership.join") {
    const jid = parseJid(raw.jid);
    const slot = parseSlot(raw.slot);
    if (!jid || !slot) return { ok: false, error: "jid 与 slot 必填且格式合法" };
    // 仅 loop 显式声明 collabScope 时强制；未声明保持历史开放行为
    if (loop.collabScope) {
      const scope = loopScope(loop);
      if (scope.claim === "owner") {
        const actor = parseJid(raw.actorJid) ?? jid;
        if (!actorMayClaim(scope, actorCtx(loop, roster, actor))) {
          return { ok: false, error: "CollabScope.claim=owner，仅管理员可认领/加入", loop, roster };
        }
      }
    }
    const role = typeof raw.role === "string" ? raw.role.trim().slice(0, 32) : undefined;
    const next = joinMember(roster, jid, slot, role);
    if (typeof next === "string") return { ok: false, error: next };
    saveRoster(userData, next);
    return {
      ok: true,
      loop,
      roster: next,
      events: [{ type: "member.joined", at: next.updatedAt, jid, slot }],
    };
  }

  if (raw.op === "membership.leave" || raw.op === "membership.kick") {
    const jid = parseJid(raw.jid);
    if (!jid) return { ok: false, error: "jid 必填且格式合法" };
    const next = leaveMember(roster, jid);
    if (typeof next === "string") return { ok: false, error: next };
    saveRoster(userData, next);
    return {
      ok: true,
      loop,
      roster: next,
      events: [{ type: raw.op === "membership.kick" ? "member.kicked" : "member.left", at: next.updatedAt, jid }],
    };
  }

  if (raw.op === "membership.heartbeat" || raw.op === "peer.resume") {
    const jid = parseJid(raw.jid);
    if (!jid) return { ok: false, error: "jid 必填且格式合法" };
    const next = setMemberShow(roster, jid, "ONLINE", false);
    if (typeof next === "string") return { ok: false, error: next };
    saveRoster(userData, next);
    return { ok: true, loop, roster: next };
  }

  if (raw.op === "peer.pause") {
    const jid = parseJid(raw.jid);
    if (!jid) return { ok: false, error: "jid 必填且格式合法" };
    const next = setMemberShow(roster, jid, "OFFLINE", true);
    if (typeof next === "string") return { ok: false, error: next };
    saveRoster(userData, next);
    return { ok: true, loop, roster: next };
  }

  return { ok: false, error: "未实现的操作" };
}

// —— Loop 摘要导出 / 导入（跨机器兜底）——

const IMPORTED_SUMMARY_FILE = "imported-summary.json";

function importedSummaryFile(userData: string, loopId: string): string {
  return path.join(loopDir(userData, loopId), IMPORTED_SUMMARY_FILE);
}

/** 读取导入的只读摘要（不触碰 loop/roster/plan 本机文件）。 */
export function readImportedLoopSummary(userData: string, rawLoopId: string): LoopSummary | null {
  const loopId = parseLoopId(rawLoopId);
  if (!loopId) return null;
  const raw = readJson<unknown>(importedSummaryFile(userData, loopId));
  if (raw === null) return null;
  const parsed = parseLoopSummary(raw);
  return parsed.ok ? parsed.summary : null;
}

/**
 * 组装指定 loop 的可导出摘要：优先本机 loop，其次导入的只读摘要。
 * 无 loop 且无导入摘要 → null。
 */
export function buildLoopSummaryForLoop(userData: string, rawLoopId: string): LoopSummary | null {
  const loopId = parseLoopId(rawLoopId);
  if (!loopId) return null;
  const loop = loadLoop(userData, loopId);
  if (!loop) return readImportedLoopSummary(userData, loopId);
  return buildLoopSummary({
    loop,
    roster: loadRoster(userData, loopId),
    plan: loadPlan(userData, loopId),
    health: loadHeal(userData, loopId),
  });
}

export type LoopSummaryImportResult =
  | {
      ok: true;
      summary: LoopSummary;
      /** 本机已有同 id loop；导入仍只写只读副本，不覆盖。 */
      conflict: boolean;
      readOnly: true;
    }
  | { ok: false; error: string };

/**
 * 导入摘要 JSON：版本/schema 校验 + 白名单重建，随后写入
 * `<userData>/workflow/collab/<loopId>/imported-summary.json`。
 * 永远不覆盖本机 loop/roster/plan；同 id 时作为只读副本并存。
 */
export function importLoopSummaryText(userData: string, textValue: string): LoopSummaryImportResult {
  const parsed = parseLoopSummaryJson(textValue);
  if (!parsed.ok) return parsed;
  const summary = parsed.summary;
  const conflict = loadLoop(userData, summary.loop.loopId) !== null;
  writeJson(importedSummaryFile(userData, summary.loop.loopId), summary);
  return { ok: true, summary, conflict, readOnly: true };
}

/** 导出文本（纯函数，便于测试）。 */
export function exportLoopSummaryText(userData: string, rawLoopId: string): string | null {
  const summary = buildLoopSummaryForLoop(userData, rawLoopId);
  return summary ? serializeLoopSummary(summary) : null;
}
