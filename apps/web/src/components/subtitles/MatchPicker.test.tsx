import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MissingScanEntry, MissingScanStatus, SubtitleMatch } from '@opex/shared';
import { MatchPicker } from './SubtitleBits';

const match = (id: string): SubtitleMatch => ({ subtitleId: id, osFileId: Number(id.replace(/\D/g, '')) || 1, language: 'en', release: `rel-${id}`, downloads: 1200, rating: 8, hearingImpaired: false, machineTranslated: false, hashMatch: false });
const entry = (fileId: number, label: string, m: SubtitleMatch | null, season: number | null = null, ep: number | null = null): MissingScanEntry => ({
  fileId,
  itemId: fileId,
  label,
  seasonNumber: season,
  episodeNumber: ep,
  language: 'en',
  state: m ? 'found' : 'none',
  match: m,
  matches: m ? 3 : 0,
});

const status = (over: Partial<MissingScanStatus> = {}): MissingScanStatus => ({
  scope: 'all',
  state: 'done',
  total: 4,
  checked: 4,
  found: 3,
  startedAt: '2026-11-26T10:00:00.000Z',
  finishedAt: '2026-11-26T10:00:05.000Z',
  error: null,
  groups: [
    { key: 'movie:1', kind: 'movie', itemId: 1, title: 'Wolf Creek', year: 2005, poster: null, entries: [entry(1, 'Wolf Creek', match('s1'))] },
    { key: 'movie:2', kind: 'movie', itemId: 2, title: 'No Subs Film', year: 2001, poster: null, entries: [entry(2, 'No Subs Film', null)] },
    { key: 'show:3', kind: 'show', itemId: 3, title: 'Severance', year: 2022, poster: null, entries: [entry(3, 'S1 E1 · Good News', match('s3'), 1, 1), entry(4, 'S1 E2 · Half Loop', match('s4'), 1, 2)] },
  ],
  ...over,
});

const downloadButton = () => screen.getByTestId('download-picked');

describe('MatchPicker', () => {
  afterEach(cleanup);

  it('picks every match to start with, and Unselect all / Select all change that', () => {
    const onDownload = vi.fn();
    render(<MatchPicker status={status()} onDownload={onDownload} downloading={false} />);
    expect(downloadButton()).toHaveTextContent('Download 3 subtitles');
    // A file with nothing on OpenSubtitles can't be picked.
    expect(screen.getByRole('checkbox', { name: 'Download subtitles for No Subs Film' })).toBeDisabled();

    fireEvent.click(screen.getByTestId('unselect-all'));
    expect(downloadButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(downloadButton()).toHaveTextContent('Download 3 subtitles');

    // Untick one episode: the show reads "some picked" and the download leaves it out.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Download subtitles for S1 E2 · Half Loop' }));
    expect((screen.getByRole('checkbox', { name: 'Pick every episode of Severance' }) as HTMLInputElement).indeterminate).toBe(true);
    fireEvent.click(downloadButton());
    expect(onDownload).toHaveBeenCalledWith([expect.objectContaining({ fileId: 1 }), expect.objectContaining({ fileId: 3 })]);
  });

  it('shows what is already downloaded, and what was just sent, instead of offering them again', () => {
    const s = status();
    s.groups[0]!.entries[0]!.downloaded = true; // Wolf Creek
    render(<MatchPicker status={s} onDownload={() => undefined} downloading={false} />);
    expect(downloadButton()).toHaveTextContent('Download 2 subtitles');
    expect(screen.getByRole('checkbox', { name: 'Download subtitles for Wolf Creek' })).toBeDisabled();
    expect(screen.getAllByText('Downloaded').length).toBeGreaterThan(0);
    // Sending the picks takes them off the list until the server reports them downloaded.
    fireEvent.click(downloadButton());
    expect(downloadButton()).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Download subtitles for S1 E1 · Good News' })).toBeDisabled();
  });

  it('picks matches as a running search finds them, without re-picking ones you unticked', () => {
    const running = status({ state: 'running', checked: 1, found: 1 });
    running.groups = running.groups.map((g) => ({ ...g, entries: g.entries.map((e) => (e.fileId === 1 ? e : { ...e, state: 'pending' as const, match: null })) }));
    const { rerender } = render(<MatchPicker status={running} onDownload={() => undefined} downloading={false} />);
    expect(downloadButton()).toHaveTextContent('Download 1 subtitle');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Download subtitles for Wolf Creek' }));
    rerender(<MatchPicker status={status()} onDownload={() => undefined} downloading={false} />);
    // The two episodes found later are picked; Wolf Creek stays unticked.
    expect(downloadButton()).toHaveTextContent('Download 2 subtitles');
  });
});
