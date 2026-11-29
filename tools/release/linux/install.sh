#!/bin/sh
# Installs or upgrades opex as a systemd service. Run from the unpacked folder:
#   sudo ./install.sh
# Program: /opt/opex   Settings: /etc/opex/opex.env   Data: /var/lib/opex   Service: opex
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
PREFIX=/opt/opex

if [ "$(id -u)" != 0 ]; then echo "run as root: sudo ./install.sh" >&2; exit 1; fi
command -v systemctl >/dev/null || { echo "systemd not found; run ./opex directly instead" >&2; exit 1; }

if ! id opex >/dev/null 2>&1; then
  useradd --system --home-dir /var/lib/opex --shell /usr/sbin/nologin opex
fi
install -d -o opex -g opex -m 0750 /var/lib/opex

# Replace the program folder; settings and data live elsewhere and are kept.
if [ "$HERE" != "$PREFIX" ]; then
  rm -rf "$PREFIX.new"
  cp -a "$HERE" "$PREFIX.new"
  if [ -d "$PREFIX" ]; then rm -rf "$PREFIX.old"; mv "$PREFIX" "$PREFIX.old"; fi
  mv "$PREFIX.new" "$PREFIX"
fi

install -d /etc/opex
[ -f /etc/opex/opex.env ] || install -m 0644 "$PREFIX/opex.env" /etc/opex/opex.env
install -m 0644 "$PREFIX/opex.service" /etc/systemd/system/opex.service
systemctl daemon-reload
systemctl enable opex >/dev/null 2>&1
systemctl restart opex

command -v ffmpeg >/dev/null || echo "note: ffmpeg is not installed; install it (e.g. sudo apt install ffmpeg) for playback."
port="$(sed -n 's/^PORT=//p' /etc/opex/opex.env | tail -1)"
echo "opex is running: open http://$(hostname):${port:-6739} to finish setup."
echo "Settings: /etc/opex/opex.env   Logs: journalctl -u opex -f"
