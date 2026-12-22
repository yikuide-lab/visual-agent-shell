/**
 * 工作流内核侧 collab_peer 落盘客户端（与主进程 userData/workflow/collab 同构）。
 * 仅 loop/roster 读写；不碰 ASP/LLM。供 runCollabPeer Host hook 使用。
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const LOOP_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SLOT_RE = /^[A-Za-z0-9._-]{1,32}$/;
const JID_RE = /^[^@\s/]+@[^@\s/]+(?:\/[^\s]+)?$/;
const DEFAULT_ADMIN = "vas@desktop.local/control";

function isoNow() {
  return new Date().toISOString();
}

function readJson(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function loopDir(collabRoot, loopId) {
  return path.join(collabRoot, loopId);
}

function parseLoopId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return LOOP_ID_RE.test(id) ? id : null;
}

/** 只读 loop.collabScope（knowledge 步骤解析检索层用；不创建/不改写 loop）。 */
export function readLoopCollabScope(collabRoot, loopId) {
  const id = parseLoopId(loopId);
  if (!collabRoot || typeof collabRoot !== "string" || !id) return undefined;
  const loop = readJson(path.join(loopDir(path.resolve(collabRoot), id), "loop.json"));
  return loop?.collabScope && typeof loop.collabScope === "object"
    ? loop.collabScope
    : undefined;
}

function parseSlot(raw) {
  if (typeof raw !== "string") return null;
  const slot = raw.trim();
  return SLOT_RE.test(slot) ? slot : null;
}

function parseJid(raw) {
  if (typeof raw !== "string") return null;
  const jid = raw.trim();
  return JID_RE.test(jid) && jid.length <= 160 ? jid : null;
}

/**
 * @param {string} collabRoot absolute path to …/workflow/collab
 * @param {{ loopId?: string, workflowName?: string, adminJid?: string }} opts
 */
export function ensureCollabLoop(collabRoot, opts = {}) {
  if (!collabRoot || typeof collabRoot !== "string") {
    return { ok: false, error: "WORKFLOW_COLLAB_DIR 未配置" };
  }
  const root = path.resolve(collabRoot);
  let loopId = parseLoopId(opts.loopId);
  if (!loopId) loopId = randomUUID().slice(0, 8);
  const dir = loopDir(root, loopId);
  const existing = readJson(path.join(dir, "loop.json"));
  if (existing?.loopId) {
    const roster = readJson(path.join(dir, "roster.json")) ?? {
      loopId,
      members: [],
      updatedAt: isoNow(),
    };
    return { ok: true, loop: existing, roster, created: false };
  }
  const now = isoNow();
  const name =
    typeof opts.workflowName === "string" && opts.workflowName.trim()
      ? opts.workflowName.trim().slice(0, 80)
      : "untitled";
  const adminJid = parseJid(opts.adminJid) ?? DEFAULT_ADMIN;
  const loop = {
    loopId,
    workflowName: name,
    status: "running",
    createdAt: now,
    adminJid,
  };
  const roster = { loopId, members: [], updatedAt: now };
  writeJson(path.join(dir, "loop.json"), loop);
  writeJson(path.join(dir, "roster.json"), roster);
  writeJson(path.join(dir, "heal.json"), null);
  writeJson(path.join(dir, "plan.json"), { loopId, rootGoal: name, subtasks: [] });
  return { ok: true, loop, roster, created: true };
}

/**
 * 邀请槽位（vacant）并可选立即 join。
 * @returns {{ ok: boolean, error?: string, loop?: object, roster?: object, jid?: string, slot?: string }}
 */
export function bindCollabPeer(collabRoot, input) {
  const ensured = ensureCollabLoop(collabRoot, {
    loopId: input.loopId,
    workflowName: input.workflowName,
    adminJid: input.adminJid,
  });
  if (!ensured.ok) return ensured;

  const loop = ensured.loop;
  if (loop.status === "closed") return { ok: false, error: "loop 已关闭", loop };

  const slot = parseSlot(input.slot);
  if (!slot) return { ok: false, error: "非法 slot" };
  const role =
    typeof input.role === "string" && input.role.trim()
      ? input.role.trim().slice(0, 32)
      : "peer";

  let jid = parseJid(input.jid);
  const rosterPath = path.join(loopDir(path.resolve(collabRoot), loop.loopId), "roster.json");
  let roster = readJson(rosterPath) ?? { loopId: loop.loopId, members: [], updatedAt: isoNow() };
  const now = isoNow();
  const members = [...(roster.members ?? [])];
  let idx = members.findIndex((m) => m.slot === slot);

  // open 槽：若门禁已放行但未给 jid，优先复用名册上该槽 active 成员
  if (!jid && input.open) {
    const active = members.find((m) => m.slot === slot && m.lifecycle === "active" && m.jid);
    if (active?.jid) jid = active.jid;
  }
  if (!jid) {
    // 本机闭环：合成本地 peer JID（跨机由 UI/ASP 先 join 再 resolve）
    jid = `peer@desktop.local/${slot}`;
  }

  if (idx < 0) {
    members.push({
      jid,
      slot,
      role,
      lifecycle: "active",
      show: "ONLINE",
      joinedAt: now,
      lastSeenAt: now,
    });
  } else {
    const existing = members[idx];
    if (existing.lifecycle === "active" && existing.jid && existing.jid !== jid) {
      if (input.rejoin === "reject") {
        return { ok: false, error: `槽位 ${slot} 已被 ${existing.jid} 占用`, loop, roster };
      }
      if (input.rejoin === "replace" || input.rejoin === "resume") {
        members[idx] = {
          ...existing,
          jid,
          role,
          lifecycle: "active",
          show: "ONLINE",
          joinedAt: existing.joinedAt ?? now,
          lastSeenAt: now,
          leftAt: undefined,
          paused: false,
        };
      } else {
        return { ok: false, error: `槽位 ${slot} 已被 ${existing.jid} 占用`, loop, roster };
      }
    } else {
      members[idx] = {
        ...existing,
        jid,
        slot,
        role,
        lifecycle: "active",
        show: "ONLINE",
        joinedAt: now,
        lastSeenAt: now,
        leftAt: undefined,
        paused: false,
      };
    }
  }

  roster = { ...roster, members, updatedAt: now };
  writeJson(rosterPath, roster);

  if (input.collabScope && typeof input.collabScope === "object") {
    const loopPath = path.join(loopDir(path.resolve(collabRoot), loop.loopId), "loop.json");
    const nextLoop = { ...loop, collabScope: input.collabScope };
    writeJson(loopPath, nextLoop);
    return { ok: true, loop: nextLoop, roster, jid, slot, role };
  }

  return { ok: true, loop, roster, jid, slot, role };
}

export function resolveCollabRootFromEnv(env = process.env) {
  const dir = env.WORKFLOW_COLLAB_DIR;
  if (typeof dir === "string" && dir.trim()) return path.resolve(dir.trim());
  return null;
}
