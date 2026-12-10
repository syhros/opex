import { describe, expect, it } from 'vitest';
import { safeHref } from './safeHref';

describe('safeHref', () => {
  it('keeps plain web links', () => {
    expect(safeHref('https://anilist.co/anime/1')).toBe('https://anilist.co/anime/1');
    expect(safeHref('http://indexer.example/details/5')).toBe('http://indexer.example/details/5');
  });
  it('drops anything that could run script or isn’t a full web address', () => {
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', '/relative', '', null, undefined]) {
      expect(safeHref(bad), String(bad)).toBeUndefined();
    }
  });
});
