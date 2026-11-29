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
- **Accounts.** Passwords are hashed with argon2id, sessions are random tokens stored hashed, and
  cookies are `HttpOnly` and `SameSite=Lax` (and `Secure` over HTTPS). Sign-in is limited to 10
  attempts a minute per connection address. Behind a reverse proxy every client shares the
  proxy's address, and so shares that limit.
- **Proxy headers are not trusted.** opex uses the connection's own address, never
  `X-Forwarded-For`, so a client can't choose its own address.
- **Tailscale sign-in (optional, off by default).** With "Trust Tailscale identity headers" on, the
  `Tailscale-User-Login` header signs people in, but only from loopback or from addresses you list
  in `TRUSTED_PROXIES`. The Docker setup lists the private Docker bridge range, which is safe only
  because the published port is bound to `127.0.0.1`.
- **Streams.** Playback URLs carry an unguessable 128-bit session id instead of a cookie, so native
  players and AirPlay work. Anyone holding such a URL can play that one session until it ends.
- **Users.** Admins create accounts; a non-admin can be limited to chosen libraries, and every
  catalogue, search, playback and progress route enforces it (other libraries' items are 404).
- **Linked servers (optional).** An invite is a single-use 192-bit code that expires after 7
  days; redeeming it is rate limited. The friend's server then holds a 256-bit token, which this
  server stores only as a SHA-256 hash and the friend's server never sends to browsers. A token
  may only browse, search, play, record progress and fetch artwork for the shared libraries;
  everything else is refused, and revoking deletes the token and its accounts. Friends' servers
  connect to a separate sharing port (default 6740) that answers only invite redemption,
  stream URLs and token requests; it rebuilds request headers from an allow-list, so cookies and
  Tailscale identity headers can't reach opex through it. It is meant to be public (Tailscale
  Funnel, or a router port opened by UPnP); in router mode it serves HTTPS with its own
  certificate, which friends' servers pin by the fingerprint in the invite. Artwork (`/img`)
  is not limited per library, so a linked server could fetch posters from libraries you didn't
  share if it guessed their ids.
- **Files.** Library folders must sit under `MEDIA_ROOTS`, and opex only reads them. Downloads and
  subtitle files are written only inside opex's own folders.
- **Browser protections.** Pages are served with a Content-Security-Policy (scripts by hash and
  per-response nonce), `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: same-origin`. Signing in or out clears the app's offline API cache.

## Supported versions

Security fixes go into the latest release. Please upgrade to it before reporting a problem.
