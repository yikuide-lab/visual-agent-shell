// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { AgentEvent, AgentEventListener, PermissionRequest } from "../src/shared/protocol";
import {
  isReadOnlyPermissionRequest,
  normalizeEphemeralPermissionPolicy,
  pickPermissionOption,
  runEphemeralTaskKernel,
} from "../src/main/workflow-ephemeral-task";
import { getPermissionMode } from "../src/main/permission-mode";

type FakeEphemeralAdapter = {
  kernel: string;
  sessionId: string;
  listeners: AgentEventListener[];
  responded: Array<{ id: string; optionId: string | null }>;
  observedModes: string[];
  emit: (e: AgentEvent) => void;
  resolvePrompt?: () => void;
  onEvent: (fn: AgentEventListener) => () => void;
  start: () => Promise<void>;
  prompt: () => Promise<void>;
  respondPermission: (id: string, optionId: string | null) => Promise<void>;
  cancel: () => Promise<void>;
  dispose: () => Promise<void>;
};

const hoisted = vi.hoisted(() => ({
  adapter: null as null | FakeEphemeralAdapter,
}));

vi.mock("../src/main/kernels/registry", () => ({
  createAdapter: () => hoisted.adapter,
  probeKernels: () => [],
  buildStartArgs: () => ({ program: "mock", args: [] }),
  assembleStartOptions: () => ({ cwd: "/tmp", kernel: "llm" }),
}));

function installFakeAdapter(opts?: {
  onStart?: (emit: (e: AgentEvent) => void) => void;
  onPrompt?: (emit: (e: AgentEvent) => void) => void;
  waitForPermission?: boolean;
}): FakeEphemeralAdapter {
  const listeners: AgentEventListener[] = [];
  const responded: Array<{ id: string; optionId: string | null }> = [];
  const emit = (e: AgentEvent): void => {
    for (const fn of listeners) fn(e);
  };
  const fake: FakeEphemeralAdapter = {
    kernel: "llm",
    sessionId: "eph-session",
    listeners,
    responded,
    observedModes: [],
    emit,
    onEvent: (fn) => {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    start: async () => {
      opts?.onStart?.(emit);
    },
    prompt: async () => {
      fake.observedModes.push(getPermissionMode(fake.sessionId));
      if (opts?.waitForPermission) {
        return new Promise<void>((resolve) => {
          fake.resolvePrompt = resolve;
          opts.onPrompt?.(emit);
        });
      }
      opts?.onPrompt?.(emit);
      return undefined;
    },
    respondPermission: async (id, optionId) => {
      responded.push({ id, optionId });
      fake.resolvePrompt?.();
      fake.resolvePrompt = undefined;
    },
    cancel: async () => undefined,
    dispose: async () => undefined,
  };
  hoisted.adapter = fake;
  return fake;
}

function permission(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: "perm-1",
    sessionId: "eph-session",
    title: "Read file",
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Reject once", kind: "reject_once" },
    ],
    ...overrides,
  };
}

const baseArgs = {
  kernel: "llm",
  prompt: "do work",
  cwd: "/tmp",
  settings: {} as never,
  appRoot: "/app",
  isPackaged: false,
  resourcesPath: "/resources",
};

beforeEach(() => {
  hoisted.adapter = null;
  vi.clearAllMocks();
});

describe("ephemeral permission policy", () => {
  it("normalize：仅 readonly 生效，其余回落 auto", () => {
    expect(normalizeEphemeralPermissionPolicy("readonly")).toBe("readonly");
    expect(normalizeEphemeralPermissionPolicy("auto")).toBe("auto");
    expect(normalizeEphemeralPermissionPolicy(undefined)).toBe("auto");
    expect(normalizeEphemeralPermissionPolicy("nope")).toBe("auto");
  });

  it("只读判定：读类放行，写/执行/未知不放行", () => {
    expect(isReadOnlyPermissionRequest(permission({ title: "Read src/main.ts" }))).toBe(true);
    expect(isReadOnlyPermissionRequest(permission({ title: "Search the codebase" }))).toBe(true);
    expect(isReadOnlyPermissionRequest(permission({ title: "读取文件 src/main.ts" }))).toBe(true);
    expect(isReadOnlyPermissionRequest(permission({ title: "Edit src/main.ts" }))).toBe(false);
    expect(isReadOnlyPermissionRequest(permission({ title: "Run shell command" }))).toBe(false);
    expect(isReadOnlyPermissionRequest(permission({ title: "Write file", detail: "read then write" }))).toBe(false);
    expect(isReadOnlyPermissionRequest(permission({ title: "Something unknown" }))).toBe(false);
  });

  it("readonly：读类选 allow，写类选 deny，无 deny 选项不应答", () => {
    const read = pickPermissionOption("readonly", permission({ title: "Read file" }));
    expect(read).toEqual({ optionId: "allow", decision: "allow" });

    const write = pickPermissionOption("readonly", permission({ title: "Edit file" }));
    expect(write).toEqual({ optionId: "deny", decision: "deny" });

    const noDeny = pickPermissionOption(
      "readonly",
      permission({
        title: "Edit file",
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      }),
    );
    expect(noDeny).toEqual({ optionId: null, decision: "unanswered" });
  });

  it("auto：保持历史行为（优先 allow）", () => {
    expect(pickPermissionOption("auto", permission({ title: "Edit file" }))).toEqual({
      optionId: "allow",
      decision: "allow",
    });
  });
});

describe("runEphemeralTaskKernel permission policy", () => {
  it("readonly 写请求选 deny；读请求选 allow", async () => {
    const fake = installFakeAdapter({
      waitForPermission: true,
      onPrompt: (emit) => {
        emit({ type: "permission.requested", request: permission({ title: "Edit file" }) });
        emit({ type: "assistant.chunk", text: "done" });
      },
    });
    const r = await runEphemeralTaskKernel({ ...baseArgs, permissionPolicy: "readonly" });
    expect(r.ok).toBe(true);
    expect(fake.responded).toEqual([{ id: "perm-1", optionId: "deny" }]);
    expect(fake.observedModes).toEqual(["readonly"]);
    expect(getPermissionMode("eph-session")).toBe("default");
    expect(r.permissionPolicy).toBe("readonly");
    expect(r.permissionDenials).toEqual(["Edit file"]);
  });

  it("readonly 无 deny 选项：保持不应答并记录", async () => {
    const fake = installFakeAdapter({
      onPrompt: (emit) => {
        emit({
          type: "permission.requested",
          request: permission({
            id: "perm-2",
            title: "Write secret.txt",
            options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
          }),
        });
        emit({ type: "assistant.chunk", text: "done" });
      },
    });
    const r = await runEphemeralTaskKernel({ ...baseArgs, permissionPolicy: "readonly" });
    expect(fake.responded).toEqual([]);
    expect(r.permissionDenials).toEqual(["Write secret.txt"]);
  });

  it("工具事件镜像：命名空间 id、截断脱敏、不转发 assistant 文本", async () => {
    const forwarded: AgentEvent[] = [];
    const fake = installFakeAdapter({
      onStart: (emit) => {
        emit({
          type: "tool.started",
          tool: {
            id: "tool-1",
            title: "Read secret.md",
            kind: "read",
            status: "in_progress",
            rawInput: { path: "/tmp/secret.md", apiKey: ["sk", "-abcdefghijklmnop"].join("") },
            startedAt: 1,
            updatedAt: 1,
          },
        });
        emit({
          type: "tool.updated",
          toolCallId: "tool-1",
          patch: {
            status: "completed",
            rawOutput: `Bearer ${"abcdefghijklmnopqrstuvwxyz"}`,
            content: [{ type: "text", text: `Bearer ${"abcdefghijklmnopqrstuvwxyz"}` }],
          },
        });
        emit({ type: "assistant.chunk", text: "final answer" });
      },
    });
    const r = await runEphemeralTaskKernel({
      ...baseArgs,
      onEvent: (e) => forwarded.push(e),
      mirrorScope: { runId: "run-1", stepId: "review-task" },
    });
    expect(r.ok).toBe(true);
    expect(fake.observedModes).toEqual(["default"]);
    expectedTypes(forwarded, ["tool.started", "tool.updated"]);
    const started = forwarded[0] as Extract<AgentEvent, { type: "tool.started" }>;
    expect(started.tool.id).toBe("eph-run-1-review-task-tool-1");
    expect(JSON.stringify(started.tool.rawInput)).not.toContain(["sk", "-abcdefghijklmnop"].join(""));
    expect(JSON.stringify(started.tool.rawInput)).toContain("[redacted]");
    const updated = forwarded[1] as Extract<AgentEvent, { type: "tool.updated" }>;
    expect(updated.toolCallId).toBe("eph-run-1-review-task-tool-1");
    expect(updated.patch.rawOutput).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(updated.patch.rawOutput).toContain("[redacted]");
    expect(updated.patch.content).toBeUndefined();
    expect(JSON.stringify(forwarded)).not.toContain("final answer");
  });
});

function expectedTypes(events: AgentEvent[], types: string[]): void {
  expect(events.map((e) => e.type)).toEqual(types);
}
