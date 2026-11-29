import type { ItemDetail, StreamInfo } from '@opex/shared';
import { channelLabel, hdrLabel } from '@opex/shared';
import { formatBitrate, formatBytes, formatDuration } from '@/lib/format';
import { Sheet } from '@/components/ui/Sheet';

function streamDetails(s: StreamInfo): string {
  const parts: (string | null | undefined)[] = [s.codecName, s.profile];
  if (s.type === 'video') {
    parts.push(s.width && s.height ? `${s.width}×${s.height}` : null, s.fps ? `${Math.round(s.fps * 100) / 100} fps` : null, s.bitDepth ? `${s.bitDepth}-bit` : null, hdrLabel(s.hdr));
  } else if (s.type === 'audio') {
    const ch = channelLabel(s.channels);
    // ffmpeg's layout often just repeats the channel label ("7.1", "stereo"); show it only when it adds something.
    const layout = s.channelLayout && s.channelLayout.toLowerCase() !== ch.toLowerCase() ? s.channelLayout : null;
    parts.push(s.languageName, ch, layout);
  } else {
    parts.push(s.languageName, s.isForced ? 'Forced' : null, s.isSdh ? 'SDH' : null, s.external ? 'External' : 'Embedded');
  }
  parts.push(s.bitrate ? formatBitrate(s.bitrate) : null, s.isDefault ? 'Default' : null);
  return parts.filter(Boolean).join(' · ');
}

export function MediaInfoSheet({ item, open, onOpenChange }: { item: ItemDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Media info" description={item.title} testId="media-info">
      {item.files.length === 0 ? <p className="text-fg-2">No files for this item{item.kind === 'show' ? ' (open an episode to see its file)' : ''}.</p> : null}
      <div className="flex flex-col gap-6">
        {item.files.map((f) => (
          <section key={f.id} className="flex flex-col gap-3">
            <p className="break-all rounded-md bg-bg-2 px-3 py-2 font-mono text-xs text-fg-1">{f.path}</p>
            {f.missing ? <p className="text-sm text-danger">This file is missing on disk.</p> : null}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-fg-2">Container</dt>
                <dd className="font-medium uppercase">{f.container.split(',')[0]}</dd>
              </div>
              <div>
                <dt className="text-xs text-fg-2">Size</dt>
                <dd className="font-medium">{formatBytes(f.size)}</dd>
              </div>
              <div>
                <dt className="text-xs text-fg-2">Duration</dt>
                <dd className="font-medium">{formatDuration(f.durationS)}</dd>
              </div>
              <div>
                <dt className="text-xs text-fg-2">Bitrate</dt>
                <dd className="font-medium">{formatBitrate(f.bitrate)}</dd>
              </div>
            </dl>
            {(['video', 'audio', 'subtitle'] as const).map((type) => {
              const list = f.streams.filter((s) => s.type === type);
              if (!list.length) return null;
              return (
                <div key={type}>
                  <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-fg-2">
                    {type === 'subtitle' ? 'Subtitles' : type === 'audio' ? 'Audio' : 'Video'}
                  </h3>
                  <ul className="flex flex-col divide-y divide-line-1 rounded-md border border-line-1">
                    {list.map((s) => (
                      <li key={s.id} className="px-3 py-2">
                        <p className="text-sm font-medium">{s.title || s.label}</p>
                        <p className="text-xs text-fg-2">
                          #{s.index >= 0 ? s.index : 'ext'} · {streamDetails(s)}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {f.chapters.length ? <p className="text-xs text-fg-2">{f.chapters.length} chapters</p> : null}
          </section>
        ))}
      </div>
    </Sheet>
  );
}
