# Changelog

All notable changes to opex are listed here. Versions follow [semantic versioning](https://semver.org).

## [Unreleased]

## [1.0.2]

### Phones
- Add to Home Screen: a card at the top of Settings, and a banner the first time opex opens in a
  phone browser (dismiss it and it stays gone). On Android it opens the browser's install prompt;
  on iPhone and iPad, which don't let a page add itself, it shows the three Share-sheet steps.
  Neither shows once opex is opened from the Home Screen.
- Downloads: save a film, an episode or a whole season to the phone (or any browser) and watch it
  with no connection. Pick High (1080p), Standard (720p) or Data saver (480p); the server makes an
  MP4 the phone can play (passed on as it is when the file already fits, otherwise repackaged or
  converted), then the phone fetches it in pieces and can pause and carry on. Downloads live in a
  page of their own, which is where opex opens when the server can't be reached; where you stop
  watching is sent to opex when you're back online. Friends' titles can't be downloaded.
- Opened from the iPhone Home Screen, the player has no full-screen button: the video already
  fills the screen, and iOS's own full-screen player kept the Dynamic Island showing "now playing".
- The rating on posters uses the New tag's style, with a star.

### Fixes
- A show's page lists each creator once, even when they're also credited as a director.

### Repository
- Five current screenshots replace the old set; the end-to-end tests keep theirs in
  `e2e/screenshots/` instead.

## [1.0.1]

### Settings
- One Settings page for your own settings and, for admins, the server's, with a sidebar that
  searches every setting: pick a result to jump to it and see it light up ("/" focuses search).
- Every section uses the same layout: notes on the left, settings in a card on the right, related
  settings side by side. Library, metadata and storage settings share one page; Logs has its own.
- Server changes wait for one save bar pinned to the bottom of the screen; a saved API key or
  password says so in the accent colour.
- Subtitles: the preview sits above the style controls.

### Fixes
- External SRT subtitles no longer drift out of time during long films.
- Next in a playlist plays the next item instead of skipping one.
- Downloads: release search only shows once a download client is connected, and finished
  downloads drop out of the list.
- Release builds: the GitHub release is published once every build is done (1.0.0's had to be
  finished by hand).

## [1.0.0]

First public release.

### Library
- Scans film and TV folders (Plex-style and scene-named), watches them for changes, and matches
  titles with TMDB: artwork, cast, ratings, seasons and episodes. Local `.nfo` files and artwork
  work for titles TMDB doesn't have.
- Fix-match, manual edits and artwork uploads; a "needs attention" list for anything unmatched.
- Search with typo tolerance, filters and sorting, collections of your own (playlists), a
  watchlist, and continue watching that follows you across devices.

### Playback
- Direct play when a device can, otherwise remux or transcode (NVIDIA NVENC, or CPU), including
  10-bit HDR to HEVC or tone-mapped SDR.
- Embedded and external subtitles (SRT, ASS with styling, PGS burned in), downloads from
  OpenSubtitles, per-show subtitle choices and timing offsets.
- Skip intro and credits, up next, trickplay thumbnails, picture modes, keyboard shortcuts and
  Media Session controls. Installable as an app (PWA) on phones and desktops.

### Users and sharing
- User accounts managed by admins (Admin → Users), each limited to chosen libraries.
- Linked servers: invite a friend's opex to watch chosen libraries through their own server,
  with separate watch state per person; revoke at any time. See docs/sharing.md.

### Server
- Windows app: the server runs in the tray and starts at login, with an optional desktop player
  (mpv). Also a Linux build with a systemd unit, and a Docker image.
- First-run setup wizard, an admin dashboard, background job queue, logs and backups.
- Optional download integration with Prowlarr and qBittorrent.
- Security: argon2id passwords, hashed sessions, login rate limiting, a Content-Security-Policy,
  and optional Tailscale sign-in.
