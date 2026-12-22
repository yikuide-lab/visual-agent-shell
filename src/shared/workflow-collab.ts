/** VAS 协作 Loop：名册、邀请/踢人、LLM 规划/自愈、ASP/TLS 总线。 */

export const WORKFLOW_COLLAB_OPS = [
  "loop.start",
  "loop.close",
  "loop.get",
  "loop.list",
  "loop.updateScope",
  "roster.get",
  "membership.join",
  "membership.leave",
  "membership.invite",
  "membership.kick",
  "membership.heartbeat",
  "peer.pause",
  "peer.resume",
  "healer.evaluate",
  "healer.pending",
  "healer.apply",
  "plan.get",
  "plan.evaluate",
  "asp.status",
  "asp.setMode",
  "bus.send",
  "bus.poll",
] as const;

export type WorkflowCollabOp = (typeof WORKFLOW_COLLAB_OPS)[number];

export const DEFAULT_COLLAB_ACTOR_JID = "vas@desktop.local/control";

export type CollabAspMode = "in-process" | "disconnected" | "external";

export type CollabPayload =
  | { kind: "message"; body: string; thread_id?: string }
  | { kind: "presence"; show: "ONLINE" | "AWAY" | "DND" | "XA" | "OFFLINE"; status?: string }
  | { kind: "iq"; name: string; data?: unknown };

export interface CollabEnvelope {
  id: string;
  from_jid: string;
  to_jid: string;
  timestamp: string;
  payload: CollabPayload;
}

export interface CollabAspStatus {
  mode: CollabAspMode;
  endpoint?: string;
  lastError?: string;
  tls?: boolean;
  codec?: string;
  authenticated?: boolean;
  connected?: boolean;
}

export interface CollabRosterMember {
  jid?: string;
  slot: string;
  role?: string;
  lifecycle: "vacant" | "active" | "left";
  show?: "ONLINE" | "OFFLINE";
  joinedAt?: string;
  leftAt?: string;
  lastSeenAt?: string;
  paused?: boolean;
}

export interface CollabLoop {
  loopId: string;
  workflowName: string;
  status: "running" | "closed";
  createdAt: string;
  closedAt?: string;
  adminJid: string;
  /** 可选协作作用域；缺省按 private/owner。 */
  collabScope?: import("./collab-scope").CollabScope;
}

export interface CollabRoster {
  loopId: string;
  members: CollabRosterMember[];
  updatedAt: string;
}

export interface CollabHealFinding {
  jid?: string;
  code: string;
  detail: string;
  severity: "info" | "warn" | "crit";
}

export interface CollabHealAction {
  type: "nudge_rejoin" | "invite" | "isolate" | "escalate_admin";
  jid?: string;
  slot?: string;
  role?: string;
  reason?: string;
  message?: string;
}

export interface CollabHealPlan {
  loopId: string;
  at: string;
  healthScore: number;
  findings: CollabHealFinding[];
  actions: CollabHealAction[];
}

export interface CollabTaskPlan {
  loopId: string;
  rootGoal: string;
  subtasks: Array<{
    id: string;
    title: string;
    dependsOn?: string[];
    preferredRole?: string;
    assignToJid?: string;
    inviteSlot?: string;
  }>;
}

export interface WorkflowCollabRequest {
  op: WorkflowCollabOp | string;
  loopId?: string;
  workflowName?: string;
  actorJid?: string;
  jid?: string;
  slot?: string;
  role?: string;
  hint?: string;
  aspMode?: CollabAspMode;
  aspEndpoint?: string;
  from_jid?: string;
  to_jid?: string;
  payload?: CollabPayload;
  body?: string;
  /** bus.poll：仅返回该 id 之后的信封（不含自身） */
  afterId?: string;
  /** loop.start / 作用域更新：CollabScope 对象；null = 清除声明（恢复未声明开放兼容） */
  collabScope?: import("./collab-scope").CollabScope | null;
}

export interface WorkflowCollabResult {
  ok: boolean;
  error?: string;
  loop?: CollabLoop;
  loops?: Array<Pick<CollabLoop, "loopId" | "workflowName" | "status">>;
  roster?: CollabRoster;
  healPlan?: CollabHealPlan | null;
  plan?: CollabTaskPlan | null;
  events?: Array<{ type: string; at: string; jid?: string; slot?: string }>;
  asp?: CollabAspStatus;
  envelope?: CollabEnvelope;
  /** bus.poll 批量信封 */
  envelopes?: CollabEnvelope[];
  source?: "ai" | "heuristic";
}
