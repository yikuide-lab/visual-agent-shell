import type { NoticePrefixGroup } from "./types";

/**
 * 工作流 / 自动化 / A-B 对照通知（store.ts pushAppNotice）。
 * 同一组内各语言的条目顺序必须一致（noticePrefixSources 按序合并做跨语言校验）。
 */
export const workflowNoticePrefixes: NoticePrefixGroup = {
  en: [
    ["创建工作流会话失败：", "Failed to create workflow session: "],
    ["跟进工作流启动失败：", "Failed to start follow-up workflow: "],
    ["A/B 对照创建失败：", "Failed to create A/B comparison: "],
    ["AI 检查需要项目目录：", "AI check requires a project directory: "],
    ["立即运行失败：", "Run now failed: "],
    ["自动化列表获取失败：", "Failed to load automations: "],
  ],
  "zh-TW": [
    ["创建工作流会话失败：", "建立工作流程工作階段失敗："],
    ["跟进工作流启动失败：", "跟進工作流程啟動失敗："],
    ["A/B 对照创建失败：", "A/B 對照建立失敗："],
    ["AI 检查需要项目目录：", "AI 檢查需要專案目錄："],
    ["立即运行失败：", "立即執行失敗："],
    ["自动化列表获取失败：", "自動化清單取得失敗："],
  ],
  fr: [
    ["创建工作流会话失败：", "Échec de la création de la session de workflow : "],
    ["跟进工作流启动失败：", "Échec du lancement du workflow de suivi : "],
    ["A/B 对照创建失败：", "Échec de la création de la comparaison A/B : "],
    ["AI 检查需要项目目录：", "Le contrôle IA nécessite un répertoire de projet : "],
    ["立即运行失败：", "Échec de l'exécution immédiate : "],
    ["自动化列表获取失败：", "Échec du chargement des automatisations : "],
  ],
  de: [
    ["创建工作流会话失败：", "Workflow-Sitzung konnte nicht erstellt werden: "],
    ["跟进工作流启动失败：", "Follow-up-Workflow konnte nicht gestartet werden: "],
    ["A/B 对照创建失败：", "A/B-Vergleich konnte nicht erstellt werden: "],
    ["AI 检查需要项目目录：", "KI-Prüfung erfordert ein Projektverzeichnis: "],
    ["立即运行失败：", "Sofortige Ausführung fehlgeschlagen: "],
    ["自动化列表获取失败：", "Automatisierungsliste konnte nicht geladen werden: "],
  ],
  es: [
    ["创建工作流会话失败：", "Error al crear la sesión del flujo: "],
    ["跟进工作流启动失败：", "Error al iniciar el flujo de seguimiento: "],
    ["A/B 对照创建失败：", "Error al crear la comparación A/B: "],
    ["AI 检查需要项目目录：", "La comprobación IA necesita un directorio del proyecto: "],
    ["立即运行失败：", "Error al ejecutar ahora: "],
    ["自动化列表获取失败：", "Error al cargar la lista de automatizaciones: "],
  ],
  ko: [
    ["创建工作流会话失败：", "워크플로 세션 생성 실패: "],
    ["跟进工作流启动失败：", "후속 워크플로 시작 실패: "],
    ["A/B 对照创建失败：", "A/B 비교 생성 실패: "],
    ["AI 检查需要项目目录：", "AI 검사에는 프로젝트 디렉터리가 필요합니다: "],
    ["立即运行失败：", "지금 실행 실패: "],
    ["自动化列表获取失败：", "자동화 목록 가져오기 실패: "],
  ],
  ja: [
    ["创建工作流会话失败：", "ワークフローセッションの作成に失敗しました："],
    ["跟进工作流启动失败：", "フォローアップワークフローの起動に失敗しました："],
    ["A/B 对照创建失败：", "A/B 比較の作成に失敗しました："],
    ["AI 检查需要项目目录：", "AI チェックにはプロジェクトディレクトリが必要です："],
    ["立即运行失败：", "今すぐ実行に失敗しました："],
    ["自动化列表获取失败：", "自動化一覧の取得に失敗しました："],
  ],
};
