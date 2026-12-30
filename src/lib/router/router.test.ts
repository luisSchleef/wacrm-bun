import { describe, expect, it } from 'bun:test';
import { matchAppRoute } from './index';

describe('lib/router — matchAppRoute', () => {
  it('matches static auth and dashboard routes', () => {
    expect(matchAppRoute('/login')?.pattern).toBe('/login');
    expect(matchAppRoute('/signup')?.pattern).toBe('/signup');
    expect(matchAppRoute('/forgot-password')?.pattern).toBe('/forgot-password');
    expect(matchAppRoute('/reset-password')?.pattern).toBe('/reset-password');
    expect(matchAppRoute('/dashboard')?.pattern).toBe('/dashboard');
    expect(matchAppRoute('/inbox')?.pattern).toBe('/inbox');
    expect(matchAppRoute('/settings')?.pattern).toBe('/settings');
  });

  it('prefers /broadcasts/new and /automations/new over dynamic :id routes', () => {
    expect(matchAppRoute('/broadcasts/new')).toEqual({
      pattern: '/broadcasts/new',
      params: {},
    });
    expect(matchAppRoute('/automations/new')).toEqual({
      pattern: '/automations/new',
      params: {},
    });
  });

  it('extracts dynamic params for deep links', () => {
    expect(matchAppRoute('/join/tok_abc123')).toEqual({
      pattern: '/join/:token',
      params: { token: 'tok_abc123' },
    });
    expect(matchAppRoute('/broadcasts/bc-42')).toEqual({
      pattern: '/broadcasts/:id',
      params: { id: 'bc-42' },
    });
    expect(matchAppRoute('/automations/auto-7/edit')).toEqual({
      pattern: '/automations/:id/edit',
      params: { id: 'auto-7' },
    });
    expect(matchAppRoute('/automations/auto-7/logs')).toEqual({
      pattern: '/automations/:id/logs',
      params: { id: 'auto-7' },
    });
    expect(matchAppRoute('/flows/fl-9')).toEqual({
      pattern: '/flows/:id',
      params: { id: 'fl-9' },
    });
    expect(matchAppRoute('/flows/fl-9/runs')).toEqual({
      pattern: '/flows/:id/runs',
      params: { id: 'fl-9' },
    });
  });

  it('returns null for unknown paths', () => {
    expect(matchAppRoute('/does-not-exist')).toBeNull();
    expect(matchAppRoute('/api/health')).toBeNull();
  });
});
