/** Collab healer / planner：Host LLM + 启发式回退。 */

import { completeWorkflowLlm, pickWorkflowLlmRoute, type WorkflowLlmRoute } from "./workflow-llm";
import type { CollabHealPlan, CollabRoster, CollabTaskPlan } from "../shared/workflow-collab";

const HEAL_SYSTEM = `You are the NetworkHealer for VAS Collab Loops.
Given a network snapshot JSON, return ONLY one JSON object:
{ loopId, at (ISO-8601), healthScore (0-100), findings: [{ jid?, code, detail, severity: info|warn|crit }], actions: [...] }
HealAction types: nudge_rejoin { jid }, invite { slot, role, reason }, isolate { jid, reason }, escalate_admin { message }.
Prefer nudge_rejoin for offline active members before escalating. No markdown fences.`;

const PLAN_SYSTEM = `You are the TaskPlanner for VAS Collab Loops.
Given a goal hint, return ONLY one JSON object:
{ loopId, rootGoal, subtasks: [{ id, title, dependsOn?, preferredRole?, assignToJid?, inviteSlot? }] }
Each subtask may have at most one of assignToJid or inviteSlot.
Use short stable subtask ids. No markdown fences.`;

function isoNow(): string {
  return new Date().toISOString();
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const row = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    return typeof row === "object" && row !== null && !Array.isArray(row) ? (row as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function heuristicHealEvaluate(roster: CollabRoster): CollabHealPlan {
  const at = isoNow();
  const offline = roster.members.filter((m) => m.lifecycle === "active" && m.show === "OFFLINE" && m.jid);
  if (offline.length === 0) {
    return { loopId: roster.loopId, at, healthScore: 100, findings: [], actions: [] };
  }
  return {
    loopId: roster.loopId,
    at,
    healthScore: Math.max(20, 100 - offline.length * 25),
    findings: offline.map((m) => ({
      jid: m.jid,
      code: "peer_offline",
      detail: `${m.jid} 槽位 ${m.slot} 离线`,
      severity: "warn" as const,
    })),
    actions: [
      ...offline.map((m) => ({ type: "nudge_rejoin" as const, jid: m.jid, slot: m.slot })),
      { type: "escalate_admin" as const, message: "review offline members" },
    ],
  };
}

export function heuristicTaskPlan(loopId: string, hint: string): CollabTaskPlan {
  const rootGoal = hint.trim();
  return {
    loopId,
    rootGoal,
    subtasks: [
      { id: "sub-1", title: `Research: ${rootGoal}` },
      { id: "sub-2", title: `Implement: ${rootGoal}`, dependsOn: ["sub-1"] },
      { id: "sub-3", title: `Verify: ${rootGoal}`, dependsOn: ["sub-2"] },
    ],
  };
}

function parseHealFromLlm(loopId: string, row: Record<string, unknown>): CollabHealPlan | null {
  try {
    const actionsRaw = Array.isArray(row.actions) ? row.actions : [];
    const findingsRaw = Array.isArray(row.findings) ? row.findings : [];
    const actions: CollabHealPlan["actions"] = [];
    for (const a of actionsRaw) {
      if (!a || typeof a !== "object") continue;
      const type = (a as { type?: unknown }).type;
      if (type === "nudge_rejoin" || type === "invite" || type === "isolate" || type === "escalate_admin") {
        actions.push({
          type,
          jid: typeof (a as { jid?: unknown }).jid === "string" ? (a as { jid: string }).jid : undefined,
          slot: typeof (a as { slot?: unknown }).slot === "string" ? (a as { slot: string }).slot : undefined,
          reason: typeof (a as { reason?: unknown }).reason === "string" ? (a as { reason: string }).reason : undefined,
          message: typeof (a as { message?: unknown }).message === "string" ? (a as { message: string }).message : undefined,
          role: typeof (a as { role?: unknown }).role === "string" ? (a as { role: string }).role : undefined,
        });
      }
    }
    return {
      loopId: typeof row.loopId === "string" && row.loopId.trim() ? row.loopId : loopId,
      at: typeof row.at === "string" && row.at ? row.at : isoNow(),
      healthScore: typeof row.healthScore === "number" && Number.isFinite(row.healthScore) ? row.healthScore : 0,
      findings: findingsRaw.flatMap((f) => {
        if (!f || typeof f !== "object") return [];
        const rec = f as Record<string, unknown>;
        const severity = rec.severity === "warn" || rec.severity === "crit" || rec.severity === "info" ? rec.severity : "info";
        return [{
          jid: typeof rec.jid === "string" ? rec.jid : undefined,
          code: String(rec.code ?? ""),
          detail: String(rec.detail ?? ""),
          severity,
        }];
      }),
      actions,
    };
  } catch {
    return null;
  }
}

function parsePlanFromLlm(loopId: string, hint: string, row: Record<string, unknown>): CollabTaskPlan | null {
  const rootGoal = typeof row.rootGoal === "string" && row.rootGoal.trim() ? row.rootGoal.trim() : hint.trim();
  if (!rootGoal) return null;
  const subtasks: CollabTaskPlan["subtasks"] = [];
  if (Array.isArray(row.subtasks)) {
    for (const s of row.subtasks) {
      if (!s || typeof s !== "object") continue;
      const rec = s as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      const title = typeof rec.title === "string" ? rec.title.trim() : "";
      if (!id || !title) continue;
      subtasks.push({
        id,
        title,
        dependsOn: Array.isArray(rec.dependsOn) ? rec.dependsOn.filter((x): x is string => typeof x === "string") : undefined,
        preferredRole: typeof rec.preferredRole === "string" ? rec.preferredRole : undefined,
        assignToJid: typeof rec.assignToJid === "string" ? rec.assignToJid : undefined,
        inviteSlot: typeof rec.inviteSlot === "string" ? rec.inviteSlot : undefined,
      });
    }
  }
  return { loopId: typeof row.loopId === "string" && row.loopId.trim() ? row.loopId : loopId, rootGoal, subtasks };
}

async function llmJson(
  routes: Record<string, WorkflowLlmRoute> | undefined,
  system: string,
  user: string,
): Promise<Record<string, unknown> | null> {
  if (!routes) return null;
  const route = pickWorkflowLlmRoute(routes, {});
  if (!route) return null;
  const result = await completeWorkflowLlm(route, `${system}\n\n${user}`, { maxTokens: 1200 });
  if (!result.ok) return null;
  return extractJsonObject(result.text);
}

export async function evaluateHealWithLlm(
  roster: CollabRoster,
  routes?: Record<string, WorkflowLlmRoute>,
): Promise<{ plan: CollabHealPlan; source: "ai" | "heuristic" }> {
  const fallback = heuristicHealEvaluate(roster);
  const row = await llmJson(routes, HEAL_SYSTEM, `Evaluate collab loop health.\n\n${JSON.stringify({ roster }, null, 2)}`);
  if (!row) return { plan: fallback, source: "heuristic" };
  const parsed = parseHealFromLlm(roster.loopId, row);
  return parsed ? { plan: parsed, source: "ai" } : { plan: fallback, source: "heuristic" };
}

export async function evaluateTaskPlanWithLlm(
  loopId: string,
  hint: string,
  routes?: Record<string, WorkflowLlmRoute>,
): Promise<{ plan: CollabTaskPlan; source: "ai" | "heuristic" }> {
  const fallback = heuristicTaskPlan(loopId, hint);
  const row = await llmJson(routes, PLAN_SYSTEM, `Decompose the collab goal.\nGoal hint: ${hint.trim()}`);
  if (!row) return { plan: fallback, source: "heuristic" };
  const parsed = parsePlanFromLlm(loopId, hint, row);
  return parsed ? { plan: parsed, source: "ai" } : { plan: fallback, source: "heuristic" };
}
