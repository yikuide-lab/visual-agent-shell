import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useStore, type WorkflowStudioPage } from "../store";
import { WorkflowPanel } from "./WorkflowPanel";
import { WorkflowLibraryPanel } from "./WorkflowLibraryPanel";
import { WorkflowDesignControl } from "./WorkflowDesignControl";
import { WorkflowSettingsSection } from "./WorkflowSettingsSection";
import { WorkflowCollabPanel } from "./WorkflowCollabPanel";
import { AspChatPanel } from "./AspChatPanel";
import { MarketPanel } from "./MarketPanel";
import { SurfaceRegionControl } from "./SurfaceRegionControl";
import { ASP_CHAT_UI_ENABLED } from "../../shared/shell-morph";
import { useTranslation } from "../i18n";
import {
  ArrowLeftRight,
  ChevronLeft,
  Library,
  Map,
  Store,
  ServerCog,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";

type WorkflowLeaveTarget = WorkflowStudioPage | "close";

/**
 * 工作流中心主视图（项目库 / 设计 / 运行 / 市场 / 节点 / 协作）。
 * 挂在 App 主列（设置「中心」入口打开本工作室，不再内嵌）。
 */
export function WorkflowStudio() {
  const t = useTranslation();
  const tr = useTranslation();
  const page = useStore((s) => s.workflowStudioPage);
  const setPage = useStore((s) => s.setWorkflowStudioPage);
  const toggleWorkflow = useStore((s) => s.toggleWorkflow);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const setSessionMorphFocus = useStore((s) => s.setSessionMorphFocus);
  const [leavePending, setLeavePending] = useState<WorkflowLeaveTarget | null>(null);
  const [leaveBusy, setLeaveBusy] = useState(false);

  const hints: Record<WorkflowStudioPage, ReactNode> = {
    studio: tr("管理项目工作流：点名称进入设计，或从模板加入本项目。"),
    design: tr("在项目库的设计模式中编辑概念图与运行视图；保存后即可在运行页重跑。"),
    run: tr("查看当前会话的流程拓扑与运行状态；可从此跳转设计。"),
    market: tr("AWF 市场：可免登录浏览并导入公开模板；分享与更多内容需登录。"),
    machine: tr("将本机作为 AWF 节点接入；配置能力与模型绑定、失败策略与脚本沙箱。对新会话生效。"),
    collab: tr("协作：邀请成员、智能规划与自动恢复；支持本机或远程连接。"),
  };

  const applyLeaveTarget = (next: WorkflowLeaveTarget) => {
    if (next === "close") {
      toggleWorkflow();
      return;
    }
    setPage(next);
  };

  const requestPage = (next: WorkflowStudioPage) => {
    if (next === page) return;
    // 读 store 最新态，避免闭包滞后（画布刚变脏时立刻切页）
    const st = useStore.getState();
    if (page === "design" && st.workflowDesignDirty && st.workflowDesignLeaveHandler) {
      setLeavePending(next);
      return;
    }
    if (page === "machine" && st.workflowMachineDirty && st.workflowMachineLeaveHandler) {
      setLeavePending(next);
      return;
    }
    setPage(next);
  };

  const closeStudio = useCallback(() => {
    const st = useStore.getState();
    if (page === "design" && st.workflowDesignDirty && st.workflowDesignLeaveHandler) {
      setLeavePending("close");
      return;
    }
    if (page === "machine" && st.workflowMachineDirty && st.workflowMachineLeaveHandler) {
      setLeavePending("close");
      return;
    }
    toggleWorkflow();
  }, [page, toggleWorkflow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (leavePending) setLeavePending(null);
      else closeStudio();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leavePending, closeStudio]);

  const resolveLeave = async (action: "save" | "discard" | "cancel") => {
    if (!leavePending) return;
    if (action === "cancel") {
      setLeavePending(null);
      return;
    }
    const st = useStore.getState();
    const handler =
      page === "machine" ? st.workflowMachineLeaveHandler : st.workflowDesignLeaveHandler;
    if (action === "discard") {
      handler?.discard();
      const next = leavePending;
      setLeavePending(null);
      applyLeaveTarget(next);
      return;
    }
    if (!handler) {
      setLeavePending(null);
      return;
    }
    setLeaveBusy(true);
    try {
      const ok = await handler.save();
      if (!ok) return;
      const next = leavePending;
      setLeavePending(null);
      applyLeaveTarget(next);
    } finally {
      setLeaveBusy(false);
    }
  };

  const fillBody = page === "market" || page === "design" || page === "run";
  const tabActive = (id: WorkflowStudioPage) =>
    id === "studio" ? page === "studio" || page === "design" : page === id;
  const studioTabs = (
    [
      ["studio", t("项目库"), Library],
      ["run", t("运行"), Map],
      ["market", t("市场"), Store],
      ["machine", t("节点配置"), ServerCog],
      ["collab", t("协作"), Users],
    ] as [WorkflowStudioPage, string, LucideIcon][]
  );

  return (
    <div
      className={`workflow-view${fillBody ? " fill" : ""}${page === "design" ? " workflow-view--design" : ""}`}
      data-testid="workflow-studio"
    >
      {page === "design" ? (
        <div className="wf-design-chrome" data-testid="wf-design-chrome-corners">
          <div className="wf-design-chrome-leading">
            <button
              type="button"
              className="wf-design-chrome-btn"
              data-testid="wf-design-back-library"
              title={t("返回项目库")}
              aria-label={t("返回项目库")}
              onClick={() => requestPage("studio")}
            >
              <ChevronLeft size={14} />
            </button>
          </div>
          <nav className="wf-design-chrome-tabs" aria-label={t("工作流视图")}>
            {studioTabs.map(([id, label, TabIcon]) => (
              <button
                key={id}
                type="button"
                className={`wf-design-chrome-tab ${tabActive(id) ? "active" : ""}`}
                data-testid={`wf-studio-tab-${id}`}
                title={tr(label)}
                aria-label={tr(label)}
                onClick={() => requestPage(id)}
              >
                <TabIcon size={13} />
              </button>
            ))}
          </nav>
          <SurfaceRegionControl surface="workflow" />
          {activeSessionId && (
            <button
              type="button"
              className="wf-design-chrome-btn"
              data-testid="morph-return-chat"
              title={t("返回聊天")}
              aria-label={t("返回聊天")}
              onClick={() => {
                setSessionMorphFocus(activeSessionId, "chat");
                closeStudio();
              }}
            >
              <ArrowLeftRight size={13} aria-hidden />
            </button>
          )}
          <button
            type="button"
            className="wf-design-chrome-btn"
            data-testid="workflow-studio-close"
            title={t("关闭工作流中心")}
            aria-label={t("关闭工作流中心")}
            onClick={closeStudio}
          >
            <X size={14} />
          </button>
        </div>
      ) : (
        <div className="workflow-view-head">
          <div>
            <h2>{tr("工作流")}</h2>
            <p className="workflow-view-hint">{hints[page]}</p>
          </div>
          <div className="workflow-view-head-trailing">
            <nav className="workflow-view-tabs" aria-label={t("工作流视图")}>
              {studioTabs.map(([id, label, TabIcon]) => (
                <button
                  key={id}
                  type="button"
                  className={`workflow-view-tab ${tabActive(id) ? "active" : ""}`}
                  data-testid={`wf-studio-tab-${id}`}
                  onClick={() => requestPage(id)}
                >
                  <TabIcon size={13} />
                  {tr(label)}
                </button>
              ))}
            </nav>
            <SurfaceRegionControl surface="workflow" />
            {activeSessionId && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="morph-return-chat"
                title={t("返回聊天")}
                onClick={() => {
                  setSessionMorphFocus(activeSessionId, "chat");
                  closeStudio();
                }}
              >
                <ArrowLeftRight size={12} aria-hidden />
                {t("返回聊天")}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              data-testid="workflow-studio-close"
              title={t("关闭工作流中心")}
              aria-label={t("关闭工作流中心")}
              onClick={closeStudio}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
      <div className={`workflow-view-body${fillBody ? " fill" : ""}`}>
        {page === "studio" && <WorkflowLibraryPanel />}
        {page === "design" && (
          <div className="wf-design-in-library" data-testid="wf-design-in-library">
            <WorkflowDesignControl
              layout="full"
              consumeDeepLinks
              className="wf-designer-in-studio"
              onOpenMachine={() => requestPage("machine")}
            />
          </div>
        )}
        {page === "run" && <WorkflowPanel embedded />}
        {page === "market" && <MarketPanel />}
        {page === "machine" && <WorkflowSettingsSection />}
        {page === "collab" && (
          <>
            <WorkflowCollabPanel />
            {ASP_CHAT_UI_ENABLED && activeSessionId ? <AspChatPanel sessionId={activeSessionId} /> : null}
          </>
        )}
      </div>
      {leavePending ? (
        <div className="wf-leave-backdrop" data-testid="wf-design-leave-dialog" role="dialog" aria-modal="true" aria-labelledby="wf-leave-title">
          <div className="wf-leave-dialog">
            <h3 id="wf-leave-title">
              {page === "machine" ? t("有未保存的节点配置改动") : t("有未保存的设计改动")}
            </h3>
            <p>{t("保存后离开，或放弃改动，或取消。")}</p>
            <div className="wf-leave-actions">
              <button type="button" className="btn btn-primary" disabled={leaveBusy} onClick={() => void resolveLeave("save")}>
                {t("保存")}
              </button>
              <button type="button" className="btn btn-ghost" disabled={leaveBusy} onClick={() => void resolveLeave("discard")}>
                {t("放弃")}
              </button>
              <button type="button" className="btn btn-ghost" disabled={leaveBusy} onClick={() => void resolveLeave("cancel")}>
                {t("取消")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
