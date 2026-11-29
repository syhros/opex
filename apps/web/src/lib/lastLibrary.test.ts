import { describe, expect, it } from 'vitest';
import { pickLibrary } from './lastLibrary';

const libs = [{ id: 1 }, { id: 3 }, { id: 4 }];

describe('pickLibrary', () => {
  it('opens the library last viewed on this device', () => {
    expect(pickLibrary(libs, 4)).toEqual({ id: 4 });
  });
  it('falls back to the first library when nothing is stored or it was deleted', () => {
    expect(pickLibrary(libs, null)).toEqual({ id: 1 });
    expect(pickLibrary(libs, 99)).toEqual({ id: 1 });
  });
  it('returns nothing while libraries load or when there are none', () => {
    expect(pickLibrary(undefined, 3)).toBeUndefined();
    expect(pickLibrary([], 3)).toBeUndefined();
  });
});
