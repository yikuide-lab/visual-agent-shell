import type { NoticePrefixGroup } from "./types";

/**
 * 终端 / 打开动作 / 窗口控制通知（store.ts pushAppNotice，多为 preload 桥缺失的降级提示）。
 * 同一组内各语言的条目顺序必须一致（noticePrefixSources 按序合并做跨语言校验）。
 */
export const shellNoticePrefixes: NoticePrefixGroup = {
  en: [
    ["内置终端不可用：", "Integrated terminal unavailable: "],
    ["外部终端不可用：", "External terminal unavailable: "],
    ["打开外部终端失败：", "Failed to open external terminal: "],
    ["打开目录失败：", "Failed to open directory: "],
    ["打开链接失败：", "Failed to open link: "],
    ["文件浏览器打开不可用：", "Reveal in file manager unavailable: "],
    ["浏览器打开不可用：", "Opening in browser unavailable: "],
    ["窗口控制不可用：", "Window controls unavailable: "],
  ],
  "zh-TW": [
    ["内置终端不可用：", "內建終端機不可用："],
    ["外部终端不可用：", "外部終端機不可用："],
    ["打开外部终端失败：", "開啟外部終端機失敗："],
    ["打开目录失败：", "開啟目錄失敗："],
    ["打开链接失败：", "開啟連結失敗："],
    ["文件浏览器打开不可用：", "檔案管理員開啟不可用："],
    ["浏览器打开不可用：", "瀏覽器開啟不可用："],
    ["窗口控制不可用：", "視窗控制不可用："],
  ],
  fr: [
    ["内置终端不可用：", "Terminal intégré indisponible : "],
    ["外部终端不可用：", "Terminal externe indisponible : "],
    ["打开外部终端失败：", "Échec de l'ouverture du terminal externe : "],
    ["打开目录失败：", "Échec de l'ouverture du répertoire : "],
    ["打开链接失败：", "Échec de l'ouverture du lien : "],
    ["文件浏览器打开不可用：", "Ouverture dans le gestionnaire de fichiers indisponible : "],
    ["浏览器打开不可用：", "Ouverture dans le navigateur indisponible : "],
    ["窗口控制不可用：", "Commandes de fenêtre indisponibles : "],
  ],
  de: [
    ["内置终端不可用：", "Integriertes Terminal nicht verfügbar: "],
    ["外部终端不可用：", "Externes Terminal nicht verfügbar: "],
    ["打开外部终端失败：", "Externes Terminal konnte nicht geöffnet werden: "],
    ["打开目录失败：", "Verzeichnis konnte nicht geöffnet werden: "],
    ["打开链接失败：", "Link konnte nicht geöffnet werden: "],
    ["文件浏览器打开不可用：", "Öffnen im Dateimanager nicht verfügbar: "],
    ["浏览器打开不可用：", "Öffnen im Browser nicht verfügbar: "],
    ["窗口控制不可用：", "Fenstersteuerung nicht verfügbar: "],
  ],
  es: [
    ["内置终端不可用：", "Terminal integrado no disponible: "],
    ["外部终端不可用：", "Terminal externo no disponible: "],
    ["打开外部终端失败：", "Error al abrir el terminal externo: "],
    ["打开目录失败：", "Error al abrir el directorio: "],
    ["打开链接失败：", "Error al abrir el enlace: "],
    ["文件浏览器打开不可用：", "Apertura en el gestor de archivos no disponible: "],
    ["浏览器打开不可用：", "Apertura en el navegador no disponible: "],
    ["窗口控制不可用：", "Control de ventana no disponible: "],
  ],
  ko: [
    ["内置终端不可用：", "내장 터미널을 사용할 수 없음: "],
    ["外部终端不可用：", "외부 터미널을 사용할 수 없음: "],
    ["打开外部终端失败：", "외부 터미널 열기 실패: "],
    ["打开目录失败：", "디렉터리 열기 실패: "],
    ["打开链接失败：", "링크 열기 실패: "],
    ["文件浏览器打开不可用：", "파일 관리자에서 열기를 사용할 수 없음: "],
    ["浏览器打开不可用：", "브라우저에서 열기를 사용할 수 없음: "],
    ["窗口控制不可用：", "창 제어를 사용할 수 없음: "],
  ],
  ja: [
    ["内置终端不可用：", "内蔵ターミナルを利用できません："],
    ["外部终端不可用：", "外部ターミナルを利用できません："],
    ["打开外部终端失败：", "外部ターミナルを開けませんでした："],
    ["打开目录失败：", "ディレクトリを開けませんでした："],
    ["打开链接失败：", "リンクを開けませんでした："],
    ["文件浏览器打开不可用：", "ファイルマネージャーで開く機能を利用できません："],
    ["浏览器打开不可用：", "ブラウザーで開く機能を利用できません："],
    ["窗口控制不可用：", "ウィンドウ制御を利用できません："],
  ],
};
