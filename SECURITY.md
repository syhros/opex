# Security

## Reporting a problem

Please report security problems privately through GitHub: open the repository's **Security** tab
and choose **Report a vulnerability**. Don't open a public issue for anything that could put
people's servers at risk. You'll get a reply as soon as possible, and credit in the release notes
if you'd like it.

## How opex is meant to be run

opex is a home media server. It's designed to be reached from your own devices, on your home
network or over a private network such as [Tailscale](https://tailscale.com). It is not hardened to
face the open internet on its own.

- **Keep it private.** Bind it to your LAN, or to `127.0.0.1` with `tailscale serve` in front for
  HTTPS on your tailnet. If you do expose it publicly, put it behind an HTTPS reverse proxy you
  maintain. Don't publish the main port with Tailscale Funnel; only the sharing port (below) is
  designed to be public.
- **First run.** Until the first account exists, creating the admin account from another device
  needs a one-time setup code, printed in opex's log and written to `setup-code.txt` in its data
  folder (readable only by the account opex runs as). A browser on the server itself, talking to
  it directly, doesn't need it.
- **Accounts.** Passwords are hashed with argon2id, sessions are random tokens stored hashed, and
  cookies are `HttpOnly` and `SameSite=Lax` (and `Secure` over HTTPS). Sign-in is limited to 10
  attempts a minute per connection address (per /64 for IPv6), and an account stops accepting
  passwords for 15 minutes after 20 wrong ones from other devices; the server's own machine is
  never locked out. Behind a reverse proxy every client shares the proxy's address, and so
  shares the per-address limit.
- **Changes come from opex itself.** Requests that change something are refused when the browser
  says they came from another site (`Sec-Fetch-Site`, or an `Origin` that isn't this server), so
  a web page you visit can't act through your session.
- **Proxy headers are not trusted.** opex uses the connection's own address, never
  `X-Forwarded-For`, so a client can't choose its own address.
- **Tailscale sign-in (optional, off by default).** With "Trust Tailscale identity headers" on, the
  `Tailscale-User-Login` header signs in the account whose username is that whole login (e.g.
  `alex@github`), but only from loopback or from addresses you list in `TRUSTED_PROXIES`. The
  Docker setup sets `TRUSTED_PROXIES=gateway`: only the container's own gateway (where
  `tailscale serve` on the host arrives), and nothing at all if the port is published beyond
  `127.0.0.1` (`OPEX_BIND=0.0.0.0`), since then any device could reach it through the gateway.
- **Streams.** Playback URLs carry an unguessable 128-bit session id instead of a cookie, so native
  players and AirPlay work. Anyone holding such a URL can play that one session until it ends.
- **Users.** Admins create accounts; a non-admin can be limited to chosen libraries and an age
  rating. Every catalogue, search, playback, progress, artwork, subtitle, thumbnail and offline
  route enforces both (anything else is 404), and the downloads list shows a non-admin only
  downloads for titles they can see, without folder paths.
- **Linked servers (optional).** An invite is a single-use 192-bit code that expires after 7
  days; redeeming it is rate limited. The friend's server then holds a 256-bit token, which this
  server stores only as a SHA-256 hash and the friend's server never sends to browsers. A token
  may only browse, search, play, record progress and fetch artwork for the shared libraries;
  everything else is refused, and revoking deletes the token and its accounts. Friends' servers
  connect to a separate sharing port (default 6740) that answers only invite redemption,
  stream URLs and token requests; it rebuilds request headers from an allow-list, so cookies and
  Tailscale identity headers can't reach opex through it. It is meant to be public (Tailscale
  Funnel, or a router port opened by UPnP); in router mode it serves HTTPS with its own
  certificate, which friends' servers pin by the fingerprint in the invite. Artwork follows the same
  limits, so a linked server sees posters only from the libraries you shared.
- **Files.** Library folders must sit under `MEDIA_ROOTS`, and opex only reads them. Downloads and
  subtitle files are written only inside opex's own folders. On Windows, data and cache folders
  outside your user profile are limited to your account, SYSTEM and Administrators; on Linux,
  the install is owned by root and `/etc/opex/opex.env` is readable only by root and opex.
- **Untrusted media and indexers.** ffmpeg may open only files for a library file (only loopback
  http for a download still in progress), so a "film" that is really a playlist can't make the
  server fetch URLs. Torrent links from indexers are fetched only from public addresses (never
  your LAN, loopback or cloud metadata addresses), with a size cap, and the indexer's API key
  goes only to the indexer itself. Links from indexers and metadata services are shown only if
  they're plain http(s).
- **Updates.** An update is installed only if it matches the release's SHA256SUMS, and, once the
  release signing key is set up (`tools/release/update-key.mjs`), only if that SHA256SUMS
  carries an Ed25519 signature from a key built into opex. The release workflows use GitHub
  Actions pinned to exact commits.
- **Browser protections.** Pages are served with a Content-Security-Policy (scripts by hash and
  per-response nonce), `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: same-origin`. Signing in or out clears the app's cached API responses and artwork, and copies saved for offline
  use belong to the account that saved them: a different account signing in on that browser
  removes them.

## Supported versions

Security fixes go into the latest release. Please upgrade to it before reporting a problem.
