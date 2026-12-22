import type { Language } from "../i18n";

/** 通知前缀组：[源文案前缀（含：），对应语言译文]；同一组内各语言的条目顺序必须一致。 */
export type NoticePrefixGroup = Partial<Record<Language, [string, string][]>>;
