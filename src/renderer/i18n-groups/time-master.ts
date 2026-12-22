import type { NoticePrefixGroup } from "./types";

/**
 * 套餐路由通知前缀（store / suggestLaunchRoute 的 pushAppNotice）。
 * 前缀 = 首个「：」前的固定文案；余部（引导语）走词典递归翻译。
 */
export const timeMasterNoticePrefixes: NoticePrefixGroup = {
  en: [
    ["AI 编排需要项目目录：", "AI planning needs a project directory: "],
    ["未找到绑定该套餐的内核：", "No agent is bound to this plan: "],
    ["套餐路由：", "Plan routing: "],
  ],
  "zh-TW": [
    ["AI 编排需要项目目录：", "AI 編排需要專案目錄："],
    ["未找到绑定该套餐的内核：", "找不到綁定該套餐的核心："],
    ["套餐路由：", "套餐路由："],
  ],
  fr: [
    ["AI 编排需要项目目录：", "La planification IA nécessite un répertoire de projet : "],
    ["未找到绑定该套餐的内核：", "Aucun agent n'est lié à ce forfait : "],
    ["套餐路由：", "Routage forfait : "],
  ],
  de: [
    ["AI 编排需要项目目录：", "KI-Planung benötigt ein Projektverzeichnis: "],
    ["未找到绑定该套餐的内核：", "Kein Agent an dieses Paket gebunden: "],
    ["套餐路由：", "Paket-Routing: "],
  ],
  es: [
    ["AI 编排需要项目目录：", "La planificación con IA necesita un directorio de proyecto: "],
    ["未找到绑定该套餐的内核：", "Ningún agente está vinculado a este plan: "],
    ["套餐路由：", "Enrutado de plan: "],
  ],
  ko: [
    ["AI 编排需要项目目录：", "AI 계획에는 프로젝트 디렉터리가 필요합니다: "],
    ["未找到绑定该套餐的内核：", "이 요금제에 바인딩된 에이전트가 없습니다: "],
    ["套餐路由：", "요금제 라우팅: "],
  ],
  ja: [
    ["AI 编排需要项目目录：", "AI プランニングにはプロジェクトディレクトリが必要です："],
    ["未找到绑定该套餐的内核：", "このプランにバインドされたエージェントがありません："],
    ["套餐路由：", "プランルーティング："],
  ],
};
