import type { Language } from "./i18n";

/**
 * 设置「内核」页：未安装不可启用、打开内核主页。
 * 键为简体中文源文案。独立成文件，避免与使用帮助词典同时改 i18n.ts 正文时互相覆盖。
 */
const EN: Record<string, string> = {
  "未安装，无法启用": "Not installed, so it cannot be enabled",
  "打开主页": "Open homepage",
};

const ZH_TW: Record<string, string> = {
  "未安装，无法启用": "未安裝，無法啟用",
  "打开主页": "開啟主頁",
};

const FR: Record<string, string> = {
  "未安装，无法启用": "Non installé, impossible à activer",
  "打开主页": "Ouvrir la page d'accueil",
};

const DE: Record<string, string> = {
  "未安装，无法启用": "Nicht installiert und kann nicht aktiviert werden",
  "打开主页": "Startseite öffnen",
};

const ES: Record<string, string> = {
  "未安装，无法启用": "No instalado; no se puede activar",
  "打开主页": "Abrir la página de inicio",
};

const KO: Record<string, string> = {
  "未安装，无法启用": "설치되지 않아 켤 수 없습니다",
  "打开主页": "홈페이지 열기",
};

const JA: Record<string, string> = {
  "未安装，无法启用": "未インストールのため有効にできません",
  "打开主页": "ホームページを開く",
};

function assertSameKeys(name: string, dict: Record<string, string>): void {
  const enKeys = Object.keys(EN).sort();
  const keys = Object.keys(dict).sort();
  if (enKeys.length !== keys.length || enKeys.some((k, i) => k !== keys[i])) {
    const missing = enKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in EN));
    throw new Error(
      `i18n-kernel-settings ${name} key mismatch; missing=${missing.join("|")} extra=${extra.join("|")}`,
    );
  }
}

assertSameKeys("zh-TW", ZH_TW);
assertSameKeys("fr", FR);
assertSameKeys("de", DE);
assertSameKeys("es", ES);
assertSameKeys("ko", KO);
assertSameKeys("ja", JA);

export const kernelSettingsTranslations: Partial<Record<Language, Record<string, string>>> = {
  en: EN,
  "zh-TW": ZH_TW,
  fr: FR,
  de: DE,
  es: ES,
  ko: KO,
  ja: JA,
};
