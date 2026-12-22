/**
 * 资源授权编辑器 —— 全局 / 项目 / 会话三处**复用同一个组件**。
 *
 * 为什么要一个组件而不是三份：授权语义（allow 并集 / deny 跨层不可上抬 /
 * managed 硬顶）只有一处定义（`src/shared/resource-grants.ts`）。UI 若分三份写，
 * 「什么算已授权」的判断就会在三处漂移 —— 而用户看到的正是这个判断。
 *
 * 组件是**纯展示 + 纯编辑**的：它不自己算授权，只把 `EffectiveGrants` 渲染出来
 * （含 reasons 的「为什么不给」），编辑产出 `ResourceKindRules` 交给上层落盘。
 * 这样即便展示层算错，也不会导致越权 —— 真正的拦截在 `resource-invoke.ts`。
 *
 * 落盘位置由 `scope` 决定，实现方在 `onChange` 里路由：
 * - `global` → `src/main/resource-store.ts:saveGlobalResourceGrants`
 * - `project` → `saveProjectResourceGrants`
 * - `session` → `buildSessionCapsPatch` + `settingsUpdate`（注意 `sessionCaps` 是整对象替换）
 */
import { useMemo } from "react";
import { useTranslation } from "../i18n";
import { RESOURCE_GRANT_UI } from "../i18n-resource-grant";
import { RESOURCE_KIND_LABELS } from "../workflow-grant-preflight";
import { RESOURCE_KINDS } from "../../shared/resource-registry";
import type { ResourceKind, ResourceKindRule, ResourceKindRules } from "../../shared/resource-registry";
import type { EffectiveGrants, ResourceGrantTier } from "../../shared/resource-grants";

export type ResourceGrantScope = "global" | "project" | "session";

export interface ResourceGrantEditorProps {
  scope: ResourceGrantScope;
  /** 本层规则（编辑对象）。缺省 = 该层无意见。 */
  rules?: ResourceKindRules;
  /** 判定结果（含 reasons「为什么不给」）。缺省时只显示本层配置，不显示判定。 */
  effective?: EffectiveGrants;
  /** 该层被 managed 天花板压住时提示。 */
  managedCapped?: boolean;
  /** 变更回调：返回新的本层规则。 */
  onChange?: (next: ResourceKindRules | undefined) => void;
  disabled?: boolean;
}

const SCOPE_LABEL_KEY: Record<ResourceGrantScope, string> = {
  global: RESOURCE_GRANT_UI.grantScopeGlobal,
  project: RESOURCE_GRANT_UI.grantScopeProject,
  session: RESOURCE_GRANT_UI.grantScopeSession,
};

/** 判定理由码 → 中文 i18n 源键。`not-granted` 没有对应键，它就是「没授权」本身。 */
const REASON_LABEL_KEY: Record<string, string> = {
  "denied:global": RESOURCE_GRANT_UI.reasonDeniedGlobal,
  "denied:project": RESOURCE_GRANT_UI.reasonDeniedProject,
  "denied:session": RESOURCE_GRANT_UI.reasonDeniedSession,
  "denied:run": RESOURCE_GRANT_UI.reasonDeniedRun,
  "deny-all:global": RESOURCE_GRANT_UI.reasonDenyAllGlobal,
  "deny-all:project": RESOURCE_GRANT_UI.reasonDenyAllProject,
  "deny-all:session": RESOURCE_GRANT_UI.reasonDenyAllSession,
  "deny-all:run": RESOURCE_GRANT_UI.reasonDenyAllRun,
  "not-in-managed-ceiling": RESOURCE_GRANT_UI.reasonNotInManagedCeiling,
  "managed-denied": RESOURCE_GRANT_UI.reasonManagedDenied,
  "managed-policy-unreadable": RESOURCE_GRANT_UI.reasonManagedUnreadable,
  "malformed-uri": RESOURCE_GRANT_UI.reasonMalformedUri,
  "not-granted": RESOURCE_GRANT_UI.grantMissing,
};

function reasonLabel(reason: string, tr: (s: string) => string): string {
  const key = REASON_LABEL_KEY[reason];
  if (key) return tr(key);
  // `granted:<tier>` / `denied:<未知层>` 等：前缀已知就拆开显示，不整句丢给用户。
  const m = /^(granted):(.+)$/.exec(reason);
  if (m) return `${tr(RESOURCE_GRANT_UI.grantAuthorized)}（${tierLabel(m[2], tr)}）`;
  const unknownTier = /^[a-z-]+:(.+)$/.exec(reason);
  if (unknownTier) return `${tr(RESOURCE_GRANT_UI.deniedShort)}（${tierLabel(unknownTier[1], tr)}）`;
  return reason;
}

function tierLabel(tier: string, tr: (s: string) => string): string {
  const map: Record<ResourceGrantTier, string> = {
    builtin: RESOURCE_GRANT_UI.tierBuiltin,
    global: RESOURCE_GRANT_UI.grantScopeGlobal,
    project: RESOURCE_GRANT_UI.grantScopeProject,
    session: RESOURCE_GRANT_UI.grantScopeSession,
    run: RESOURCE_GRANT_UI.grantScopeRun,
  };
  return tier in map ? tr(map[tier as ResourceGrantTier]) : tier;
}

/** 把一个 kind 的规则切到「全禁」：用空数组表达，交给上层 sanitize 成 denyAll。 */
function toggleDenyAll(kind: ResourceKind, rule: ResourceKindRule | undefined): ResourceKindRule {
  if (rule?.denyAll) return {};
  return { ...rule, denyAll: true };
}

function togglePattern(kind: ResourceKind, rule: ResourceKindRule | undefined, pattern: string): ResourceKindRule {
  const list = rule?.allow ?? [];
  const next = list.includes(pattern) ? list.filter((p) => p !== pattern) : [...list, pattern];
  if (next.length === 0) return rule?.deny || rule?.denyAll ? { ...rule, allow: undefined } : {};
  return { ...rule, allow: next };
}

/**
 * 建议候选：`tool://local/*` 之类的前缀，是用户最常需要的粒度。
 * 刻意不列具体资源名 —— 具体资源取决于本机注册了什么，由调用方经 `candidates` 传入。
 */
const COMMON_PATTERNS: string[] = [
  "tool://local/*",
  "mcp://local/*",
  "mcp://peer-a/*",
  "agent://local/*",
  "workflow://local/*",
];

export function ResourceGrantEditor(props: ResourceGrantEditorProps) {
  const tr = useTranslation();
  const { scope, rules, effective, managedCapped, onChange, disabled } = props;

  const kinds = useMemo(() => RESOURCE_KINDS, []);

  const patch = (kind: ResourceKind, next: ResourceKindRule | undefined): void => {
    if (!onChange) return;
    const all: ResourceKindRules = { ...(rules ?? {}) };
    if (next && Object.keys(next).length > 0) all[kind] = next;
    else delete all[kind];
    onChange(Object.keys(all).length > 0 ? all : undefined);
  };

  const reasonsForKind = (kind: ResourceKind): Map<string, string> => {
    const m = new Map<string, string>();
    for (const [uri, reason] of effective?.reasons ?? []) {
      if (uri.startsWith(`${kind}://`)) m.set(uri, reason);
    }
    return m;
  };

  return (
    <div className="resource-grant-editor" data-testid={`resource-grant-editor-${scope}`}>
      <div className="ctx-sec-title">
        {tr(RESOURCE_GRANT_UI.resourceAuthTitle)} · {tr(SCOPE_LABEL_KEY[scope])}
      </div>
      <div className="ctx-empty">{tr(RESOURCE_GRANT_UI.resourceAuthHint)}</div>
      {managedCapped ? <div className="ctx-empty">{tr(RESOURCE_GRANT_UI.managedCappedHint)}</div> : null}

      {kinds.map((kind) => {
        const rule = rules?.[kind];
        const allow = rule?.allow ?? [];
        const deny = rule?.deny ?? [];
        const reasons = reasonsForKind(kind);
        return (
          <section key={kind} className="resource-grant-kind" data-testid={`resource-grant-kind-${kind}`}>
            <header>
              <span className="resource-grant-kind-name">{tr(RESOURCE_KIND_LABELS[kind])}</span>
              <label className="resource-grant-deny-all">
                <input
                  type="checkbox"
                  data-testid={`resource-grant-denyall-${scope}-${kind}`}
                  checked={rule?.denyAll === true}
                  disabled={disabled || !onChange}
                  onChange={() => patch(kind, toggleDenyAll(kind, rule))}
                />
                {tr(RESOURCE_GRANT_UI.denyAllLabel)}
              </label>
            </header>

            {rule?.denyAll ? (
              <div className="ctx-empty">{tr(RESOURCE_GRANT_UI.denyAllLocked)}</div>
            ) : (
              <ul className="resource-grant-patterns">
                {COMMON_PATTERNS.filter((p) => p.startsWith(`${kind}://`)).map((p) => (
                  <li key={p}>
                    <label>
                      <input
                        type="checkbox"
                        data-testid={`resource-grant-allow-${scope}-${kind}-${p}`}
                        checked={allow.includes(p)}
                        disabled={disabled || !onChange}
                        onChange={() => patch(kind, togglePattern(kind, rule, p))}
                      />
                      <code>{p}</code>
                    </label>
                  </li>
                ))}
                {allow.filter((p) => !COMMON_PATTERNS.includes(p)).map((p) => (
                  <li key={p}>
                    <label>
                      <input
                        type="checkbox"
                        data-testid={`resource-grant-allow-${scope}-${kind}-${p}`}
                        checked
                        disabled={disabled || !onChange}
                        onChange={() => patch(kind, togglePattern(kind, rule, p))}
                      />
                      <code>{p}</code>
                    </label>
                  </li>
                ))}
                {allow.length === 0 ? <li className="ctx-empty">{tr(RESOURCE_GRANT_UI.noPatternsGranted)}</li> : null}
              </ul>
            )}

            {deny.length > 0 ? (
              <div className="resource-grant-deny" data-testid={`resource-grant-deny-${scope}-${kind}`}>
                {tr(RESOURCE_GRANT_UI.deniedLabel)}：
                {deny.map((p) => (
                  <code key={p}>
                    <code>{p}</code>
                  </code>
                ))}
              </div>
            ) : null}

            {reasons.size > 0 ? (
              <div className="resource-grant-reasons" data-testid={`resource-grant-reasons-${scope}-${kind}`}>
                {tr(RESOURCE_GRANT_UI.verdictLabel)}：
                {[...reasons].map(([uri, reason]) => (
                  <div key={uri} data-testid={`resource-grant-reason-${uri}`}>
                    <code>{uri}</code> → {reasonLabel(reason, tr)}
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/**
 * 把组件的 onChange 产物按 scope 路由到正确的落盘位置所需的最小信息。
 * 单独导出，便于调用方复用同一套路由逻辑（避免三处各写一遍 if/else）。
 */
export interface ResourceGrantSaveTargets {
  saveGlobal?: (rules: ResourceKindRules | undefined) => void;
  saveProject?: (rules: ResourceKindRules | undefined) => void;
  saveSession?: (sessionId: string, rules: ResourceKindRules | undefined) => void;
  sessionId?: string;
}

/** 按 scope 分发；缺对应实现时返回 false 让调用方自己兜底。 */
export function routeGrantSave(
  scope: ResourceGrantScope,
  next: ResourceKindRules | undefined,
  targets: ResourceGrantSaveTargets,
): boolean {
  if (scope === "global" && targets.saveGlobal) {
    targets.saveGlobal(next);
    return true;
  }
  if (scope === "project" && targets.saveProject) {
    targets.saveProject(next);
    return true;
  }
  if (scope === "session" && targets.saveSession && targets.sessionId) {
    targets.saveSession(targets.sessionId, next);
    return true;
  }
  return false;
}