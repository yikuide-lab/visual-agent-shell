import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { WorkflowModelRoute } from "../../shared/workflow-settings";
import { providerVisual } from "./ProviderVisual";
import { useTranslation } from "../i18n";

/**
 * 工作流能力绑定用的 provider/model 路由下拉：触发器与选项均带套餐 icon。
 * 原生 select 无法渲染自定义图标，故用固定弹层列表。
 */
export function ModelRouteSelect({
  value,
  routes,
  onChange,
  disabled = false,
  ariaLabel,
  allowUnknown = true,
}: {
  value: string;
  routes: WorkflowModelRoute[];
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  /** 当前值不在 routes 时仍展示（未知路由） */
  allowUnknown?: boolean;
}) {
  const t = useTranslation();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const current = useMemo(() => routes.find((r) => r.value === value), [routes, value]);
  const unknown = Boolean(value && !current);
  const displayLabel = current?.label ?? (value ? `${value}${allowUnknown ? t("（未知路由）") : ""}` : t("选择模型"));
  const visual = providerVisual({
    providerId: current?.providerId ?? value.split("/")[0],
    providerName: current?.providerName,
    templateId: current?.templateId,
    kind: current?.kind,
  });
  const Icon = visual.icon;

  const items = useMemo(() => {
    if (!unknown || !allowUnknown || !value) return routes;
    return [
      {
        value,
        label: t("{0}（未知路由）").replace("{0}", String(value)),
        providerId: value.split("/")[0] ?? value,
        providerName: value.split("/")[0] ?? value,
        modelId: value.includes("/") ? value.slice(value.indexOf("/") + 1) : value,
        kind: "openai-compatible" as const,
      },
      ...routes,
    ];
  }, [routes, unknown, allowUnknown, value, t]);

  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(Math.max(rect.width, 280), 420);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const est = Math.min(320, 40 + items.length * 34);
    const openUp = rect.bottom + est > window.innerHeight - 8 && rect.top > est;
    setPos({
      left,
      top: openUp ? Math.max(8, rect.top - est - 6) : rect.bottom + 6,
      width,
    });
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (
        !menuRef.current?.contains(e.target as Node) &&
        !triggerRef.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`model-route-select ${open ? "open" : ""} ${unknown ? "unknown" : ""}`}
        disabled={disabled || (items.length === 0 && !value)}
        aria-label={ariaLabel ?? t("模型路由")}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={displayLabel}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="model-route-icon" style={{ color: visual.color }} aria-hidden>
          <Icon size={14} />
        </span>
        <span className="model-route-label">{displayLabel}</span>
        <ChevronDown size={13} className={`model-route-caret ${open ? "up" : ""}`} />
      </button>

      {open && pos && (
        <div
          ref={menuRef}
          className="model-route-menu"
          role="listbox"
          style={{ left: pos.left, top: pos.top, width: pos.width }}
        >
          {items.length === 0 ? (
            <div className="model-route-empty">{t("无可用套餐模型")}</div>
          ) : (
            items.map((r) => {
              const v = providerVisual({
                providerId: r.providerId,
                providerName: r.providerName,
                templateId: r.templateId,
                kind: r.kind,
              });
              const ItemIcon = v.icon;
              const selected = r.value === value;
              return (
                <button
                  key={r.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`model-route-option ${selected ? "selected" : ""}`}
                  title={`${r.label} · ${r.kind}`}
                  onClick={() => {
                    onChange(r.value);
                    setOpen(false);
                  }}
                >
                  <span className="model-route-icon" style={{ color: v.color }} aria-hidden>
                    <ItemIcon size={14} />
                  </span>
                  <span className="model-route-option-main">
                    <span className="model-route-option-name">{r.providerName}</span>
                    <span className="model-route-option-model">{r.modelId}</span>
                  </span>
                  <span className="model-route-kind">{v.shortLabel}</span>
                  {selected ? <Check size={13} className="model-route-check" /> : null}
                </button>
              );
            })
          )}
        </div>
      )}
    </>
  );
}
