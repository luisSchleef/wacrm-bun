import {
  DEFAULT_MODE,
  DEFAULT_THEME,
  MODE_STORAGE_KEY,
  MODES,
  STORAGE_KEY,
  THEME_IDS,
} from '@/lib/themes';
import { getMessagesForLocale, type AppLocale } from '@/i18n/catalogues';

export interface ClientManifest {
  js: string;
  css: string;
}

export const BRAND_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#7c3aed"/><g transform="translate(6,6)" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" transform="scale(0.8333)"/></g></svg>`;

const THEME_BOOT_SCRIPT = `(function(){var d=document.documentElement;try{var tk=${JSON.stringify(STORAGE_KEY)},td=${JSON.stringify(DEFAULT_THEME)},ts=${JSON.stringify(THEME_IDS)},st=localStorage.getItem(tk);d.dataset.theme=ts.indexOf(st)!==-1?st:td;var mk=${JSON.stringify(MODE_STORAGE_KEY)},md=${JSON.stringify(DEFAULT_MODE)},ms=${JSON.stringify(MODES)},sm=localStorage.getItem(mk);d.dataset.mode=ms.indexOf(sm)!==-1?sm:md;}catch(_e){d.dataset.theme=${JSON.stringify(DEFAULT_THEME)};d.dataset.mode=${JSON.stringify(DEFAULT_MODE)};}})();`;

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export function renderSpaHtml(options: {
  manifest: ClientManifest;
  locale: AppLocale;
  pathname: string;
  siteUrl?: string;
}): string {
  const { manifest, locale, pathname, siteUrl = '' } = options;
  const messages = getMessagesForLocale(locale);
  const metadata = messages.Metadata as { description?: string } | undefined;
  const description =
    typeof metadata?.description === 'string'
      ? metadata.description
      : 'Self-hosted WhatsApp Business CRM';

  const referrerMeta = pathname.startsWith('/join/')
    ? '<meta name="referrer" content="no-referrer">'
    : '';

  const configJson = safeJsonForScript({ locale, siteUrl });

  return `<!DOCTYPE html>
<html lang="${escapeHtmlAttr(locale)}" data-theme="${DEFAULT_THEME}" data-mode="${DEFAULT_MODE}" class="h-full antialiased">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>wacrm</title>
<meta name="description" content="${escapeHtmlAttr(description)}">
<meta name="robots" content="noindex, nofollow, nocache">
<meta name="theme-color" content="#020617">
<meta name="color-scheme" content="dark light">
<meta name="format-detection" content="telephone=no, address=no, email=no">
${referrerMeta}
<link rel="icon" type="image/svg+xml" href="/icon">
<script>${THEME_BOOT_SCRIPT}window.__WACRM_CONFIG__=${configJson};</script>
<link rel="stylesheet" href="${escapeHtmlAttr(manifest.css)}">
</head>
<body class="bg-background text-foreground min-h-full font-sans">
<div id="root"></div>
<script type="module" src="${escapeHtmlAttr(manifest.js)}"></script>
</body>
</html>`;
}
