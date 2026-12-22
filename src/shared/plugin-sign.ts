/**
 * 插件目录 Ed25519 签名姿态（P6b）— 类型与展示文案。
 * 密码学校验在主进程 `src/main/plugin-sign.ts`（node:crypto）。
 */

/** 对 catalog 条目的签名信任结论（运行时注解，非目录 JSON 字段）。 */
export type PluginSignatureStatus =
  | "unsigned"
  | "verified"
  | "invalid"
  | "unverified";

/** UI / 确认框用简体标签（作 i18n 源键）。 */
export function signatureStatusLabel(status: PluginSignatureStatus): string {
  switch (status) {
    case "unsigned":
      return "未签名";
    case "verified":
      return "已验证签名";
    case "invalid":
      return "签名无效";
    case "unverified":
      return "签名未校验";
    default:
      return "未签名";
  }
}

/**
 * 被签名消息：zip 字节 SHA-256 的小写 hex（UTF-8）。
 * 与 catalog `sha256` 字段一致，便于下载前校验。
 */
export function catalogSignMessage(sha256Hex: string): string {
  return sha256Hex.trim().toLowerCase();
}
