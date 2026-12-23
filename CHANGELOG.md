# Changelog

All notable changes to opex are listed here. Versions follow [semantic versioning](https://semver.org).

## [1.0.19]

Downloads can keep the original video, so they are ready much sooner. Watch together is removed for
now, and Trending shows which friend has a title.

### Added
- "Original video" when downloading to a device: the picture is kept as it is instead of being
  converted, so the copy is ready much sooner and looks the same as the file. The sound is kept too
  when the device plays it, and converted on its own when it doesn't. It's offered only where the
  device says it plays that picture (HEVC, 10-bit and HDR are checked separately). A title over
  16 Mbps, such as a 4K disc remux, is still converted to 1080p, and the picker says so first.
- The download picker shows sizes worked out from the files themselves.
- With joined libraries, a Trending, Popular or Top rated card on Home for a title only a friend
  has says which friend's server it's on, as its info page does.

### Changed
- A copy that only needs repackaging no longer waits behind one being converted.

### Fixed
- Downloads waiting for the server keep their percentages up to date while another one downloads.
- A download whose copy was already made on the server could be saved without its subtitles.

### Removed
- Watch together, for now. Its links only opened for people on your Tailscale network, and it is
  meant to be a link anyone can open. The "Your own address" setting, which only those links used,
  goes with it.

## [1.0.18]

Watch together, updates, large libraries and Home, each checked live.

### Added
- With joined libraries, a title only a friend has (from Trending, Search or your Watchlist) says
  which server has it, and plays or opens from their copy.

### Changed
- Scrolling a large library at the smallest poster size no longer stutters: the poster buttons are
  frosted only on hover, and library posters no longer fade in. The A–Z rail reaches the end of a
  large library with far fewer requests.

### Fixed
- **Playback:** when opex restarts (to update, say), people watching carry on from the same second
  instead of getting "This video didn't play". Other video errors are in plain words.
- **Watch together:** when opex restarts, the room says it has closed and everyone carries on alone,
  instead of showing "2 watching" while drifting apart.
- **Updates:** "Check now" starts the download on Windows, as the daily check does. A refused
  download says so on Home instead of "ready", and its Try again only downloads again. Home reloads
  itself on the new version after "Restart and update". The update card fits a phone.
- **Home:** someone who can't see any library is told why Home is empty, even with a playlist.

## [1.0.17]

Fixes from a long test on a real library, and the design changes from its review.

### Added
- **Check files** (Settings → Transcoding, off by default): a slow background scan for damaged
  videos: files with blank (zero-filled) stretches, files that won't open, and files that are black
  or won't decode every minute. They show under Needs attention as "Looks damaged", with Check again.
- **Skip recap:** a "previously on" before the intro gets its own Skip, separate from Skip intro.
- Interlaced video (DVD and broadcast rips) is deinterlaced when it's converted, so moving edges no
  longer show combing.
- Show pages get trailers. A timing nudge sits in the player's quick subtitle menu.

### Changed
- **Title pages:** actions fit one row; Trailer, Download and Add to playlist are under More. On a
  show page the episodes come first, and the subtitle settings open from a Subtitles button.
- **New** shows only on Home, for 7 days after a title is added. Episodes read "S1 E7".
- **Top rated** is TMDB's own list again, so new titles that are popular now show up.
- One page header everywhere, smaller on phones; Settings on a phone has a smaller header and
  scrolling section chips. The Home hero is at most 75% of the screen.
- Needs attention uses amber for advice and red for problems.
- Ctrl + plus and minus zoom the library grid more smoothly.

### Fixed
- **Playback:** an episode with two copies plays the one that can be read. A damaged file says where
  it can't be read instead of spinning. A player that went away frees its transcode slot at once.
  A seek while copying video no longer stops a second later. Switching audio before playing keeps
  the start point. After an update, files waiting to be read again are read at start, not overnight.
- **Subtitles:** files in `Subs` folders are found. Files with no language in their name get one
  from their text, and a name with the wrong language is caught. Files saved in a Windows code page
  keep their accented lines. An `.srt`/`.vtt` pair shows once. A replaced file shows its new lines.
  `hi` in a file name means hearing impaired, not Hindi. The subtitle check names files for another
  episode, files that stop early, and "forced" files that are really full tracks. Plain subtitles
  show while styled ones are prepared. Track names no longer repeat themselves.
- **Downloads to a device:** subtitles keep the timing you set. A full phone stops with "Not enough
  space on this device" instead of retrying for ever. A damaged file fails with how far it could be
  copied, instead of making a copy that stops early. The server's copy goes once the phone has it.
- **Intros and credits:** two releases of the same episode are never compared with each other;
  credits that use a different song each episode are matched by picture.
- **Accounts and friends' servers:** accounts with limits get no disk paths or hidden titles, see
  only allowed titles in playlists, and don't reach friends' servers. Friends never get this
  server's disk paths. A friend that stops answering no longer hangs pages, and a friend sharing
  more or less is followed.
- **Watch together:** after a dropped connection, the player joins the room again instead of saying
  it closed.
- Release-group promo clips aren't listed as a second version. A wrong `{tmdb-…}` folder tag says
  why. SVG title logos from TMDB show. With every Home row off, Home says so. A link with a negative
  start time plays from the beginning.

## [1.0.16]

A maintenance release: the code behind playback, ffmpeg, access limits and updates is
reorganised so each has one owner. Nothing should look different.

### Changed
- When an update can't be verified, the server's message now says it "won't be installed", as the
  desktop Player's does.

## [1.0.15]

A security release. Updating is recommended for everyone.

### Security
- **Updates are signed.** From this version on, opex installs an update only if the release's
  checksums carry a signature from the opex release key, not just matching checksums.
- **First run needs a setup code** when the admin account is created from another device. It's in
  opex's log and in `setup-code.txt` in the data folder. On the server itself, nothing changes.
- **Tailscale sign-in** trusts identity headers only from the address in `TRUSTED_PROXIES`. Docker
  now uses `gateway` by default, and trusts nothing if the port is published beyond `127.0.0.1`.
- **Other websites can't make changes through your sign-in.** Changes are refused when the browser
  says they came from another site.
- **Account limits now cover everything.** Library and age limits also apply to artwork, subtitles,
  scrubbing thumbnails, offline copies and the downloads list. Non-admins see downloads only for
  titles they can see, without folder paths.
- **Linked servers** can't use the sharing port to reach other parts of opex, and see artwork only
  from the libraries you shared.
- **Sign-in protection:** after 20 wrong passwords from other devices an account waits 15 minutes;
  the server's own machine is never locked out.
- **Downloads and media:** torrent links from indexers are fetched only from public addresses, with
  size and time limits, and your indexer's API key is sent only to the indexer. ffmpeg can't be
  tricked by a "film" that's really a playlist into fetching other addresses. Artwork must be a
  real image.
- **Installs:** on Windows, opex's folders outside your user profile are limited to your account,
  SYSTEM and Administrators. On Linux, the install is owned by root, `/etc/opex/opex.env` is
  private, and the service runs with tighter limits.
- Links from indexers and metadata services open only if they're ordinary web links.

### Changed
- **Tailscale sign-in:** an opex username must now be the person's whole Tailscale login (for
  example `alex@github`). Rename accounts in Settings → Users if they sign in this way.
- Offline copies belong to the account that saved them. Another account signing in on the same
  browser removes them.

## [1.0.14]

### Added
- Zoom the Films and TV grids like a photo library: pinch (on a touch screen or a trackpad), or
  hold Ctrl/⌘ and scroll, for more or fewer posters per row. The poster under your fingers stays
  put while the others glide to their new places. Ctrl/⌘ + plus and minus and the new zoom
  buttons beside Sort do the same. Each library remembers its zoom on each device.
- Trending this week, Popular and Top rated, from TMDB. **Trending Films** and **Trending Series**
  rows on Home, and **Popular** and **Top rated** rows on Search before you type. Titles you have
  say "In library"; the rest open their info page, with a quick Watchlist button. Accounts with an
  age limit only see titles already in their libraries.
- **Settings → Home**: choose which rows your Home shows and put them in your own order (drag, or
  the arrows), and switch Search's Popular and Top rated lists on or off. Each person sets their
  own.
- Intros and credits can be found by comparing episodes' sound, their picture, or both
  (Settings → Transcoding → Background work). Intro and credits times already found are kept.

### Changed
- The "What's new" card closes by itself after 2 minutes, and counts as read. It waits while the
  pointer is over it or something in it has focus.

## [1.0.13]

### Fixed
- Episodes left "Unmatched: SxxEyy wasn't found on TMDB" under a show that did match are now
  asked about again. Before, nothing retried them, so one bad answer from TMDB (a blip, or a
  season TMDB hadn't listed yet) stuck for good. Needs attention's **Retry** and the nightly full
  scan now refresh any matched show that still has unmatched episodes. Existing ones clear at the
  next nightly scan, or straight away with Retry.
- Anime seasons that TMDB keeps as one long season are placed by TMDB's own "Seasons" episode
  group before the anime ID list is used. The ID list was out of date for Jujutsu Kaisen, so
  "S02E12" and "S03E01" landed at episodes 59 and 60. **Fix match**, **Refresh** and Retry put
  episodes opex had renumbered back to their file's numbers, then place them again.

### Added
- Friends' servers show which opex version they run, in Settings → Sharing and on the Friends
  page, so you can tell whether a friend has a fix yet.

## [1.0.12]

### Fixed
- A Films library and a TV library on the same folder (one downloads folder for everything) no
  longer flood Needs attention. A Films library skips anything named like an episode ("S01E03",
  "1x03", a season folder) instead of matching each episode as a film of its own. A TV library no
  longer lists the films there as "couldn't tell which episode". Episodes a Films library took
  before go at the next scan.
- Episodes in a season TMDB doesn't list are placed through TMDB's "Seasons" episode group: TMDB
  keeps Jujutsu Kaisen as one long season, so "S03E03" is found as its episode 50.
- An edition in a film's name ("Ong Bak 2 Theatrical Cut 2008", "{edition-Director's Cut}") is
  left out of the title opex searches for.
- Creditless openings and endings on anime discs ("NCOP", "NCED") are extras, not episodes.
- Desktop app: the full-screen and profile buttons at the top right were only clickable on their
  lower half, because the hidden window buttons above them still caught clicks.

## [1.0.11]

### Changed
- Needs attention's **Retry** removes files you've deleted straight away, instead of listing them
  as "Missing file" for 7 days. Only files in folders opex could read count, so an unplugged drive
  or a sleeping network share loses nothing. Ordinary scans still wait 7 days.

## [1.0.10]

### Changed
- Needs attention has one **Retry** button. It empties the list, reads the files that failed
  again, searches TMDB again for unmatched and doubtful titles and rescans every library. The list
  comes back once all that's done, with only what's still wrong. Issues are grouped by reason, a
  long group shows its first 20 until you ask for the rest, and each group can be ignored at once.
- **Show N ignored** opens the ignored issues instead of putting them all back on the list. Each
  one has **List again**, and **List all again** brings back the lot.
- Silent updates on Windows write what they did to `%APPDATA%\opex\setup-log.txt`, since they
  have no window to show an error in.

### Fixed
- When ffprobe can't start, Needs attention shows one row saying so, instead of every file as
  "Couldn't read file" with the advice that the file wasn't there.
- Opening **Uninstall opex.exe** from the install folder uninstalls opex. It used to open the
  update window instead. Uninstalling from Windows Settings → Apps already worked.
- Windows Settings → Apps shows the version that's installed after an update. The entry is now
  written straight after the files, before shortcuts and settings.

## [1.0.9]

### Added
- A title on your server and a friend's (joined libraries) is one card. **Play** uses your own copy
  when you have one. Otherwise it plays the friend's copy with the fastest connection (a short
  speed test, kept for 10 minutes). A title's page has **Play from** to choose a copy yourself. For
  shows it's **Copies**, which opens that server's copy.

### Fixed
- Joined libraries and the joined Home no longer show a title twice when the friend's copy has no
  TMDB match, a different one, or a release year one off. Names are compared loosely: case, accents,
  punctuation and a leading "The" are ignored.

## [1.0.8]

### Added
- Friends' titles in joined libraries get the same hover actions and menus as yours. **Mark as
  watched** is saved on the friend's server, where the title plays. **Add to Watchlist** keeps it on
  your own Watchlist (with the friend's name on it), even while their server is offline. Their info
  pages have the Watchlist button too.
- With joined libraries, Home mixes in your friends' titles: their Continue Watching (your progress on
  their server) and Recently added rows, in date order, plus some of their featured titles at the top.
  A title you have yourself shows once, as yours.
- Search lists anime from [AniList](https://anilist.co) next to TMDB's "Not in your library" results
  (when Anime from AniList is on). Shows TMDB knows by another name, such as their romaji title, can
  be added to your Watchlist as usual. Ones that can't be tied to TMDB link to AniList.

### Changed
- After an update, intro detection reads only the episodes still missing an intro or credits, not
  every episode again. Episodes with markers from chapters or set by hand are left alone. The Intros
  page shows how many are left, and **Check again** on a series still reads all of it.

### Fixed
- On a friend's server (not joined), Home, Films and TV in the top bar stay on their server, and the
  "You're viewing" bar shows on their Home too. With joined libraries, Home and your libraries in the
  top bar always go to your own.

## [1.0.7]

### Added
- Intros & credits (a new Server section in Settings): every series with how many episodes have an
  intro found, which haven't been checked yet, and which were set by hand. Open a series to see each
  episode's intro and where its credits start, preview it in a small player (from 3 seconds before
  to 3 seconds after), nudge the start and end a second at a time or set them where the player is,
  or mark an episode as having no intro or credits. **Find this in the other episodes** looks for the
  marked intro or credits across the season or the whole series. Hand-set ones are never changed by
  detection; **Back to automatic** hands one back.
- Skip intros (Settings, Playback): show a button (as before), skip automatically, or don't offer.
  Skip automatically skips the intro when you play on from the episode before, so each sitting
  starts with it, and a Watch intro button brings it back.
- Subtitles out of time: opex checks subtitle files against the speech in the background, and Needs
  attention lists the ones that are a second or more out (or drift as they play), with Apply to fix
  their timing for everyone. It never changes timing by itself. Turn it off with Check subtitle
  timing in Settings, Transcoding.
- Up next after a film offers the next film of its collection when it's in the same library (no
  countdown: it only plays when you press it).
- Anime: release names like `[Group] Show - 112 (1080p)`, `Show S2 - 03` and `Show 2nd Season -
  05v2` are read, and OVAs and ONAs go to Specials. Episodes that TMDB counts differently are put
  where TMDB has them: numbers counted from the start of the show carry on into later seasons, and a
  season TMDB keeps as one long season lands at the right episode. Shows TMDB can't find by their
  romaji or season-part names ("Kaen no Ken 2nd Season Part 2") are looked up on
  [AniList](https://anilist.co) and mapped to TMDB with the
  [anime-lists](https://github.com/Fribb/anime-lists) ID list. A show counts as anime when TMDB has
  it as Animation from Japan; Edit details lets you say otherwise. Turn it off with Anime from
  AniList in Settings, Libraries.

### Changed
- Intro detection matches pictures as well as sound: each episode's first 10 minutes and last 5 are
  read once (sound fingerprint and tiny frame thumbnails in one pass) and kept, so silent title cards
  and intros with changing music are found, and re-checking a series never reads the files again.
  TV end credits are found the same way, so Up next and Skip credits work on more episodes. Every
  episode is read once after updating, at low priority.
- Sync subtitles finds speech better: it listens to the centre channel of 5.1 and 7.1 audio (where
  the dialogue is), judges speech against the loudness around it rather than the whole film (so
  quiet scenes after loud ones count), lines up word onsets, not only stretches of speech, and
  then settles the exact shift on the speech alone. On 24 films it now lands within a quarter of
  a second three times in four (from three in five), and gives up rather than guess wrong.

## [1.0.6]

### Changed
- Usage: GPU is now two charts, video encode and video decode (what transcoding uses), for the
  machine and for opex, instead of overall load. These need an NVIDIA card. Each chart's averages
  for the range sit under it, with the live values at the top.

## [1.0.5]

### Updates
- New versions download by themselves in the background and never close the player. When one is
  ready, Home says so: Restart and update closes opex, updates it and opens it again (warning first
  if someone is watching). "Install updates automatically" now means at night (2–5am), when nobody
  is watching.
- The desktop app updates itself, for everyone who has it, admin or not: it checks GitHub every few
  hours, downloads and checks the new version, and offers Restart and update on Home. The Player
  opens again afterwards.
- After an update, a card at the bottom right says what version you're on, with a What's new button
  for the release notes since the version you last saw.

### Added
- Watch trailer on films (library, Discover and watchlist pages), played inside opex.
- Signed-in devices (Settings, Account): each sign-in with its device, place and last use, and a way
  to sign out of the others. Admins see and end any user's sign-ins from Users.
- Backups (a new Server section): scheduled backups (daily or weekly, how many to keep, which
  folder), Back up now, download, delete, and Restore, from a saved backup or an uploaded file. A
  restore saves the current database first, then opex restarts on the restored copy. The database
  is tidied once a week (old sign-ins and jobs cleared, optimised, compacted when worth it), or on
  demand with Optimise now.
- Usage (a new Server section): CPU, memory, network and GPU for the machine and for opex (the
  server plus the ffmpeg it runs), from the last 15 minutes (every 10 seconds, live) to 7 days.
  Each chart shows the average over the range. opex's GPU share counts only its own transcodes,
  not other apps using the card (such as OBS). GPU needs an NVIDIA card, or AMD on Linux.
- Age rating limit per user (Settings, Users, Edit): titles rated above it are hidden everywhere
  and can't be played, optionally with unrated titles too. Discover search for them only lists
  what's already in their libraries.
- HDR tone mapping can be turned off, and its algorithm chosen (Settings, Transcoding).

### Changed
- On a playlist, Edit is a button next to Shuffle and From the start.
- Settings, Backups: the schedule (Back up, On, At, Keep) sits on one row, and the backup folder
  is shown under the status line.
- Settings, Transcoding: Encoding is laid out two by two (acceleration and preset, tone mapping
  and its algorithm).

## [1.0.4]

### Fixed
- Watch together links no longer hand out the address your browser uses (such as
  http://127.0.0.1:6739), which only worked on the server computer. The link is built from an
  address people elsewhere can open: the new "Your own address" setting (Settings, Remote access:
  your own domain, a reverse proxy or Tailscale Funnel), else the Tailscale address when Remote
  access is on. Home-network and local addresses are never used. With neither, the room shows its
  code and a pointer to Remote access instead of a link that can't work.

## [1.0.3]

### Updates
- opex asks GitHub once a day whether there's a newer release (Settings, Overview; it can be
  switched off) and tells admins when there is. The Windows app installs it with one click: it
  downloads the installer, checks it against the release's checksums, installs it quietly and
  restarts, and open pages reload on the new version. "Install updates automatically" does the
  same while nobody is watching. Linux and Docker installs show the commands to run.

### Watch together
- Watch a film or an episode with other people on your server, each on their own screen. Start
  a room from the player and share the link, QR code or six-letter code; when anyone plays,
  pauses or skips, everyone's player follows, and "Wait for everyone" pauses the room while
  someone's player is loading. The room sheet explains what it costs your upload, compared with
  a Discord screen share. See `docs/watch-together.md`.

### Subtitles
- Subtitle timing is kept with the file on the server, so it's the same for everyone and on
  every device (on a friend's server it stays in your browser).
- Subtitles that drift further out as the film plays: pick the frame rate they were made for
  under "Subtitles timed for". Subtitles downloaded from OpenSubtitles use the frame rate the
  site gives, and auto sync now tries the speed fix for embedded text subtitles too.
- A series page can sync every subtitle in the background ("Sync all subtitles"), keeping any
  timing you set by hand, and says when files may drift. The button shows how far it's got
  ("Syncing… 3 of 6"), and when it's done opex says how many subtitles it lined up and why
  any were left alone; it's also in the background jobs list as "Sync subtitles: <title>".
- The series subtitles panel is laid out in two columns, with the choices "My default",
  "Always", "Only for foreign languages" and "Off".

### Player
- The captions button opens a quick menu: audio tracks, subtitles, Sync subtitles and More
  options. The full panel is slimmer, with Audio above Subtitles and a "Find subtitles online"
  button.
- On a phone, the Mini player and Add to playlist buttons are gone.
- Opened from the iPhone Home Screen, the player offers iOS's own player as an option.

### Import watch history
- One panel for Plex, Jellyfin, Emby, Kodi or a file (JSON or CSV), with a preview before
  anything is imported. Plex lists your servers by name and tries each one's addresses, nearest
  first. Importing the Plex watchlist is gone (it didn't work).

### Library
- Needs attention says why a file couldn't be read in plain words (incomplete or damaged,
  permission denied, a format opex can't open, timed out), with Try again; Refresh reads such
  files again. Files opex couldn't place, because their name doesn't say which episode they
  are, are listed with a naming hint.
- Specials: "Special", "SP" and "S00" in file names mean season 0, and an episode TMDB doesn't
  have under that number is looked for by its title.
- Partly watched films and episodes offer "Mark as unwatched" as well as "Mark as watched".

### Sharing and remote access
- QR codes for your Tailscale address, friend invites and Watch together rooms. The invite
  dialog says plainly that an invite to yourself won't put opex on your phone: Remote access
  does that.
- With libraries kept separate, friends' servers are listed in the top bar after a divider.

### Settings
- Sections with a single button no longer sit in a box of their own.
- "A key is set." lines up with the text around it.
- The selected subtitle colour's ring isn't cut off, and the subtitle look shows two controls
  to a row when there's room.
- The subtitle height slider keeps its value after a drag.
- Playlist rows leave room after the running time.

### Repository
- New tagline, "Your server, your rules", and opex no longer describes itself through Plex.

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
