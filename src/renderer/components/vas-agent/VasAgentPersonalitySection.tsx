import { CloudDownload, Loader2, Pencil, Plus, RefreshCw, Save, Share2, Trash2, UserRound, X } from "lucide-react";
import { useTranslation } from "../../i18n";
import type { AwfPersonalityListItem, VasAgentPersonality } from "../../../shared/vas-agent-personality";
import { ACTION_ICON, LABEL_ICON, TAB_ICON, type PersonalityEditDraft } from "./constants";

export function VasAgentPersonalitySection({
  personalities,
  activePersonality,
  busy,
  hasAwfProxy,
  editOpen,
  editDraft,
  setEditDraft,
  onCloseEdit,
  onSelectPersonality,
  onOpenCreate,
  onOpenEdit,
  onDeleteActive,
  onSaveEdit,
  awfOpen,
  awfBusy,
  awfError,
  awfItems,
  onOpenAwfLibrary,
  onCloseAwfLibrary,
  onRefreshAwfLibrary,
  onCloneFromAwf,
  onShareActiveToAwf,
}: {
  personalities: VasAgentPersonality[];
  activePersonality: VasAgentPersonality;
  busy: boolean;
  hasAwfProxy: boolean;
  editOpen: boolean;
  editDraft: PersonalityEditDraft | null;
  setEditDraft: (draft: PersonalityEditDraft) => void;
  onCloseEdit: () => void;
  onSelectPersonality: (id: string) => Promise<void>;
  onOpenCreate: () => void;
  onOpenEdit: () => void;
  onDeleteActive: () => Promise<void>;
  onSaveEdit: () => Promise<void>;
  awfOpen: boolean;
  awfBusy: boolean;
  awfError: string | null;
  awfItems: AwfPersonalityListItem[];
  onOpenAwfLibrary: () => void;
  onCloseAwfLibrary: () => void;
  onRefreshAwfLibrary: () => Promise<void>;
  onCloneFromAwf: (item: AwfPersonalityListItem) => Promise<void>;
  onShareActiveToAwf: () => Promise<void>;
}) {
  const t = useTranslation();

  return (
    <>
      <div className="vas-agent-personality" data-testid="vas-agent-personality">
        <label className="vas-agent-personality-label" htmlFor="vas-agent-personality-select">
          <UserRound size={LABEL_ICON} aria-hidden />
          <span>{t("人设")}</span>
        </label>
        <select
          id="vas-agent-personality-select"
          className="input"
          data-testid="vas-agent-personality-select"
          value={activePersonality.id}
          disabled={busy}
          onChange={(e) => void onSelectPersonality(e.target.value)}
          title={activePersonality.description || activePersonality.name}
        >
          {personalities.map((p) => {
            // 来源不用文案后缀：内置用人设 emoji；本地/AWF 无自定义 icon 时用轻量标记
            const mark =
              p.icon?.trim() ||
              (p.source === "awf" ? "☁" : p.source === "local" ? "✎" : "✦");
            return (
              <option key={p.id} value={p.id}>
                {mark} {p.name}
              </option>
            );
          })}
        </select>
        <span className="vas-agent-personality-actions">
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("新建个性")}
            data-testid="vas-agent-personality-new"
            disabled={busy}
            onClick={onOpenCreate}
          >
            <Plus size={ACTION_ICON} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={
              activePersonality.source === "builtin"
                ? t("另存为自定义并编辑")
                : t("编辑个性")
            }
            data-testid="vas-agent-personality-edit"
            disabled={busy}
            onClick={onOpenEdit}
          >
            <Pencil size={ACTION_ICON} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("删除个性")}
            data-testid="vas-agent-personality-delete"
            disabled={busy || activePersonality.source === "builtin"}
            onClick={() => void onDeleteActive()}
          >
            <Trash2 size={ACTION_ICON} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("从 AWF 克隆")}
            data-testid="vas-agent-personality-awf-clone"
            disabled={busy || !hasAwfProxy}
            onClick={onOpenAwfLibrary}
          >
            <CloudDownload size={ACTION_ICON} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("分享到 AWF")}
            data-testid="vas-agent-personality-awf-share"
            disabled={busy || !hasAwfProxy || activePersonality.source === "builtin"}
            onClick={() => void onShareActiveToAwf()}
          >
            <Share2 size={ACTION_ICON} aria-hidden />
          </button>
        </span>
      </div>

      {editOpen && editDraft && (
        <div className="vas-agent-personality-editor" data-testid="vas-agent-personality-editor">
          <div className="vas-agent-proposal-head">{editDraft.id ? t("编辑个性") : t("新建个性")}</div>
          <label className="setting-desc">
            {t("名称")}
            <input
              className="input"
              data-testid="vas-agent-personality-name"
              value={editDraft.name}
              onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
            />
          </label>
          <label className="setting-desc">
            {t("图标（emoji，可选）")}
            <input
              className="input"
              data-testid="vas-agent-personality-icon"
              value={editDraft.icon}
              maxLength={4}
              placeholder="✨"
              onChange={(e) => setEditDraft({ ...editDraft, icon: e.target.value })}
            />
          </label>
          <label className="setting-desc">
            {t("描述（可选）")}
            <input
              className="input"
              value={editDraft.description}
              onChange={(e) => setEditDraft({ ...editDraft, description: e.target.value })}
            />
          </label>
          <label className="setting-desc">
            {t("个性提示词")}
            <textarea
              className="input"
              rows={4}
              data-testid="vas-agent-personality-prompt"
              value={editDraft.systemPrompt}
              onChange={(e) => setEditDraft({ ...editDraft, systemPrompt: e.target.value })}
              placeholder={t("描述口癖、态度、情绪与说话方式…")}
            />
          </label>
          <div className="vas-agent-proposal-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="vas-agent-personality-save"
              title={t("保存")}
              onClick={() => void onSaveEdit()}
            >
              <Save size={TAB_ICON} aria-hidden /> {t("保存")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              title={t("取消")}
              onClick={onCloseEdit}
            >
              <X size={TAB_ICON} aria-hidden /> {t("取消")}
            </button>
          </div>
        </div>
      )}

      {awfOpen && (
        <div className="vas-agent-awf-library" data-testid="vas-agent-awf-library">
          <div className="vas-agent-proposal-head">
            {t("AWF 个性库")}
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              style={{ float: "right" }}
              title={t("关闭")}
              aria-label={t("关闭")}
              onClick={onCloseAwfLibrary}
            >
              <X size={ACTION_ICON} aria-hidden />
            </button>
          </div>
          {awfBusy && (
            <div className="vas-agent-busy">
              <Loader2 size={ACTION_ICON} className="spin" aria-hidden /> {t("加载中…")}
            </div>
          )}
          {awfError && <div className="setting-desc error">{awfError}</div>}
          {!awfBusy && awfItems.length > 0 && (
            <ul className="vas-agent-awf-list">
              {awfItems.map((item) => (
                <li key={item.id}>
                  <div>
                    <strong>{item.name}</strong>
                    {item.description ? (
                      <span className="muted"> — {item.description}</span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid={`vas-agent-awf-clone-${item.id}`}
                    disabled={awfBusy}
                    title={t("克隆到本机")}
                    onClick={() => void onCloneFromAwf(item)}
                  >
                    <CloudDownload size={TAB_ICON} aria-hidden /> {t("克隆到本机")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="vas-agent-proposal-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={awfBusy}
              title={t("刷新")}
              onClick={() => void onRefreshAwfLibrary()}
            >
              <RefreshCw size={TAB_ICON} aria-hidden /> {t("刷新")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
