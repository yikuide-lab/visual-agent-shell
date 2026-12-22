import { readStudyTranslations, writeStudyTranslations } from "../shared/study-reader";
import { STUDY_TRANSLATIONS_CHANGED_EVENT } from "../shared/study-translate";

/**
 * 把后台译文合并进文档译文缓存：**已有内容（含用户手改）优先**，只补缺失块。
 * 返回实际新增的块数；有新增时通知双语面板刷新。
 */
export function mergeStreamedTranslations(docKey: string, updates: Readonly<Record<string, string>>): number {
  if (!docKey) return 0;
  const cur = readStudyTranslations(docKey);
  let added = 0;
  const next = { ...cur };
  for (const [id, text] of Object.entries(updates)) {
    if (typeof text !== "string" || !text.trim() || next[id]?.trim()) continue;
    next[id] = text;
    added += 1;
  }
  if (added > 0) {
    writeStudyTranslations(docKey, next);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(STUDY_TRANSLATIONS_CHANGED_EVENT, { detail: { docKey } }));
    }
  }
  return added;
}
