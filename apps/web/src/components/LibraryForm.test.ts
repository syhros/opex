import { describe, expect, it } from 'vitest';
import { examplePath } from './LibraryForm';

describe('examplePath (folder placeholder in the server’s own path style)', () => {
  it('uses a Windows drive root as D:\\Films', () => {
    expect(examplePath('F:\\')).toBe('F:\\Films');
    expect(examplePath('d:')).toBe('d:\\Films');
  });
  it('uses a POSIX root as <root>/films', () => {
    expect(examplePath('/media')).toBe('/media/films');
    expect(examplePath('/srv/')).toBe('/srv/films');
  });
  it('falls back before the roots have loaded', () => {
    expect(examplePath(undefined)).toBe('/media/films');
  });
});
