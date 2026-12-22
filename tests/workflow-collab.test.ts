// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { executeCollabOp, parseLoopId } from "../src/main/workflow-collab";
import { parseAspTcpEndpoint, resetCollabBusForTests } from "../src/main/collab-asp/host";
import { decodeAgentStreamMessage, encodeAgentStreamMessage } from "../src/main/collab-asp/asp-proto";
import { extractJsonObject, heuristicTaskPlan } from "../src/main/collab-llm";
import * as workflowLlm from "../src/main/workflow-llm";

describe("parseLoopId", () => {
  it("拒绝路径逃逸", () => {
    expect(parseLoopId("../etc")).toBeNull();
    expect(parseLoopId("a/b")).toBeNull();
    expect(parseLoopId("ok-loop_1")).toBe("ok-loop_1");
  });
});

describe("executeCollabOp", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    resetCollabBusForTests();
  });

  it("start / join / leave / roster / heal plan", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-"));
    dirs.push(userData);
    const started = await executeCollabOp(userData, {
      op: "loop.start",
      loopId: "loop-a",
      workflowName: "demo",
    });
    expect(started.ok).toBe(true);
    expect(started.loop?.status).toBe("running");

    const bad = await executeCollabOp(userData, { op: "membership.join", loopId: "../x", jid: "a@b", slot: "s1" });
    expect(bad.ok).toBe(false);

    const joined = await executeCollabOp(userData, {
      op: "membership.join",
      loopId: "loop-a",
      jid: "peer@desktop.local/bot",
      slot: "s1",
      role: "coder",
    });
    expect(joined.ok).toBe(true);
    expect(joined.roster?.members).toHaveLength(1);
    expect(joined.roster?.members[0]?.show).toBe("ONLINE");

    const paused = await executeCollabOp(userData, {
      op: "peer.pause",
      loopId: "loop-a",
      jid: "peer@desktop.local/bot",
    });
    expect(paused.roster?.members[0]?.show).toBe("OFFLINE");

    const heal = await executeCollabOp(userData, { op: "healer.evaluate", loopId: "loop-a" });
    expect(heal.ok).toBe(true);
    expect(heal.healPlan?.actions[0]?.type).toBe("nudge_rejoin");
    expect(heal.healPlan?.healthScore).toBeLessThan(100);
    expect(heal.source).toBe("heuristic");

    const pending = await executeCollabOp(userData, { op: "healer.pending", loopId: "loop-a" });
    expect(pending.healPlan?.findings[0]?.code).toBe("peer_offline");

    const left = await executeCollabOp(userData, {
      op: "membership.leave",
      loopId: "loop-a",
      jid: "peer@desktop.local/bot",
    });
    expect(left.ok).toBe(true);
    expect(left.roster?.members[0]?.lifecycle).toBe("left");

    const plan = await executeCollabOp(userData, { op: "plan.get", loopId: "loop-a" });
    expect(plan.plan?.rootGoal).toBe("demo");

    const listed = await executeCollabOp(userData, { op: "loop.list" });
    expect(listed.loops?.some((l) => l.loopId === "loop-a")).toBe(true);
  });

  it("invite vacant slot then kick joined member", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-"));
    dirs.push(userData);
    await executeCollabOp(userData, { op: "loop.start", loopId: "loop-b", workflowName: "demo" });
    const invited = await executeCollabOp(userData, {
      op: "membership.invite",
      loopId: "loop-b",
      slot: "review",
      role: "reviewer",
    });
    expect(invited.ok).toBe(true);
    expect(invited.roster?.members[0]).toMatchObject({ slot: "review", role: "reviewer", lifecycle: "vacant" });
    expect(invited.events?.[0]?.type).toBe("member.invited");

    const joined = await executeCollabOp(userData, {
      op: "membership.join",
      loopId: "loop-b",
      jid: "rev@desktop.local/a",
      slot: "review",
    });
    expect(joined.roster?.members[0]?.lifecycle).toBe("active");

    const kicked = await executeCollabOp(userData, {
      op: "membership.kick",
      loopId: "loop-b",
      jid: "rev@desktop.local/a",
    });
    expect(kicked.ok).toBe(true);
    expect(kicked.events?.[0]?.type).toBe("member.kicked");
    expect(kicked.roster?.members[0]?.lifecycle).toBe("left");
  });

  it("plan.evaluate 无 LLM 时回退启发式分解", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-"));
    dirs.push(userData);
    await executeCollabOp(userData, { op: "loop.start", loopId: "loop-c", workflowName: "demo" });
    const planned = await executeCollabOp(userData, {
      op: "plan.evaluate",
      loopId: "loop-c",
      hint: "ship collab bus",
    });
    expect(planned.ok).toBe(true);
    expect(planned.source).toBe("heuristic");
    expect(planned.plan?.rootGoal).toBe("ship collab bus");
    expect(planned.plan?.subtasks).toHaveLength(3);
  });

  it("plan.evaluate 可用 Host LLM JSON", async () => {
    const spy = vi.spyOn(workflowLlm, "completeWorkflowLlm").mockResolvedValue({
      ok: true,
      text: JSON.stringify({
        loopId: "loop-d",
        rootGoal: "review PR",
        subtasks: [{ id: "t1", title: "read diff" }],
      }),
    });
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-"));
    dirs.push(userData);
    await executeCollabOp(userData, { op: "loop.start", loopId: "loop-d", workflowName: "demo" });
    const planned = await executeCollabOp(
      userData,
      { op: "plan.evaluate", loopId: "loop-d", hint: "review PR" },
      {
        llmRoutes: {
          __default__: {
            key: "__default__",
            kind: "openai-compatible",
            baseURL: "http://llm.test/v1",
            apiKey: "k",
            model: "m",
            route: "p/m",
          },
        },
      },
    );
    spy.mockRestore();
    expect(planned.ok).toBe(true);
    expect(planned.source).toBe("ai");
    expect(planned.plan?.subtasks).toEqual([{ id: "t1", title: "read diff" }]);
  });

  it("ASP in-process bus.send 与 endpoint 校验", async () => {
    expect(parseAspTcpEndpoint("tls://example.com:8443")).toEqual({
      host: "example.com",
      port: 8443,
      tls: true,
    });
    expect(() => parseAspTcpEndpoint("not-an-endpoint")).toThrow(/Invalid ASP TCP endpoint/);

    const disconnected = await executeCollabOp("/tmp", { op: "asp.setMode", aspMode: "disconnected" });
    expect(disconnected.ok).toBe(true);
    expect(disconnected.asp?.mode).toBe("disconnected");
    expect(disconnected.asp?.connected).toBe(false);

    const badExt = await executeCollabOp("/tmp", { op: "asp.setMode", aspMode: "external" });
    expect(badExt.ok).toBe(false);

    const inProc = await executeCollabOp("/tmp", { op: "asp.setMode", aspMode: "in-process" });
    expect(inProc.asp?.mode).toBe("in-process");
    expect(inProc.asp?.connected).toBe(true);

    const sent = await executeCollabOp("/tmp", {
      op: "bus.send",
      from_jid: "a@desktop.local/x",
      to_jid: "b@desktop.local/y",
      body: "ping",
    });
    expect(sent.ok).toBe(true);
    expect(sent.envelope?.payload).toEqual({ kind: "message", body: "ping" });
    expect(sent.envelope?.to_jid).toBe("b@desktop.local/y");
  });

  it("显式 CollabScope.claim=owner 时非管理员 join 被拒", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-scope-"));
    dirs.push(userData);
    const started = await executeCollabOp(userData, {
      op: "loop.start",
      loopId: "loop-scoped",
      workflowName: "demo",
      collabScope: {
        visibility: "private",
        claim: "owner",
        patch: "deny",
        knowledge: "project",
      },
    });
    expect(started.ok).toBe(true);
    expect(started.loop?.collabScope?.claim).toBe("owner");

    const denied = await executeCollabOp(userData, {
      op: "membership.join",
      loopId: "loop-scoped",
      jid: "peer@desktop.local/bot",
      slot: "s1",
      actorJid: "peer@desktop.local/bot",
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/CollabScope/);

    const adminJoin = await executeCollabOp(userData, {
      op: "membership.join",
      loopId: "loop-scoped",
      jid: "peer@desktop.local/bot",
      slot: "s1",
      actorJid: started.loop?.adminJid,
    });
    expect(adminJoin.ok).toBe(true);
  });

  it("updateScope：声明 / 持久化 / 非法拒绝 / 清除回开放兼容", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-"));
    dirs.push(userData);
    const started = await executeCollabOp(userData, {
      op: "loop.start",
      loopId: "loop-scope-edit",
      workflowName: "demo",
    });
    expect(started.ok).toBe(true);
    expect(started.loop?.collabScope).toBeUndefined();

    const scope = {
      visibility: "team" as const,
      claim: "owner" as const,
      patch: "deny" as const,
      knowledge: ["project", "team"] as const,
    };
    const saved = await executeCollabOp(userData, {
      op: "loop.updateScope",
      loopId: "loop-scope-edit",
      collabScope: { ...scope, knowledge: [...scope.knowledge] },
    });
    expect(saved.ok).toBe(true);
    expect(saved.loop?.collabScope).toEqual(scope);

    // 落盘后 loop.get 可读
    const got = await executeCollabOp(userData, { op: "loop.get", loopId: "loop-scope-edit" });
    expect(got.loop?.collabScope).toEqual(scope);

    // 非法字段整体拒绝，不部分写入
    const bad = await executeCollabOp(userData, {
      op: "loop.updateScope",
      loopId: "loop-scope-edit",
      collabScope: {
        visibility: "public",
        claim: "owner",
        patch: "owner",
        knowledge: "project",
      } as never,
    });
    expect(bad.ok).toBe(false);
    expect((await executeCollabOp(userData, { op: "loop.get", loopId: "loop-scope-edit" })).loop?.collabScope).toEqual(scope);

    // null = 清除声明（未声明 loop 保持开放兼容）
    const cleared = await executeCollabOp(userData, {
      op: "loop.updateScope",
      loopId: "loop-scope-edit",
      collabScope: null,
    });
    expect(cleared.ok).toBe(true);
    expect(cleared.loop?.collabScope).toBeUndefined();
  });

  it("updateScope：非管理员拒绝编辑", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-collab-"));
    dirs.push(userData);
    const started = await executeCollabOp(userData, {
      op: "loop.start",
      loopId: "loop-scope-admin",
      workflowName: "demo",
      actorJid: "admin@desktop.local/owner",
    });
    expect(started.loop?.adminJid).toBe("admin@desktop.local/owner");
    const denied = await executeCollabOp(userData, {
      op: "loop.updateScope",
      loopId: "loop-scope-admin",
      actorJid: "peer@desktop.local/bot",
      collabScope: {
        visibility: "team",
        claim: "owner",
        patch: "deny",
        knowledge: "project",
      },
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toMatch(/管理员/);
  });
});

describe("collab llm helpers", () => {
  it("extractJsonObject 剥离围栏", () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(heuristicTaskPlan("L1", "goal").subtasks[0]?.title).toMatch(/Research/);
  });
});

describe("ASP protobuf codec", () => {
  it("AgentStreamMessage 往返", () => {
    const env = {
      id: "m1",
      from_jid: "a@x/y",
      to_jid: "b@x/z",
      timestamp: "2026-01-01T00:00:00.000Z",
      payload: { kind: "message" as const, body: "hi", thread_id: "t1" },
    };
    const decoded = decodeAgentStreamMessage(encodeAgentStreamMessage(env));
    expect(decoded?.from_jid).toBe("a@x/y");
    expect(decoded?.payload).toEqual({ kind: "message", body: "hi", thread_id: "t1" });
  });
});
