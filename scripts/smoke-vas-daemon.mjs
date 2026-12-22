#!/usr/bin/env node
/**
 * End-to-end smoke test for `scripts/vas-daemon.mjs`:
 * daemon/ping -> session/create -> session/prompt -> streaming events +
 * permission auto-approve -> turn.completed -> session/close.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DAEMON = path.join(REPO_ROOT, "scripts", "vas-daemon.mjs");
const TEMP_CWD = fs.mkdtempSync(path.join(os.tmpdir(), "vas-smoke-cwd-"));

const child = spawn(process.execPath, [DAEMON], {
  cwd: REPO_ROOT,
  stdio: ["pipe", "pipe", "inherit"],
  shell: false,
});

let nextId = 1;
const pending = new Map();
const seenEvents = [];
let turnResolve;
const turnDone = new Promise((r) => (turnResolve = r));

function sendReq(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

let buf = Buffer.alloc(0);
child.stdout.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  let idx;
  while ((idx = buf.indexOf(0x0a)) !== -1) {
    const line = buf.subarray(0, idx).toString("utf8").trim();
    buf = buf.subarray(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id != null && !msg.method) {
      const w = pending.get(msg.id);
      if (w) {
        pending.delete(msg.id);
        if (msg.error) w.reject(new Error(msg.error.message));
        else w.resolve(msg.result);
      }
    } else if (msg.method === "agent/event") {
      const p = msg.params;
      seenEvents.push({ seq: p.seq, type: p.event.type });
      if (p.event.type === "permission.requested") {
        const req = p.event.request;
        const allow = req.options[0]?.optionId ?? null;
        void sendReq("session/permission_respond", {
          sessionId: p.sessionId,
          requestId: req.id,
          optionId: allow,
        });
      }
      if (p.event.type === "turn.completed") {
        turnResolve(p.event);
      }
    }
  }
});

async function main() {
  const ping = await sendReq("daemon/ping");
  if (!ping?.ok) throw new Error("ping failed");

  const meta = await sendReq("session/create", { kernel: "mock", cwd: TEMP_CWD });
  if (!meta?.sessionId) throw new Error("session/create failed");

  await sendReq("session/prompt", {
    sessionId: meta.sessionId,
    blocks: [{ type: "text", text: "GPUI daemon smoke test" }],
  });

  const completed = await Promise.race([
    turnDone,
    new Promise((_, rej) => setTimeout(() => rej(new Error("turn timeout")), 15000)),
  ]);

  await sendReq("session/close", { sessionId: meta.sessionId });
  child.kill("SIGTERM");

  const seqs = seenEvents.map((e) => e.seq);
  const monotonic = seqs.every((v, i) => i === 0 || v > seqs[i - 1]);
  if (!monotonic) throw new Error(`non-monotonic seq: ${seqs.join(",")}`);

  const types = [...new Set(seenEvents.map((e) => e.type))];
  console.log(
    JSON.stringify(
      {
        ok: true,
        sessionId: meta.sessionId,
        stopReason: completed.stopReason,
        eventCount: seenEvents.length,
        eventTypes: types,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((err) => {
    console.error(err);
    child.kill("SIGTERM");
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(TEMP_CWD, { recursive: true, force: true });
  });
