#!/bin/sh
# System settings that HostDeck needs. The installer and update.sh both run this; repeating it is harmless.
set -e
install -d -m 0711 /srv/minecraft
# Customer websites reach MySQL through this folder, so it has to exist before Docker starts them after a reboot.
if id mysql >/dev/null 2>&1; then
  echo 'd /run/mysqld 0755 mysql root -' >/etc/tmpfiles.d/hostdeck.conf
  systemd-tmpfiles --create /etc/tmpfiles.d/hostdeck.conf
fi
