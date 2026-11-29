import { describe, expect, it } from 'vitest';
import { onePerPerson } from './people';

describe('onePerPerson', () => {
  it('lists someone with two credits once, where they first appear', () => {
    const crew = [
      { personId: 7, name: 'Creator and director', job: 'Creator' },
      { personId: 3, name: 'Another creator', job: 'Creator' },
      { personId: 7, name: 'Creator and director', job: 'Director' },
    ];
    expect(onePerPerson(crew).map((p) => [p.personId, p.job])).toEqual([
      [7, 'Creator'],
      [3, 'Creator'],
    ]);
  });

  it('keeps everyone when nobody repeats', () => {
    expect(onePerPerson([{ personId: 1 }, { personId: 2 }])).toHaveLength(2);
  });
});
