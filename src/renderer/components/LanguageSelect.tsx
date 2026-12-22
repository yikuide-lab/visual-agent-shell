import { useStore } from "../store";
import { LANGUAGES, useTranslation, type Language } from "../i18n";

/**
 * 紧凑语言切换：与 SettingsModal「显示语言」同一数据源（settings.ui.language）。
 * Welcome / StatusBar / 设置页共用，避免平行造一套 locale 逻辑。
 */
export function LanguageSelect({
  className = "select",
  testId,
}: {
  className?: string;
  testId?: string;
}) {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);

  if (!settings) return null;

  return (
    <select
      className={className}
      data-testid={testId}
      aria-label={t("显示语言")}
      title={t("显示语言")}
      value={settings.ui.language ?? "zh-CN"}
      onChange={(e) => {
        const language = e.target.value as Language;
        void updateSettings({ ui: { ...settings.ui, language } });
      }}
    >
      {LANGUAGES.map((language) => (
        <option key={language.id} value={language.id}>
          {language.label}
        </option>
      ))}
    </select>
  );
}
