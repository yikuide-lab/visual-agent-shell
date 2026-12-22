/**
 * 跨平台快捷键格式化：
 * - macOS：⌘ / ⌥ / ⇧ / ⌃ / ↩
 * - Linux / Windows：Ctrl+ / Alt+ / Shift+ / Enter
 *
 * 接受可选 `platform` 覆盖参数，便于单元测试覆盖 darwin / linux / win32。
 */

export function isMacPlatform(platform?: string): boolean {
  const raw =
    platform ??
    (typeof navigator !== "undefined"
      ? `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`
      : typeof process !== "undefined"
        ? process.platform
        : "");
  return /mac|darwin|iphone|ipad/i.test(raw);
}

/**
 * 将规范化快捷键串（如 "mod+N"、"mod+,"、"mod+`"、"mod+Enter"、"mod+Shift+P"）
 * 格式化为当前平台惯用展示。
 */
export function formatShortcut(spec: string, platform?: string): string {
  const mac = isMacPlatform(platform);
  const parts = spec
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";

  const mapped = parts.map((raw) => {
    const low = raw.toLowerCase();
    if (low === "mod" || low === "cmdorctrl") return mac ? "⌘" : "Ctrl";
    if (low === "ctrl" || low === "control") return mac ? "⌃" : "Ctrl";
    if (low === "alt" || low === "option") return mac ? "⌥" : "Alt";
    if (low === "shift") return mac ? "⇧" : "Shift";
    if (low === "enter" || low === "return") return mac ? "↩" : "Enter";
    if (low === "esc" || low === "escape") return "Esc";
    return raw.length === 1 ? raw.toUpperCase() : raw;
  });

  return mac ? mapped.join("") : mapped.join("+");
}

/**
 * 把已有文案中的 macOS 修饰符 `⌘X` 按当前平台转换：
 * - macOS 保持 `⌘X`
 * - 非 macOS 转为 `Ctrl+X`
 */
export function formatShortcutsInText(text: string, platform?: string): string {
  if (isMacPlatform(platform)) return text;
  return text.replace(/⌘([^\s)）\]】]+)/g, "Ctrl+$1");
}

/** 全局快捷键动作 ID（单一事实源，App.tsx / CommandPalette / 设置快捷键中心共用）。 */
export type ShortcutActionId =
  | "newSession"
  | "commandPalette"
  | "toggleSettings"
  | "toggleFilePanel"
  | "toggleSessionPanel"
  | "toggleDashboard"
  | "toggleRawLog"
  | "toggleTerminal"
  | "cycleLandmark";

export interface ShortcutDef {
  id: ShortcutActionId;
  label: string;
  defaultSpec: string;
  customizable: boolean;
}

export const SHORTCUT_REGISTRY: readonly ShortcutDef[] = [
  { id: "newSession", label: "新建会话", defaultSpec: "mod+N", customizable: true },
  { id: "commandPalette", label: "打开命令面板", defaultSpec: "mod+K", customizable: true },
  { id: "toggleSettings", label: "打开/关闭设置", defaultSpec: "mod+,", customizable: true },
  { id: "toggleFilePanel", label: "切换文件与变更面板", defaultSpec: "mod+B", customizable: true },
  { id: "toggleSessionPanel", label: "切换会话能力面板", defaultSpec: "mod+I", customizable: true },
  { id: "toggleDashboard", label: "切换驾驶舱", defaultSpec: "mod+D", customizable: true },
  { id: "toggleRawLog", label: "切换原始日志抽屉", defaultSpec: "mod+J", customizable: true },
  { id: "toggleTerminal", label: "切换内置终端", defaultSpec: "mod+`", customizable: true },
  { id: "cycleLandmark", label: "在主区域间循环焦点", defaultSpec: "F6", customizable: false },
];

export type CustomShortcutMap = Partial<Record<ShortcutActionId, string>>;

const CUSTOM_SHORTCUTS_KEY = "vas.customShortcuts";

export function normalizeShortcutSpec(spec: string): string {
  const parts = spec
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  const mods: string[] = [];
  let key = "";
  for (const raw of parts) {
    const low = raw.toLowerCase();
    if (low === "mod" || low === "cmdorctrl" || low === "meta" || low === "ctrl" || low === "control") {
      if (!mods.includes("mod")) mods.push("mod");
    } else if (low === "alt" || low === "option") {
      if (!mods.includes("Alt")) mods.push("Alt");
    } else if (low === "shift") {
      if (!mods.includes("Shift")) mods.push("Shift");
    } else {
      key = raw.length === 1 ? raw.toUpperCase() : raw;
    }
  }
  return key ? [...mods, key].join("+") : "";
}

export function loadCustomShortcuts(): CustomShortcutMap {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CUSTOM_SHORTCUTS_KEY) : null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: CustomShortcutMap = {};
    for (const def of SHORTCUT_REGISTRY) {
      if (!def.customizable) continue;
      const v = parsed[def.id];
      if (typeof v === "string") {
        const norm = normalizeShortcutSpec(v);
        if (norm) out[def.id] = norm;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveCustomShortcuts(map: CustomShortcutMap): void {
  try {
    if (typeof localStorage === "undefined") return;
    const clean: CustomShortcutMap = {};
    for (const def of SHORTCUT_REGISTRY) {
      if (!def.customizable) continue;
      const v = map[def.id];
      if (v && normalizeShortcutSpec(v) && normalizeShortcutSpec(v) !== normalizeShortcutSpec(def.defaultSpec)) {
        clean[def.id] = normalizeShortcutSpec(v);
      }
    }
    if (Object.keys(clean).length === 0) localStorage.removeItem(CUSTOM_SHORTCUTS_KEY);
    else localStorage.setItem(CUSTOM_SHORTCUTS_KEY, JSON.stringify(clean));
  } catch {
    /* ignore */
  }
}

export function effectiveShortcut(id: ShortcutActionId, overrides?: CustomShortcutMap): string {
  const def = SHORTCUT_REGISTRY.find((d) => d.id === id);
  if (!def) return "";
  const custom = overrides?.[id];
  return custom ? normalizeShortcutSpec(custom) : normalizeShortcutSpec(def.defaultSpec);
}

/** 将 KeyboardEvent 转为规范化快捷键串（仅接受带修饰键的组合或功能键 F1-F12）。 */
export function eventToShortcutSpec(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string | null {
  const k = e.key;
  if (!k || k === "Control" || k === "Meta" || k === "Alt" || k === "Shift" || k === "Escape") {
    return null;
  }
  const hasMod = Boolean(e.metaKey || e.ctrlKey);
  const isFn = /^F([1-9]|1[0-2])$/.test(k);
  if (!hasMod && !e.altKey && !isFn) return null;
  const parts: string[] = [];
  if (hasMod) parts.push("mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(k.length === 1 ? k.toUpperCase() : k);
  return normalizeShortcutSpec(parts.join("+"));
}

export function matchesShortcut(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  spec: string,
): boolean {
  const norm = normalizeShortcutSpec(spec);
  if (!norm) return false;
  const parts = norm.split("+");
  const keyPart = parts[parts.length - 1];
  const wantMod = parts.includes("mod");
  const wantAlt = parts.includes("Alt");
  const wantShift = parts.includes("Shift");
  const hasMod = Boolean(e.metaKey || e.ctrlKey);
  if (hasMod !== wantMod || Boolean(e.altKey) !== wantAlt || Boolean(e.shiftKey) !== wantShift) {
    return false;
  }
  const actualKey = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return actualKey === keyPart;
}

/** 检查待绑定快捷键是否与其他动作冲突；返回冲突动作定义或 undefined。 */
export function findShortcutConflict(
  targetId: ShortcutActionId,
  candidateSpec: string,
  overrides?: CustomShortcutMap,
): ShortcutDef | undefined {
  const norm = normalizeShortcutSpec(candidateSpec);
  if (!norm) return undefined;
  return SHORTCUT_REGISTRY.find((def) => def.id !== targetId && effectiveShortcut(def.id, overrides) === norm);
}
