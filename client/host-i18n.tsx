import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import type { ReactNode } from "react";
import { uiMessageKey, uiResources } from "../shared/i18n";
import { UiLocaleProvider } from "./i18n";

export const messages = defineTranslations({ resources: uiResources() });
export const message = (source: string) => messages.message(uiMessageKey(source), { count: 0 });

/** Uses the public @getpaseo/plugin 0.17.4 hook, including its live app-language subscription. */
export function HostI18n({ children }: { children: ReactNode }) {
  const { locale } = useTranslation(messages);
  return <UiLocaleProvider locale={locale}>{children}</UiLocaleProvider>;
}
