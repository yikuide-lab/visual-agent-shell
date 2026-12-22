import type { PermissionOption } from "../shared/protocol";

/**
 * 按权限选项语义 `kind` 映射到可国际化的用户文案；
 * 避免直接暴露内核返回的硬编码中文/英文 `option.name` 导致中英混杂。
 * 未知 kind 回退到 `option.name`。
 */
export function permissionOptionLabel(
  option: Pick<PermissionOption, "kind" | "name">,
  t: (source: string) => string,
): string {
  switch (option.kind) {
    case "allow_once":
      return t("允许本次");
    case "allow_always":
      return t("本会话允许");
    case "reject_once":
      return t("拒绝");
    case "reject_always":
      return t("总是拒绝");
    default:
      return option.name;
  }
}

/**
 * 权限按钮样式级别：
 * - 允许（allow_once / allow_always）用主色（primary）
 * - 拒绝（reject_once / reject_always）用次要样式（ghost），拒绝并非破坏性操作
 */
export function permissionOptionButtonClass(
  kind: PermissionOption["kind"],
  extra = "",
): string {
  const variant = kind === "allow_once" || kind === "allow_always" ? "btn-primary" : "btn-ghost";
  return extra ? `btn ${extra} ${variant}` : `btn ${variant}`;
}
