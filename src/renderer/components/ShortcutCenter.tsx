import { useEffect, useState } from "react";
import { Keyboard, RotateCcw } from "lucide-react";
import { useTranslation } from "../i18n";
import {
  SHORTCUT_REGISTRY,
  effectiveShortcut,
  eventToShortcutSpec,
  findShortcutConflict,
  formatShortcut,
  loadCustomShortcuts,
  normalizeShortcutSpec,
  saveCustomShortcuts,
  type CustomShortcutMap,
  type ShortcutActionId,
} from "../shortcuts";

/**
 * 快捷键中心：展示全部全局快捷键、支持录制自定义组合键、实时冲突检测与恢复默认。
 */
export function ShortcutCenter() {
  const t = useTranslation();
  const [overrides, setOverrides] = useState<CustomShortcutMap>(() => loadCustomShortcuts());
  const [recordingId, setRecordingId] = useState<ShortcutActionId | null>(null);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!recordingId) return;
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingId(null);
        setConflictMsg(null);
        return;
      }
      const spec = eventToShortcutSpec(e);
      if (!spec) return;
      const conflict = findShortcutConflict(recordingId, spec, overrides);
      if (conflict) {
        setConflictMsg(
          t("快捷键「{0}」已被「{1}」占用").replace("{0}", formatShortcut(spec)).replace("{1}", t(conflict.label)),
        );
        return;
      }
      const next: CustomShortcutMap = { ...overrides, [recordingId]: spec };
      setOverrides(next);
      saveCustomShortcuts(next);
      setRecordingId(null);
      setConflictMsg(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recordingId, overrides, t]);

  const hasCustom = Object.keys(overrides).length > 0;

  return (
    <div className="setting-card shortcut-center" data-testid="shortcut-center">
      <div className="shortcut-center-head">
        <span className="shortcut-center-hint">
          <Keyboard size={13} aria-hidden /> {t("点击「修改」后按下新组合键（需含 Ctrl/⌘ 或 Alt），按 Esc 取消。")}
        </span>
        {hasCustom && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="shortcut-reset-all"
            onClick={() => {
              setOverrides({});
              saveCustomShortcuts({});
              setRecordingId(null);
              setConflictMsg(null);
            }}
          >
            <RotateCcw size={12} aria-hidden /> {t("恢复全部默认")}
          </button>
        )}
      </div>
      {conflictMsg && (
        <div className="shortcut-conflict" role="alert" data-testid="shortcut-conflict">
          {conflictMsg}
        </div>
      )}
      <div className="shortcut-list">
        {SHORTCUT_REGISTRY.map((def) => {
          const curSpec = effectiveShortcut(def.id, overrides);
          const isCustom = normalizeShortcutSpec(curSpec) !== normalizeShortcutSpec(def.defaultSpec);
          const isRecording = recordingId === def.id;
          return (
            <div key={def.id} className="shortcut-row" data-testid={`shortcut-row-${def.id}`}>
              <span className="shortcut-label">{t(def.label)}</span>
              <span className="shortcut-controls">
                <kbd className={`shortcut-kbd${isRecording ? " recording" : ""}`} data-testid={`shortcut-kbd-${def.id}`}>
                  {isRecording ? t("请按键…") : formatShortcut(curSpec)}
                </kbd>
                {def.customizable && (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid={`shortcut-edit-${def.id}`}
                      onClick={() => {
                        setConflictMsg(null);
                        setRecordingId(isRecording ? null : def.id);
                      }}
                    >
                      {isRecording ? t("取消") : t("修改")}
                    </button>
                    {isCustom && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title={t("恢复默认")}
                        aria-label={t("恢复默认")}
                        data-testid={`shortcut-reset-${def.id}`}
                        onClick={() => {
                          const next = { ...overrides };
                          delete next[def.id];
                          setOverrides(next);
                          saveCustomShortcuts(next);
                          setConflictMsg(null);
                        }}
                      >
                        <RotateCcw size={12} aria-hidden />
                      </button>
                    )}
                  </>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
