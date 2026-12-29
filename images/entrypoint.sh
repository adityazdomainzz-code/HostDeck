#!/bin/sh
# Main process of a Docker VPS: creates unique host keys on first boot, then runs the SSH server.
set -e
mkdir -p /run/sshd
rm -f /run/nologin /run/sshd.pid
ssh-keygen -A >/dev/null
exec "$(command -v sshd)" -D -e
