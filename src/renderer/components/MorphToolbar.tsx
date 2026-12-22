import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { ASP_CHAT_UI_ENABLED, VAS_MODULES, type VasModule } from "../../shared/shell-morph";
import { Plus, Shapes, X } from "lucide-react";

const LABELS: Record<VasModule, string> = {
  chat: "聊天",
  designer: "设计器",
  executor: "执行器",
  library: "项目库",
  community: "社区",
  aspChat: "ASP 对话",
};

const SUMMONABLE = VAS_MODULES.filter((m) => m !== "chat" && (ASP_CHAT_UI_ENABLED || m !== "aspChat"));

/**
 * MorphChrome — 渐进披露形态条。
 * 纯 chat：仅轻量「变形」入口；已武装：只显示已武装段；未武装经召唤菜单出现。
 */
export function MorphToolbar({ sessionId }: { sessionId: string }) {
  const t = useTranslation();
  const morph = useStore((s) => s.sessionMorph[sessionId]);
  const armSessionModule = useStore((s) => s.armSessionModule);
  const reduceSessionMorph = useStore((s) => s.reduceSessionMorph);
  const setMorphFocus = useStore((s) => s.setSessionMorphFocus);
  const [summonOpen, setSummonOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const modules = (morph?.modules ?? ["chat"]).filter((m) => ASP_CHAT_UI_ENABLED || m !== "aspChat");
  const focus = morph?.focus === "aspChat" && !ASP_CHAT_UI_ENABLED ? "chat" : (morph?.focus ?? "chat");
  const pureChat = modules.length === 1 && modules[0] === "chat";
  const unarmed = SUMMONABLE.filter((m) => !modules.includes(m));

  useEffect(() => {
    if (!summonOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setSummonOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setSummonOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [summonOpen]);

  // 切会话时收起召唤菜单
  useEffect(() => {
    setSummonOpen(false);
  }, [sessionId]);

  if (!morph) return null;

  return (
    <div
      ref={rootRef}
      className={`morph-chrome${pureChat && !summonOpen ? " morph-chrome--folded" : " morph-chrome--expanded"}`}
      data-testid="morph-toolbar"
      role="toolbar"
      aria-label={t("形态武装")}
    >
      {pureChat ? (
        <button
          type="button"
          className={`morph-summon-trigger morph-summon-trigger--icon${summonOpen ? " open" : ""}`}
          data-testid="morph-summon"
          title={t("变形")}
          aria-label={t("变形")}
          aria-expanded={summonOpen}
          aria-haspopup="menu"
          onClick={() => setSummonOpen((v) => !v)}
        >
          <Shapes size={13} />
        </button>
      ) : (
        <div className="morph-armed-rail" data-testid="morph-armed-rail">
          {modules.map((m) => {
            const focused = focus === m;
            return (
              <div key={m} className={`morph-segment${focused ? " focus" : ""}`}>
                <button
                  type="button"
                  className="morph-chip armed"
                  title={t(LABELS[m])}
                  data-testid={`morph-focus-${m}`}
                  onClick={() => setMorphFocus(sessionId, m)}
                >
                  {t(LABELS[m])}
                </button>
                {m !== "chat" ? (
                  <button
                    type="button"
                    className="morph-limb-retract"
                    data-testid={`morph-retract-${m}`}
                    title={t("收回")}
                    aria-label={`${t("收回")} ${t(LABELS[m])}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      reduceSessionMorph(sessionId, m);
                    }}
                  >
                    <X size={10} />
                  </button>
                ) : null}
              </div>
            );
          })}
          {unarmed.length > 0 ? (
            <button
              type="button"
              className={`morph-summon-trigger morph-summon-trigger--rail${summonOpen ? " open" : ""}`}
              data-testid="morph-summon"
              title={t("武装模块")}
              aria-expanded={summonOpen}
              aria-haspopup="menu"
              onClick={() => setSummonOpen((v) => !v)}
            >
              <Plus size={12} />
            </button>
          ) : null}
        </div>
      )}

      {summonOpen && unarmed.length > 0 ? (
        <div className="morph-summon-menu" data-testid="morph-summon-menu" role="menu">
          {unarmed.map((m) => (
            <button
              key={m}
              type="button"
              role="menuitem"
              className="morph-chip morph-summon-item"
              data-testid={`morph-arm-${m}`}
              title={t(LABELS[m])}
              onClick={() => {
                setSummonOpen(false);
                void armSessionModule(sessionId, m);
              }}
            >
              {t(LABELS[m])}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** @deprecated 别名，兼容旧引用 */
export const MorphChrome = MorphToolbar;
