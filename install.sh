#!/usr/bin/env bash
#
# HostDeck installer for Ubuntu 22.04 and 24.04 (x86-64).
#
#   sudo bash install.sh
#
# Safe to run again: it updates the panel and keeps settings, data and the admin password.
# Optional settings, given as environment variables on the first run:
#   HOSTDECK_PORT=8443        port of the panel
#   HOSTDECK_NET=10.77        first two numbers of the private VPS networks (10.77.0.0/24 and 10.77.1.0/24)
#   HOSTDECK_BRIDGE=br0       name of the private bridge
#   HOSTDECK_PUBLIC_IP=…      public address, if it cannot be detected
#   HOSTDECK_LXC_DISK_GB=…    size of the LXC storage pool (default: 40% of the free disk space)

set -Eeuo pipefail
umask 022
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a LC_ALL=C.UTF-8

SOURCE_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
BASE=/opt/hostdeck
APP=$BASE/app
NODE=$BASE/node
CONF=/etc/hostdeck
DATA=/var/lib/hostdeck
LOG=/var/log/hostdeck-install.log
NODE_MAJOR=24

say()  { printf '\n\033[1;35m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m  ! %s\033[0m\n' "$*"; WARNINGS+=("$*"); }
die()  { printf '\n\033[1;31mError: %s\033[0m\n' "$*" >&2; trap - ERR; exit 1; }
quiet() { "$@" >>"$LOG" 2>&1; }
# New servers often run their own updates in the background; wait for those instead of failing.
apt() { quiet apt-get -o DPkg::Lock::Timeout=900 "$@"; }
WARNINGS=()
trap 'printf "\n\033[1;31mInstallation stopped. The last lines of %s:\033[0m\n" "$LOG" >&2; tail -n 15 "$LOG" >&2 || true' ERR

# ---------------------------------------------------------------- checks

[ "$(id -u)" -eq 0 ] || die "Run this script as root: sudo bash install.sh"
: >"$LOG"; chmod 600 "$LOG"
. /etc/os-release
[ "${ID:-}" = ubuntu ] && case "${VERSION_ID:-}" in 22.04|24.04) true ;; *) false ;; esac ||
  die "HostDeck supports Ubuntu 22.04 and 24.04. This is ${PRETTY_NAME:-an unknown system}."
[ "$(uname -m)" = x86_64 ] || die "HostDeck needs an x86-64 processor."
[ -d /run/systemd/system ] || die "systemd is not running. HostDeck cannot be installed inside a plain container."
[ -f "$SOURCE_DIR/server/index.js" ] || die "Run install.sh from the unpacked HostDeck folder."
[ "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)" -ge 1800 ] || die "At least 2 GB of memory is needed."
[ "$(df -Pm / | awk 'NR==2 {print $4}')" -ge 10000 ] || die "At least 10 GB of free disk space is needed."

# Settings from an earlier run win, so repeating the installer never moves an existing setup.
if [ -f "$CONF/hostdeck.env" ]; then . "$CONF/hostdeck.env"; fi
PORT=${HOSTDECK_PORT:-8443}
NET=${HOSTDECK_NET:-10.77}
[[ $PORT =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] || die "HOSTDECK_PORT must be between 1024 and 65535."
[[ $NET =~ ^(10\.[0-9]{1,3}|172\.(1[6-9]|2[0-9]|3[01])|192\.168)$ ]] || die "HOSTDECK_NET must be private, for example 10.77."

for port in 80 443; do
  owner=$(ss -Hltnp "sport = :$port" | grep -o 'users:(("[^"]*' | head -1 | cut -d'"' -f2 || true)
  [ -z "$owner" ] || [ "$owner" = caddy ] || die "Port $port is used by $owner. Stop and disable it first, because HostDeck runs its own web server."
done

KVM=yes
if [ ! -e /dev/kvm ]; then
  if grep -qE '\b(vmx|svm)\b' /proc/cpuinfo; then
    quiet modprobe kvm_intel || quiet modprobe kvm_amd || true
  fi
  [ -e /dev/kvm ] || KVM=no
fi
[ "$KVM" = yes ] || warn "No hardware virtualization (/dev/kvm). Docker and LXC work, QEMU/KVM virtual machines do not. Use a bare-metal server or a cloud VPS with nested virtualization."

# ---------------------------------------------------------------- packages

say "Installing system packages"
apt update
apt install -y ca-certificates curl gnupg openssl jq xz-utils tar unzip gzip zstd rsync iproute2 iptables ufw \
  dnsmasq-base sqlite3 openssh-client btrfs-progs build-essential python3 \
  mariadb-server postgresql php-fpm php-cli php-mysql php-pgsql php-sqlite3 php-curl php-gd php-mbstring php-xml php-zip php-intl php-bcmath
# Without recommended packages, which would pull in a graphical desktop toolkit.
apt install -y --no-install-recommends qemu-system-x86 qemu-utils libvirt-daemon-system libvirt-clients cloud-image-utils
install -d -m 0755 /etc/apt/keyrings

add_repo() { # name, key URL, repository line
  local key=/etc/apt/keyrings/$1.asc
  curl -fsSL --retry 3 "$2" -o "$key.new" 2>>"$LOG" || { rm -f "$key.new"; return 1; }
  mv "$key.new" "$key"
  echo "deb [arch=amd64 signed-by=$key] $3" >"/etc/apt/sources.list.d/$1.list"
  apt update
}

if ! command -v docker >/dev/null; then
  say "Installing Docker"
  add_repo docker https://download.docker.com/linux/ubuntu/gpg "https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" || die "Could not reach download.docker.com."
  apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
quiet docker compose version || apt install -y docker-compose-plugin || apt install -y docker-compose-v2 ||
  die "Docker is installed without Compose. Install the docker-compose-plugin package and run this script again."
quiet systemctl enable --now docker

if ! command -v caddy >/dev/null; then
  say "Installing the Caddy web server"
  add_repo caddy https://dl.cloudsmith.io/public/caddy/stable/gpg.key "https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main" ||
    note "The Caddy download server cannot be reached, using Ubuntu's own package."
  apt install -y caddy || die "Could not install Caddy."
fi

if ! command -v incus >/dev/null; then
  say "Installing Incus (LXC)"
  if [ "$VERSION_ID" = 22.04 ]; then
    # Ubuntu 22.04 has no Incus package, so it comes from the repository of the Incus maintainers.
    add_repo zabbly https://pkgs.zabbly.com/key.asc "https://pkgs.zabbly.com/incus/lts-6.0 $VERSION_CODENAME main" || die "Could not reach pkgs.zabbly.com."
    fingerprint=$(gpg --show-keys --with-colons /etc/apt/keyrings/zabbly.asc 2>>"$LOG" | awk -F: '/^fpr/ {print $10; exit}')
    [ "$fingerprint" = 4EFC590696CB15B87C73A3AD82CC8797C838DCFD ] || { rm -f /etc/apt/sources.list.d/zabbly.list /etc/apt/keyrings/zabbly.asc; die "The signing key of the Incus repository is not the expected one."; }
  fi
  apt install -y incus
fi

# ---------------------------------------------------------------- Node.js and the panel

say "Installing Node.js $NODE_MAJOR"
dist=https://nodejs.org/dist/latest-v$NODE_MAJOR.x
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
if curl -fsSL --retry 3 "$dist/SHASUMS256.txt" -o "$tmp/sums" 2>>"$LOG"; then
  archive=$(awk '/linux-x64\.tar\.xz$/ {print $2}' "$tmp/sums")
  version=$(cut -d- -f2 <<<"$archive")
  if [ "$("$NODE/bin/node" -v 2>/dev/null || true)" != "$version" ]; then
    quiet curl -fsSL --retry 3 "$dist/$archive" -o "$tmp/$archive"
    (cd "$tmp" && grep " $archive\$" sums | quiet sha256sum -c -) || die "The Node.js download is damaged."
    mkdir -p "$NODE.new"
    tar -xJf "$tmp/$archive" -C "$NODE.new" --strip-components=1 --no-same-owner
    rm -rf "$NODE"; mv "$NODE.new" "$NODE"
  fi
elif [ ! -x "$NODE/bin/node" ]; then
  die "Could not reach nodejs.org."
fi
export PATH="$NODE/bin:$PATH"
note "Node.js $(node -v)"

say "Building the panel"
mkdir -p "$APP"
if [ "$SOURCE_DIR" != "$APP" ]; then
  rsync -a --delete --chown=root:root --exclude=/node_modules --exclude=/dist --exclude=/.git "$SOURCE_DIR/" "$APP/"
fi
cd "$APP"
quiet npm ci --no-audit --no-fund
quiet npm run build
quiet npm prune --omit=dev --no-audit --no-fund
chmod -R go-w "$BASE"
cat >/usr/local/sbin/hostdeck <<WRAPPER
#!/bin/sh
[ "\$(id -u)" -eq 0 ] || { echo "Run this command with sudo."; exit 1; }
exec $NODE/bin/node --disable-warning=ExperimentalWarning $APP/bin/hostdeck.js "\$@"
WRAPPER
chmod 755 /usr/local/sbin/hostdeck

# ---------------------------------------------------------------- settings

say "Writing the configuration"
install -d -m 0755 "$CONF" "$CONF/sites" /srv/www
install -d -m 0700 "$DATA" "$CONF/tls"
install -d -m 0755 /var/lib/hostdeck-net /var/lib/hostdeck-net/dhcp-hosts
install -d -m 0711 /var/lib/libvirt/images/hostdeck

BRIDGE=${HOSTDECK_BRIDGE:-br0}
# Many bare-metal servers already use br0 for their uplink. Never touch a bridge that is not ours.
if [ ! -f "$CONF/hostdeck.env" ] && ip link show "$BRIDGE" >/dev/null 2>&1; then
  note "$BRIDGE already exists, using hdbr0 instead"
  BRIDGE=hdbr0
fi
if [ ! -f "$CONF/hostdeck.env" ] && ip -4 route | awk '{print $1}' | grep -qE "^${NET//./\\.}\.[01]\."; then
  die "The network $NET.0.0 is already in use here. Choose another one, for example: sudo HOSTDECK_NET=10.88 bash install.sh"
fi

local_ip=$(ip -4 route get 1.1.1.1 2>/dev/null | grep -oP 'src \K\S+' || hostname -I | awk '{print $1}')
PUBLIC_IP=${HOSTDECK_PUBLIC_IP:-$(curl -4fsS --max-time 8 https://checkip.amazonaws.com 2>>"$LOG" | tr -d '[:space:]' || true)}
[[ $PUBLIC_IP =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || PUBLIC_IP=$local_ip

cat >"$CONF/hostdeck.env" <<SETTINGS
HOSTDECK_PORT=$PORT
HOSTDECK_NET=$NET
HOSTDECK_BRIDGE=$BRIDGE
HOSTDECK_PUBLIC_IP=$PUBLIC_IP
HOSTDECK_ALLOW_EMULATION=${HOSTDECK_ALLOW_EMULATION:-0}
SETTINGS
chmod 600 "$CONF/hostdeck.env"

if [ ! -f "$CONF/tls/cert.pem" ]; then
  quiet openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 -subj "/CN=HostDeck" \
    -addext "subjectAltName=IP:$PUBLIC_IP,IP:$local_ip,DNS:localhost" -keyout "$CONF/tls/key.pem" -out "$CONF/tls/cert.pem"
  chmod 600 "$CONF/tls/key.pem"
fi

install -d -m 0755 /etc/caddy/hostdeck
touch /etc/caddy/Caddyfile
if ! grep -qF 'import /etc/caddy/hostdeck/*.caddy' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-hostdeck
  printf '\n# Websites managed by HostDeck\nimport /etc/caddy/hostdeck/*.caddy\n' >>/etc/caddy/Caddyfile
fi

# ---------------------------------------------------------------- network and services

say "Starting the services"
echo 'net.ipv4.ip_forward = 1' >/etc/sysctl.d/60-hostdeck.conf
install -m 0644 "$APP"/systemd/*.service /etc/systemd/system/
systemctl daemon-reload
quiet systemctl enable hostdeck-net hostdeck-dhcp hostdeck
quiet systemctl restart hostdeck-net hostdeck-dhcp
quiet systemctl enable --now libvirtd mariadb postgresql caddy
quiet sh "$APP/scripts/prepare.sh"
quiet systemctl start incus
quiet incus admin waitready --timeout 60

if ! quiet incus storage show hostdeck; then
  free_gb=$(df -Pk /var/lib | awk 'NR==2 {print int($4/1048576)}')
  size=${HOSTDECK_LXC_DISK_GB:-$((free_gb * 40 / 100))}
  [ "$size" -ge 5 ] || size=5
  # Btrfs gives every container a real disk limit and instant snapshots; "dir" is the fallback without either.
  quiet incus storage create hostdeck btrfs "size=${size}GiB" || {
    quiet incus storage create hostdeck dir
    warn "Btrfs is not available, so disk limits of LXC VPSes are not enforced."
  }
fi

# ---------------------------------------------------------------- firewall

say "Opening firewall ports"
mapfile -t ssh_ports < <({ sshd -T 2>/dev/null || true; } | awk '/^port / {print $2}')
[ "${#ssh_ports[@]}" -gt 0 ] || ssh_ports=(22)
for port in "${ssh_ports[@]}"; do quiet ufw allow "$port/tcp" comment 'SSH'; done
quiet ufw allow 80/tcp comment 'Web'
quiet ufw allow 443/tcp comment 'Web HTTPS'
quiet ufw allow 443/udp comment 'Web HTTP3'
quiet ufw allow "$PORT/tcp" comment 'HostDeck panel'
if ! ufw status | grep -q '^Status: active'; then
  # Turning the firewall on could cut off a service that already runs here, so check first.
  known=" ${ssh_ports[*]} 80 443 $PORT "
  others=$(ss -Hltn | awk '$4 !~ /^(127\.|\[::1\])/ {print $4}' | grep -v "%\|^${NET//./\\.}\.\|^192\.168\.122\." | sed 's/.*://' | sort -nu |
    while read -r p; do [[ $known == *" $p "* ]] || printf '%s ' "$p"; done)
  if [ -z "$others" ]; then quiet ufw --force enable
  else warn "The firewall is off, because other services listen on port(s): ${others}. Allow what you need on the Firewall page and turn it on there."
  fi
fi

# ---------------------------------------------------------------- start

PASSWORD=
if [ ! -f "$DATA/.installed" ]; then
  PASSWORD=$(hostdeck reset-password)
  touch "$DATA/.installed"
fi
quiet systemctl restart hostdeck
for _ in $(seq 60); do
  curl -ksf --noproxy 127.0.0.1 "https://127.0.0.1:$PORT/" >/dev/null && ready=yes && break
  sleep 1
done
[ "${ready:-no}" = yes ] || { journalctl -u hostdeck -n 30 --no-pager >>"$LOG"; false; }

printf '\n\033[1;32mHostDeck is ready.\033[0m\n\n'
printf '  Address:   https://%s:%s\n' "$PUBLIC_IP" "$PORT"
printf '  Username:  admin\n'
if [ -n "$PASSWORD" ]; then
  printf '  Password:  %s\n\n  Save the password now. It is not shown again.\n' "$PASSWORD"
else
  printf '  Password:  unchanged (new one: sudo hostdeck reset-password)\n'
fi
printf '  The browser warns about the self-signed certificate on the first visit. Set a domain\n  under Panel settings to get a trusted one.\n'
for w in ${WARNINGS[@]+"${WARNINGS[@]}"}; do printf '\n\033[1;33m  ! %s\033[0m' "$w"; done
echo
