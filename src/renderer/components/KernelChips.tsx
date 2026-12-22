import { useStore } from "../store";
import type { KernelId } from "../../shared/protocol";
import { kernelInstallHint } from "../../shared/kernel-install-hint";
import { useState } from "react";
import { useTranslation } from "../i18n";
import {
  Braces,
  Gem,
  GitBranch,
  MessageSquare,
  Moon,
  MousePointer2,
  Orbit,
  Puzzle,
  Shell,
  Sparkles,
  SquareCode,
  Terminal,
  Zap,
  type LucideIcon,
} from "lucide-react";

/**
 * @deprecated 列表 UI 已废弃：生产选型统一走 KernelSelect。
 * 本文件仅保留 `kernelVisual` 图标/色映射供 Welcome / Composer / KernelHub 等复用。
 * 勿在新入口再挂载 `<KernelChips />` 平铺行。
 *
 * 历史：侧栏「内核」区曾直接展示可选胶囊；已由 SessionStarter + KernelSelect 取代。
 */

/** 各内核的视觉标识（icon + 强调色）。 */
const KERNEL_ICON: Record<string, { icon: LucideIcon; color: string }> = {
  pi: { icon: Terminal, color: "#4d8dff" },
  dsh: { icon: Shell, color: "#8b949e" },
  kimi: { icon: Moon, color: "#7c6ff0" },
  opencode: { icon: SquareCode, color: "#2ea043" },
  claude: { icon: Sparkles, color: "#d97757" },
  codex: { icon: Braces, color: "#58a6ff" },
  gemini: { icon: Gem, color: "#9333ea" },
  qwen: { icon: Zap, color: "#6f42c1" },
  agy: { icon: Orbit, color: "#ea4335" },
  cursor: { icon: MousePointer2, color: "#f54e00" },
  llm: { icon: MessageSquare, color: "#0891b2" },
  workflow: { icon: GitBranch, color: "#2ea043" },
};

const FALLBACK_ICON = { icon: Puzzle, color: "#8b949e" };

export function kernelVisual(kernel: KernelId): { icon: LucideIcon; color: string } {
  return KERNEL_ICON[kernel] ?? FALLBACK_ICON; // custom:* 等未登记内核走兜底
}

export function KernelChips({
  value,
  onChange,
}: {
  value: KernelId;
  onChange: (kernel: KernelId) => void;
}) {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const [hintKernel, setHintKernel] = useState<string | null>(null);
  const available = kernels.filter((k) => k.available);
  const unavailable = kernels.filter((k) => !k.available);
  const current = kernels.find((k) => k.kernel === value);

  return (
    <div className="kernel-chips" role="listbox" aria-label={t("内核选择")}>
      {available.map((k) => {
        const v = kernelVisual(k.kernel);
        const Icon = v.icon;
        const selected = k.kernel === value;
        return (
          <button
            key={k.kernel}
            type="button"
            role="option"
            aria-selected={selected}
            className={`kernel-pill ${selected ? "selected" : ""}`}
            title={`${t(k.label)}（${k.protocol}）`}
            onClick={() => onChange(k.kernel)}
          >
            <span className="kernel-pill-icon" style={{ color: v.color }}>
              <Icon />
            </span>
            {t(k.label)}
          </button>
        );
      })}
      {unavailable.map((k) => {
        const v = kernelVisual(k.kernel);
        const Icon = v.icon;
        return (
          <button
            key={k.kernel}
            type="button"
            className="kernel-pill unavailable"
            title={t(kernelInstallHint(k.kernel, k.hint))}
            data-testid={`kernel-chip-unavailable-${k.kernel}`}
            onClick={() => setHintKernel(k.kernel)}
          >
            <span className="kernel-pill-icon" style={{ color: v.color, opacity: 0.6 }}>
              <Icon />
            </span>
            {t(k.label)}
          </button>
        );
      })}
      {hintKernel ? (
        <p className="kernel-install-hint" data-testid="kernel-install-hint">
          {t(kernelInstallHint(hintKernel, kernels.find((k) => k.kernel === hintKernel)?.hint))}
        </p>
      ) : null}
      {/* 探测列表尚未到达时的兜底展示，避免选中内核不可见 */}
      {!current && (
        <button type="button" className="kernel-pill selected" disabled title={String(value)}>
          {String(value)}
        </button>
      )}
    </div>
  );
}
