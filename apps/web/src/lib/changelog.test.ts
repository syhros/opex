import { describe, expect, it } from 'vitest';
import { compareVersions } from '@opex/shared';
import { entriesBetween, noteBlocks, parseChangelog } from './changelog';

const MD = `# Changelog

Intro.

## [Unreleased]

## [1.0.5]

### Updates
- Downloads in the background and
  installs when you choose.
- **What's new** after an update.

## [1.0.4]

### Fixed
- Subtitle timing on friends' servers.

## [1.0.3]

- Older.
`;

describe('changelog', () => {
  it('reads released versions, newest first, without Unreleased', () => {
    const e = parseChangelog(MD);
    expect(e.map((x) => x.version)).toEqual(['1.0.5', '1.0.4', '1.0.3']);
    expect(e[1]!.body).toBe('### Fixed\n- Subtitle timing on friends\' servers.');
  });

  it('picks what changed since the version you last saw', () => {
    const e = parseChangelog(MD);
    expect(entriesBetween(e, '1.0.3', '1.0.5', compareVersions).map((x) => x.version)).toEqual(['1.0.5', '1.0.4']);
    expect(entriesBetween(e, '1.0.5', '1.0.5', compareVersions)).toEqual([]);
  });

  it('turns notes into headings, items (joining wrapped lines) and paragraphs', () => {
    expect(noteBlocks(parseChangelog(MD)[0]!.body)).toEqual([
      { kind: 'heading', text: 'Updates' },
      { kind: 'item', text: 'Downloads in the background and installs when you choose.' },
      { kind: 'item', text: "What's new after an update." },
    ]);
  });
});
