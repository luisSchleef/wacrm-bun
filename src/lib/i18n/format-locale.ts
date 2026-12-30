// The locale numbers and money are written in. Resolves from the active
// browser config (injected by the server from NEXT_PUBLIC_APP_LOCALE) or
// process.env.NEXT_PUBLIC_APP_LOCALE; unset keeps the runtime default.
const BY_APP_LOCALE: Record<string, string> = {
  pt: 'pt-BR',
  en: 'en-US',
  es: 'es',
  ko: 'ko-KR',
};

function readRawAppLocale(): string {
  if (typeof window !== 'undefined' && window.__WACRM_CONFIG__?.locale) {
    return window.__WACRM_CONFIG__.locale;
  }
  if (typeof process !== 'undefined') {
    return process.env.NEXT_PUBLIC_APP_LOCALE ?? '';
  }
  return '';
}

export const APP_FORMAT_LOCALE: string | undefined =
  BY_APP_LOCALE[readRawAppLocale()];
