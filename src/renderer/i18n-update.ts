import type { Language } from "./i18n";

/**
 * 设置「关于 / 版本更新」词条。键为简体中文源文案。
 */
const EN: Record<string, string> = {
  "关于": "About",
  "应用版本与更新通道（经 AWF 平台发布）。": "App version and update channel (published via AWF).",
  "当前版本": "Current version",
  "本机已安装的 Visual Agent Shell 版本。": "Installed Visual Agent Shell version.",
  "检查更新": "Check for updates",
  "正在检查…": "Checking…",
  "已是最新版本": "You are up to date",
  "发现新版本 {0}": "Update available: {0}",
  "需要更新到 {0}（强制）": "Update required: {0} (forced)",
  "平台尚未发布版本信息": "No release published on the platform yet",
  "检查失败：{0}": "Check failed: {0}",
  "更新说明": "Release notes",
  "打开下载页": "Open download page",
  "查看详情": "View details",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "Uses the AWF base URL from settings. Checking for updates does not require sign-in.",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "Update {0} is available. See Settings → About for details and download.",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "Update {0} is required. Open Settings → About.",
  "新版本 {0}": "Update {0}",
  "需更新 {0}": "Update required {0}",
  "发布日期：{0}": "Released: {0}",
  "上次检查：{0}": "Last checked: {0}",
  "点击打开设置 → 关于 查看并下载": "Click to open Settings → About to view and download",
};

const ZH_TW: Record<string, string> = {
  "关于": "關於",
  "应用版本与更新通道（经 AWF 平台发布）。": "應用程式版本與更新通道（經 AWF 平台發佈）。",
  "当前版本": "目前版本",
  "本机已安装的 Visual Agent Shell 版本。": "本機已安裝的 Visual Agent Shell 版本。",
  "检查更新": "檢查更新",
  "正在检查…": "正在檢查…",
  "已是最新版本": "已是最新版本",
  "发现新版本 {0}": "發現新版本 {0}",
  "需要更新到 {0}（强制）": "需要更新到 {0}（強制）",
  "平台尚未发布版本信息": "平台尚未發佈版本資訊",
  "检查失败：{0}": "檢查失敗：{0}",
  "更新说明": "更新說明",
  "打开下载页": "開啟下載頁",
  "查看详情": "查看詳情",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "AWF 平台位址來自設定中的連線設定；檢查更新無需登入。",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "發現新版本 {0}，可在設定 → 關於 中查看與下載。",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "需要更新到 {0}（強制），請開啟設定 → 關於。",
  "新版本 {0}": "新版本 {0}",
  "需更新 {0}": "需更新 {0}",
  "发布日期：{0}": "發佈日期：{0}",
  "上次检查：{0}": "上次檢查：{0}",
  "点击打开设置 → 关于 查看并下载": "點擊開啟設定 → 關於 查看與下載",
};

const FR: Record<string, string> = {
  "关于": "À propos",
  "应用版本与更新通道（经 AWF 平台发布）。": "Version de l'app et canal de mise à jour (via AWF).",
  "当前版本": "Version actuelle",
  "本机已安装的 Visual Agent Shell 版本。": "Version installée de Visual Agent Shell.",
  "检查更新": "Vérifier les mises à jour",
  "正在检查…": "Vérification…",
  "已是最新版本": "À jour",
  "发现新版本 {0}": "Mise à jour disponible : {0}",
  "需要更新到 {0}（强制）": "Mise à jour requise : {0} (obligatoire)",
  "平台尚未发布版本信息": "Aucune version publiée sur la plateforme",
  "检查失败：{0}": "Échec de la vérification : {0}",
  "更新说明": "Notes de version",
  "打开下载页": "Ouvrir la page de téléchargement",
  "查看详情": "Voir les détails",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "Utilise l'URL AWF des paramètres. Aucune connexion requise.",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "Mise à jour {0} disponible. Voir Paramètres → À propos.",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "Mise à jour {0} requise. Ouvrez Paramètres → À propos.",
  "新版本 {0}": "Mise à jour {0}",
  "需更新 {0}": "Mise à jour requise {0}",
  "发布日期：{0}": "Publié le : {0}",
  "上次检查：{0}": "Dernière vérification : {0}",
  "点击打开设置 → 关于 查看并下载": "Cliquer pour ouvrir Paramètres → À propos",
};

const DE: Record<string, string> = {
  "关于": "Info",
  "应用版本与更新通道（经 AWF 平台发布）。": "App-Version und Update-Kanal (über AWF).",
  "当前版本": "Aktuelle Version",
  "本机已安装的 Visual Agent Shell 版本。": "Installierte Visual-Agent-Shell-Version.",
  "检查更新": "Nach Updates suchen",
  "正在检查…": "Wird geprüft…",
  "已是最新版本": "Aktuell",
  "发现新版本 {0}": "Update verfügbar: {0}",
  "需要更新到 {0}（强制）": "Update erforderlich: {0} (verpflichtend)",
  "平台尚未发布版本信息": "Noch keine Version auf der Plattform veröffentlicht",
  "检查失败：{0}": "Prüfung fehlgeschlagen: {0}",
  "更新说明": "Versionshinweise",
  "打开下载页": "Downloadseite öffnen",
  "查看详情": "Details anzeigen",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "Nutzt die AWF-Basis-URL aus den Einstellungen. Keine Anmeldung nötig.",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "Update {0} verfügbar. Siehe Einstellungen → Info.",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "Update {0} erforderlich. Öffnen Sie Einstellungen → Info.",
  "新版本 {0}": "Update {0}",
  "需更新 {0}": "Update nötig {0}",
  "发布日期：{0}": "Veröffentlicht: {0}",
  "上次检查：{0}": "Zuletzt geprüft: {0}",
  "点击打开设置 → 关于 查看并下载": "Klicken für Einstellungen → Info",
};

const ES: Record<string, string> = {
  "关于": "Acerca de",
  "应用版本与更新通道（经 AWF 平台发布）。": "Versión de la app y canal de actualización (vía AWF).",
  "当前版本": "Versión actual",
  "本机已安装的 Visual Agent Shell 版本。": "Versión instalada de Visual Agent Shell.",
  "检查更新": "Buscar actualizaciones",
  "正在检查…": "Comprobando…",
  "已是最新版本": "Está actualizado",
  "发现新版本 {0}": "Actualización disponible: {0}",
  "需要更新到 {0}（强制）": "Actualización requerida: {0} (obligatoria)",
  "平台尚未发布版本信息": "Aún no hay versión publicada en la plataforma",
  "检查失败：{0}": "Error al comprobar: {0}",
  "更新说明": "Notas de la versión",
  "打开下载页": "Abrir página de descarga",
  "查看详情": "Ver detalles",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "Usa la URL base de AWF de la configuración. No requiere iniciar sesión.",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "Actualización {0} disponible. Ve a Ajustes → Acerca de.",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "Se requiere la actualización {0}. Abre Ajustes → Acerca de.",
  "新版本 {0}": "Nueva versión {0}",
  "需更新 {0}": "Actualización {0}",
  "发布日期：{0}": "Publicado: {0}",
  "上次检查：{0}": "Última comprobación: {0}",
  "点击打开设置 → 关于 查看并下载": "Haz clic para abrir Ajustes → Acerca de",
};

const KO: Record<string, string> = {
  "关于": "정보",
  "应用版本与更新通道（经 AWF 平台发布）。": "앱 버전 및 업데이트 채널(AWF 게시).",
  "当前版本": "현재 버전",
  "本机已安装的 Visual Agent Shell 版本。": "설치된 Visual Agent Shell 버전.",
  "检查更新": "업데이트 확인",
  "正在检查…": "확인 중…",
  "已是最新版本": "최신 버전입니다",
  "发现新版本 {0}": "새 버전 있음: {0}",
  "需要更新到 {0}（强制）": "필수 업데이트: {0}",
  "平台尚未发布版本信息": "플랫폼에 게시된 버전이 없습니다",
  "检查失败：{0}": "확인 실패: {0}",
  "更新说明": "릴리스 노트",
  "打开下载页": "다운로드 페이지 열기",
  "查看详情": "자세히 보기",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "설정의 AWF 주소를 사용합니다. 로그인 불필요.",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "새 버전 {0} 사용 가능. 설정 → 정보에서 확인하세요.",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "필수 업데이트 {0}. 설정 → 정보를 여세요.",
  "新版本 {0}": "새 버전 {0}",
  "需更新 {0}": "필수 업데이트 {0}",
  "发布日期：{0}": "출시일: {0}",
  "上次检查：{0}": "마지막 확인: {0}",
  "点击打开设置 → 关于 查看并下载": "클릭하여 설정 → 정보 열기",
};

const JA: Record<string, string> = {
  "关于": "バージョン情報",
  "应用版本与更新通道（经 AWF 平台发布）。": "アプリのバージョンと更新チャネル（AWF 経由）。",
  "当前版本": "現在のバージョン",
  "本机已安装的 Visual Agent Shell 版本。": "インストール済みの Visual Agent Shell バージョン。",
  "检查更新": "更新を確認",
  "正在检查…": "確認中…",
  "已是最新版本": "最新です",
  "发现新版本 {0}": "新しいバージョンがあります: {0}",
  "需要更新到 {0}（强制）": "必須アップデート: {0}",
  "平台尚未发布版本信息": "プラットフォームに公開されたバージョンがありません",
  "检查失败：{0}": "確認に失敗しました: {0}",
  "更新说明": "リリースノート",
  "打开下载页": "ダウンロードページを開く",
  "查看详情": "詳細を見る",
  "AWF 平台地址来自设置中的连接配置；检查更新无需登录。":
    "設定の AWF ベース URL を使います。ログイン不要です。",
  "发现新版本 {0}，可在设置 → 关于 中查看与下载。":
    "新しいバージョン {0} があります。設定 → バージョン情報を確認してください。",
  "需要更新到 {0}（强制），请打开设置 → 关于。":
    "必須アップデート {0}。設定 → バージョン情報を開いてください。",
  "新版本 {0}": "新バージョン {0}",
  "需更新 {0}": "必須更新 {0}",
  "发布日期：{0}": "公開日: {0}",
  "上次检查：{0}": "最終確認: {0}",
  "点击打开设置 → 关于 查看并下载": "クリックして設定 → バージョン情報を開く",
};

function assertSameKeys(name: string, dict: Record<string, string>): void {
  const enKeys = Object.keys(EN).sort();
  const keys = Object.keys(dict).sort();
  if (enKeys.length !== keys.length || enKeys.some((k, i) => k !== keys[i])) {
    const missing = enKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in EN));
    throw new Error(`i18n-update ${name} key mismatch; missing=${missing.join("|")} extra=${extra.join("|")}`);
  }
}

assertSameKeys("zh-TW", ZH_TW);
assertSameKeys("fr", FR);
assertSameKeys("de", DE);
assertSameKeys("es", ES);
assertSameKeys("ko", KO);
assertSameKeys("ja", JA);

export const updateTranslations: Partial<Record<Language, Record<string, string>>> = {
  en: EN,
  "zh-TW": ZH_TW,
  fr: FR,
  de: DE,
  es: ES,
  ko: KO,
  ja: JA,
};
