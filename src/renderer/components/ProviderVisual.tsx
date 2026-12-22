import {
  Braces,
  Brain,
  Gem,
  Moon,
  MousePointer2,
  Orbit,
  Shell,
  Smartphone,
  Sparkles,
  SquareCode,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { ProviderKind } from "../../shared/providers";

/**
 * Provider / 套餐视觉标识（icon + 色），供工作流能力绑定等下拉使用。
 * 优先按 templateId / id / 名称关键字匹配，再回落到 kind。
 */

export function providerVisual(args: {
  providerId?: string;
  providerName?: string;
  templateId?: string;
  kind?: ProviderKind | string;
}): { icon: LucideIcon; color: string; shortLabel: string } {
  const hay = `${args.templateId ?? ""} ${args.providerId ?? ""} ${args.providerName ?? ""}`.toLowerCase();

  if (/kimi|moonshot/.test(hay)) return { icon: Moon, color: "#7c6ff0", shortLabel: "Kimi" };
  if (/deepseek/.test(hay)) return { icon: Shell, color: "#4d8dff", shortLabel: "DeepSeek" };
  if (/mimo|xiaomi/.test(hay)) return { icon: Smartphone, color: "#ff6900", shortLabel: "MiMo" };
  if (/glm|bigmodel|z\.ai|zai|智谱/.test(hay)) return { icon: Zap, color: "#3b82f6", shortLabel: "GLM" };
  if (/opencode/.test(hay)) return { icon: SquareCode, color: "#2ea043", shortLabel: "OpenCode" };
  if (/claude|anthropic/.test(hay) && !/openai/.test(hay)) {
    return { icon: Sparkles, color: "#d97757", shortLabel: "Anthropic" };
  }
  if (/antigravity|agy/.test(hay)) return { icon: Orbit, color: "#ea4335", shortLabel: "Antigravity" };
  if (/\bcursor\b/.test(hay)) return { icon: MousePointer2, color: "#f54e00", shortLabel: "Cursor" };
  if (/gemini|google/.test(hay)) return { icon: Gem, color: "#9333ea", shortLabel: "Gemini" };
  if (/qwen|dashscope/.test(hay)) return { icon: Brain, color: "#6f42c1", shortLabel: "Qwen" };

  if (args.kind === "anthropic") {
    return { icon: Sparkles, color: "#d97757", shortLabel: "Anthropic" };
  }
  return { icon: Braces, color: "#58a6ff", shortLabel: "OpenAI" };
}
