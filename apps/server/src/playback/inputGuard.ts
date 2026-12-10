/**
 * What ffmpeg/ffprobe may open while reading one input. Media files come from torrents and
 * shares, so a "film" can be a playlist or concat list naming other URLs or files. Current
 * ffmpeg refuses those by default; this keeps older system builds (Linux packages) in line.
 * A local file may open only files; opex's own partial-download stream (loopback http) only
 * http over tcp.
 */
export function protocolsFor(input: string): string {
  return /^https?:\/\//i.test(input) ? 'http,tcp' : 'file';
}

/** `-i input`, preceded by its protocol whitelist. Use it wherever library media is opened. */
export function guardedInput(input: string): string[] {
  return ['-protocol_whitelist', protocolsFor(input), '-i', input];
}
