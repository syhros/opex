import type { Library } from '@opex/shared';
import { describe, expect, it } from 'vitest';
import { libraryAccessLabel } from './UsersPanel';

const libs = [
  { id: 1, name: 'Films' },
  { id: 2, name: 'TV' },
] as Library[];

describe('libraryAccessLabel', () => {
  it('names the libraries a user can see', () => {
    expect(libraryAccessLabel(null, libs)).toBe('All libraries');
    expect(libraryAccessLabel([2], libs)).toBe('TV');
    expect(libraryAccessLabel([1, 2], libs)).toBe('Films, TV');
  });
  it('says so when there are none (including libraries that were deleted)', () => {
    expect(libraryAccessLabel([], libs)).toBe('No libraries');
    expect(libraryAccessLabel([99], libs)).toBe('No libraries');
  });
});
