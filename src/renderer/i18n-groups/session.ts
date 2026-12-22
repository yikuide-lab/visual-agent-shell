import type { NoticePrefixGroup } from "./types";

/**
 * 会话与转写操作通知（store.ts pushAppNotice）。
 * 回滚 = rewind：沿用既有词表「回滚预览 → Rewind preview / 回復預覽」的译法。
 * 同一组内各语言的条目顺序必须一致（noticePrefixSources 按序合并做跨语言校验）。
 */
export const sessionNoticePrefixes: NoticePrefixGroup = {
  en: [
    ["内核上下文已重置：", "Kernel context reset: "],
    ["回滚失败：", "Rewind failed: "],
    ["正在回复，无法回滚：", "A reply is in progress; cannot rewind: "],
    ["审批结果发送失败：", "Failed to send approval result: "],
  ],
  "zh-TW": [
    ["内核上下文已重置：", "核心上下文已重設："],
    ["回滚失败：", "回復失敗："],
    ["正在回复，无法回滚：", "正在回覆，無法回復："],
    ["审批结果发送失败：", "核准結果傳送失敗："],
  ],
  fr: [
    ["内核上下文已重置：", "Contexte du noyau réinitialisé : "],
    ["回滚失败：", "Échec du retour arrière : "],
    ["正在回复，无法回滚：", "Une réponse est en cours ; retour arrière impossible : "],
    ["审批结果发送失败：", "Échec de l'envoi du résultat d'approbation : "],
  ],
  de: [
    ["内核上下文已重置：", "Kernel-Kontext zurückgesetzt: "],
    ["回滚失败：", "Zurücksetzen fehlgeschlagen: "],
    ["正在回复，无法回滚：", "Antwort läuft; Zurücksetzen nicht möglich: "],
    ["审批结果发送失败：", "Freigabeergebnis konnte nicht gesendet werden: "],
  ],
  es: [
    ["内核上下文已重置：", "Contexto del núcleo reiniciado: "],
    ["回滚失败：", "Error al revertir: "],
    ["正在回复，无法回滚：", "Hay una respuesta en curso; no se puede revertir: "],
    ["审批结果发送失败：", "Error al enviar el resultado de aprobación: "],
  ],
  ko: [
    ["内核上下文已重置：", "커널 컨텍스트 초기화: "],
    ["回滚失败：", "되돌리기 실패: "],
    ["正在回复，无法回滚：", "응답 진행 중이라 되돌릴 수 없습니다: "],
    ["审批结果发送失败：", "승인 결과 전송 실패: "],
  ],
  ja: [
    ["内核上下文已重置：", "カーネルコンテキストをリセットしました："],
    ["回滚失败：", "巻き戻しに失敗しました："],
    ["正在回复，无法回滚：", "応答中につき巻き戻せません："],
    ["审批结果发送失败：", "承認結果の送信に失敗しました："],
  ],
};
