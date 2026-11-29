import { describe, expect, it } from 'vitest';
import { scopeTarget } from '@/components/ScopedLink';
import { scopeFromPath, scopedApiPath, scopedImagePath } from './serverScope';

describe('server scope', () => {
  it('reads a friend’s server from /s/<id>/ paths only', () => {
    expect(scopeFromPath('/s/3/movie/9')).toBe(3);
    expect(scopeFromPath('/s/12')).toBe(12);
    expect(scopeFromPath('/settings')).toBeNull();
    expect(scopeFromPath('/search')).toBeNull();
    expect(scopeFromPath('/s/x/movie/9')).toBeNull();
  });

  it('sends library calls to the friend’s server and keeps personal ones local', () => {
    const remote = ['/api/home', '/api/libraries', '/api/libraries/2/items?sort=title', '/api/items/9', '/api/items/9/episodes?season=1', '/api/people/4', '/api/search?q=x', '/api/continue', '/api/progress', '/api/playback/sessions', '/api/items/9/watched'];
    for (const p of remote) expect(scopedApiPath(p, 3), p).toBe(`/api/remote/3${p.slice(4)}`);
    const local = ['/api/auth/me', '/api/me/prefs', '/api/watchlist', '/api/playlists', '/api/search/recent', '/api/admin/users', '/api/friends/servers', '/api/events', '/api/items/9/subtitles', '/api/downloads'];
    for (const p of local) expect(scopedApiPath(p, 3), p).toBe(p);
    expect(scopedApiPath('/api/home', null)).toBe('/api/home');
  });

  it('fetches a friend’s artwork through the proxy', () => {
    expect(scopedImagePath('/img/5?w=320&f=webp', 2)).toBe('/api/remote/2/img/5?w=320&f=webp');
    expect(scopedImagePath('/img/5?w=320&f=webp', null)).toBe('/img/5?w=320&f=webp');
  });

  it('re-targets library page links at the friend’s copy of the route', () => {
    expect(scopeTarget({ to: '/movie/$id', params: { id: '9' } }, 3)).toEqual({ to: '/s/$serverId/movie/$id', params: { id: '9', serverId: '3' } });
    expect(scopeTarget({ to: '/' }, 3)).toEqual({ to: '/s/$serverId', params: { serverId: '3' } });
    expect(scopeTarget({ to: '/settings' }, 3)).toEqual({ to: '/settings' });
    expect(scopeTarget({ to: '/movie/$id', params: { id: '9' } }, null)).toEqual({ to: '/movie/$id', params: { id: '9' } });
  });
});
