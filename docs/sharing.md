# Sharing with a friend's opex

Two opex servers can be linked so that people on one can watch libraries from the other. Your
friend's films and shows appear in your opex (Profile → Friends), with their artwork, and play
through your server. Each person keeps their own place: what you watch on your friend's server
is remembered there, separately for everyone on your side.

A link goes one way. If you both want to share, each of you sends the other an invite.

## What your friend can and can't do

- They see only the libraries you choose, and you can change that or stop sharing at any time.
- They can browse, search, play and keep their place. They can't see your other libraries,
  your users, your settings, your downloads or your watch history, and they can't change
  anything on your server.
- Playback runs on your server (transcoding included), and their server only relays it to
  their screens.
- Revoking a link takes effect immediately and deletes their people's watch history on your
  server.

## The sharing port

Friends' servers never use your normal opex address. opex opens a separate **sharing port**
(6740 by default, `SHARE_PORT` to change it) that answers only:

- redeeming an invite (with its one-time code),
- requests from a linked server carrying its token, for the libraries you shared,
- the video streams those requests start.

Your sign-in page, the web app, settings and admin are not on it, and browser cookies are
ignored there. That is what makes it safe to put on the internet.

## 1. Choose how friends reach your server (once)

Go to **Settings → Friends & sharing → How friends reach this server**.

### Tailscale (easiest, recommended)

If [Tailscale](https://tailscale.com/download) is installed and signed in on the computer
running opex, opex offers to set this up for you. Choose **Turn on Tailscale sharing**:

- opex publishes the sharing port with Tailscale Funnel at
  `https://<your-computer>.<your-tailnet>.ts.net:8443`.
- The first time, Tailscale asks you to allow Funnel in your browser. Choose **Allow in
  Tailscale**, then **I've allowed it**.
- Your friend needs nothing: no Tailscale, no setup.

Tailscale relays Funnel traffic and may limit its speed. Use **Test speed** (below) to see what
quality it allows. If it's too slow for you, use your router instead.

opex in Docker, or Tailscale on a different machine: run the command shown in opex on the
machine with Tailscale, for example
`tailscale funnel --bg --https=8443 http://127.0.0.1:6740`.

### Your router (no Tailscale)

opex can ask your home router to forward the sharing port (UPnP), the way Plex and game
consoles do:

1. Get a free name at [DuckDNS](https://www.duckdns.org): sign in, add a name (for example
   `alexmovies`), and copy your token. opex keeps this name pointing at your home, so links keep
   working when your internet address changes.
2. In opex, choose **My router**, enter the name and token, pick a port (any from 1024 to
   65535), and choose **Turn on router sharing**.

opex uses its own certificate for the sharing port. Invites carry its fingerprint, and your
friend's server only accepts that exact certificate, so the connection is encrypted and can't
be faked.

This doesn't work when:
- **UPnP is off on your router.** Turn it on, or forward the port to this computer by hand.
- **Your internet provider uses carrier-grade NAT** (common on mobile broadband and some fibre
  providers). Your router has no public address, so nobody can reach it. opex detects this and
  tells you. Use Tailscale instead.
- **opex runs in Docker.** The container can't open your router; forward the port by hand.

### Private Tailscale sharing (advanced)

If you'd rather nothing is public: in the Tailscale admin console, share the machine running
opex with your friend (**Machines → … → Share**), and have them accept it on the computer that
runs *their* opex. Then use **Off**, and in the invite enter your machine's Tailscale address
with the sharing port. You can limit what shared users reach with a Tailscale access rule for
`autogroup:shared`.

## 2. Invite your friend (on your server)

1. **Settings → Friends & sharing → Invite a friend.**
2. Enter your friend's name, how your server should appear to them, and the libraries to share.
   The address is filled in from step 1.
3. Copy the invite (`opex:https://…#…`) and send it to your friend privately. It works once and
   expires after 7 days.

## 3. Accept it (on your friend's server)

Your friend goes to **Settings → Friends & sharing**, pastes the invite under **Servers you can
watch**, and chooses **Link**. Everyone on their server can then find your libraries under
**Profile → Friends**.

## Checking the speed

Under **Profile → Friends** (or **Servers you can watch**), **Test speed** downloads test data
from the friend's server for a few seconds and shows the speed, the delay, and what quality
that allows (for example "Good for 1080p"). The player picks a matching quality automatically,
and you can still choose one in the player.

## Managing links

- **People who can watch yours** lists each friend's server, which libraries it gets, and who
  has watched. Use **Libraries** to change what's shared and **Revoke** to stop sharing.
- **Servers you can watch** lists the servers you're linked to. **Remove** forgets one and tells
  that server to drop the link.

## How it works

Accepting an invite gives your friend's server a long, random token. Your server keeps only a
hash of it, and your friend's server keeps it to itself: it's never sent to anyone's browser.
Their server forwards their people's requests to your sharing port with that token and their
user id. Your server treats each of their people as a separate account limited to the shared
libraries. Your friend's people never sign in to your server, and no password is shared.
