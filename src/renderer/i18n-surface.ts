import type { Language } from "./i18n";

export const surfaceTranslations: Partial<Record<Language, Record<string, string>>> = {
  en: {
    "展示区域": "Display area",
    "全屏": "Full screen",
    "左侧停靠": "Dock left",
    "居中浮层": "Centered overlay",
    "右侧停靠": "Dock right",
  },
  "zh-TW": {
    "展示区域": "顯示區域",
    "全屏": "全螢幕",
    "左侧停靠": "停靠左側",
    "居中浮层": "置中浮層",
    "右侧停靠": "停靠右側",
  },
  fr: {
    "展示区域": "Zone d’affichage",
    "全屏": "Plein écran",
    "左侧停靠": "Ancrer à gauche",
    "居中浮层": "Fenêtre centrée",
    "右侧停靠": "Ancrer à droite",
  },
  de: {
    "展示区域": "Anzeigebereich",
    "全屏": "Vollbild",
    "左侧停靠": "Links andocken",
    "居中浮层": "Zentriertes Overlay",
    "右侧停靠": "Rechts andocken",
  },
  es: {
    "展示区域": "Área de visualización",
    "全屏": "Pantalla completa",
    "左侧停靠": "Anclar a la izquierda",
    "居中浮层": "Ventana centrada",
    "右侧停靠": "Anclar a la derecha",
  },
  ko: {
    "展示区域": "표시 영역",
    "全屏": "전체 화면",
    "左侧停靠": "왼쪽에 고정",
    "居中浮层": "가운데 팝업",
    "右侧停靠": "오른쪽에 고정",
  },
  ja: {
    "展示区域": "表示領域",
    "全屏": "全画面",
    "左侧停靠": "左にドッキング",
    "居中浮层": "中央オーバーレイ",
    "右侧停靠": "右にドッキング",
  },
};
