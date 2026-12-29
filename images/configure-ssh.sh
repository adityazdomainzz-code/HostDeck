#!/bin/sh
# Runs inside a new Docker or LXC guest. $1 is "yes" (password login) or "prohibit-password" (key only).
set -e
if ! command -v sshd >/dev/null 2>&1 && [ ! -x /usr/sbin/sshd ]; then
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -q
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q openssh-server curl ca-certificates
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache openssh bash curl
  else
    dnf install -y openssh-server curl
  fi
fi
mkdir -p /etc/ssh/sshd_config.d /root/.ssh
chmod 700 /root/.ssh
password=no
[ "$1" = yes ] && password=yes
printf 'PermitRootLogin %s\nPasswordAuthentication %s\n' "$1" "$password" > /etc/ssh/sshd_config.d/00-hostdeck.conf
grep -q '^Include /etc/ssh/sshd_config.d' /etc/ssh/sshd_config ||
  sed -i '1i Include /etc/ssh/sshd_config.d/*.conf' /etc/ssh/sshd_config
ssh-keygen -A >/dev/null # creates host keys only where they are missing
if [ -d /run/systemd/system ]; then
  unit=sshd
  [ -f /usr/lib/systemd/system/ssh.service ] || [ -f /lib/systemd/system/ssh.service ] && unit=ssh
  systemctl enable "$unit" >/dev/null 2>&1 || true
  systemctl restart "$unit"
elif command -v rc-service >/dev/null 2>&1; then
  rc-update add sshd default >/dev/null 2>&1 || true
  rc-service sshd restart
else
  # Docker VPS: wait until the SSH server has started, then let it read the new settings.
  tries=0
  while [ ! -s /run/sshd.pid ] && [ "$tries" -lt 60 ]; do tries=$((tries + 1)); sleep 1; done
  kill -HUP "$(cat /run/sshd.pid)"
fi
