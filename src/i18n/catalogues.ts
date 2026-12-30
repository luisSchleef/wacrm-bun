import enMessages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import koMessages from '../../messages/ko.json';
import ptMessages from '../../messages/pt.json';

export const SUPPORTED_LOCALES = ['en', 'pt', 'es', 'ko'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export type MessageCatalogue = Record<string, unknown>;

export const MESSAGE_CATALOGUES: Record<AppLocale, MessageCatalogue> = {
  en: enMessages as MessageCatalogue,
  pt: ptMessages as MessageCatalogue,
  es: esMessages as MessageCatalogue,
  ko: koMessages as MessageCatalogue,
};

export function resolveLocale(raw: string | undefined | null): AppLocale {
  if (raw && (SUPPORTED_LOCALES as readonly string[]).includes(raw)) {
    return raw as AppLocale;
  }
  return 'en';
}

declare global {
  interface Window {
    __WACRM_CONFIG__?: {
      locale?: string;
      siteUrl?: string;
    };
  }
}

export function getActiveLocale(): AppLocale {
  if (typeof window !== 'undefined' && window.__WACRM_CONFIG__?.locale) {
    return resolveLocale(window.__WACRM_CONFIG__.locale);
  }
  const envLocale =
    typeof process !== 'undefined'
      ? process.env.NEXT_PUBLIC_APP_LOCALE
      : undefined;
  return resolveLocale(envLocale);
}

export function getMessagesForLocale(locale: AppLocale): MessageCatalogue {
  return MESSAGE_CATALOGUES[locale] ?? MESSAGE_CATALOGUES.en;
}
