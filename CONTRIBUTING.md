# Contributing

Thanks for wanting to help. Bug reports, fixes and ideas are all welcome.

## Reporting bugs

Open an issue with:
- what you did, what you expected, and what happened;
- your opex version (Settings → Overview), and how you run it (Windows app, Linux, Docker);
- for playback problems: the browser or device, and the file's details from the title's
  Info panel (container, video and audio codecs).

Please leave out personal details such as your library's file names or your server's address.
For security problems, see [SECURITY.md](SECURITY.md) instead.

## Working on the code

You need Node 22 and pnpm 9 (`corepack enable`), and `ffmpeg`/`ffprobe` on your PATH or in
`FFMPEG_PATH` for the media tests.

```bash
pnpm install
pnpm dev            # server on :6739 and the web app on :5173, with hot reload
pnpm typecheck
pnpm lint
pnpm test
pnpm leak-scan      # release gate: no machine-specific strings in tracked files
```

The layout is described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and the main decisions in
[docs/adr/](docs/adr).

## Pull requests

- Keep each pull request to one change, with a test that fails without it.
- Don't weaken, skip or delete existing tests to make a change pass.
- Run `pnpm typecheck`, `pnpm lint` and `pnpm test` before opening it; CI runs the same checks.
- The repository uses LF line endings (`.gitattributes`). On Windows, let Git convert them.
- Never commit real media, real library listings, API keys or anything else personal. The test
  fixtures are synthetic on purpose.

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE).
