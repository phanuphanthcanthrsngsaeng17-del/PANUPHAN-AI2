import { useTranslation } from "react-i18next";
import { I18nKey } from "#/i18n/declaration";

/** The v0 wordmark, sized like the project page's other section marks. */
export function V0Mark() {
  const { t } = useTranslation("openhands");
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center rounded border border-control px-1 py-0.5 font-mono text-xs font-semibold leading-none text-foreground"
    >
      {t(I18nKey.V0$TITLE)}
    </span>
  );
}
