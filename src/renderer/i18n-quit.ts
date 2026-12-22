import type { Language } from "./i18n";

/**
 * 退出确认弹窗词条。键为简体中文源文案。
 */
const EN: Record<string, string> = {
  "仍有任务在执行": "Tasks are still running",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "Closing the app will interrupt the tasks below. Stop them and quit?",
  "继续工作": "Keep working",
  "终止并退出": "Stop and quit",
  "正在终止并保存…": "Stopping and saving…",
};

const ZH_TW: Record<string, string> = {
  "仍有任务在执行": "仍有任務在執行",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "關閉應用程式將中斷下列進行中的任務。確定終止並退出嗎？",
  "继续工作": "繼續工作",
  "终止并退出": "終止並退出",
  "正在终止并保存…": "正在終止並儲存…",
};

const FR: Record<string, string> = {
  "仍有任务在执行": "Des tâches sont encore en cours",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "Fermer l'application interrompra les tâches ci-dessous. Arrêter et quitter ?",
  "继续工作": "Continuer",
  "终止并退出": "Arrêter et quitter",
  "正在终止并保存…": "Arrêt et enregistrement…",
};

const DE: Record<string, string> = {
  "仍有任务在执行": "Es laufen noch Aufgaben",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "Beim Schließen werden die folgenden Aufgaben unterbrochen. Beenden und beenden?",
  "继续工作": "Weiterarbeiten",
  "终止并退出": "Beenden und schließen",
  "正在终止并保存…": "Wird beendet und gespeichert…",
};

const ES: Record<string, string> = {
  "仍有任务在执行": "Aún hay tareas en curso",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "Cerrar la app interrumpirá las tareas siguientes. ¿Detener y salir?",
  "继续工作": "Seguir trabajando",
  "终止并退出": "Detener y salir",
  "正在终止并保存…": "Deteniendo y guardando…",
};

const KO: Record<string, string> = {
  "仍有任务在执行": "아직 실행 중인 작업이 있습니다",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "앱을 닫으면 아래 진행 중 작업이 중단됩니다. 종료하고 나갈까요?",
  "继续工作": "계속 작업",
  "终止并退出": "중단하고 종료",
  "正在终止并保存…": "중단 및 저장 중…",
};

const JA: Record<string, string> = {
  "仍有任务在执行": "実行中のタスクがあります",
  "关闭应用将中断下列进行中的任务。确定终止并退出吗？":
    "アプリを閉じると下記の実行中タスクが中断されます。停止して終了しますか？",
  "继续工作": "作業を続ける",
  "终止并退出": "停止して終了",
  "正在终止并保存…": "停止して保存中…",
};

function assertSameKeys(name: string, dict: Record<string, string>): void {
  const enKeys = Object.keys(EN).sort();
  const keys = Object.keys(dict).sort();
  if (enKeys.length !== keys.length || enKeys.some((k, i) => k !== keys[i])) {
    const missing = enKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in EN));
    throw new Error(`i18n-quit ${name} key mismatch; missing=${missing.join("|")} extra=${extra.join("|")}`);
  }
}

assertSameKeys("zh-TW", ZH_TW);
assertSameKeys("fr", FR);
assertSameKeys("de", DE);
assertSameKeys("es", ES);
assertSameKeys("ko", KO);
assertSameKeys("ja", JA);

export const quitTranslations: Partial<Record<Language, Record<string, string>>> = {
  en: EN,
  "zh-TW": ZH_TW,
  fr: FR,
  de: DE,
  es: ES,
  ko: KO,
  ja: JA,
};
