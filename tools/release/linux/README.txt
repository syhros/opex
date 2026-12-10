opex server for Linux
=====================

Needs: a 64-bit Linux with glibc (Debian 11+, Ubuntu 20.04+, Fedora, Arch...), and ffmpeg
(sudo apt install ffmpeg, or jellyfin-ffmpeg for GPU tone mapping).

Install as a service (starts at boot):
    sudo ./install.sh
  then open http://<this machine>:6739 and follow the setup wizard. It asks for the setup code:
    sudo cat /var/lib/opex/setup-code.txt   (it's also in the log)
  Settings: /etc/opex/opex.env   Data: /var/lib/opex   Logs: journalctl -u opex -f
  Give the opex user read access to your media, e.g.  sudo setfacl -R -m u:opex:rX /srv/media

Or just run it from this folder, as yourself:
    ./opex
  Data goes to ~/.local/share/opex. Set PORT, HOST, MEDIA_ROOTS, DATA_DIR in the environment.

Upgrade: unpack the new version and run sudo ./install.sh again. Your data and settings are kept,
and the previous version stays in /opt/opex.old.

Remove: sudo systemctl disable --now opex; sudo rm -rf /opt/opex /opt/opex.old
        /etc/systemd/system/opex.service   (and /var/lib/opex, /etc/opex to delete your data)

Licences: LICENSE (opex, MIT) and THIRD_PARTY_NOTICES.md (everything bundled).
