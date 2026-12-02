/** Reading CHANGELOG.md (bundled with the web app) for "What's new". */

export interface ChangelogEntry {
  version: string;
  /** The entry's Markdown, without its "## [x.y.z]" heading. */
  body: string;
}

/** The released versions in a Keep a Changelog file, newest first ("Unreleased" left out). */
export function parseChangelog(md: string): ChangelogEntry[] {
  const out: ChangelogEntry[] = [];
  const parts = md.split(/^## /m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const head = (nl < 0 ? part : part.slice(0, nl)).trim();
    const m = /^\[?v?(\d+\.\d+\.\d+[^\]\s]*)\]?/.exec(head);
    if (!m) continue;
    out.push({ version: m[1]!, body: (nl < 0 ? '' : part.slice(nl + 1)).trim() });
  }
  return out;
}

/** The entries after `from` up to and including `to` (what changed since you last looked). */
export function entriesBetween(entries: ChangelogEntry[], from: string, to: string, compare: (a: string, b: string) => number): ChangelogEntry[] {
  return entries.filter((e) => compare(e.version, from) > 0 && compare(e.version, to) <= 0);
}

export type NoteBlock = { kind: 'heading'; text: string } | { kind: 'item'; text: string } | { kind: 'para'; text: string };

/** Just enough Markdown for release notes: ### headings, "- " items (with wrapped lines), paragraphs. */
export function noteBlocks(body: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      blocks.push({ kind: 'para', text: '' });
      continue;
    }
    const h = /^#{3,6}\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ kind: 'heading', text: h[1]!.trim() });
      continue;
    }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) {
      blocks.push({ kind: 'item', text: item[1]!.trim() });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last && (last.kind === 'item' || (last.kind === 'para' && last.text))) last.text += ` ${line.trim()}`;
    else blocks.push({ kind: 'para', text: line.trim() });
  }
  return blocks.filter((b) => b.text).map((b) => ({ ...b, text: b.text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1') }));
}
