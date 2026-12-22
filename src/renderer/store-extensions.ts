import type { StoreApi } from "zustand";
import type { AppStore } from "./store-types";
import { errText, fallbackAutomationWithAltPackage, openRightDockPatch, pushAppNotice } from "./store-helpers";
import { isQuotaRoutingEnabled } from "../shared/time-master-route";
import { openTab } from "../shared/study-tabs";
import { mergeRestoredTabs, readStudyTabsEnabled, readStudyTabsSession } from "../shared/study-tabs";

export type ExtensionsSliceKeys =
  | "toggleNotes"
  | "toggleVasAgent"
  | "openVasAgent"
  | "refreshNotes"
  | "readNote"
  | "saveNote"
  | "removeNote"
  | "toggleKnowledge"
  | "refreshLearningJobs"
  | "subscribeLearningJobs"
  | "enqueueLearningIngest"
  | "enqueueLessonDistill"
  | "enqueueStudyPaper"
  | "enqueueSurveyDistill"
  | "enqueueResearchDistill"
  | "annotateKnowledgeDoc"
  | "retryLearningJob"
  | "cancelLearningJob"
  | "setLessonConfirm"
  | "openStudyReader"
  | "setStudyReader"
  | "closeStudyReader"
  | "requestStudyJump"
  | "returnToStudyReader"
  | "leaveStudyToRegular"
  | "confirmLessonDraft"
  | "refreshKnowledge"
  | "readKnowledgeDoc"
  | "upsertKnowledgeDoc"
  | "removeKnowledgeDoc"
  | "retrieveKnowledgePreview"
  | "refreshAutomations"
  | "saveAutomation"
  | "deleteAutomation"
  | "runAutomationNow"
  | "automationWorkflows"
  | "refreshMcpSources"
  | "refreshMcpCatalog"
  | "refreshCapabilityToolCatalog"
  | "importMcpServers"
  | "upsertMcpServer"
  | "removeMcpServer"
  | "toggleMcpServer"
  | "probeMcpServer"
  | "injectMcp"
  | "refreshSkills"
  | "toggleSkill"
  | "addSkillRoot"
  | "removeSkillRoot"
  | "refreshPlugins"
  | "togglePlugin"
  | "installPlugin"
  | "installPluginFromZip"
  | "refreshPluginCatalog"
  | "installPluginFromCatalog"
  | "uninstallPlugin"
  | "addPluginSource"
  | "removePluginSource";

export function createExtensionsSlice(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
): Pick<AppStore, ExtensionsSliceKeys> {
  return {
    toggleNotes() {
      const open = !get().notesOpen;
      set(open ? openRightDockPatch(get, { notesOpen: true }) : { notesOpen: false });
      if (open) void get().refreshNotes();
    },

    toggleVasAgent() {
      const open = !get().vasAgentOpen;
      set(open ? openRightDockPatch(get, { vasAgentOpen: true }) : { vasAgentOpen: false });
    },

    openVasAgent(mode) {
      set(
        openRightDockPatch(get, {
          vasAgentOpen: true,
          vasAgentModeHint:
            mode === "bind" ||
            mode === "scan" ||
            mode === "chat" ||
            mode === "tune" ||
            mode === "agents"
              ? mode
              : null,
        }),
      );
    },

    async refreshNotes() {
      const { bridge, activeSessionId } = get();
      if (!bridge || !activeSessionId) return;
      try {
        const { notes } = await bridge.notesList(activeSessionId);
        set({ notesItems: notes });
      } catch {
        set({ notesItems: [] });
      }
    },

    async readNote(name) {
      const { bridge, activeSessionId } = get();
      if (!bridge || !activeSessionId) throw new Error("无活动会话");
      const { content } = await bridge.notesRead({ sessionId: activeSessionId, name });
      return content;
    },

    async saveNote(name, content) {
      const { bridge, activeSessionId } = get();
      if (!bridge || !activeSessionId) return { ok: false, error: "无活动会话" };
      const result = await bridge.notesWrite({ sessionId: activeSessionId, name, content });
      if (result.ok) void get().refreshNotes();
      return result;
    },

    async removeNote(name) {
      const { bridge, activeSessionId } = get();
      if (!bridge || !activeSessionId) return;
      try {
        await bridge.notesDelete({ sessionId: activeSessionId, name });
      } catch {
        // 删除失败：刷新后自然消失与否可见
      }
      void get().refreshNotes();
    },

    toggleKnowledge() {
      if (get().settings?.ui.knowledgeModule !== true) {
        set({ knowledgeOpen: false });
        return;
      }
      const open = !get().knowledgeOpen;
      set(open ? openRightDockPatch(get, { knowledgeOpen: true }) : { knowledgeOpen: false });
      if (open) void get().refreshKnowledge();
    },

    async refreshLearningJobs() {
      const { bridge, settings } = get();
      if (!bridge?.learningList) return;
      try {
        const projectPath = settings?.activeProjectPath?.trim();
        const { jobs } = await bridge.learningList(
          projectPath ? { projectPath } : undefined,
        );
        set({ learningJobs: jobs });
        const waiting = jobs.find(
          (j) =>
            (j.phase === "awaiting_confirm" || j.status === "waiting") &&
            (j.kind === "distill-lesson" ||
              j.kind === "study-paper" ||
              j.kind === "distill-survey" ||
              j.kind === "distill-hypothesis" ||
              j.kind === "distill-experiment" ||
              j.kind === "distill-skill"),
        );
        if (waiting && !get().lessonConfirm) {
          set({
            lessonConfirm: {
              jobId: waiting.id,
              kind: waiting.kind,
              title: String(waiting.body.title ?? "学习草稿"),
              draft: String(waiting.body.draft ?? ""),
            },
          });
        }
      } catch {
        /* ignore */
      }
    },

    subscribeLearningJobs() {
      const { bridge } = get();
      if (!bridge?.onLearningChanged) return () => undefined;
      void get().refreshLearningJobs();
      return bridge.onLearningChanged(({ jobs }) => {
        set({ learningJobs: jobs });
        const waiting = jobs.find(
          (j) =>
            (j.phase === "awaiting_confirm" || j.status === "waiting") &&
            (j.kind === "distill-lesson" ||
              j.kind === "study-paper" ||
              j.kind === "distill-survey" ||
              j.kind === "distill-hypothesis" ||
              j.kind === "distill-experiment" ||
              j.kind === "distill-skill"),
        );
        if (waiting) {
          const cur = get().lessonConfirm;
          if (!cur || cur.jobId !== waiting.id) {
            set({
              lessonConfirm: {
                jobId: waiting.id,
                kind: waiting.kind,
                title: String(waiting.body.title ?? "学习草稿"),
                draft: String(waiting.body.draft ?? ""),
              },
            });
          }
        }
      });
    },

    async enqueueLearningIngest(args) {
      const { bridge, settings } = get();
      if (!bridge?.learningEnqueue) return { ok: false, error: "学习功能不可用" };
      const projectPath = settings?.activeProjectPath?.trim();
      if (args.scope === "project" && !projectPath) {
        return { ok: false, error: "无活动项目" };
      }
      const r = await bridge.learningEnqueue({
        kind: "ingest",
        scope: args.scope,
        ...(projectPath ? { projectPath } : {}),
        paths: args.paths,
      });
      if (r.ok) void get().refreshLearningJobs();
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    },

    async enqueueLessonDistill(args) {
      const { bridge, settings, activeSessionId, sessions } = get();
      if (!bridge?.learningEnqueue) return { ok: false, error: "学习功能不可用" };
      const projectPath = settings?.activeProjectPath?.trim();
      const session = activeSessionId ? sessions[activeSessionId] : undefined;
      const r = await bridge.learningEnqueue({
        kind: "distill-lesson",
        scope: projectPath ? "project" : "global",
        ...(projectPath ? { projectPath } : {}),
        sessionId: activeSessionId ?? undefined,
        title: args.title ?? session?.meta.title ?? "会话教训",
        excerpt: args.excerpt,
        draft: args.draft,
      });
      if (!r.ok) return { ok: false, error: r.error };
      void get().refreshLearningJobs();
      return { ok: true, jobId: r.job.id };
    },

    async enqueueStudyPaper(args) {
      const { bridge, settings } = get();
      if (!bridge?.learningEnqueue) return { ok: false, error: "学习功能不可用" };
      const projectPath = settings?.activeProjectPath?.trim();
      if (args.scope === "project" && !projectPath) {
        return { ok: false, error: "无活动项目" };
      }
      const r = await bridge.learningEnqueue({
        kind: "study-paper",
        scope: args.scope,
        ...(projectPath ? { projectPath } : {}),
        paths: args.paths,
        identifier: args.identifier,
        title: args.title,
      });
      if (!r.ok) return { ok: false, error: r.error };
      void get().refreshLearningJobs();
      return { ok: true, jobId: r.job.id };
    },

    async enqueueSurveyDistill(args) {
      const { bridge, settings } = get();
      if (!bridge?.learningEnqueue) return { ok: false, error: "学习功能不可用" };
      if (!args.documentIds.length) return { ok: false, error: "请先选择文献文档" };
      const projectPath = settings?.activeProjectPath?.trim();
      const r = await bridge.learningEnqueue({
        kind: "distill-survey",
        scope: projectPath ? "project" : "global",
        ...(projectPath ? { projectPath } : {}),
        documentIds: args.documentIds,
        title: args.title,
      });
      if (!r.ok) return { ok: false, error: r.error };
      void get().refreshLearningJobs();
      return { ok: true, jobId: r.job.id };
    },

    async enqueueResearchDistill(args) {
      const { bridge, settings, activeSessionId } = get();
      if (!bridge?.learningEnqueue) return { ok: false, error: "学习功能不可用" };
      const projectPath = settings?.activeProjectPath?.trim();
      const r = await bridge.learningEnqueue({
        kind: args.kind,
        scope: projectPath ? "project" : "global",
        ...(projectPath ? { projectPath } : {}),
        sessionId: activeSessionId ?? undefined,
        title: args.title,
        excerpt: args.excerpt,
        createBeadsIssue: args.createBeadsIssue,
      });
      if (!r.ok) return { ok: false, error: r.error };
      void get().refreshLearningJobs();
      return { ok: true, jobId: r.job.id };
    },

    async annotateKnowledgeDoc(args) {
      const { bridge, settings } = get();
      if (!bridge?.learningAnnotate) return { ok: false, error: "学习功能不可用" };
      const projectPath = settings?.activeProjectPath?.trim();
      const r = await bridge.learningAnnotate({
        scope: args.scope,
        ...(projectPath ? { projectPath } : {}),
        docId: args.docId,
        anchor: args.anchor,
        note: args.note,
      });
      if (!r.ok) return { ok: false, error: r.error };
      void get().refreshKnowledge();
      return { ok: true };
    },

    async retryLearningJob(id) {
      const { bridge } = get();
      if (!bridge?.learningRetry) return;
      await bridge.learningRetry({ id });
      void get().refreshLearningJobs();
    },

    async cancelLearningJob(id) {
      const { bridge } = get();
      if (!bridge?.learningCancel) return;
      await bridge.learningCancel({ id });
      void get().refreshLearningJobs();
    },

    setLessonConfirm(value) {
      set({ lessonConfirm: value });
    },

    openStudyReader(args) {
      const paths = (args.paths ?? []).filter((p) => typeof p === "string" && p.trim());
      const prev = get().studyReader;
      const nextIdentifier = args.identifier?.trim() || (paths.length ? null : prev.identifier);
      const activePath = paths[0] ?? (args.identifier?.trim() ? null : prev.activePath);
      const isNewTarget = Boolean(
        (paths.length > 0 && paths[0] !== prev.activePath) ||
          (args.identifier?.trim() && args.identifier.trim() !== prev.identifier),
      );
      // 标签页开启时：重复打开切到已有标签，新文件追加为新标签（而不是替换全部）
      let nextPaths = paths;
      if (paths.length > 0 && prev.paths.length > 0 && readStudyTabsEnabled()) {
        nextPaths = prev.paths;
        for (const p of paths) nextPaths = openTab(nextPaths, p).paths;
      } else if (paths.length > 0 && prev.paths.length === 0 && readStudyTabsEnabled()) {
        // 重启后首次打开：恢复上次的标签顺序（本次打开的文档作为当前标签）
        nextPaths = mergeRestoredTabs(readStudyTabsSession().paths, paths).paths;
      }
      const baseJobIds = isNewTarget ? [] : prev.jobIds;
      const jobIds = args.jobId
        ? [...baseJobIds.filter((id) => id !== args.jobId), args.jobId]
        : baseJobIds;
      set({
        // 主栏由 studyHomeOpen 优先渲染阅读器；保留 activeSessionId，避免后台会话事件
        // 在「空活动会话」时抢焦点把阅读器顶掉；关闭研读后仍可回到原会话。
        // 不默认打开知识库侧栏——研读自带右栏，并排会挤乱排版。
        studyHomeOpen: true,
        studyReader: {
          paths: nextPaths.length ? nextPaths : args.identifier?.trim() ? [] : prev.paths,
          jobIds,
          activePath,
          docId: isNewTarget ? null : prev.docId,
          identifier: nextIdentifier,
        },
        ...openRightDockPatch(get, { knowledgeOpen: false }),
      });
      void get().refreshLearningJobs();
    },

    setStudyReader(patch) {
      set({ studyReader: { ...get().studyReader, ...patch } });
    },

    closeStudyReader() {
      const st = get();
      const wasAssist = Boolean(
        st.activeSessionId && st.studyReader.assistSessionIds?.includes(st.activeSessionId),
      );
      const nextActive = wasAssist
        ? (st.sessionOrder.find((id) => !st.studyReader.assistSessionIds?.includes(id)) ?? null)
        : st.activeSessionId;
      set({
        studyHomeOpen: false,
        activeSessionId: nextActive,
        studyReader: {
          paths: [],
          jobIds: [],
          activePath: null,
          docId: null,
          identifier: null,
          assistSessionIds: [],
          activeAssistSessionId: null,
        },
      });
    },

    requestStudyJump(c) {
      if (!Number.isInteger(c.page) || c.page < 1) return;
      const sr = get().studyReader;
      if (!sr.activePath && sr.paths.length === 0 && !sr.docId && !sr.identifier) return;
      set({
        studyReader: {
          ...sr,
          jump: { page: c.page, ...(c.blockId ? { blockId: c.blockId } : {}), nonce: Date.now() + Math.random() },
        },
      });
      get().returnToStudyReader();
    },

    returnToStudyReader() {
      const sr = get().studyReader;
      if (!sr.activePath && sr.paths.length === 0 && !sr.docId && !sr.identifier) return;
      set({
        studyHomeOpen: true,
        settingsOpen: false,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        workflowOpen: false,
        ...openRightDockPatch(get, { knowledgeOpen: false }),
      });
    },

    leaveStudyToRegular() {
      const st = get();
      const wasAssist = Boolean(
        st.activeSessionId && st.studyReader.assistSessionIds?.includes(st.activeSessionId),
      );
      const nextActive = wasAssist
        ? (st.sessionOrder.find((id) => !st.studyReader.assistSessionIds?.includes(id)) ?? null)
        : st.activeSessionId;
      set({
        studyHomeOpen: false,
        activeSessionId: nextActive,
        settingsOpen: false,
        marketOpen: false,
        dashboardOpen: false,
        kernelHubOpen: false,
        workflowOpen: false,
      });
    },

    async confirmLessonDraft(args) {
      const { bridge } = get();
      if (!bridge?.learningConfirm) return { ok: false, error: "学习功能不可用" };
      const r = await bridge.learningConfirm({
        id: args.jobId,
        draft: args.draft,
        title: args.title,
        target: "knowledge",
        createBeadsIssue: args.createBeadsIssue,
      });
      if (!r.ok) return { ok: false, error: r.error };
      set({ lessonConfirm: null });
      void get().refreshLearningJobs();
      void get().refreshKnowledge();
      return {
        ok: true,
        ...(r.beadsCreateHint ? { beadsCreateHint: r.beadsCreateHint } : {}),
      };
    },

    async refreshKnowledge() {
      const { bridge } = get();
      if (!bridge?.knowledgeList) return;
      try {
        const { documents } = await bridge.knowledgeList({ scope: "all" });
        set({ knowledgeDocs: documents });
      } catch {
        set({ knowledgeDocs: [] });
      }
    },

    async readKnowledgeDoc(scope, id) {
      const { bridge } = get();
      if (!bridge?.knowledgeGet) return null;
      const result = await bridge.knowledgeGet({ scope, id });
      if (!result.ok || !result.document) return null;
      return {
        title: result.document.title,
        body: result.body ?? "",
        tags: result.document.tags,
        document: result.document,
      };
    },

    async upsertKnowledgeDoc(args) {
      const { bridge } = get();
      if (!bridge?.knowledgeUpsert) return { ok: false, error: "知识库不可用" };
      const result = await bridge.knowledgeUpsert(args);
      if (result.ok) void get().refreshKnowledge();
      return result;
    },

    async removeKnowledgeDoc(scope, id) {
      const { bridge } = get();
      if (!bridge?.knowledgeDelete) return;
      try {
        await bridge.knowledgeDelete({ scope, id });
      } catch {
        // 刷新后可见
      }
      void get().refreshKnowledge();
    },

    async retrieveKnowledgePreview(query, scope = "all") {
      const { bridge } = get();
      if (!bridge?.knowledgeGetContext) return { context: "" };
      const { context, embedding } = await bridge.knowledgeGetContext({ query, scope });
      return { context, ...(embedding ? { embedding } : {}) };
    },

    async refreshAutomations() {
      const { bridge } = get();
      if (!bridge) return;
      try {
        const list = await bridge.automationList();
        set({ automations: list });
      } catch (err) {
        pushAppNotice(set, get, "warning", `自动化列表获取失败：${errText(err)}`);
      }
    },

    async saveAutomation(rule) {
      const { bridge } = get();
      if (!bridge) return { ok: false, error: "无连接" };
      const r = await bridge.automationSave(rule);
      if (r.ok) await get().refreshAutomations();
      return r;
    },

    async deleteAutomation(ruleId) {
      const { bridge } = get();
      if (!bridge) return;
      await bridge.automationDelete(ruleId);
      await get().refreshAutomations();
    },

    async runAutomationNow(ruleId, opts) {
      const { bridge } = get();
      if (!bridge) return;
      const r = await bridge.automationRunNow(ruleId);
      if (!r.ok) {
        pushAppNotice(set, get, "warning", `立即运行失败：${r.error ?? "未知错误"}`);
        await get().refreshAutomations();
        if (opts?.fallbackOnFail && isQuotaRoutingEnabled(get().settings?.ui)) {
          await fallbackAutomationWithAltPackage(set, get, ruleId);
        }
        return;
      }
      await get().refreshAutomations();
      if (!opts?.fallbackOnFail || !isQuotaRoutingEnabled(get().settings?.ui)) return;

      // 轮询结算：启动失败很快变 failed；仍 running 超时则不抢跑兜底
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await get().refreshAutomations();
        const rule = get().automations?.rules.find((x) => x.id === ruleId);
        if (!rule || rule.lastStatus === "ok") return;
        if (rule.lastStatus === "failed") {
          await fallbackAutomationWithAltPackage(set, get, ruleId);
          return;
        }
      }
    },

    async automationWorkflows(cwd) {
      const { bridge } = get();
      if (!bridge) return [];
      try {
        const { names } = await bridge.automationWorkflows(cwd);
        return names;
      } catch {
        return [];
      }
    },

    async refreshMcpSources() {
      const { bridge } = get();
      if (!bridge) return;
      try {
        const { sources } = await bridge.mcpDiscover();
        set({ mcpSources: sources });
      } catch (err) {
        pushAppNotice(set, get, "warning", `MCP 来源发现失败：${errText(err)}`);
      }
    },

    async refreshMcpCatalog() {
      const { bridge } = get();
      if (!bridge?.mcpCatalog) return;
      try {
        const { items } = await bridge.mcpCatalog();
        set({ mcpCatalog: items });
      } catch {
        set({ mcpCatalog: [] });
      }
    },

    async refreshCapabilityToolCatalog(args) {
      const { bridge, settings } = get();
      if (!bridge?.workflowCapabilityToolCatalog) return;
      set({ capabilityToolCatalogLoading: true });
      try {
        const snap = await bridge.workflowCapabilityToolCatalog({
          cwd: args?.cwd ?? settings?.activeProjectPath ?? undefined,
          domains: args?.domains ?? [],
        });
        set({ capabilityToolCatalog: snap, capabilityToolCatalogLoading: false });
      } catch {
        set({ capabilityToolCatalogLoading: false });
      }
    },

    async importMcpServers(servers) {
      const settings = get().settings;
      if (!settings) return;
      const merged = { ...settings.mcpServers };
      for (const [name, s] of Object.entries(servers)) {
        merged[name] = s;
      }
      await get().updateSettings({ mcpServers: merged });
    },

    upsertMcpServer(name, server) {
      const settings = get().settings;
      if (!settings) return;
      void get().updateSettings({ mcpServers: { ...settings.mcpServers, [name]: server } });
    },

    removeMcpServer(name) {
      const settings = get().settings;
      if (!settings) return;
      const next = { ...settings.mcpServers };
      delete next[name];
      void get().updateSettings({ mcpServers: next });
    },

    toggleMcpServer(name) {
      const settings = get().settings;
      const s = settings?.mcpServers[name];
      if (!settings || !s) return;
      void get().updateSettings({
        mcpServers: { ...settings.mcpServers, [name]: { ...s, enabled: !s.enabled } },
      });
    },

    async probeMcpServer(name) {
      const { bridge, settings } = get();
      const server = settings?.mcpServers[name];
      if (!bridge || !server) return;
      const result = await bridge.mcpProbe({ server });
      set((s) => ({ mcpProbeResults: { ...s.mcpProbeResults, [name]: result } }));
    },

    async injectMcp() {
      const { bridge } = get();
      if (!bridge) return { written: [], errors: ["无桥接"] };
      set({ mcpBusy: true });
      try {
        const result = await bridge.mcpInject();
        if (result.errors.length > 0) {
          pushAppNotice(set, get, "warning", `MCP 注入有错误：${result.errors.join("；")}`);
        } else {
          pushAppNotice(set, get, "info", `MCP 已注入 ${result.written.length} 个内核配置`);
        }
        return result;
      } catch (err) {
        pushAppNotice(set, get, "error", `MCP 注入失败：${errText(err)}`);
        return { written: [], errors: [errText(err)] };
      } finally {
        set({ mcpBusy: false });
      }
    },

    async refreshSkills(cwd) {
      const { bridge, settings } = get();
      if (!bridge) return;
      set({ skillsLoading: true });
      try {
        const projectCwd = cwd ?? settings?.recentProjects[0]?.path;
        const { skills } = await bridge.skillsList(projectCwd ? { cwd: projectCwd } : {});
        set({ skillItems: skills });
      } catch (err) {
        pushAppNotice(set, get, "warning", `Skills 发现失败：${errText(err)}`);
      } finally {
        set({ skillsLoading: false });
      }
    },

    toggleSkill(id) {
      const settings = get().settings;
      if (!settings) return;
      const disabled = new Set(settings.skills.disabled);
      if (disabled.has(id)) disabled.delete(id);
      else disabled.add(id);
      void get().updateSettings({ skills: { ...settings.skills, disabled: [...disabled] } });
    },

    addSkillRoot(root) {
      const settings = get().settings;
      if (!settings || !root.trim()) return;
      const roots = new Set(settings.skills.extraRoots);
      roots.add(root.trim());
      void get().updateSettings({ skills: { ...settings.skills, extraRoots: [...roots] } });
    },

    removeSkillRoot(root) {
      const settings = get().settings;
      if (!settings) return;
      void get().updateSettings({
        skills: { ...settings.skills, extraRoots: settings.skills.extraRoots.filter((r) => r !== root) },
      });
    },

    async refreshPlugins() {
      const { bridge } = get();
      if (!bridge) return;
      set({ pluginsLoading: true });
      try {
        const { plugins } = await bridge.pluginsList();
        set({ plugins });
        await get().refreshMcpCatalog();
      } catch (err) {
        pushAppNotice(set, get, "warning", `插件列表失败：${errText(err)}`);
      } finally {
        set({ pluginsLoading: false });
      }
    },

    togglePlugin(name) {
      const settings = get().settings;
      if (!settings) return;
      const current = get().plugins.find((p) => p.name === name)?.enabled ?? true;
      void get()
        .updateSettings({
          plugins: {
            ...settings.plugins,
            enabled: { ...settings.plugins.enabled, [name]: !current },
          },
        })
        .then(() => get().refreshPlugins());
    },

    async installPlugin() {
      const { bridge } = get();
      if (!bridge) return;
      const r = await bridge.pluginsInstall();
      if (r.ok && r.name) {
        pushAppNotice(
          set,
          get,
          "info",
          r.upgraded ? `插件已升级：${r.name}` : `插件已安装：${r.name}`,
        );
        await get().refreshPlugins();
        void get().refreshAudit();
      } else if (r.error && r.error !== "已取消") {
        pushAppNotice(set, get, "warning", `安装失败：${r.error}`);
      }
    },

    async installPluginFromZip() {
      const { bridge } = get();
      if (!bridge?.pluginsInstallZip) return;
      const r = await bridge.pluginsInstallZip();
      if (r.ok && r.name) {
        pushAppNotice(
          set,
          get,
          "info",
          r.upgraded ? `插件已升级：${r.name}` : `插件已安装：${r.name}`,
        );
        await get().refreshPlugins();
        void get().refreshAudit();
      } else if (r.error && r.error !== "已取消") {
        pushAppNotice(set, get, "warning", `安装失败：${r.error}`);
      }
    },

    async refreshPluginCatalog() {
      const { bridge } = get();
      if (!bridge?.pluginsCatalogFetch) return;
      set({ pluginCatalogLoading: true });
      try {
        const r = await bridge.pluginsCatalogFetch();
        set({ pluginCatalog: r.catalog });
        if (!r.ok && r.error) {
          pushAppNotice(set, get, "warning", `目录拉取失败：${r.error}`);
        }
      } catch (err) {
        pushAppNotice(set, get, "warning", `目录拉取失败：${String(err)}`);
      } finally {
        set({ pluginCatalogLoading: false });
      }
    },

    async installPluginFromCatalog(name, version) {
      const { bridge } = get();
      if (!bridge?.pluginsCatalogInstall) return;
      const r = await bridge.pluginsCatalogInstall({ name, version });
      if (r.ok && r.name) {
        pushAppNotice(
          set,
          get,
          "info",
          r.upgraded ? `插件已升级：${r.name}` : `插件已安装：${r.name}`,
        );
        await get().refreshPlugins();
        void get().refreshAudit();
      } else if (r.error && r.error !== "已取消") {
        pushAppNotice(set, get, "warning", `安装失败：${r.error}`);
      }
    },

    async uninstallPlugin(name) {
      const { bridge } = get();
      if (!bridge) return;
      const r = await bridge.pluginsUninstall(name);
      if (r.ok) {
        pushAppNotice(set, get, "info", `插件已卸载：${name}`);
        await get().refreshPlugins();
        void get().refreshAudit();
      } else {
        pushAppNotice(set, get, "warning", `卸载失败：${r.error ?? "未知错误"}`);
      }
    },

    addPluginSource(root) {
      const settings = get().settings;
      if (!settings || !root.trim()) return;
      const sources = new Set(settings.plugins.sources);
      sources.add(root.trim());
      void get()
        .updateSettings({ plugins: { ...settings.plugins, sources: [...sources] } })
        .then(() => get().refreshPlugins());
    },

    removePluginSource(root) {
      const settings = get().settings;
      if (!settings) return;
      void get()
        .updateSettings({
          plugins: {
            ...settings.plugins,
            sources: settings.plugins.sources.filter((r) => r !== root),
          },
        })
        .then(() => get().refreshPlugins());
    },
  };
}
