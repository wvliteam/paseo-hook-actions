import { createContext, useContext, type ReactNode } from "react";
import { builtinMessage, uiLocale, uiText, type MessageValues, type UiLocale } from "../shared/i18n";

const LocaleContext = createContext<UiLocale>("zh-CN");

/** Explicit per-surface context: concurrent plugin clients do not share mutable language state. */
export function UiLocaleProvider({ locale, children }: { locale?: string; children: ReactNode }) {
  return <LocaleContext.Provider value={uiLocale(locale)}>{children}</LocaleContext.Provider>;
}

export function useI18n() {
  const locale = useContext(LocaleContext);
  function tx(source: string, values?: MessageValues): string;
  function tx(source: string | undefined, values?: MessageValues): string | undefined;
  function tx(source: string | undefined, values?: MessageValues): string | undefined {
    return source === undefined ? undefined : uiText(source, locale, values);
  }
  return {
    locale,
    tx,
    builtin: (source: string) => builtinMessage(source, locale),
  };
}
