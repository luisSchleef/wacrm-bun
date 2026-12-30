import { describe, expect, it } from 'bun:test';
import { BRAND_ICON_SVG, renderSpaHtml } from './html';

describe('server/html', () => {
  const manifest = {
    js: '/assets/app-abc123.js',
    css: '/assets/app-def456.css',
  };

  it('renders SPA shell with locale, theme boot script, favicon, and assets', () => {
    const html = renderSpaHtml({
      manifest,
      locale: 'es',
      pathname: '/login',
      siteUrl: 'https://crm.example.com',
    });
    expect(html).toContain('<html lang="es"');
    expect(html).toContain('data-theme="violet"');
    expect(html).toContain('data-mode="dark"');
    expect(html).toContain('wacrm.theme');
    expect(html).toContain('wacrm.mode');
    expect(html).toContain('href="/assets/app-def456.css"');
    expect(html).toContain('src="/assets/app-abc123.js"');
    expect(html).toContain('href="/icon"');
    expect(html).toContain('window.__WACRM_CONFIG__=');
    expect(html).not.toContain('name="referrer"');
  });

  it('emits no-referrer meta tag on /join/* invite pages', () => {
    const html = renderSpaHtml({
      manifest,
      locale: 'en',
      pathname: '/join/secret-token',
    });
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
  });

  it('escapes closing script sequences in embedded config', () => {
    const html = renderSpaHtml({
      manifest,
      locale: 'en',
      pathname: '/login',
      siteUrl: '</script><script>alert(1)</script>',
    });
    expect(html).not.toContain('</script><script>alert(1)');
    expect(html).toContain('\\u003c/script>');
  });

  it('provides a valid SVG brand icon', () => {
    expect(BRAND_ICON_SVG).toContain('<svg');
    expect(BRAND_ICON_SVG).toContain('#7c3aed');
  });
});
