import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, setToken, timeAgo } from './api.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  setToken(null);
});

describe('timeAgo', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  it('describes how long ago something happened', () => {
    expect(timeAgo('2026-12-03T11:59:30Z', now)).toBe('just now');
    expect(timeAgo('2026-12-03T11:45:00Z', now)).toBe('15 min ago');
    expect(timeAgo('2026-12-03T09:00:00Z', now)).toBe('3 h ago');
    expect(timeAgo('2026-12-02T12:00:00Z', now)).toBe('1 day ago');
    expect(timeAgo('2026-11-28T12:00:00Z', now)).toBe('5 days ago');
  });
});

describe('api client', () => {
  it('sends the agent token and turns API errors into ApiError', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Please sign in.' } }), { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    setToken('abc');
    const err = await api.me().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: 'unauthorized', message: 'Please sign in.' });
    expect(fetchMock.mock.calls[0]![1].headers.authorization).toBe('Bearer abc');
  });

  it('reports network failures clearly', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(api.info()).rejects.toMatchObject({ code: 'network' });
  });
});
