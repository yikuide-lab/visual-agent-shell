import type { NoticePrefixGroup } from "./types";
import { sessionNoticePrefixes } from "./session";
import { workflowNoticePrefixes } from "./workflow";
import { pluginsNoticePrefixes } from "./plugins";
import { shellNoticePrefixes } from "./shell";
import { timeMasterNoticePrefixes } from "./time-master";

export type { NoticePrefixGroup } from "./types";
export { sessionNoticePrefixes } from "./session";
export { workflowNoticePrefixes } from "./workflow";
export { pluginsNoticePrefixes } from "./plugins";
export { shellNoticePrefixes } from "./shell";
export { timeMasterNoticePrefixes } from "./time-master";

/**
 * 分组通知前缀注册表（i18n.ts 的 allNoticePrefixes 按此顺序合并在内置 noticePrefixes 之后）。
 * 新增分组：建 `<域>.ts` 导出 NoticePrefixGroup，在此登记，并保证
 * tests/i18n.test.ts 的「字面量 pushAppNotice 前缀全覆盖」用例通过。
 */
export const groupNoticePrefixes: NoticePrefixGroup[] = [
  sessionNoticePrefixes,
  workflowNoticePrefixes,
  pluginsNoticePrefixes,
  shellNoticePrefixes,
  timeMasterNoticePrefixes,
];
