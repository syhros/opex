# Watch together

Watch a film or an episode with other people on your server, each on their own screen. When anyone plays, pauses or skips, everyone's player does the same.

## Starting a room

1. Start playing the title.
2. Press **Watch together** (the people icon at the top of the player), then **Start a room**.
3. Share the link or the QR code (or read out the six-letter code). Each person signs in to your server with their own account, then opens the link.

Anyone in the room can play, pause or skip. **Wait for everyone** (on by default) pauses the room while someone's player is loading, then carries on when they've caught up. Only the person who started the room can turn it off.

People need an account on your server, and access to the library the title is in. Over the internet, that means the same way they'd reach opex on their own, for example Tailscale (see [Remote access with Tailscale](../README.md#remote-access-with-tailscale)). Rooms aren't available for titles on a friend's server yet.

## How it keeps in step

The server keeps one clock for the room: playing or paused, and where. Each player works out where the room is now and lines itself up:

- more than a second out: it jumps to the right place;
- a few tenths out: it plays 5% slower or faster until it's back in step;
- otherwise it leaves well alone.

Players report where they are every few seconds. Someone who stops reporting for a minute is dropped, and an empty room closes. Rooms live in memory, so restarting opex ends them.

## What it costs your upload

Everyone streams their own copy from your server, at the quality that suits their connection. Your upload needs about one stream per viewer: three people watching a 10 Mbps film use about 30 Mbps. Someone on a slow link can pick a lower quality in the player just for themselves; it doesn't change anyone else's.

A Discord screen share works the other way: you send one stream and Discord passes it on, so your upload stays the same however many people watch. The price is the picture and sound: the stream is squeezed to fit (often 720p or 1080p at a low bitrate) and re-compressed, and surround sound becomes stereo.

## Limits

- The desktop app's own player (mpv) doesn't follow a room yet; use the browser player for watching together.
- Styled (ASS) subtitles and the player's other settings stay your own.
