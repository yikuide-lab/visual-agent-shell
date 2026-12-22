/**
 * 会话权限模式 → 各内核 ACP session mode / 启动参数。
 * agy 的 plan 不是只读（仍会执行）；只读写禁靠 --settings deny。
 * Cursor 的 ask/plan 才是真正只读。
 */

export type ShellPermissionMode = "default" | "auto-accept" | "readonly";

/** agy 只读：拒绝写与命令（NeoRead 思路的编码壳子集，保留读）。 */
export const AGY_READONLY_SETTINGS_JSON = JSON.stringify({
  permissions: {
    allow: [],
    deny: ["write(*)", "command(*)"],
  },
});

/**
 * 把壳层权限模式映射到内核 ACP mode id。
 * 返回 undefined 表示不调用 setMode（由启动参数或其他闸门负责）。
 */
export function mapAcpModeForPermission(
  kernel: string,
  mode: ShellPermissionMode,
  availableModes?: readonly string[],
): string | undefined {
  const has = (id: string): boolean => !availableModes || availableModes.includes(id);

  if (kernel === "cursor") {
    if (mode === "readonly") {
      if (has("ask")) return "ask";
      if (has("plan")) return "plan";
      return "ask";
    }
    // auto-accept / default：完整 agent
    if (has("agent")) return "agent";
    return undefined;
  }

  if (kernel === "agy") {
    // readonly 不映射 plan（agy plan 仍会执行）；靠 --settings deny。
    if (mode === "auto-accept" && has("accept-edits")) return "accept-edits";
    if (mode === "default" && has("default")) return "default";
    return undefined;
  }

  return undefined;
}

/**
 * 为 agy 注入只读写禁：去掉 --dangerously-skip-permissions，
 * 用只读 --settings 替换已有 --settings，并保证出现在 `acp` 之前。
 */
export function injectAgyReadonlyLaunchArgs(args: readonly string[]): {
  args: string[];
  strippedSkipPermissions: boolean;
} {
  const strippedSkipPermissions = args.includes("--dangerously-skip-permissions");
  const withoutSkip = args.filter((a) => a !== "--dangerously-skip-permissions");

  const before: string[] = [];
  const after: string[] = [];
  let sawAcp = false;
  for (let i = 0; i < withoutSkip.length; i += 1) {
    const a = withoutSkip[i];
    if (a === "acp") {
      sawAcp = true;
      after.push(a);
      continue;
    }
    if (!sawAcp && a === "--settings" && i + 1 < withoutSkip.length) {
      i += 1; // drop existing settings value
      continue;
    }
    if (!sawAcp && a.startsWith("--settings=")) {
      continue;
    }
    if (sawAcp) after.push(a);
    else before.push(a);
  }

  const settingsArgs = ["--settings", AGY_READONLY_SETTINGS_JSON];
  if (!sawAcp) {
    return { args: [...settingsArgs, "acp", ...before, ...after], strippedSkipPermissions };
  }
  return { args: [...settingsArgs, ...before, ...after], strippedSkipPermissions };
}
