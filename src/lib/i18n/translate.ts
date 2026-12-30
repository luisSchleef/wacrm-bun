import { createTranslator } from 'use-intl';
import {
  getActiveLocale,
  getMessagesForLocale,
  type AppLocale,
} from '@/i18n/catalogues';

/**
 * Translator for code that runs outside React — API route handlers,
 * validators shared by client and server, starter templates, and so on.
 * Components should use `useTranslations` from `use-intl`.
 */

export type TranslateValues = Record<string, string | number | Date>;
export type Translate = (key: string, values?: TranslateValues) => string;

const translatorCache = new Map<string, Translate>();

/**
 * Returns a `t(key, values)` bound to `namespace` (e.g. `'Api'`,
 * `'Validation.flows'`). Messages use ICU syntax like the rest of the
 * catalogue; literal WhatsApp `{{1}}` must be passed in as a value.
 */
export function getT(namespace: string): Translate {
  return (key, values) => {
    const locale: AppLocale = getActiveLocale();
    const cacheKey = `${locale}:${namespace}`;
    let t = translatorCache.get(cacheKey);
    if (!t) {
      const raw = createTranslator({
        locale,
        messages: getMessagesForLocale(locale),
        namespace: namespace as never,
      }) as unknown as (k: string, v?: TranslateValues) => string;
      t = (k, v) => raw(k, v);
      translatorCache.set(cacheKey, t);
    }
    return t(key, values);
  };
}
