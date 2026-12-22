import { Pencil, Plus, Save, Sparkles, Trash2, Users, X } from "lucide-react";
import { useTranslation } from "../../i18n";
import type { WorkflowDomain } from "../../../shared/domain-catalog";
import { SUBAGENT_DOMAIN_UNGROUPED, type VasSubAgent } from "../../../shared/vas-agent-subagents";
import type { VasAgentSkillId } from "../../../shared/vas-agent-skills";
import { ACTION_ICON, LABEL_ICON, TAB_ICON, type SubAgentEditDraft } from "./constants";

export function VasAgentSubAgentsSelector({
  activeSubAgent,
  subAgentGroups,
  domainTitleById,
  busy,
  mode,
  onSelectSubAgent,
  onOpenCreate,
  onOpenEdit,
  onSpawnByChat,
  onDeleteActive,
}: {
  activeSubAgent: VasSubAgent | null;
  subAgentGroups: Array<{ domainId: string; agents: VasSubAgent[] }>;
  domainTitleById: Map<string, string>;
  busy: boolean;
  mode: VasAgentSkillId;
  onSelectSubAgent: (id: string) => Promise<void>;
  onOpenCreate: () => void;
  onOpenEdit: () => void;
  onSpawnByChat: () => void;
  onDeleteActive: () => Promise<void>;
}) {
  const t = useTranslation();

  return (
    <div className="vas-agent-subagents" data-testid="vas-agent-subagents">
      <label className="vas-agent-personality-label" htmlFor="vas-agent-subagent-select">
        <Users size={LABEL_ICON} aria-hidden />
        <span>{t("子代理")}</span>
      </label>
      <select
        id="vas-agent-subagent-select"
        className="input"
        data-testid="vas-agent-subagent-select"
        value={activeSubAgent?.id ?? ""}
        disabled={busy || mode !== "chat"}
        title={
          mode !== "chat"
            ? t("子代理仅在讨论咨询中可用")
            : activeSubAgent?.description || t("选择子代理以带职责提示与偏好模型对话")
        }
        onChange={(e) => void onSelectSubAgent(e.target.value)}
      >
        <option value="">{t("主讨论（无子代理）")}</option>
        {subAgentGroups.map((g) => {
          const label =
            g.domainId === SUBAGENT_DOMAIN_UNGROUPED
              ? t("未分类")
              : domainTitleById.get(g.domainId) || g.domainId;
          return (
            <optgroup key={g.domainId || "__none__"} label={label}>
              {g.agents.map((s: VasSubAgent) => (
                <option key={s.id} value={s.id}>
                  {s.icon ? `${s.icon} ` : ""}
                  {s.name}
                  {s.role ? ` · ${s.role}` : ""}
                </option>
              ))}
            </optgroup>
          );
        })}
      </select>
      <span className="vas-agent-personality-actions">
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title={t("手动新建子代理")}
          data-testid="vas-agent-subagent-new"
          disabled={busy}
          onClick={onOpenCreate}
        >
          <Plus size={ACTION_ICON} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title={t("编辑子代理")}
          data-testid="vas-agent-subagent-edit"
          disabled={busy || !activeSubAgent}
          onClick={onOpenEdit}
        >
          <Pencil size={ACTION_ICON} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title={t("对话创建子代理")}
          data-testid="vas-agent-subagent-spawn"
          disabled={busy || mode !== "chat"}
          onClick={onSpawnByChat}
        >
          <Sparkles size={ACTION_ICON} aria-hidden />
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          title={t("删除子代理")}
          data-testid="vas-agent-subagent-delete"
          disabled={busy || !activeSubAgent}
          onClick={() => void onDeleteActive()}
        >
          <Trash2 size={ACTION_ICON} aria-hidden />
        </button>
      </span>
    </div>
  );
}

export function VasAgentSubAgentEditor({
  subEditDraft,
  setSubEditDraft,
  domainOptions,
  modelRoutes,
  onSave,
  onCancel,
}: {
  subEditDraft: SubAgentEditDraft;
  setSubEditDraft: (draft: SubAgentEditDraft) => void;
  domainOptions: WorkflowDomain[];
  modelRoutes: Array<{ value: string; label: string }>;
  onSave: () => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslation();

  return (
    <div className="vas-agent-personality-editor" data-testid="vas-agent-subagent-editor">
      <div className="vas-agent-proposal-head">
        {subEditDraft.id ? t("编辑子代理") : t("新建子代理")}
      </div>
      <label className="setting-desc">
        {t("名称")}
        <input
          className="input"
          data-testid="vas-agent-subagent-name"
          value={subEditDraft.name}
          onChange={(e) => setSubEditDraft({ ...subEditDraft, name: e.target.value })}
        />
      </label>
      <label className="setting-desc">
        {t("图标（emoji，可选）")}
        <input
          className="input"
          data-testid="vas-agent-subagent-icon"
          value={subEditDraft.icon}
          maxLength={8}
          placeholder="✍️"
          onChange={(e) => setSubEditDraft({ ...subEditDraft, icon: e.target.value })}
        />
      </label>
      <label className="setting-desc">
        {t("角色标签（可选）")}
        <input
          className="input"
          data-testid="vas-agent-subagent-role"
          value={subEditDraft.role}
          placeholder={t("如：文案、开发")}
          onChange={(e) => setSubEditDraft({ ...subEditDraft, role: e.target.value })}
        />
      </label>
      <label className="setting-desc">
        {t("领域（可选）")}
        <select
          className="input"
          data-testid="vas-agent-subagent-domain"
          value={subEditDraft.domain}
          title={t("来自 AWF 公共领域目录；离线时用内置预设")}
          onChange={(e) => setSubEditDraft({ ...subEditDraft, domain: e.target.value })}
        >
          <option value="">{t("未分类")}</option>
          {subEditDraft.domain &&
          !domainOptions.some((d) => d.id === subEditDraft.domain) ? (
            <option value={subEditDraft.domain}>{subEditDraft.domain}</option>
          ) : null}
          {domainOptions.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title || d.id}
            </option>
          ))}
        </select>
      </label>
      <label className="setting-desc">
        {t("描述（可选）")}
        <input
          className="input"
          data-testid="vas-agent-subagent-description"
          value={subEditDraft.description}
          onChange={(e) =>
            setSubEditDraft({ ...subEditDraft, description: e.target.value })
          }
        />
      </label>
      <label className="setting-desc">
        {t("首选模型（可选）")}
        <select
          className="input"
          data-testid="vas-agent-subagent-model"
          value={subEditDraft.preferredModel}
          onChange={(e) =>
            setSubEditDraft({ ...subEditDraft, preferredModel: e.target.value })
          }
        >
          <option value="">{t("跟随路由默认")}</option>
          {subEditDraft.preferredModel &&
          !modelRoutes.some((r) => r.value === subEditDraft.preferredModel) ? (
            <option value={subEditDraft.preferredModel}>
              {subEditDraft.preferredModel}
            </option>
          ) : null}
          {modelRoutes.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      <label className="setting-desc">
        {t("标签（逗号分隔，可选）")}
        <input
          className="input"
          data-testid="vas-agent-subagent-tags"
          value={subEditDraft.tags}
          placeholder="writing, coding"
          onChange={(e) => setSubEditDraft({ ...subEditDraft, tags: e.target.value })}
        />
      </label>
      <label className="setting-desc">
        {t("角色提示词")}
        <textarea
          className="input"
          rows={4}
          data-testid="vas-agent-subagent-prompt"
          value={subEditDraft.rolePrompt}
          onChange={(e) =>
            setSubEditDraft({ ...subEditDraft, rolePrompt: e.target.value })
          }
          placeholder={t("描述职责、风格与约束…")}
        />
      </label>
      <div className="vas-agent-proposal-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="vas-agent-subagent-save"
          title={t("保存")}
          onClick={() => void onSave()}
        >
          <Save size={TAB_ICON} aria-hidden /> {t("保存")}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          title={t("取消")}
          data-testid="vas-agent-subagent-cancel"
          onClick={onCancel}
        >
          <X size={TAB_ICON} aria-hidden /> {t("取消")}
        </button>
      </div>
    </div>
  );
}
