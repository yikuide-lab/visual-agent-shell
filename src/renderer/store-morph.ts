import type { StoreApi } from "zustand";
import {
  ASP_CHAT_UI_ENABLED,
  applyMorphPatch,
  applyTemplate,
  armModule,
  createDefaultMorph,
  createMorphPatch,
  createPolicyPatch,
  isPermissionModePolicy,
  isVasModule,
  morphFocusOpensStudio,
  parseShellMorph,
  readStoredMorph,
  reduceMorph,
  setMorphFocus,
  studioPageForFocus,
  writeStoredMorph,
  type ShellMorphState,
} from "../shared/shell-morph";
import type { AppStore } from "./store-types";
import { RIGHT_DOCKS_CLOSED } from "./store-helpers";

export function persistMorphToStore(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
  next: ShellMorphState,
  extras?: Partial<AppStore>,
): void {
  writeStoredMorph(next);
  set((s) => {
    const sess = s.sessions[next.sessionId];
    return {
      sessionMorph: { ...s.sessionMorph, [next.sessionId]: next },
      ...(sess
        ? {
            sessions: {
              ...s.sessions,
              [next.sessionId]: { ...sess, meta: { ...sess.meta, morph: next } },
            },
          }
        : {}),
      ...extras,
    };
  });
  void get().bridge?.controlPlane?.({ action: "syncMorph", morph: next });
}

export type MorphSliceKeys =
  | "ensureSessionMorph"
  | "armSessionModule"
  | "reduceSessionMorph"
  | "setSessionMorphFocus"
  | "proposeMorphPatch"
  | "resolveMorphPatch"
  | "proposePolicyPatch"
  | "resolvePolicyPatch"
  | "applyMorphCommand";

export function createMorphSlice(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
): Pick<AppStore, MorphSliceKeys> {
  return {
    ensureSessionMorph(sessionId, templateId) {
      const existing = get().sessionMorph[sessionId];
      if (existing) return existing;
      const fromMeta = parseShellMorph(get().sessions[sessionId]?.meta.morph);
      const stored = typeof localStorage !== "undefined" ? readStoredMorph(sessionId) : null;
      const next = fromMeta ?? stored ?? createDefaultMorph(sessionId, templateId);
      persistMorphToStore(set, get, next);
      return next;
    },

    async armSessionModule(sessionId, module, opts) {
      if (module === "aspChat" && !ASP_CHAT_UI_ENABLED) return;
      const prev = get().ensureSessionMorph(sessionId);
      const next = armModule(prev, module, { templateId: opts?.templateId, focus: true });
      const studio = studioPageForFocus(next.focus);
      const openStudio = morphFocusOpensStudio(next.focus);
      persistMorphToStore(set, get, next, {
        activeSessionId: sessionId,
        dashboardOpen: false,
        kernelHubOpen: false,
        settingsOpen: false,
        marketOpen: false,
        workflowOpen: openStudio,
        workflowDesignerOpen: false,
        ...(openStudio ? RIGHT_DOCKS_CLOSED : {}),
        ...(openStudio && studio ? { workflowStudioPage: studio } : {}),
        ...(next.focus === "designer" ? { workflowDesignFocus: "manual" as const } : {}),
      });
      if (module === "executor" && (opts?.templateId || next.templateId)) {
        const raw = opts?.templateId ?? next.templateId;
        const cwd = get().sessions[sessionId]?.meta.cwd;
        if (raw && cwd) {
          const isGlobal = raw.startsWith("global:");
          const name = isGlobal ? raw.slice("global:".length) : raw;
          const r = isGlobal
            ? await get().startArmedGlobalWorkflow({ name, cwd })
            : await get().startArmedWorkflow({ workflowName: name, cwd });
          if (!r.ok && !r.needsInput) {
            get().notify("warning", r.error ?? "启动工作流失败");
          }
        }
      }
    },

    reduceSessionMorph(sessionId, to = "chat", opts) {
      const prev = get().ensureSessionMorph(sessionId);
      const next = reduceMorph(prev, to);
      persistMorphToStore(set, get, next, {
        workflowOpen: morphFocusOpensStudio(next.focus),
        workflowDesignerOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        activeSessionId: sessionId,
      });
      // 还原到纯 chat 时默认中止活动 Run，避免武装卸下后幽灵执行
      if (to === "chat" && opts?.abortActiveRuns !== false) {
        const session = get().sessions[sessionId];
        if (session) {
          const live = new Set(["running", "pending", "awaiting_gate", "awaiting_input"]);
          for (const runId of session.workflow.runOrder) {
            const run = session.workflow.runs[runId];
            if (run && live.has(run.status)) {
              void get().abortWorkflow(sessionId, runId);
            }
          }
        }
      }
    },

    setSessionMorphFocus(sessionId, focus) {
      const prev = get().ensureSessionMorph(sessionId);
      const next = setMorphFocus(prev, focus);
      const studio = studioPageForFocus(next.focus);
      const openStudio = morphFocusOpensStudio(next.focus);
      persistMorphToStore(set, get, next, {
        workflowOpen: openStudio,
        marketOpen: false,
        workflowDesignerOpen: false,
        ...(openStudio && studio ? { workflowStudioPage: studio } : {}),
        ...(next.focus === "designer" ? { workflowDesignFocus: "manual" as const } : {}),
      });
    },

    proposeMorphPatch(sessionId, proposed, reason) {
      set({ pendingMorphPatch: createMorphPatch(sessionId, proposed, reason) });
    },

    resolveMorphPatch(accept) {
      const patch = get().pendingMorphPatch;
      const commandId = get().pendingMorphCommandId;
      if (!patch) {
        if (commandId) {
          void get().bridge?.controlPlane?.({ action: "ackCommand", commandId });
          set({ pendingMorphCommandId: null });
        }
        return;
      }
      if (accept) {
        const prev = get().ensureSessionMorph(patch.sessionId);
        const next = applyMorphPatch(prev, patch);
        const chatOnly =
          next.focus === "chat" && next.modules.length === 1 && next.modules[0] === "chat";
        if (chatOnly) {
          // 落到 chat-only：复用 reduceSessionMorph 副作用（abort Run、清旗标）
          get().reduceSessionMorph(patch.sessionId, "chat");
          // reduce 可能丢掉 patch 带来的 templateId 记忆差异以外的字段；再写回 next（含 templateId）
          persistMorphToStore(set, get, next, {
            workflowOpen: false,
            workflowDesignerOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
          });
        } else {
          persistMorphToStore(set, get, next);
          void get().armSessionModule(patch.sessionId, next.focus, { templateId: next.templateId });
        }
      }
      set({ pendingMorphPatch: null, pendingMorphCommandId: null });
      // 用户确认/拒绝后再 ack（pending 期间不提前 ack）
      if (commandId) void get().bridge?.controlPlane?.({ action: "ackCommand", commandId });
    },

    proposePolicyPatch(sessionId, proposed, reason) {
      set({ pendingPolicyPatch: createPolicyPatch(sessionId, proposed, reason) });
    },

    resolvePolicyPatch(accept) {
      const patch = get().pendingPolicyPatch;
      if (!patch) return;
      const commandId = get().pendingPolicyCommandId;
      if (accept && patch.proposed.permissionMode) {
        void get().setPermissionMode(patch.sessionId, patch.proposed.permissionMode);
      }
      set({ pendingPolicyPatch: null, pendingPolicyCommandId: null });
      // 用户确认/拒绝后再 ack（pending 期间不提前 ack）
      if (commandId) void get().bridge?.controlPlane?.({ action: "ackCommand", commandId });
    },

    applyMorphCommand(cmd) {
      const sid = cmd.sessionId ?? get().activeSessionId;
      if (!sid) return;
      if (cmd.op === "arm" && cmd.module) {
        void get().armSessionModule(sid, cmd.module, { templateId: cmd.templateId });
      } else if (cmd.op === "reduce") {
        get().reduceSessionMorph(sid, cmd.to ?? "chat");
      } else if (cmd.op === "applyTemplate" && cmd.templateId) {
        const prev = get().ensureSessionMorph(sid);
        persistMorphToStore(set, get, applyTemplate(prev, cmd.templateId));
        void get().armSessionModule(sid, "executor", { templateId: cmd.templateId });
      } else if (cmd.op === "setFocus" && cmd.focus) {
        get().setSessionMorphFocus(sid, cmd.focus);
      } else if (cmd.op === "applyPatch") {
        // 可审计：经 MorphPatchModal 确认后再 apply（禁止静默大改）；ack 延后到 resolveMorphPatch
        const proposed = (cmd.patch ?? {}) as Partial<ShellMorphState>;
        const modules = Array.isArray(proposed.modules)
          ? proposed.modules.filter(isVasModule)
          : undefined;
        const focus = isVasModule(proposed.focus) ? proposed.focus : undefined;
        if (modules && modules.length > 0 && focus) {
          get().proposeMorphPatch(
            sid,
            { modules, focus, templateId: proposed.templateId },
            "ControlPlane applyPatch",
          );
          set({ pendingMorphCommandId: cmd.id ?? null });
          return;
        }
      } else if (cmd.op === "setPolicy") {
        // 可审计：经 PolicyPatchModal 确认后再 apply；ack 延后到 resolvePolicyPatch
        const permissionMode = isPermissionModePolicy(cmd.policy?.permissionMode)
          ? cmd.policy.permissionMode
          : undefined;
        if (permissionMode) {
          get().proposePolicyPatch(
            sid,
            { permissionMode },
            cmd.reason ?? "ControlPlane setPolicy",
          );
          set({ pendingPolicyCommandId: cmd.id ?? null });
          return;
        }
      }
      if (cmd.id) void get().bridge?.controlPlane?.({ action: "ackCommand", commandId: cmd.id });
    },
  };
}
