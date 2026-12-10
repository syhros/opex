# opex

**Your server, your rules.** Free and open source. Run it on your own machine, and watch your
collection anywhere you have a browser, from your pocket to the big screen. It needs no account
with anyone, and nothing leaves your network unless you choose to share it.

<p>
  <img src="docs/screenshots/desktop-home.png" alt="opex home screen" width="66%">
  <img src="docs/screenshots/phone-home.png" alt="opex home screen on a phone" width="22%">
</p>

- **Libraries**: common folder naming and scene names, multi-episode files, specials, `{tmdb-…}` / `[imdbid-…]` hints, sidecar subtitles, a file watcher and a nightly scan. opex only reads your media; it never renames, moves or deletes it.
- **Metadata**: artwork, cast, ratings, seasons and episodes from TMDB (a free key), cached and resized locally. Use Fix match for mismatches and **Settings → Needs attention → Retry matching** for anything unmatched. Local `.nfo` files and artwork work too. Anime release names (`[Group] Show - 112`) are understood, and anime that TMDB numbers differently or can't find by its romaji name is put right with [AniList](https://anilist.co) and the [anime-lists](https://github.com/Fribb/anime-lists) ID mapping (both free; no key needed).
- **Playback**: a decision engine picks **direct play**, **direct stream** (video copied into HLS) or **transcode** (NVIDIA NVENC/NVDEC with HDR→SDR tone mapping, or the CPU). Seek anywhere; "Stats for nerds" explains every decision.
- **Subtitles**: text subtitles work everywhere, including iPhone fullscreen; PGS/VobSub are burnt in; ASS/SSA can render fully styled. Missing subtitles can come from **OpenSubtitles** (free key).
- **Skip intro and credits**, Up Next, trickplay thumbnails, picture modes, keyboard shortcuts and lock-screen controls.
- **Watch offline**: download a film, an episode or a season to your phone (or any browser) in 1080p, 720p or 480p, and watch it with no connection. Where you stop syncs back when you're online.
- **Watch state** that follows you across devices, Continue Watching, a watchlist (including titles you don't own yet) and playlists of films and episodes.
- **Optional download client**: off until you connect your own search provider (Prowlarr or Jackett) and torrent client in Settings. opex ships with no sources of its own.
- **Several users** with their own libraries and history, and **sharing with friends'** opex servers.

<p>
  <img src="docs/screenshots/desktop-show.png" alt="A show's page" width="66%">
  <img src="docs/screenshots/phone-film.png" alt="A film's page on a phone" width="22%">
</p>
<p>
  <img src="docs/screenshots/desktop-settings.png" alt="Settings: every section in the sidebar, with a search box" width="66%">
</p>

---

## Install

opex runs on its own: no Docker needed. Pick one:

| | |
|---|---|
| **Windows 10/11** | The installer from [Releases](../../releases): opex Server (runs in the tray) and the opex Player |
| **Linux** (x64, arm64) | The tarball from [Releases](../../releases), installed as a systemd service |
| **Docker** | `ghcr.io/syhros/opex`, if you already run Docker |

You'll also want a free [TMDB API key](https://www.themoviedb.org/settings/api) for artwork and
details. The setup wizard asks for it.

### Windows

1. Download `opex-Setup-<version>.exe` from [Releases](../../releases) and run it. Windows may say
   it "protected your PC" because the installer isn't code-signed: choose **More info → Run anyway**.
2. Keep **opex Server** ticked. Untick **opex Player** if you only want to watch in a browser.
3. opex Server starts and sits in the tray (bottom right). It starts with Windows, and keeps running
   when you close the Player. Right-click the tray icon for **Open opex**, logs, restart and quit.
4. **Open opex** takes you to the setup wizard in your browser.

By default only this PC can connect. To watch on your phone or another PC, either:
- tick **Allow other devices** in the tray menu (your home network, `http://<this PC>:6739`), or
- use Tailscale for HTTPS anywhere (see [Remote access](#remote-access-with-tailscale)).

Data (database, artwork, settings) lives in `%APPDATA%\opex\server`. ffmpeg and mpv are included.

### Linux

```bash
tar -xzf opex-server-<version>-linux-x64.tar.gz
cd opex-server-<version>-linux-x64
sudo apt install ffmpeg          # or your distro's ffmpeg, or jellyfin-ffmpeg for GPU tone mapping
sudo ./install.sh                # installs to /opt/opex and starts the opex service
```

Open `http://<server>:6739` and follow the setup wizard. Settings are in `/etc/opex/opex.env`, data in
`/var/lib/opex`, logs with `journalctl -u opex -f`. The service runs as the `opex` user, which needs
read access to your media (for example `sudo setfacl -R -m u:opex:rX /srv/media`). To try it without
installing, run `./opex` from the unpacked folder instead.

### Docker

```bash
curl -O https://raw.githubusercontent.com/syhros/opex/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/syhros/opex/main/.env.example
# edit .env: MEDIA_LIBRARY=/srv/media (mounted read-only), and OPEX_BIND / TMDB_API_KEY if you like
docker compose up -d
```

Open `http://localhost:6739`. The port is bound to `127.0.0.1` unless you set `OPEX_BIND=0.0.0.0`
(read the note in `.env.example` first). More libraries: add read-only mounts under `/media` in
`docker-compose.yml` (e.g. `- /srv/tv:/media/tv:ro`), then add them in **Settings → Library & storage**.

**NVIDIA GPU:** install the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html),
then `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d`. The image includes
jellyfin-ffmpeg with NVENC/NVDEC, `scale_cuda`, `tonemap_cuda` and the CPU tone-mapper `tonemapx`.

**Docker on Windows (WSL2):** install the normal Windows NVIDIA driver (not one inside WSL), mount
drives as `/mnt/d/Media`, keep data in the named volumes, and set `WATCHER_POLLING=true` because file
watching doesn't see changes on `/mnt/*`. WSL shuts an idle distro down, taking opex with it:
set `vmIdleTimeout=-1` under `[wsl2]` in `%UserProfile%\.wslconfig`, or run
`tools\windows\install-autostart.ps1`. The Windows app avoids all of this.

## First run

Until the admin account exists, anyone who can reach opex could create it, so doing that from
another device (or through Docker, a reverse proxy or `tailscale serve`) asks for a **setup code**.
opex prints it in its log when it starts and saves it as `setup-code.txt` in its data folder:
`sudo cat /var/lib/opex/setup-code.txt` on Linux, `docker compose exec opex cat /data/setup-code.txt`
in Docker. A browser on the server itself, such as the Windows app's **Open opex**, doesn't need it.

The setup wizard walks you through:

1. creating the admin account,
2. entering your TMDB key,
3. adding libraries (Movies / TV Shows) by browsing to their folders,
4. transcoding: it detects your GPU, runs a quick benchmark, and sets the number of simultaneous
   transcodes and the default quality away from home,
5. the first scan, with live progress.

## Remote access with Tailscale

[Tailscale](https://tailscale.com) gives opex a private HTTPS address that works on your phone
anywhere, without opening ports. HTTPS is also what lets the app install on a phone and show
lock-screen controls.

```bash
# once: enable HTTPS certificates in the Tailscale admin console (DNS → Enable HTTPS)
tailscale serve --bg 6739        # https://<machine>.<tailnet>.ts.net → this machine's opex
```

On Windows, run that in an elevated terminal. Don't publish opex's main port with `tailscale funnel`: that would put
your sign-in page on the public internet. (Friend sharing uses its own, separate port.)

- **iPhone:** open the `https://….ts.net` address in Safari → Share → **Add to Home Screen**.
- **Passwordless sign-in (optional):** turn on **Settings → Remote access & security → Trust
  Tailscale identity headers**, and a tailnet user whose login matches an opex username is signed in automatically.
  Those headers are only trusted from `tailscale serve` on the same machine.

## Users and sharing

- **More people:** **Settings → Users** adds accounts and chooses which libraries each person sees
  (for example only the family films for the kids). Everyone gets their own watch history.
- **Friends:** link your opex with a friend's so you can watch each other's libraries, through
  your own server, with your own place kept. With Tailscale installed, opex sets up the sharing
  address for you; otherwise it can open a port on your router with a free DuckDNS name. See
  [docs/sharing.md](docs/sharing.md).

## Everyday use

- **Quality**: Auto adapts to your connection. You can also pick Original or a fixed bitrate in the player.
- **Audio & subtitles**: preferred languages are remembered. The player's Audio & subtitles sheet has subtitle timing (kept with the file, for everyone: a delay, and the frame rate a subtitle was made for if it drifts), subtitle style, and **Use for every episode** for a whole series. **Sync all subtitles** on a series lines every episode's subtitles up with the speech.
- **Intros & credits** (**Settings → Intros & credits**): which episodes of each series have their intro and end credits found. Preview any episode in a small player, nudge or set the intro by hand (or mark it as having none), then **Find this in the other episodes** to look for the same sound and picture across the season or series. Intros are found by matching sound and picture between episodes, so a silent title card counts too. **Skip intros** in Settings → Playback can skip them automatically when you play on from the episode before.
- **Subtitles out of time**: opex checks subtitle files against the speech in the background, and Needs attention lists the ones that are off, with the fix ready to apply.
- **Up next** after a film offers the next one in its collection when you have it.
- **Watch together**: start a room from the player and share the link; everyone's player plays, pauses and skips together. See [docs/watch-together.md](docs/watch-together.md).
- **Playlists**: mix films and single episodes, and split a season into its episodes to interleave series in your own watch order.
- **Import watch history** (**Settings → Library & storage → Import watch history**, or the setup step): bring over what you've watched and where you left off from Plex (sign in, pick a server by name), Jellyfin or Emby (address, user name and password), Kodi (its web server's address), or a JSON/CSV file. You see what will be imported before anything changes, and nothing is ever marked unwatched. Titles not in your library yet are kept and matched as scans find them.
  The JSON shape is the one `POST /api/admin/import/history` takes, so a Plex database can still be exported by hand:
  ```bash
  node tools/plex-import/export-plex-history.mjs <copy of com.plexapp.plugins.library.db> > history.json
  ```
- **Server overview** (**Settings → Overview**): active streams (play mode, transcode reason, bitrate, stop button), jobs, scans, cache usage and logs.
- **NVENC limits**: consumer GeForce cards cap simultaneous NVENC sessions; **Settings → Transcoding → Max simultaneous transcodes** (default 3) keeps you under it.

## Backups and upgrading

**Settings → Overview → Backup** downloads a consistent database snapshot plus settings (no media). To restore,
stop opex, put `opex.db` back in the data folder, and start it again.

Upgrading keeps your data; database migrations run automatically at start-up.
- **Windows:** run the new installer.
- **Linux:** unpack the new tarball and run `sudo ./install.sh` again.
- **Docker:** `docker compose pull && docker compose up -d`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| A file always transcodes | **Stats for nerds** or **Media info** names the codec, container or bitrate that forced it. |
| Dashboard shows "NVENC unavailable" | Run ffmpeg with `-f lavfi -i testsrc2 -t 1 -c:v h264_nvenc -f null -` to see the real error; usually the driver is too old. In Docker, check `NVIDIA_DRIVER_CAPABILITIES` includes `video`. |
| `could not select device driver "nvidia"` (Docker) | The NVIDIA Container Toolkit isn't installed, or Docker wasn't restarted after `nvidia-ctk runtime configure`. |
| Subtitles missing in iPhone fullscreen | Only text subtitles (SRT/ASS/VTT) show there; PGS is burnt in instead. |
| Seeking is slow | Rescan the library so it builds a keyframe index, and check the logs for `keyframe` warnings. |
| Port 6739 is already in use | Change it: the tray app's settings, `PORT` in `/etc/opex/opex.env`, or `OPEX_PORT` in Docker's `.env`. |
| The app won't install on a phone / no lock-screen controls | Use the HTTPS `*.ts.net` address, not `http://IP:6739`. |
| "Needs attention" is long | Rename folders to `Title (Year)`, add `{tmdb-12345}` to the folder name, or use **Fix match**. |
| Sign-in loops on plain `http://` | Set `COOKIE_SECURE=false` for plain-HTTP testing. |

## Building from source

You need Node 22, pnpm 9 (`corepack enable`) and ffmpeg.

```bash
pnpm install
pnpm dev                 # server :6739 (hot reload) + web app :5173
pnpm build && pnpm lint && pnpm typecheck && pnpm test
pnpm fixtures            # synthetic test media in ./fixtures/media (never commit real media)
bash tools/release/linux-tarball.sh   # the Linux release tarball, on Linux
```

**End-to-end tests** run in containers against a fresh instance with a mock TMDB: `./e2e/run.sh`.
They save a screenshot of every screen at phone and desktop sizes to `e2e/screenshots/`.

Layout: `apps/server` (Fastify, SQLite, ffmpeg), `apps/web` (React PWA), `packages/shared` (API
contract and playback decisions), `tools` (fixtures, mock TMDB, release scripts), `e2e`. Design notes
are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/adr/](docs/adr). See
[CONTRIBUTING.md](CONTRIBUTING.md) to help, and [SECURITY.md](SECURITY.md) to report a problem.

## Responsible use

opex is for managing and watching media you're entitled to. It comes with no content sources:
the optional download client does nothing until you connect services you choose, and what you
connect it to and what you download are your responsibility.

## Licence

MIT, see [LICENSE](LICENSE). Bundled programs (ffmpeg, mpv, Node.js) and libraries keep their own
licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
